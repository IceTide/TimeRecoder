use crate::commands::AppState;
use crate::leveldb_rekey::{inspect_leveldb_dir, rekey_leveldb_origin};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

pub const DB_FILE_NAME: &str = "timerecoder-db.json";
pub const STORAGE_CONFIG_FILE: &str = "storage-config.json";
const LEGACY_MIGRATION_PENDING_FILE: &str = ".legacy-migration-pending.json";
const LEGACY_BACKUP_PREFIX: &str = ".legacy-migration-backup-";
const LEGACY_NON_EMPTY_GUARD_BYTES: u64 = 4 * 1024;
const LEGACY_TARGET_DB_NAME: &str = "TimeRecoder";
pub const MANAGED_DATA_FILES: &[&str] = &[
    DB_FILE_NAME,
    "window-state.json",
    "engine-context.json",
    "engine-runtime.json",
    "bg-journal.json",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationReport {
    pub status: String,
    pub migrated: bool,
    pub cleaned_legacy_dir: bool,
    pub target_dir: String,
    pub projects_count: usize,
    pub tasks_count: usize,
    pub entries_count: usize,
    pub sessions_count: usize,
    pub events_count: usize,
    pub backup_path: Option<String>,
    pub message: Option<String>,
}

impl LegacyMigrationReport {
    fn none(target_dir: &Path) -> Self {
        Self {
            status: "none".to_string(),
            migrated: false,
            cleaned_legacy_dir: false,
            target_dir: clean_display_path(target_dir),
            projects_count: 0,
            tasks_count: 0,
            entries_count: 0,
            sessions_count: 0,
            events_count: 0,
            backup_path: None,
            message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationPending {
    pub backup_dir: String,
    pub legacy_dir: String,
    pub target_dir: String,
    pub legacy_leveldb_bytes: u64,
    #[serde(default)]
    pub expected_non_empty: bool,
    pub started_at: u128,
}

#[derive(Debug, Clone)]
pub enum LegacyMigrationStartupState {
    None,
    Pending(LegacyMigrationPending),
    ImmediateReport(LegacyMigrationReport),
}

#[derive(Debug, Clone, Copy, Default)]
struct DbCounts {
    projects: usize,
    tasks: usize,
    entries: usize,
    sessions: usize,
    events: usize,
    meaningful_settings: usize,
}

impl DbCounts {
    fn record_count(&self) -> usize {
        self.projects + self.tasks + self.entries + self.sessions + self.events
    }

    fn has_user_data(&self) -> bool {
        self.record_count() > 0 || self.meaningful_settings > 0
    }
}

struct LegacyLevelDbSource {
    leveldb_dir: PathBuf,
    blob_dir: Option<PathBuf>,
}

fn inspect_db_file(path: &Path) -> Result<DbCounts, String> {
    let raw = fs::read(path).map_err(|e| format!("读取数据库文件失败：{e}"))?;
    let val: Value = serde_json::from_slice(&raw).map_err(|e| format!("数据库 JSON 格式无效：{e}"))?;
    let version = val
        .get("version")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "数据库缺少 version 字段".to_string())?;
    if version != 1 && version != 2 {
        return Err(format!("不支持的数据库版本：{version}"));
    }
    let arr_len = |key: &str| -> Result<usize, String> {
        val.get(key)
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .ok_or_else(|| format!("数据库缺少数组字段 {key}"))
    };
    let settings_arr = val
        .get("settings")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "数据库缺少数组字段 settings".to_string())?;
    let meaningful_settings = settings_arr
        .iter()
        .filter(|row| row.get("key").and_then(|k| k.as_str()) != Some("lastSeenVersion"))
        .count();
    Ok(DbCounts {
        projects: arr_len("projects")?,
        tasks: arr_len("tasks")?,
        entries: arr_len("timeEntries")?,
        sessions: arr_len("focusSessions")?,
        events: arr_len("events")?,
        meaningful_settings,
    })
}

pub fn should_copy_leveldb_file(name: &str) -> bool {
    !matches!(name, "LOCK" | "LOG" | "LOG.old")
}

fn copy_file_verified(src: &Path, dst: &Path) -> Result<u64, String> {
    let bytes = fs::read(src).map_err(|e| format!("读取 {} 失败：{e}", clean_display_path(src)))?;
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录 {} 失败：{e}", clean_display_path(parent)))?;
    }
    fs::write(dst, &bytes).map_err(|e| format!("写入 {} 失败：{e}", clean_display_path(dst)))?;
    let dst_len = fs::metadata(dst)
        .map_err(|e| format!("校验 {} 失败：{e}", clean_display_path(dst)))?
        .len();
    if dst_len != bytes.len() as u64 {
        return Err(format!("文件大小校验不一致：{}", clean_display_path(dst)));
    }
    Ok(dst_len)
}

fn copy_dir_verified(src: &Path, dst: &Path, filter_leveldb: bool) -> Result<u64, String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目录 {} 失败：{e}", clean_display_path(dst)))?;
    let mut total = 0u64;
    let entries = fs::read_dir(src)
        .map_err(|e| format!("读取目录 {} 失败：{e}", clean_display_path(src)))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录项失败：{e}"))?;
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        let src_path = entry.path();
        let dst_path = dst.join(&file_name);
        let ft = entry.file_type().map_err(|e| format!("读取文件类型失败：{e}"))?;
        if ft.is_dir() {
            total += copy_dir_verified(&src_path, &dst_path, filter_leveldb)?;
        } else if ft.is_file() {
            if filter_leveldb && !should_copy_leveldb_file(&name_str) {
                continue;
            }
            total += copy_file_verified(&src_path, &dst_path)?;
        }
    }
    Ok(total)
}

fn sibling_blob_dir(leveldb_dir: &Path) -> Option<PathBuf> {
    let name = leveldb_dir.file_name()?.to_str()?;
    let stem = name.strip_suffix(".leveldb")?;
    let blob = leveldb_dir.with_file_name(format!("{stem}.blob"));
    if blob.is_dir() {
        Some(blob)
    } else {
        None
    }
}

fn first_leveldb_in_dir(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut candidates: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.ends_with(".indexeddb.leveldb"))
                    .unwrap_or(false)
                && p.join("CURRENT").is_file()
        })
        .collect();
    candidates.sort();
    candidates.into_iter().next()
}

