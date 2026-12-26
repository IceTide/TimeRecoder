use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Monitor};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindowState {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
    pub is_maximized: Option<bool>,
    pub floating_x: Option<i32>,
    pub floating_y: Option<i32>,
    pub floating_right: Option<i32>,
    pub floating_align: Option<String>,
}

impl Default for PersistedWindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: 1280,
            height: 820,
            is_maximized: Some(false),
            floating_x: None,
            floating_y: None,
            floating_right: None,
            floating_align: Some("right".to_string()),
        }
    }
}

pub fn state_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::storage::current_data_dir(app);
    let _ = fs::create_dir_all(&dir);
    Some(dir.join("window-state.json"))
}

pub fn load_window_state_from_dir(dir: &Path) -> PersistedWindowState {
    let path = dir.join("window-state.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return PersistedWindowState::default();
    };
    let Ok(mut state) = serde_json::from_str::<PersistedWindowState>(&raw) else {
        return PersistedWindowState::default();
    };
    state.width = state.width.max(920);
    state.height = state.height.max(620);
    if !matches!(state.floating_align.as_deref(), Some("left") | Some("right")) {
        state.floating_align = Some("right".to_string());
    }
    match (state.x, state.y) {
        (Some(x), Some(y)) if !is_valid_normal_window_pos(x, y) => {
            state.x = None;
            state.y = None;
        }
        (Some(x), None) if x <= MIN_VALID_WINDOW_COORD => {
            state.x = None;
        }
        (None, Some(y)) if y <= MIN_VALID_WINDOW_COORD => {
            state.y = None;
        }
        _ => {}
    }
    state
}

pub fn save_window_state(app: &AppHandle, state: &PersistedWindowState) {
    let Some(path) = state_path(app) else {
        return;
    };
    if let Ok(bytes) = serde_json::to_vec(state) {
        let _ = crate::storage::atomic_write_bytes(&path, &bytes);
    }
}

const MIN_VALID_WINDOW_COORD: i32 = -20_000;

pub fn is_valid_normal_window_pos(x: i32, y: i32) -> bool {
    x > MIN_VALID_WINDOW_COORD && y > MIN_VALID_WINDOW_COORD
}

pub fn update_main_bounds(
    state: &mut PersistedWindowState,
    is_minimized: bool,
    is_maximized: bool,
    normal_bounds: Option<(i32, i32, u32, u32, f64)>,
) -> bool {
    if is_minimized {
        return false;
    }
    if is_maximized {
        state.is_maximized = Some(true);
        return true;
    }
    let Some((x, y, width, height, scale)) = normal_bounds else {
        return false;
    };
    if !is_valid_normal_window_pos(x, y)
        || width == 0
        || height == 0
        || !scale.is_finite()
        || scale <= 0.0
    {
        return false;
    }
    state.is_maximized = Some(false);
    state.x = Some(x);
    state.y = Some(y);
    state.width = ((width as f64) / scale).round().max(920.0) as u32;
    state.height = ((height as f64) / scale).round().max(620.0) as u32;
    true
}

pub fn is_rect_visible_on_monitors(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    monitors: &[Monitor],
    margin: i32,
) -> bool {
    monitors.iter().any(|m| {
        let pos = m.position();
        let sz = m.size();
        let left = pos.x;
        let top = pos.y;
        let right = left + sz.width as i32;
        let bottom = top + sz.height as i32;
        x + w > left + margin
            && x < right - margin
            && y + h > top + margin
            && y < bottom - margin
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_normal_window_pos_rejects_windows_minimized_sentinels_but_allows_left_monitors() {
        assert!(!is_valid_normal_window_pos(-32000, -32000));
        assert!(!is_valid_normal_window_pos(-25600, -25600));
        assert!(!is_valid_normal_window_pos(-32000, 100));
        assert!(is_valid_normal_window_pos(-2880, 0));
        assert!(is_valid_normal_window_pos(-1920, 40));
        assert!(is_valid_normal_window_pos(431, 271));
    }

    #[test]
    fn update_main_bounds_ignores_minimized_and_sentinel_coords() {
        let mut st = PersistedWindowState {
            x: Some(431),
            y: Some(271),
            width: 1280,
            height: 820,
            is_maximized: Some(false),
            ..PersistedWindowState::default()
        };

        // Minimized window must never overwrite saved bounds
        assert!(!update_main_bounds(&mut st, true, false, Some((-32000, -32000, 199, 34, 1.25))));
        assert_eq!(st.x, Some(431));
        assert_eq!(st.y, Some(271));
        assert_eq!(st.width, 1280);
        assert_eq!(st.height, 820);

        // Even if is_minimized races false, Windows iconic sentinel (-32000) is rejected
        assert!(!update_main_bounds(&mut st, false, false, Some((-32000, -32000, 199, 34, 1.25))));
        assert_eq!(st.x, Some(431));
        assert_eq!(st.y, Some(271));

        // Maximized updates only is_maximized while preserving normal bounds
        assert!(update_main_bounds(&mut st, false, true, None));
        assert_eq!(st.is_maximized, Some(true));
        assert_eq!(st.x, Some(431));
        assert_eq!(st.width, 1280);

        // Normal resize/move on left negative-coordinate monitor succeeds
        assert!(update_main_bounds(&mut st, false, false, Some((-2400, 120, 2000, 1200, 2.0))));
        assert_eq!(st.is_maximized, Some(false));
        assert_eq!(st.x, Some(-2400));
        assert_eq!(st.y, Some(120));
        assert_eq!(st.width, 1000);
        assert_eq!(st.height, 620); // clamped to min 620
    }

    #[test]
    fn load_window_state_sanitizes_corrupted_minimized_coordinates() {
        let dir = std::env::temp_dir().join(format!(
            "tr-winstate-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("window-state.json"),
            r#"{"x":-32000,"y":-32000,"width":920,"height":620,"isMaximized":false,"floatingX":2215,"floatingY":41,"floatingRight":2560,"floatingAlign":"right"}"#,
        )
        .unwrap();

        let loaded = load_window_state_from_dir(&dir);
        let _ = fs::remove_dir_all(&dir);

        assert_eq!(loaded.x, None);
        assert_eq!(loaded.y, None);
        assert_eq!(loaded.floating_x, Some(2215));
    }
}
