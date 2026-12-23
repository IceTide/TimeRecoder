use crate::commands::AppState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

pub const DB_FILE_NAME: &str = "timerecoder-db.json";
pub const STORAGE_CONFIG_FILE: &str = "storage-config.json";
pub const MANAGED_DATA_FILES: &[&str] = &[
    DB_FILE_NAME,
    "window-state.json",
    "engine-context.json",
    "engine-runtime.json",
    "bg-journal.json",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct StorageConfig {
    #[serde(rename = "dataDir", default, skip_serializing_if = "Option::is_none")]
    data_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub current_dir: String,
    pub default_dir: String,
    pub is_custom: bool,
    pub db_size_bytes: u64,
    pub total_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageMigrateResult {
    pub old_dir: String,
    pub new_dir: String,
    pub is_custom: bool,
    pub migrated_files: Vec<String>,
    pub info: StorageInfo,
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

pub fn clean_display_path(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        s
    }
}

pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!("{e}.tmp"))
        .unwrap_or_else(|| "tmp".to_string());
    let tmp = path.with_extension(ext);
    if fs::write(&tmp, bytes).is_ok() {
        if fs::rename(&tmp, path).is_ok() {
            return Ok(());
        }
        let _ = fs::remove_file(&tmp);
    }
    fs::write(path, bytes).map_err(|e| format!("写入文件失败：{e}"))
}

fn probe_writable(dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Err("目标路径不是有效文件夹".to_string());
    }
    let probe = dir.join(".timerecoder-write-probe");
    match OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = fs::remove_file(probe);
            Ok(())
        }
        Err(e) => Err(format!("目标文件夹不可写：{e}")),
    }
}

pub fn default_data_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir
}

fn storage_config_path(app: &AppHandle) -> PathBuf {
    default_data_dir(app).join(STORAGE_CONFIG_FILE)
}

fn load_storage_config(app: &AppHandle) -> StorageConfig {
    let path = storage_config_path(app);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_storage_config(app: &AppHandle, cfg: &StorageConfig) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(cfg).map_err(|e| e.to_string())?;
    atomic_write_bytes(&storage_config_path(app), &bytes)
}

pub fn load_initial_data_dir(app: &AppHandle) -> PathBuf {
    let default_dir = default_data_dir(app);
    let cfg = load_storage_config(app);
    if let Some(custom) = cfg.data_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(&custom);
        if p.is_dir() || fs::create_dir_all(&p).is_ok() {
            return p;
        }
    }
    default_dir
}

pub fn current_data_dir(app: &AppHandle) -> PathBuf {
    let state = app.state::<AppState>();
    let dir = state.data_dir.lock().unwrap().clone();
    dir
}

pub fn read_db_json(app: &AppHandle) -> Result<Option<Value>, String> {
    let path = current_data_dir(app).join(DB_FILE_NAME);
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read(&path).map_err(|e| format!("读取数据库文件失败：{e}"))?;
    let val: Value = serde_json::from_slice(&raw).map_err(|e| format!("数据库文件格式损坏：{e}"))?;
    Ok(Some(val))
}

pub fn write_db_json(app: &AppHandle, payload: &Value) -> Result<(), String> {
    let path = current_data_dir(app).join(DB_FILE_NAME);
    let bytes = serde_json::to_vec(payload).map_err(|e| format!("序列化数据失败：{e}"))?;
    atomic_write_bytes(&path, &bytes)
}

fn compute_dir_sizes(dir: &Path) -> (u64, u64) {
    let mut db_size = 0u64;
    let mut total_size = 0u64;
    for name in MANAGED_DATA_FILES {
        if let Ok(meta) = fs::metadata(dir.join(name)) {
            if meta.is_file() {
                total_size += meta.len();
                if *name == DB_FILE_NAME {
                    db_size = meta.len();
                }
            }
        }
    }
    (db_size, total_size)
}