fn find_legacy_leveldb_source(legacy_dir: &Path) -> Option<LegacyLevelDbSource> {
    let idb_root = legacy_dir.join("IndexedDB");
    let preferred = idb_root.join("file__0.indexeddb.leveldb");
    let found = if preferred.is_dir() && preferred.join("CURRENT").is_file() {
        Some(preferred)
    } else if idb_root.is_dir() {
        first_leveldb_in_dir(&idb_root)
    } else {
        None
    }
    .or_else(|| {
        let ws_root = legacy_dir.join("WebStorage");
        let entries = fs::read_dir(ws_root).ok()?;
        let mut dirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        for d in dirs {
            let sub = d.join("IndexedDB");
            if sub.is_dir() {
                if let Some(p) = first_leveldb_in_dir(&sub) {
                    return Some(p);
                }
            }
        }
        None
    })?;

    let blob_dir = sibling_blob_dir(&found);
    Some(LegacyLevelDbSource {
        leveldb_dir: found,
        blob_dir,
    })
}

fn find_legacy_electron_dir(default_dir: &Path, target_dir: &Path) -> Option<PathBuf> {
    let parent = default_dir.parent()?;
    let canon_default = fs::canonicalize(default_dir).unwrap_or_else(|_| default_dir.to_path_buf());
    let canon_target = fs::canonicalize(target_dir).unwrap_or_else(|_| target_dir.to_path_buf());
    for candidate_name in ["timerecoder", "TimeRecoder"] {
        let cand = parent.join(candidate_name);
        if !cand.is_dir() {
            continue;
        }
        let canon_cand = fs::canonicalize(&cand).unwrap_or_else(|_| cand.clone());
        if canon_cand != canon_default && canon_cand != canon_target {
            return Some(cand);
        }
    }
    None
}

fn webview_origin_prefix() -> &'static str {
    if cfg!(debug_assertions) {
        "http_localhost_5173"
    } else {
        "http_tauri.localhost_0"
    }
}

fn cleanup_legacy_backups_in_dir(default_dir: &Path) {
    let Ok(entries) = fs::read_dir(default_dir) else {
        return;
    };
    for entry in entries.filter_map(|e| e.ok()) {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with(LEGACY_BACKUP_PREFIX) && entry.path().is_dir() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn remove_legacy_dir_best_effort(path: &Path) -> bool {
    if !path.exists() {
        return true;
    }
    let _ = fs::remove_dir_all(path);
    !path.exists()
}

fn load_pending_marker(default_dir: &Path) -> Option<LegacyMigrationPending> {
    let path = default_dir.join(LEGACY_MIGRATION_PENDING_FILE);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_pending_marker(default_dir: &Path, pending: &LegacyMigrationPending) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(pending).map_err(|e| e.to_string())?;
    atomic_write_bytes(&default_dir.join(LEGACY_MIGRATION_PENDING_FILE), &bytes)
}

fn remove_pending_marker(default_dir: &Path) {
    let _ = fs::remove_file(default_dir.join(LEGACY_MIGRATION_PENDING_FILE));
}

fn allocate_backup_dir(default_dir: &Path) -> PathBuf {
    let base = now_ms();
    for offset in 0..1000u128 {
        let cand = default_dir.join(format!("{LEGACY_BACKUP_PREFIX}{}", base + offset));
        if !cand.exists() {
            return cand;
        }
    }
    default_dir.join(format!("{LEGACY_BACKUP_PREFIX}{}-extra", base))
}

fn find_backup_leveldb_source(default_dir: &Path) -> Option<(PathBuf, LegacyLevelDbSource)> {
    let entries = fs::read_dir(default_dir).ok()?;
    let mut dirs: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with(LEGACY_BACKUP_PREFIX))
                    .unwrap_or(false)
        })
        .collect();
    // Prefer newest backup first
    dirs.sort();
    dirs.reverse();
    for backup_dir in dirs {
        let ldb = backup_dir.join("IndexedDB").join("legacy.leveldb");
        if !ldb.is_dir() || !ldb.join("CURRENT").is_file() {
            continue;
        }
        let Ok(info) = inspect_leveldb_dir(&ldb) else {
            continue;
        };
        if info.databases.is_empty() {
            continue;
        }
        let blob_cand = backup_dir.join("IndexedDB").join("legacy.blob");
        let blob_dir = if blob_cand.is_dir() {
            Some(blob_cand)
        } else {
            None
        };
        return Some((
            backup_dir,
            LegacyLevelDbSource {
                leveldb_dir: ldb,
                blob_dir,
            },
        ));
    }
    None
}

fn clear_stale_quota_manager(webview_default_dir: &Path) {
    let web_storage = webview_default_dir.join("WebStorage");
    for qname in ["QuotaManager", "QuotaManager-journal"] {
        let qp = web_storage.join(qname);
        if qp.is_file() {
            let _ = fs::remove_file(qp);
        }
    }
}

fn complete_pending_cleanup(
    default_dir: &Path,
    target_dir: &Path,
    pending: &LegacyMigrationPending,
    counts: DbCounts,
) -> LegacyMigrationReport {
    let backup_path = Path::new(&pending.backup_dir);
    if !pending.backup_dir.trim().is_empty() && backup_path.exists() {
        let _ = fs::remove_dir_all(backup_path);
    }
    remove_pending_marker(default_dir);
    cleanup_legacy_backups_in_dir(default_dir);
    let cleaned_legacy_dir = if pending.legacy_dir.trim().is_empty() {
        false
    } else {
        remove_legacy_dir_best_effort(Path::new(&pending.legacy_dir))
    };

    LegacyMigrationReport {
        status: "migrated".to_string(),
        migrated: true,
        cleaned_legacy_dir,
        target_dir: clean_display_path(target_dir),
        projects_count: counts.projects,
        tasks_count: counts.tasks,
        entries_count: counts.entries,
        sessions_count: counts.sessions,
        events_count: counts.events,
        backup_path: None,
        message: None,
    }
}

fn is_empty_guard_tripped(pending: &LegacyMigrationPending, counts: DbCounts) -> bool {
    (pending.expected_non_empty || pending.legacy_leveldb_bytes > LEGACY_NON_EMPTY_GUARD_BYTES)
        && !counts.has_user_data()
}

