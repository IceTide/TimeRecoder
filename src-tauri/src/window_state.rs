use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Monitor};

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
    let dir = app.path().app_data_dir().ok()?;
    let _ = fs::create_dir_all(&dir);
    Some(dir.join("window-state.json"))
}

pub fn load_window_state(app: &AppHandle) -> PersistedWindowState {
    let Some(path) = state_path(app) else {
        return PersistedWindowState::default();
    };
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
    state
}

pub fn save_window_state(app: &AppHandle, state: &PersistedWindowState) {
    let Some(path) = state_path(app) else {
        return;
    };
    if let Ok(json) = serde_json::to_string(state) {
        let _ = fs::write(path, json);
    }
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