pub fn get_storage_info(app: &AppHandle) -> StorageInfo {
    let default_dir = default_data_dir(app);
    let cur_dir = current_data_dir(app);
    let canon_def = fs::canonicalize(&default_dir).unwrap_or_else(|_| default_dir.clone());
    let canon_cur = fs::canonicalize(&cur_dir).unwrap_or_else(|_| cur_dir.clone());
    let is_custom = canon_cur != canon_def;
    let (db_size_bytes, total_size_bytes) = compute_dir_sizes(&cur_dir);
    StorageInfo {
        current_dir: clean_display_path(&canon_cur),
        default_dir: clean_display_path(&canon_def),
        is_custom,
        db_size_bytes,
        total_size_bytes,
    }
}

/// Atomically copy and verify managed data files from `old_dir` to `target_dir`,
/// then remove only the migrated managed files from `old_dir`.
/// Never removes `storage-config.json` or unrelated files.
pub fn migrate_files_between_dirs(old_dir: &Path, target_dir: &Path) -> Result<Vec<String>, String> {
    if !target_dir.exists() {
        fs::create_dir_all(target_dir).map_err(|e| format!("无法创建目标文件夹：{e}"))?;
    }
    probe_writable(target_dir)?;

    let canon_old = fs::canonicalize(old_dir).unwrap_or_else(|_| old_dir.to_path_buf());
    let canon_new = fs::canonicalize(target_dir).map_err(|e| format!("无效的目标路径：{e}"))?;
    if canon_old == canon_new {
        return Err("新存储位置与当前位置相同".to_string());
    }

    let old_db = canon_old.join(DB_FILE_NAME);
    let target_db = canon_new.join(DB_FILE_NAME);
    if old_db.is_file() && target_db.is_file() {
        let backup_name = format!("timerecoder-db.backup-{}.json", now_ms());
        let backup_path = canon_new.join(backup_name);
        let existing = fs::read(&target_db).map_err(|e| format!("备份目标位置旧数据失败：{e}"))?;
        atomic_write_bytes(&backup_path, &existing)?;
    }

    let mut migrated = Vec::new();
    for name in MANAGED_DATA_FILES {
        let src = canon_old.join(name);
        if !src.is_file() {
            continue;
        }
        let bytes = fs::read(&src).map_err(|e| format!("读取 {name} 失败：{e}"))?;
        if *name == DB_FILE_NAME {
            serde_json::from_slice::<Value>(&bytes)
                .map_err(|e| format!("校验 {name} JSON 失败，已中止迁移：{e}"))?;
        }
        let dst = canon_new.join(name);
        atomic_write_bytes(&dst, &bytes)?;
        let dst_len = fs::metadata(&dst)
            .map_err(|e| format!("校验目标文件 {name} 失败：{e}"))?
            .len();
        if dst_len != bytes.len() as u64 {
            return Err(format!("目标文件 {name} 大小校验不一致，已中止迁移"));
        }
        migrated.push((*name).to_string());
    }

    Ok(migrated)
}

pub fn cleanup_migrated_source_files(old_dir: &Path, migrated: &[String]) {
    for name in migrated {
        if *name == STORAGE_CONFIG_FILE {
            continue;
        }
        let p = old_dir.join(name);
        if p.is_file() {
            let _ = fs::remove_file(&p);
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| format!("{e}.tmp"))
            .unwrap_or_else(|| "tmp".to_string());
        let tmp = p.with_extension(ext);
        if tmp.is_file() {
            let _ = fs::remove_file(&tmp);
        }
    }
}