fn copy_validated_window_state(src: &Path, target_dir: &Path) {
    let dst = target_dir.join("window-state.json");
    if !src.is_file() || dst.exists() {
        return;
    }
    let Ok(bytes) = fs::read(src) else {
        return;
    };
    if serde_json::from_slice::<crate::window_state::PersistedWindowState>(&bytes).is_ok() {
        let _ = atomic_write_bytes(&dst, &bytes);
    }
}

#[allow(clippy::too_many_arguments)]
fn stage_leveldb_migration(
    default_dir: &Path,
    target_dir: &Path,
    src: &LegacyLevelDbSource,
    legacy_dir_to_clean: Option<&Path>,
    window_state_src: Option<&Path>,
    webview_default_dir: &Path,
    origin_prefix: &str,
    had_empty_target_stub: bool,
) -> LegacyMigrationStartupState {
    let target_db = target_dir.join(DB_FILE_NAME);
    let backup_dir = allocate_backup_dir(default_dir);
    let backup_idb_dir = backup_dir.join("IndexedDB").join("legacy.leveldb");
    let backup_blob_dir = backup_dir.join("IndexedDB").join("legacy.blob");
    let backup_ws = backup_dir.join("window-state.json");
    let webview_idb_root = webview_default_dir.join("IndexedDB");
    let target_leveldb = webview_idb_root.join(format!("{origin_prefix}.indexeddb.leveldb"));
    let target_blob = webview_idb_root.join(format!("{origin_prefix}.indexeddb.blob"));

    // Phase 1: Backup untouched source LevelDB first and verify every copied byte
    let backup_result = (|| -> Result<u64, String> {
        fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
        let leveldb_bytes = copy_dir_verified(&src.leveldb_dir, &backup_idb_dir, true)?;
        if let Some(blob) = &src.blob_dir {
            copy_dir_verified(blob, &backup_blob_dir, false)?;
        }
        if let Some(ws) = window_state_src {
            if ws.is_file() {
                copy_file_verified(ws, &backup_ws)?;
            }
        }
        if had_empty_target_stub && target_db.is_file() {
            copy_file_verified(&target_db, &backup_dir.join("previous-target-db.json"))?;
        }
        if target_leveldb.is_dir() {
            copy_dir_verified(&target_leveldb, &backup_dir.join("previous-webview-idb"), false)?;
        }
        Ok(leveldb_bytes)
    })();

    let legacy_leveldb_bytes = match backup_result {
        Ok(n) => n,
        Err(err) => {
            let _ = fs::remove_dir_all(&backup_dir);
            return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                status: "failed".to_string(),
                migrated: false,
                cleaned_legacy_dir: false,
                target_dir: clean_display_path(target_dir),
                projects_count: 0,
                tasks_count: 0,
                entries_count: 0,
                sessions_count: 0,
                events_count: 0,
                backup_path: None,
                message: Some(err),
            });
        }
    };

    // Phase 2: Copy verified backup into WebView2 IndexedDB and re-key Chromium origin metadata
    let stage_result = (|| -> Result<bool, String> {
        copy_validated_window_state(&backup_ws, target_dir);
        if had_empty_target_stub && target_db.is_file() {
            fs::remove_file(&target_db).map_err(|e| format!("移除空白占位数据库失败：{e}"))?;
        }
        if target_leveldb.exists() {
            fs::remove_dir_all(&target_leveldb)
                .map_err(|e| format!("清理旧 WebView2 IndexedDB 失败：{e}"))?;
        }
        copy_dir_verified(&backup_idb_dir, &target_leveldb, true)?;

        let rekey = rekey_leveldb_origin(&target_leveldb, origin_prefix, false)?;

        if backup_blob_dir.is_dir() {
            if target_blob.exists() {
                fs::remove_dir_all(&target_blob)
                    .map_err(|e| format!("清理旧 WebView2 IndexedDB Blob 失败：{e}"))?;
            }
            copy_dir_verified(&backup_blob_dir, &target_blob, false)?;
        }

        clear_stale_quota_manager(webview_default_dir);
        Ok(rekey.had_timerecoder_db || rekey.had_any_database)
    })();

    let has_known_db = match stage_result {
        Ok(flag) => flag,
        Err(err) => {
            return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                status: "failed".to_string(),
                migrated: false,
                cleaned_legacy_dir: false,
                target_dir: clean_display_path(target_dir),
                projects_count: 0,
                tasks_count: 0,
                entries_count: 0,
                sessions_count: 0,
                events_count: 0,
                backup_path: Some(clean_display_path(&backup_dir)),
                message: Some(err),
            });
        }
    };

    let pending = LegacyMigrationPending {
        backup_dir: clean_display_path(&backup_dir),
        legacy_dir: legacy_dir_to_clean
            .map(clean_display_path)
            .unwrap_or_default(),
        target_dir: clean_display_path(target_dir),
        legacy_leveldb_bytes,
        expected_non_empty: has_known_db,
        started_at: now_ms(),
    };
    if let Err(err) = save_pending_marker(default_dir, &pending) {
        return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
            status: "failed".to_string(),
            migrated: false,
            cleaned_legacy_dir: false,
            target_dir: clean_display_path(target_dir),
            projects_count: 0,
            tasks_count: 0,
            entries_count: 0,
            sessions_count: 0,
            events_count: 0,
            backup_path: Some(clean_display_path(&backup_dir)),
            message: Some(err),
        });
    }

    LegacyMigrationStartupState::Pending(pending)
}

fn rescue_orphan_webview_leveldb(
    default_dir: &Path,
    target_dir: &Path,
    webview_default_dir: &Path,
    origin_prefix: &str,
    had_empty_target_stub: bool,
) -> Option<LegacyMigrationStartupState> {
    let target_db = target_dir.join(DB_FILE_NAME);
    let webview_idb_root = webview_default_dir.join("IndexedDB");
    let target_leveldb = webview_idb_root.join(format!("{origin_prefix}.indexeddb.leveldb"));
    let target_blob = webview_idb_root.join(format!("{origin_prefix}.indexeddb.blob"));

    if !target_leveldb.is_dir() || !target_leveldb.join("CURRENT").is_file() {
        return None;
    }
    let inspection = inspect_leveldb_dir(&target_leveldb).ok()?;
    if !inspection.has_orphan_legacy_db(origin_prefix, LEGACY_TARGET_DB_NAME) {
        return None;
    }

    let backup_dir = allocate_backup_dir(default_dir);
    let backup_idb_dir = backup_dir.join("IndexedDB").join("legacy.leveldb");
    let backup_blob_dir = backup_dir.join("IndexedDB").join("legacy.blob");

    let backup_result = (|| -> Result<u64, String> {
        fs::create_dir_all(&backup_dir).map_err(|e| format!("创建抢救备份目录失败：{e}"))?;
        let bytes = copy_dir_verified(&target_leveldb, &backup_idb_dir, true)?;
        if target_blob.is_dir() {
            copy_dir_verified(&target_blob, &backup_blob_dir, false)?;
        }
        if had_empty_target_stub && target_db.is_file() {
            copy_file_verified(&target_db, &backup_dir.join("previous-target-db.json"))?;
        }
        Ok(bytes)
    })();

    let legacy_leveldb_bytes = match backup_result {
        Ok(n) => n,
        Err(err) => {
            let _ = fs::remove_dir_all(&backup_dir);
            return Some(LegacyMigrationStartupState::ImmediateReport(
                LegacyMigrationReport {
                    status: "failed".to_string(),
                    migrated: false,
                    cleaned_legacy_dir: false,
                    target_dir: clean_display_path(target_dir),
                    projects_count: 0,
                    tasks_count: 0,
                    entries_count: 0,
                    sessions_count: 0,
                    events_count: 0,
                    backup_path: None,
                    message: Some(err),
                },
            ));
        }
    };

    let rescue_result = (|| -> Result<(), String> {
        if had_empty_target_stub && target_db.is_file() {
            fs::remove_file(&target_db).map_err(|e| format!("移除空白占位数据库失败：{e}"))?;
        }
        rekey_leveldb_origin(&target_leveldb, origin_prefix, true)?;
        clear_stale_quota_manager(webview_default_dir);
        Ok(())
    })();

    if let Err(err) = rescue_result {
        return Some(LegacyMigrationStartupState::ImmediateReport(
            LegacyMigrationReport {
                status: "failed".to_string(),
                migrated: false,
                cleaned_legacy_dir: false,
                target_dir: clean_display_path(target_dir),
                projects_count: 0,
                tasks_count: 0,
                entries_count: 0,
                sessions_count: 0,
                events_count: 0,
                backup_path: Some(clean_display_path(&backup_dir)),
                message: Some(err),
            },
        ));
    }

    let pending = LegacyMigrationPending {
        backup_dir: clean_display_path(&backup_dir),
        legacy_dir: String::new(),
        target_dir: clean_display_path(target_dir),
        legacy_leveldb_bytes,
        expected_non_empty: true,
        started_at: now_ms(),
    };
    if let Err(err) = save_pending_marker(default_dir, &pending) {
        return Some(LegacyMigrationStartupState::ImmediateReport(
            LegacyMigrationReport {
                status: "failed".to_string(),
                migrated: false,
                cleaned_legacy_dir: false,
                target_dir: clean_display_path(target_dir),
                projects_count: 0,
                tasks_count: 0,
                entries_count: 0,
                sessions_count: 0,
                events_count: 0,
                backup_path: Some(clean_display_path(&backup_dir)),
                message: Some(err),
            },
        ));
    }

    Some(LegacyMigrationStartupState::Pending(pending))
}