pub fn migrate_storage_dir(
    app: &AppHandle,
    target_dir_raw: String,
) -> Result<StorageMigrateResult, String> {
    let default_dir = default_data_dir(app);
    let canon_default = fs::canonicalize(&default_dir).unwrap_or_else(|_| default_dir.clone());
    let old_dir = current_data_dir(app);
    let canon_old = fs::canonicalize(&old_dir).unwrap_or_else(|_| old_dir.clone());

    let trimmed = target_dir_raw.trim();
    let target_input = if trimmed.is_empty() {
        canon_default.clone()
    } else {
        PathBuf::from(trimmed)
    };
    if !target_input.exists() {
        fs::create_dir_all(&target_input).map_err(|e| format!("无法创建目标文件夹：{e}"))?;
    }
    let canon_target = fs::canonicalize(&target_input).map_err(|e| format!("无效的目标路径：{e}"))?;
    if canon_target == canon_old {
        return Err("新存储位置与当前位置相同".to_string());
    }
    probe_writable(&canon_target)?;

    // Flush latest bounds and Rust engine files into old_dir before copying
    crate::commands::persist_main_bounds(app);
    crate::engine::flush_for_migration(app);

    let migrated_files = migrate_files_between_dirs(&canon_old, &canon_target)?;

    let is_custom = canon_target != canon_default;
    let clean_target = PathBuf::from(clean_display_path(&canon_target));
    let clean_old = clean_display_path(&canon_old);

    let cfg = StorageConfig {
        data_dir: if is_custom {
            Some(clean_display_path(&canon_target))
        } else {
            None
        },
    };
    save_storage_config(app, &cfg)?;

    {
        let state = app.state::<AppState>();
        *state.data_dir.lock().unwrap() = clean_target.clone();
    }
    crate::engine::set_data_dir(app, clean_target.clone());

    cleanup_migrated_source_files(&canon_old, &migrated_files);

    Ok(StorageMigrateResult {
        old_dir: clean_old,
        new_dir: clean_display_path(&canon_target),
        is_custom,
        migrated_files,
        info: get_storage_info(app),
    })
}

pub fn open_storage_dir(app: &AppHandle) -> Result<(), String> {
    let dir = current_data_dir(app);
    let _ = fs::create_dir_all(&dir);
    let display = clean_display_path(&dir);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&display)
            .spawn()
            .map_err(|e| format!("无法打开文件夹：{e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = display;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("timerecoder-storage-test-{tag}-{}", now_ms()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn migrate_copies_verifies_backs_up_and_cleans_only_managed_files() {
        let src = make_temp_dir("src");
        let dst = make_temp_dir("dst");

        let db_json = r#"{"version":2,"projects":[{"id":1,"name":"Test"}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(src.join(DB_FILE_NAME), db_json).unwrap();
        fs::write(src.join("window-state.json"), r#"{"width":1280,"height":820}"#).unwrap();
        fs::write(src.join("engine-context.json"), "{}").unwrap();
        fs::write(src.join(STORAGE_CONFIG_FILE), r#"{"dataDir":"keep"}"#).unwrap();
        fs::write(src.join("unrelated.txt"), "keep-me").unwrap();

        // Seed existing target DB to verify timestamped backup creation
        fs::write(dst.join(DB_FILE_NAME), r#"{"version":2,"old":true}"#).unwrap();

        let migrated = migrate_files_between_dirs(&src, &dst).unwrap();
        assert!(migrated.contains(&DB_FILE_NAME.to_string()));
        assert!(migrated.contains(&"window-state.json".to_string()));
        assert!(migrated.contains(&"engine-context.json".to_string()));

        assert_eq!(fs::read_to_string(dst.join(DB_FILE_NAME)).unwrap(), db_json);
        let backups: Vec<_> = fs::read_dir(&dst)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("timerecoder-db.backup-"))
            .collect();
        assert_eq!(backups.len(), 1);

        cleanup_migrated_source_files(&src, &migrated);
        assert!(!src.join(DB_FILE_NAME).exists());
        assert!(!src.join("window-state.json").exists());
        assert!(src.join(STORAGE_CONFIG_FILE).exists());
        assert!(src.join("unrelated.txt").exists());

        // Same directory should be rejected
        assert!(migrate_files_between_dirs(&dst, &dst).is_err());

        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dst);
    }

    #[test]
    fn migrate_aborts_when_db_json_is_corrupted() {
        let src = make_temp_dir("bad-src");
        let dst = make_temp_dir("bad-dst");
        fs::write(src.join(DB_FILE_NAME), "{not valid json").unwrap();
        let res = migrate_files_between_dirs(&src, &dst);
        assert!(res.is_err());
        assert!(src.join(DB_FILE_NAME).exists());
        assert!(!dst.join(DB_FILE_NAME).exists());
        let _ = fs::remove_dir_all(&src);
        let _ = fs::remove_dir_all(&dst);
    }
}