pub fn prepare_legacy_migration_in_dirs(
    default_dir: &Path,
    target_dir: &Path,
    legacy_dir: Option<&Path>,
    webview_default_dir: &Path,
    origin_prefix: &str,
) -> LegacyMigrationStartupState {
    let _ = fs::create_dir_all(default_dir);
    let _ = fs::create_dir_all(target_dir);

    // 1. Crash recovery for a previously staged migration
    if let Some(pending) = load_pending_marker(default_dir) {
        let db_path = target_dir.join(DB_FILE_NAME);
        if let Ok(counts) = inspect_db_file(&db_path) {
            if !is_empty_guard_tripped(&pending, counts) {
                return LegacyMigrationStartupState::ImmediateReport(complete_pending_cleanup(
                    default_dir,
                    target_dir,
                    &pending,
                    counts,
                ));
            }
        }
        return LegacyMigrationStartupState::Pending(pending);
    }

    let target_db = target_dir.join(DB_FILE_NAME);
    let target_counts = inspect_db_file(&target_db).ok();
    let target_has_data = target_counts.map(|c| c.has_user_data()).unwrap_or(false);
    let had_empty_target_stub = target_db.is_file() && !target_has_data;
    let legacy_dir = legacy_dir.filter(|p| p.is_dir());

    // 2. Existing Tauri DB protection
    if target_has_data {
        if let Some(legacy_dir) = legacy_dir {
            let legacy_leveldb = find_legacy_leveldb_source(legacy_dir);
            let legacy_json = legacy_dir.join(DB_FILE_NAME);
            if legacy_leveldb.is_none() && !legacy_json.is_file() {
                let cleaned = remove_legacy_dir_best_effort(legacy_dir);
                return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                    status: "cleaned_cache".to_string(),
                    migrated: false,
                    cleaned_legacy_dir: cleaned,
                    target_dir: clean_display_path(target_dir),
                    projects_count: 0,
                    tasks_count: 0,
                    entries_count: 0,
                    sessions_count: 0,
                    events_count: 0,
                    backup_path: None,
                    message: None,
                });
            }
        }
        return LegacyMigrationStartupState::None;
    }

    // 3. Priority 1: Live legacy Electron directory (%APPDATA%\timerecoder)
    let mut cleaned_empty_legacy_cache = false;
    if let Some(legacy_dir) = legacy_dir {
        let legacy_json = legacy_dir.join(DB_FILE_NAME);
        let legacy_json_has_data = if legacy_json.is_file() {
            inspect_db_file(&legacy_json)
                .map(|c| c.has_user_data())
                .unwrap_or(false)
        } else {
            false
        };

        if legacy_json_has_data {
            let backup_dir = allocate_backup_dir(default_dir);
            let backup_result = (|| -> Result<(), String> {
                fs::create_dir_all(&backup_dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
                copy_file_verified(&legacy_json, &backup_dir.join(DB_FILE_NAME))?;
                let ws = legacy_dir.join("window-state.json");
                if ws.is_file() {
                    copy_file_verified(&ws, &backup_dir.join("window-state.json"))?;
                }
                if target_db.is_file() {
                    copy_file_verified(&target_db, &backup_dir.join("previous-target-db.json"))?;
                }
                Ok(())
            })();
            if let Err(err) = backup_result {
                let _ = fs::remove_dir_all(&backup_dir);
                return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                    status: "failed".to_string(),
                    migrated: false,
                    cleaned_legacy_dir: false,
                    target_dir: clean_display_path(target_dir),
                    projects_count: 0,
                    tasks_count: 0,
                    entries_count: 0,
                    sessions_count: 0,
                    events_count: 0,
                    backup_path: None,
                    message: Some(err),
                });
            }

            let copy_result = (|| -> Result<DbCounts, String> {
                let bytes = fs::read(backup_dir.join(DB_FILE_NAME))
                    .map_err(|e| format!("读取备份数据库失败：{e}"))?;
                atomic_write_bytes(&target_db, &bytes)?;
                let dst_len = fs::metadata(&target_db)
                    .map_err(|e| format!("校验目标数据库失败：{e}"))?
                    .len();
                if dst_len != bytes.len() as u64 {
                    return Err("目标数据库大小校验不一致".to_string());
                }
                copy_validated_window_state(&backup_dir.join("window-state.json"), target_dir);
                inspect_db_file(&target_db)
            })();
            return match copy_result {
                Ok(counts) => {
                    let _ = fs::remove_dir_all(&backup_dir);
                    cleanup_legacy_backups_in_dir(default_dir);
                    let cleaned = remove_legacy_dir_best_effort(legacy_dir);
                    LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                        status: "migrated".to_string(),
                        migrated: true,
                        cleaned_legacy_dir: cleaned,
                        target_dir: clean_display_path(target_dir),
                        projects_count: counts.projects,
                        tasks_count: counts.tasks,
                        entries_count: counts.entries,
                        sessions_count: counts.sessions,
                        events_count: counts.events,
                        backup_path: None,
                        message: None,
                    })
                }
                Err(err) => LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
                    status: "failed".to_string(),
                    migrated: false,
                    cleaned_legacy_dir: false,
                    target_dir: clean_display_path(target_dir),
                    projects_count: 0,
                    tasks_count: 0,
                    entries_count: 0,
                    sessions_count: 0,
                    events_count: 0,
                    backup_path: Some(clean_display_path(&backup_dir)),
                    message: Some(err),
                }),
            };
        }

        if let Some(src) = find_legacy_leveldb_source(legacy_dir) {
            let ws = legacy_dir.join("window-state.json");
            return stage_leveldb_migration(
                default_dir,
                target_dir,
                &src,
                Some(legacy_dir),
                Some(&ws),
                webview_default_dir,
                origin_prefix,
                had_empty_target_stub,
            );
        }

        cleaned_empty_legacy_cache = remove_legacy_dir_best_effort(legacy_dir);
    }

    // 4. Priority 2: Recover from a previously preserved .legacy-migration-backup-* snapshot
    if let Some((prev_backup_dir, src)) = find_backup_leveldb_source(default_dir) {
        let ws = prev_backup_dir.join("window-state.json");
        return stage_leveldb_migration(
            default_dir,
            target_dir,
            &src,
            None,
            Some(&ws),
            webview_default_dir,
            origin_prefix,
            had_empty_target_stub,
        );
    }

    // 5. Priority 3: Rescue orphaned file__0@1 DB left inside EBWebView after buggy v1.0.4
    if let Some(rescued) = rescue_orphan_webview_leveldb(
        default_dir,
        target_dir,
        webview_default_dir,
        origin_prefix,
        had_empty_target_stub,
    ) {
        return rescued;
    }

    if cleaned_empty_legacy_cache {
        return LegacyMigrationStartupState::ImmediateReport(LegacyMigrationReport {
            status: "cleaned_cache".to_string(),
            migrated: false,
            cleaned_legacy_dir: true,
            target_dir: clean_display_path(target_dir),
            projects_count: 0,
            tasks_count: 0,
            entries_count: 0,
            sessions_count: 0,
            events_count: 0,
            backup_path: None,
            message: None,
        });
    }

    LegacyMigrationStartupState::None
}

pub fn finalize_legacy_migration_in_dirs(
    default_dir: &Path,
    target_dir: &Path,
    state: LegacyMigrationStartupState,
) -> LegacyMigrationReport {
    let pending = match state {
        LegacyMigrationStartupState::ImmediateReport(r) => return r,
        LegacyMigrationStartupState::Pending(p) => p,
        LegacyMigrationStartupState::None => match load_pending_marker(default_dir) {
            Some(p) => p,
            None => return LegacyMigrationReport::none(target_dir),
        },
    };

    let db_path = target_dir.join(DB_FILE_NAME);
    let counts = match inspect_db_file(&db_path) {
        Ok(c) => c,
        Err(err) => {
            remove_pending_marker(default_dir);
            return LegacyMigrationReport {
                status: "kept_backup".to_string(),
                migrated: false,
                cleaned_legacy_dir: false,
                target_dir: clean_display_path(target_dir),
                projects_count: 0,
                tasks_count: 0,
                entries_count: 0,
                sessions_count: 0,
                events_count: 0,
                backup_path: Some(pending.backup_dir),
                message: Some(err),
            };
        }
    };

    if is_empty_guard_tripped(&pending, counts) {
        remove_pending_marker(default_dir);
        return LegacyMigrationReport {
            status: "kept_backup".to_string(),
            migrated: false,
            cleaned_legacy_dir: false,
            target_dir: clean_display_path(target_dir),
            projects_count: counts.projects,
            tasks_count: counts.tasks,
            entries_count: counts.entries,
            sessions_count: counts.sessions,
            events_count: counts.events,
            backup_path: Some(pending.backup_dir),
            message: Some("旧版 IndexedDB 检测到历史数据但导出结果为空，已保留备份以便恢复".to_string()),
        };
    }

    complete_pending_cleanup(default_dir, target_dir, &pending, counts)
}

pub fn prepare_legacy_electron_migration(app: &AppHandle) -> LegacyMigrationStartupState {
    let default_dir = default_data_dir(app);
    let target_dir = load_initial_data_dir(app);
    let legacy_dir = find_legacy_electron_dir(&default_dir, &target_dir);
    let local_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| default_dir.clone());
    let webview_default_dir = local_dir.join("EBWebView").join("Default");
    prepare_legacy_migration_in_dirs(
        &default_dir,
        &target_dir,
        legacy_dir.as_deref(),
        &webview_default_dir,
        webview_origin_prefix(),
    )
}

pub fn finalize_legacy_electron_migration(app: &AppHandle) -> LegacyMigrationReport {
    let default_dir = default_data_dir(app);
    let target_dir = current_data_dir(app);
    let startup_state = {
        let state = app.state::<AppState>();
        let taken = state.legacy_migration.lock().unwrap().take();
        match taken {
            Some(s) => s,
            None => return LegacyMigrationReport::none(&target_dir),
        }
    };
    finalize_legacy_migration_in_dirs(&default_dir, &target_dir, startup_state)
}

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

    fn seed_fake_legacy_leveldb(legacy_dir: &Path, log_bytes: &[u8]) {
        let ldb = legacy_dir.join("IndexedDB").join("file__0.indexeddb.leveldb");
        fs::create_dir_all(&ldb).unwrap();
        fs::write(ldb.join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        fs::write(ldb.join("MANIFEST-000001"), b"manifest-data").unwrap();
        fs::write(ldb.join("000003.ldb"), b"table-data-TimeRecoder").unwrap();
        fs::write(ldb.join("000004.log"), log_bytes).unwrap();
        fs::write(ldb.join("LOCK"), b"").unwrap();
        fs::write(ldb.join("LOG"), b"old-debug-log").unwrap();
        fs::write(ldb.join("LOG.old"), b"older-debug-log").unwrap();

        let blob = legacy_dir.join("IndexedDB").join("file__0.indexeddb.blob");
        fs::create_dir_all(blob.join("1")).unwrap();
        fs::write(blob.join("1").join("01"), b"blob-payload").unwrap();

        fs::create_dir_all(legacy_dir.join("Code Cache")).unwrap();
        fs::write(legacy_dir.join("Code Cache").join("x"), b"cache").unwrap();
        fs::create_dir_all(legacy_dir.join("GPUCache")).unwrap();
        fs::write(legacy_dir.join("GPUCache").join("g"), b"gpu").unwrap();
        fs::write(
            legacy_dir.join("window-state.json"),
            r#"{"width":1300,"height":850,"isMaximized":false}"#,
        )
        .unwrap();
    }

    #[test]
    fn legacy_leveldb_backup_copy_filter_and_finalize_cleanup() {
        let root = make_temp_dir("legacy-full");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        let web_storage = webview_default.join("WebStorage");
        fs::create_dir_all(&web_storage).unwrap();
        fs::write(web_storage.join("QuotaManager"), b"stale-quota").unwrap();
        fs::write(web_storage.join("QuotaManager-journal"), b"stale-journal").unwrap();
        seed_fake_legacy_leveldb(&legacy_dir, b"wal-user-data-000004");

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let pending = match &state {
            LegacyMigrationStartupState::Pending(p) => p.clone(),
            other => panic!("expected Pending state, got {:?}", other),
        };

        // Backup created and contains verified LevelDB data
        let backup_path = PathBuf::from(&pending.backup_dir);
        assert!(backup_path.join("IndexedDB").join("legacy.leveldb").join("000004.log").is_file());
        assert!(backup_path.join("IndexedDB").join("legacy.leveldb").join("000003.ldb").is_file());
        assert!(backup_path.join("IndexedDB").join("legacy.blob").join("1").join("01").is_file());
        assert!(backup_path.join("window-state.json").is_file());

        // LOCK / LOG / LOG.old filtered out; 000004.log preserved
        let target_ldb = webview_default
            .join("IndexedDB")
            .join("http_tauri.localhost_0.indexeddb.leveldb");
        assert!(target_ldb.join("CURRENT").is_file());
        assert!(target_ldb.join("000003.ldb").is_file());
        assert!(target_ldb.join("000004.log").is_file());
        assert!(!target_ldb.join("LOCK").exists());
        assert!(!target_ldb.join("LOG").exists());
        assert!(!target_ldb.join("LOG.old").exists());
        assert!(webview_default
            .join("IndexedDB")
            .join("http_tauri.localhost_0.indexeddb.blob")
            .join("1")
            .join("01")
            .is_file());
        assert!(!web_storage.join("QuotaManager").exists());
        assert!(!web_storage.join("QuotaManager-journal").exists());
        assert!(default_dir.join("window-state.json").is_file());
        assert!(default_dir.join(LEGACY_MIGRATION_PENDING_FILE).is_file());
        assert!(legacy_dir.exists());

        // Simulate frontend hydrating from WebView2 IndexedDB and flushing timerecoder-db.json
        let migrated_db = r#"{"version":2,"projects":[{"id":1}],"tasks":[{"id":1},{"id":2}],"timeEntries":[],"focusSessions":[],"events":[],"settings":[{"key":"theme","value":"dark"}]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), migrated_db).unwrap();

        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "migrated");
        assert!(report.migrated);
        assert!(report.cleaned_legacy_dir);
        assert_eq!(report.projects_count, 1);
        assert_eq!(report.tasks_count, 2);
        assert!(!backup_path.exists());
        assert!(!default_dir.join(LEGACY_MIGRATION_PENDING_FILE).exists());
        assert!(!legacy_dir.exists());
        assert!(default_dir.join(DB_FILE_NAME).is_file());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_finalize_keeps_backup_when_large_leveldb_exports_empty() {
        let root = make_temp_dir("legacy-empty-guard");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        let big_log = vec![b'x'; 32 * 1024];
        seed_fake_legacy_leveldb(&legacy_dir, &big_log);

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let backup_dir = match &state {
            LegacyMigrationStartupState::Pending(p) => PathBuf::from(&p.backup_dir),
            other => panic!("expected Pending state, got {:?}", other),
        };

        let empty_db = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), empty_db).unwrap();

        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "kept_backup");
        assert!(!report.migrated);
        assert!(!report.cleaned_legacy_dir);
        assert!(report.backup_path.is_some());
        assert!(backup_dir.exists());
        assert!(legacy_dir.exists());
        assert!(!default_dir.join(LEGACY_MIGRATION_PENDING_FILE).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn leftover_cache_only_is_cleaned_without_touching_existing_db() {
        let root = make_temp_dir("legacy-cache-only");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let existing_db = r#"{"version":2,"projects":[{"id":7,"name":"Keep"}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), existing_db).unwrap();

        fs::create_dir_all(legacy_dir.join("Code Cache")).unwrap();
        fs::write(legacy_dir.join("Code Cache").join("a"), b"1").unwrap();
        fs::create_dir_all(legacy_dir.join("GPUCache")).unwrap();
        fs::write(legacy_dir.join("GPUCache").join("b"), b"2").unwrap();

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "cleaned_cache");
        assert!(!report.migrated);
        assert!(report.cleaned_legacy_dir);
        assert!(!legacy_dir.exists());
        assert_eq!(fs::read_to_string(default_dir.join(DB_FILE_NAME)).unwrap(), existing_db);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn existing_tauri_db_is_protected_when_legacy_leveldb_also_exists() {
        let root = make_temp_dir("legacy-protect");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let existing_db = r#"{"version":2,"projects":[{"id":9,"name":"Newer"}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), existing_db).unwrap();
        seed_fake_legacy_leveldb(&legacy_dir, b"old-data");

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        assert!(matches!(state, LegacyMigrationStartupState::None));
        assert_eq!(fs::read_to_string(default_dir.join(DB_FILE_NAME)).unwrap(), existing_db);
        assert!(legacy_dir.exists());
        assert!(!webview_default.join("IndexedDB").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_target_stub_is_backed_up_and_replaced_by_legacy_migration() {
        let root = make_temp_dir("legacy-empty-stub");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let stub = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), stub).unwrap();
        seed_fake_legacy_leveldb(&legacy_dir, b"wal-data");

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let backup_dir = match &state {
            LegacyMigrationStartupState::Pending(p) => PathBuf::from(&p.backup_dir),
            other => panic!("expected Pending state, got {:?}", other),
        };
        assert!(backup_dir.join("previous-target-db.json").is_file());
        assert!(!default_dir.join(DB_FILE_NAME).exists());

        let hydrated = r#"{"version":2,"projects":[{"id":1}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), hydrated).unwrap();
        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "migrated");
        assert!(report.migrated);
        assert!(!backup_dir.exists());
        assert!(!legacy_dir.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn crash_recovery_cleans_up_pending_marker_when_db_already_valid() {
        let root = make_temp_dir("legacy-recovery");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        let backup_dir = default_dir.join(format!("{LEGACY_BACKUP_PREFIX}12345"));
        fs::create_dir_all(&backup_dir).unwrap();
        fs::create_dir_all(&legacy_dir).unwrap();
        let valid_db = r#"{"version":2,"projects":[{"id":1}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), valid_db).unwrap();
        let pending = LegacyMigrationPending {
            backup_dir: clean_display_path(&backup_dir),
            legacy_dir: clean_display_path(&legacy_dir),
            target_dir: clean_display_path(&default_dir),
            legacy_leveldb_bytes: 50_000,
            expected_non_empty: true,
            started_at: 12345,
        };
        save_pending_marker(&default_dir, &pending).unwrap();

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "migrated");
        assert!(report.migrated);
        assert!(report.cleaned_legacy_dir);
        assert!(!backup_dir.exists());
        assert!(!legacy_dir.exists());
        assert!(!default_dir.join(LEGACY_MIGRATION_PENDING_FILE).exists());

        let _ = fs::remove_dir_all(&root);
    }

    fn test_push_varint(out: &mut Vec<u8>, mut v: u64) {
        while v >= 0x80 {
            out.push(((v as u8) & 0x7f) | 0x80);
            v >>= 7;
        }
        out.push(v as u8);
    }

    fn test_wal_record(payload: &[u8]) -> Vec<u8> {
        let mut crc_in = Vec::with_capacity(1 + payload.len());
        crc_in.push(1u8);
        crc_in.extend_from_slice(payload);
        let mut crc: u32 = 0xffff_ffff;
        for &b in &crc_in {
            crc ^= b as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0x82f6_3b78
                } else {
                    crc >> 1
                };
            }
        }
        let masked = (!crc).rotate_right(15).wrapping_add(0xa282_ead8);
        let mut out = Vec::with_capacity(7 + payload.len());
        out.extend_from_slice(&masked.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        out.push(1u8);
        out.extend_from_slice(payload);
        out
    }

    fn test_write_batch(seq: u64, puts: &[(&[u8], &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(&(puts.len() as u32).to_le_bytes());
        for &(k, v) in puts {
            out.push(1u8);
            test_push_varint(&mut out, k.len() as u64);
            out.extend_from_slice(k);
            test_push_varint(&mut out, v.len() as u64);
            out.extend_from_slice(v);
        }
        out
    }

    fn seed_chromium_leveldb_at(ldb_dir: &Path, origin_db_pairs: &[(&str, &str, u8)]) {
        fs::create_dir_all(ldb_dir).unwrap();
        fs::write(ldb_dir.join("CURRENT"), b"MANIFEST-000001\n").unwrap();
        let mut edit = Vec::new();
        edit.push(1);
        test_push_varint(&mut edit, 8);
        edit.extend_from_slice(b"idb_cmp1");
        edit.push(2);
        test_push_varint(&mut edit, 0);
        edit.push(3);
        test_push_varint(&mut edit, 2);
        edit.push(4);
        test_push_varint(&mut edit, 0);
        fs::write(ldb_dir.join("MANIFEST-000001"), test_wal_record(&edit)).unwrap();

        let mut wal = Vec::new();
        let mut seq = 4u64;
        for &(origin, db_name, db_id) in origin_db_pairs {
            let key = crate::leveldb_rekey::encode_database_name_key(origin, db_name);
            let id_buf = [db_id];
            wal.extend_from_slice(&test_wal_record(&test_write_batch(seq, &[(&key, &id_buf)])));
            seq += 5;
        }
        fs::write(ldb_dir.join("000003.log"), &wal).unwrap();
    }

    #[test]
    fn legacy_leveldb_staging_rekeys_origin_inside_copied_leveldb() {
        let root = make_temp_dir("legacy-rekey-stage");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        let src_ldb = legacy_dir.join("IndexedDB").join("file__0.indexeddb.leveldb");
        seed_chromium_leveldb_at(&src_ldb, &[("file__0@1", "TimeRecoder", 1)]);

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let backup_dir = match &state {
            LegacyMigrationStartupState::Pending(p) => PathBuf::from(&p.backup_dir),
            other => panic!("expected Pending state, got {:?}", other),
        };

        // Target LevelDB in EBWebView must now map http_tauri.localhost_0@1 -> db_id 1
        let target_ldb = webview_default
            .join("IndexedDB")
            .join("http_tauri.localhost_0.indexeddb.leveldb");
        let target_info = crate::leveldb_rekey::inspect_leveldb_dir(&target_ldb).unwrap();
        assert_eq!(target_info.databases.len(), 1);
        assert_eq!(target_info.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(target_info.databases[0].db_name, "TimeRecoder");
        assert_eq!(target_info.databases[0].db_id_bytes, vec![1]);

        // Backup must remain untouched original file__0@1
        let backup_info =
            crate::leveldb_rekey::inspect_leveldb_dir(&backup_dir.join("IndexedDB").join("legacy.leveldb"))
                .unwrap();
        assert_eq!(backup_info.databases.len(), 1);
        assert_eq!(backup_info.databases[0].origin, "file__0@1");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn small_legacy_db_under_24kb_still_trips_empty_guard_when_export_is_empty() {
        let root = make_temp_dir("legacy-small-guard");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        let src_ldb = legacy_dir.join("IndexedDB").join("file__0.indexeddb.leveldb");
        seed_chromium_leveldb_at(&src_ldb, &[("file__0@1", "TimeRecoder", 1)]);

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        let backup_dir = match &state {
            LegacyMigrationStartupState::Pending(p) => PathBuf::from(&p.backup_dir),
            other => panic!("expected Pending state, got {:?}", other),
        };

        // Simulate empty export from a tiny (< 1 KB) real TimeRecoder LevelDB
        let empty_db = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), empty_db).unwrap();

        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "kept_backup");
        assert!(!report.migrated);
        assert!(!report.cleaned_legacy_dir);
        assert!(backup_dir.exists());
        assert!(legacy_dir.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn last_seen_version_only_stub_does_not_block_legacy_migration() {
        let root = make_temp_dir("legacy-last-seen-stub");
        let default_dir = root.join("default");
        let legacy_dir = root.join("timerecoder");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let metadata_only = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[{"key":"lastSeenVersion","value":"1.0.4"}]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), metadata_only).unwrap();
        seed_chromium_leveldb_at(
            &legacy_dir.join("IndexedDB").join("file__0.indexeddb.leveldb"),
            &[("file__0@1", "TimeRecoder", 1)],
        );

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            Some(&legacy_dir),
            &webview_default,
            "http_tauri.localhost_0",
        );
        assert!(matches!(state, LegacyMigrationStartupState::Pending(_)));
        assert!(!default_dir.join(DB_FILE_NAME).exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rescues_legacy_data_from_previous_backup_when_legacy_dir_missing() {
        let root = make_temp_dir("legacy-rescue-backup");
        let default_dir = root.join("default");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let metadata_only = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[{"key":"lastSeenVersion","value":"1.0.4"}]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), metadata_only).unwrap();

        let prev_backup = default_dir.join(format!("{LEGACY_BACKUP_PREFIX}99999"));
        seed_chromium_leveldb_at(
            &prev_backup.join("IndexedDB").join("legacy.leveldb"),
            &[("file__0@1", "TimeRecoder", 1)],
        );

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            None,
            &webview_default,
            "http_tauri.localhost_0",
        );
        assert!(matches!(state, LegacyMigrationStartupState::Pending(_)));
        let target_ldb = webview_default
            .join("IndexedDB")
            .join("http_tauri.localhost_0.indexeddb.leveldb");
        let info = crate::leveldb_rekey::inspect_leveldb_dir(&target_ldb).unwrap();
        assert_eq!(info.databases.len(), 1);
        assert_eq!(info.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(info.databases[0].db_id_bytes, vec![1]);

        let hydrated = r#"{"version":2,"projects":[{"id":1}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), hydrated).unwrap();
        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "migrated");
        assert!(report.migrated);
        assert!(!prev_backup.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rescues_orphaned_file_origin_db_from_webview_leveldb_after_buggy_104() {
        let root = make_temp_dir("legacy-rescue-orphan");
        let default_dir = root.join("default");
        let webview_default = root.join("webview");
        fs::create_dir_all(&default_dir).unwrap();
        let metadata_only = r#"{"version":2,"projects":[],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[{"key":"lastSeenVersion","value":"1.0.4"}]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), metadata_only).unwrap();

        let target_ldb = webview_default
            .join("IndexedDB")
            .join("http_tauri.localhost_0.indexeddb.leveldb");
        seed_chromium_leveldb_at(
            &target_ldb,
            &[
                ("file__0@1", "TimeRecoder", 1),
                ("http_tauri.localhost_0@1", "TimeRecoder", 2),
            ],
        );

        let state = prepare_legacy_migration_in_dirs(
            &default_dir,
            &default_dir,
            None,
            &webview_default,
            "http_tauri.localhost_0",
        );
        let backup_dir = match &state {
            LegacyMigrationStartupState::Pending(p) => {
                assert!(p.legacy_dir.is_empty());
                PathBuf::from(&p.backup_dir)
            }
            other => panic!("expected Pending state, got {:?}", other),
        };
        assert!(backup_dir.exists());
        assert!(!default_dir.join(DB_FILE_NAME).exists());

        let info = crate::leveldb_rekey::inspect_leveldb_dir(&target_ldb).unwrap();
        assert_eq!(info.databases.len(), 1);
        assert_eq!(info.databases[0].origin, "http_tauri.localhost_0@1");
        assert_eq!(info.databases[0].db_id_bytes, vec![1]);

        let hydrated = r#"{"version":2,"projects":[{"id":1,"name":"Rescued"}],"tasks":[],"timeEntries":[],"focusSessions":[],"events":[],"settings":[]}"#;
        fs::write(default_dir.join(DB_FILE_NAME), hydrated).unwrap();
        let report = finalize_legacy_migration_in_dirs(&default_dir, &default_dir, state);
        assert_eq!(report.status, "migrated");
        assert!(report.migrated);
        assert!(!backup_dir.exists());
        assert!(default_dir.join(DB_FILE_NAME).is_file());

        let _ = fs::remove_dir_all(&root);
    }
}
