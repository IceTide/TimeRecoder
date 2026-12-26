use crate::engine::{self, EngineCommit, EngineContext, EngineSnapshot, FinishFocusResult, StartFocusOptions};
use crate::floating::{self, FloatingRuntime, FLOATING_LABEL};
use crate::media_control::{self, MediaStatePayload};
use crate::storage::{self, LegacyMigrationReport, LegacyMigrationStartupState, StorageInfo, StorageMigrateResult};
use crate::tray::{self, TrayStatePayload};
use crate::win_monitor;
use crate::window_state::{save_window_state, PersistedWindowState};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, State, Theme,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

pub struct ResetBool(pub Arc<AtomicBool>);

impl Drop for ResetBool {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub struct AppState {
    pub data_dir: Mutex<PathBuf>,
    pub window_state: Mutex<PersistedWindowState>,
    pub last_floating_state: Mutex<Value>,
    pub last_tray_state: Mutex<TrayStatePayload>,
    pub last_tray_tooltip: Mutex<String>,
    pub floating: Mutex<FloatingRuntime>,
    pub mini_mode: Mutex<bool>,
    pub saved_normal_bounds: Mutex<Option<(PhysicalPosition<i32>, PhysicalSize<u32>, bool)>>,
    pub is_quitting: Arc<AtomicBool>,
    pub quit_confirmed: Arc<AtomicBool>,
    pub main_hide_gen: Arc<AtomicU64>,
    pub creating_main: Arc<AtomicBool>,
    pub creating_floating: Arc<AtomicBool>,
    pub bounds_save_due: Arc<Mutex<Option<Instant>>>,
    pub bounds_saver_active: Arc<AtomicBool>,
    pub pending_app_action: Mutex<Option<String>>,
    pub legacy_migration: Mutex<Option<LegacyMigrationStartupState>>,
}

impl AppState {
    pub fn new(
        initial: PersistedWindowState,
        initial_data_dir: PathBuf,
        initial_migration: LegacyMigrationStartupState,
    ) -> Self {
        let default_floating = json!({
            "active": false,
            "paused": false,
            "mode": "idle",
            "label": "准备专注",
            "timeText": "25:00",
            "progress": 0,
            "theme": "dark",
            "accent": "indigo",
            "glassOpacity": 60,
            "floatingOpacity": 76,
            "floatingScale": 100,
            "defaultMin": 25,
            "todayFocusSec": 0,
            "dailyFocusGoalMin": 120,
            "todayGoalPct": 0,
            "todaySessions": 0,
            "overdueBreak": false,
            "upcomingEvent": null,
            "completedPrompt": null,
            "endingSoonPrompt": null,
            "breakCompletedPrompt": null,
            "continuousMode": false,
            "presets": [25, 50, 90],
            "widgetStyle": "timer",
            "autoHideOnHover": false,
            "locked": false,
            "showTodos": false,
            "todos": [],
            "totalTodoCount": 0,
            "focusTaskId": null,
            "focusTaskIds": [],
            "showSchedule": false,
            "scheduleEvents": [],
            "totalScheduleCount": 0
        });
        Self {
            data_dir: Mutex::new(initial_data_dir),
            window_state: Mutex::new(initial),
            last_floating_state: Mutex::new(default_floating),
            last_tray_state: Mutex::new(TrayStatePayload::default()),
            last_tray_tooltip: Mutex::new(String::new()),
            floating: Mutex::new(FloatingRuntime::default()),
            mini_mode: Mutex::new(false),
            saved_normal_bounds: Mutex::new(None),
            is_quitting: Arc::new(AtomicBool::new(false)),
            quit_confirmed: Arc::new(AtomicBool::new(false)),
            main_hide_gen: Arc::new(AtomicU64::new(0)),
            creating_main: Arc::new(AtomicBool::new(false)),
            creating_floating: Arc::new(AtomicBool::new(false)),
            bounds_save_due: Arc::new(Mutex::new(None)),
            bounds_saver_active: Arc::new(AtomicBool::new(false)),
            pending_app_action: Mutex::new(None),
            legacy_migration: Mutex::new(Some(initial_migration)),
        }
    }
}

pub fn hide_or_destroy_main(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    persist_main_bounds(app);
    let state = app.state::<AppState>();
    {
        let mut mini = state.mini_mode.lock().unwrap();
        if *mini {
            *mini = false;
            state.saved_normal_bounds.lock().unwrap().take();
        }
    }
    let _ = win.hide();
    let _ = app.emit_to("main", "window-visibility", false);

    let gen = state.main_hide_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app_bg = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        let app_mt = app_bg.clone();
        let _ = app_bg.run_on_main_thread(move || {
            let st = app_mt.state::<AppState>();
            if st.main_hide_gen.load(Ordering::SeqCst) != gen {
                return;
            }
            if st.is_quitting.load(Ordering::Relaxed) {
                return;
            }
            if let Some(w) = app_mt.get_webview_window("main") {
                if !w.is_visible().unwrap_or(true) {
                    let _ = w.destroy();
                }
            }
        });
    });
}

pub fn show_main_window_with_action(app: &AppHandle, action: Option<&str>) {
    let state = app.state::<AppState>();
    state.main_hide_gen.fetch_add(1, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        win_monitor::sync_webview_visibility(&win, true);
        let _ = win.set_focus();
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
        }
        let _ = app.emit_to("main", "window-visibility", true);
        media_control::wake(app);
        if let Some(act) = action {
            let _ = app.emit_to("main", "app-action", act);
        }
    } else {
        if let Some(act) = action {
            *state.pending_app_action.lock().unwrap() = Some(act.to_string());
        }
        let app_bg = app.clone();
        std::thread::spawn(move || {
            let _ = crate::create_main_window(&app_bg, true);
            media_control::wake(&app_bg);
        });
    }
}

pub fn show_main_window(app: &AppHandle) {
    show_main_window_with_action(app, None);
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            hide_or_destroy_main(app);
            return;
        }
    }
    show_main_window(app);
}

pub fn schedule_persist_main_bounds(app: &AppHandle) {
    let state = app.state::<AppState>();
    if *state.mini_mode.lock().unwrap() {
        return;
    }
    {
        let mut due = state.bounds_save_due.lock().unwrap();
        *due = Some(Instant::now() + Duration::from_millis(350));
    }
    if state
        .bounds_saver_active
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let due_lock = state.bounds_save_due.clone();
    let active_flag = state.bounds_saver_active.clone();
    let app_bg = app.clone();
    std::thread::spawn(move || loop {
        let next_due = *due_lock.lock().unwrap();
        let Some(target) = next_due else {
            active_flag.store(false, Ordering::SeqCst);
            if due_lock.lock().unwrap().is_some()
                && active_flag
                    .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                    .is_ok()
            {
                continue;
            }
            break;
        };
        let now = Instant::now();
        if now < target {
            std::thread::sleep(target - now);
            continue;
        }
        *due_lock.lock().unwrap() = None;
        persist_main_bounds(&app_bg);
        #[cfg(windows)]
        {
            let app_mt = app_bg.clone();
            let _ = app_bg.run_on_main_thread(move || {
                if let Some(w) = app_mt.get_webview_window("main") {
                    if let Ok(hwnd) = w.hwnd() {
                        win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
                    }
                }
            });
        }
    });
}

pub fn persist_main_bounds(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let state = app.state::<AppState>();
    if *state.mini_mode.lock().unwrap() {
        return;
    }
    let is_min = win.is_minimized().unwrap_or(false);
    if is_min {
        return;
    }
    let is_max = win.is_maximized().unwrap_or(false);
    let bounds = if !is_max {
        match (win.outer_position(), win.outer_size(), win.scale_factor()) {
            (Ok(pos), Ok(sz), Ok(scale)) => Some((pos.x, pos.y, sz.width, sz.height, scale)),
            _ => None,
        }
    } else {
        None
    };
    let snapshot = {
        let mut ws = state.window_state.lock().unwrap();
        if !crate::window_state::update_main_bounds(&mut ws, is_min, is_max, bounds) {
            return;
        }
        ws.clone()
    };
    save_window_state(app, &snapshot);
}

pub fn begin_graceful_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.is_quitting.store(true, Ordering::SeqCst);
    floating::stop_drag_timer(app);
    floating::stop_hover_watcher(app, false);
    persist_main_bounds(app);
    if let Some(fw) = app.get_webview_window(FLOATING_LABEL) {
        floating::persist_floating_bounds(app, &fw);
        let _ = fw.destroy();
    }
    engine::prepare_shutdown(app);
    if state.quit_confirmed.load(Ordering::SeqCst) || app.get_webview_window("main").is_none() {
        app.exit(0);
        let _ = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(1500));
            std::process::exit(0);
        });
        return;
    }
    let _ = app.emit_to("main", "app-action", "prepare-quit");
    let app_fb = app.clone();
    let confirmed = state.quit_confirmed.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        if !confirmed.swap(true, Ordering::SeqCst) {
            app_fb.exit(0);
        }
        std::thread::sleep(Duration::from_millis(1400));
        std::process::exit(0);
    });
}

pub fn handle_tray_menu_event(app: &AppHandle, id: &str) {
    match id {
        "toggle-win" => toggle_main_window(app),
        "toggle-float" => {
            floating::toggle_floating_blocking(app, None, false);
        }
        "toggle-float-lock" => {
            engine::toggle_floating_locked(app, false);
        }
        "start-focus" => {
            engine::start_focus_default(app);
        }
        "pause-resume" => {
            engine::toggle_pause_resume(app);
        }
        "finish-focus" => {
            let _ = engine::finish_focus(app, "aborted");
        }
        "settings" => {
            show_main_window_with_action(app, Some("goto-settings"));
        }
        "quit" => begin_graceful_quit(app),
        _ => {}
    }
}

#[derive(Serialize)]
pub struct CheckFolderResult {
    ok: bool,
    reason: String,
}

#[tauri::command]
pub fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn notify(app: AppHandle, title: String, body: String) {
    let _ = app.notification().builder().title(title).body(body).show();
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub fn is_dev() -> bool {
    cfg!(debug_assertions)
}

#[tauri::command]
pub fn active_window_info() -> String {
    let info = win_monitor::get_active_window_info();
    serde_json::to_string(&info).unwrap_or_else(|_| r#"{"app":"","title":"","idleSec":0}"#.into())
}

#[tauri::command]
pub fn active_window_title() -> String {
    win_monitor::get_active_window_info().title
}

#[tauri::command]
pub fn set_mini_mode(app: AppHandle, state: State<AppState>, enabled: bool) -> bool {
    let Some(win) = app.get_webview_window("main") else {
        return false;
    };
    let current = *state.mini_mode.lock().unwrap();
    if enabled == current {
        return current;
    }

    if enabled {
        let is_max = win.is_maximized().unwrap_or(false);
        let pos = win.outer_position().ok().unwrap_or(PhysicalPosition::new(100, 100));
        let sz = win.outer_size().ok().unwrap_or(PhysicalSize::new(1280, 820));
        *state.saved_normal_bounds.lock().unwrap() = Some((pos, sz, is_max));
        if is_max {
            let _ = win.unmaximize();
        }
        let scale = win.scale_factor().unwrap_or(1.0);
        let mini_w = (368.0 * scale).round() as i32;
        let mini_h = (152.0 * scale).round() as i32;
        let _ = win.set_min_size(Some(LogicalSize::new(320.0, 140.0)));
        let _ = win.set_resizable(false);
        let _ = win.set_always_on_top(true);
        if let Ok(Some(mon)) = win.current_monitor() {
            let area = mon.work_area();
            let margin = (24.0 * scale).round() as i32;
            let x = area.position.x + area.size.width as i32 - mini_w - margin;
            let y = area.position.y + area.size.height as i32 - mini_h - margin;
            let _ = win.set_position(PhysicalPosition::new(x, y));
        }
        let _ = win.set_size(PhysicalSize::new(mini_w as u32, mini_h as u32));
        let _ = win.show();
        *state.mini_mode.lock().unwrap() = true;
    } else {
        let _ = win.set_always_on_top(false);
        let _ = win.set_resizable(true);
        let _ = win.set_min_size(Some(LogicalSize::new(920.0, 620.0)));
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
        }
        let saved = state.saved_normal_bounds.lock().unwrap().take();
        if let Some((pos, sz, is_max)) = saved {
            let _ = win.set_position(pos);
            let _ = win.set_size(sz);
            if is_max {
                let _ = win.maximize();
            }
        } else {
            let _ = win.set_size(LogicalSize::new(1280.0, 820.0));
            let _ = win.center();
        }
        *state.mini_mode.lock().unwrap() = false;
    }
    *state.mini_mode.lock().unwrap()
}

#[tauri::command]
pub async fn toggle_floating_window(
    app: AppHandle,
    show: Option<bool>,
    inactive: Option<bool>,
) -> bool {
    let inact = inactive.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        floating::toggle_floating_blocking(&app, show, inact)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub fn is_floating_open(app: AppHandle) -> bool {
    app.get_webview_window(FLOATING_LABEL).is_some()
}

#[tauri::command]
pub fn sync_floating_state(app: AppHandle, state: State<AppState>, payload: Value) {
    let (prev_auto_hide, prev_locked) = {
        let last = state.last_floating_state.lock().unwrap();
        (
            last.get("autoHideOnHover")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
            last.get("locked")
                .and_then(|v| v.as_bool())
                .unwrap_or(false),
        )
    };
    let next_auto_hide = payload
        .get("autoHideOnHover")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let next_locked = payload
        .get("locked")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    *state.last_floating_state.lock().unwrap() = payload.clone();
    let _ = app.emit_to(FLOATING_LABEL, "floating-state", payload);
    floating::sync_hover_watcher(&app, !prev_auto_hide && next_auto_hide);
    if prev_locked != next_locked {
        floating::sync_lock_state(&app);
    }
}

#[tauri::command]
pub fn get_floating_state(app: AppHandle) -> Value {
    engine::build_live_floating_state(&app)
}

#[tauri::command]
pub async fn send_floating_command(app: AppHandle, cmd: Value) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let cmd_type = cmd.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match cmd_type {
            "show-main" => show_main_window(&app),
            "close-floating" => {
                floating::toggle_floating_blocking(&app, Some(false), false);
            }
            "start" => {
                let planned_min = cmd.get("plannedMin").and_then(|v| v.as_i64());
                let task_id = cmd.get("taskId").and_then(|v| v.as_i64());
                let task_ids = cmd.get("taskIds").and_then(|v| v.as_array()).map(|arr| {
                    arr.iter().filter_map(|x| x.as_i64()).collect::<Vec<i64>>()
                });
                let project_id = cmd.get("projectId").and_then(|v| v.as_i64());
                let custom_label = cmd
                    .get("label")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let replace_active = cmd
                    .get("replaceActive")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let _ = engine::start_focus(
                    &app,
                    StartFocusOptions {
                        mode: Some("countdown".to_string()),
                        planned_min,
                        task_id,
                        task_ids,
                        project_id,
                        custom_label,
                        replace_active,
                    },
                );
            }
            "toggle-focus-task" => {
                if let Some(task_id) = cmd.get("taskId").and_then(|v| v.as_i64()) {
                    let _ = engine::toggle_focus_task(&app, task_id);
                }
            }
            "start-break" => {
                let kind = cmd.get("kind").and_then(|v| v.as_str()).unwrap_or("short");
                let planned_min = cmd.get("plannedMin").and_then(|v| v.as_i64());
                let replace_active = cmd
                    .get("replaceActive")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let _ = engine::start_break(&app, kind, planned_min, replace_active);
            }
            "pause" => {
                let _ = engine::pause_focus(&app);
            }
            "resume" => {
                let _ = engine::resume_focus(&app);
            }
            "extend" => {
                let minutes = cmd.get("minutes").and_then(|v| v.as_i64()).unwrap_or(5);
                let _ = engine::extend_focus(&app, minutes);
            }
            "extend-break" => {
                let minutes = cmd.get("minutes").and_then(|v| v.as_i64()).unwrap_or(5);
                let _ = engine::extend_break(&app, minutes);
            }
            "finish" => {
                let _ = engine::finish_focus(&app, "aborted");
            }
            "skip-break" => {
                let _ = engine::skip_break(&app);
            }
            "dismiss-completed" => {
                let _ = engine::dismiss_banner(&app);
            }
            "dismiss-ending-soon" => {
                let prompt_key = cmd
                    .get("promptKey")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let _ = engine::dismiss_ending_soon(&app, prompt_key);
            }
            "dismiss-break-completed" => {
                let _ = engine::dismiss_break_completed(&app);
            }
            "confirm-next-focus" => {
                let _ = engine::confirm_next_focus(&app);
            }
            "set-continuous-mode" => {
                let enabled = cmd
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                engine::set_continuous_mode(&app, enabled);
            }
            "set-style" => {
                let style = cmd.get("style").and_then(|v| v.as_str()).unwrap_or("timer");
                engine::set_floating_style(&app, style.to_string());
            }
            "set-auto-hide" => {
                let enabled = cmd
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                engine::set_floating_auto_hide(&app, enabled);
            }
            "set-locked" => {
                let enabled = cmd
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                engine::set_floating_locked(&app, enabled, true);
            }
            "set-show-todos" => {
                let enabled = cmd
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                engine::set_floating_show_todos(&app, enabled);
            }
            "set-show-schedule" => {
                let enabled = cmd
                    .get("enabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                engine::set_floating_show_schedule(&app, enabled);
            }
            "set-floating-opacity" => {
                if let Some(opacity) = cmd.get("opacity").and_then(|v| v.as_i64()) {
                    engine::set_floating_opacity(&app, opacity);
                }
            }
            "set-floating-scale" => {
                if let Some(scale) = cmd.get("scale").and_then(|v| v.as_i64()) {
                    engine::set_floating_scale(&app, scale);
                }
            }
            "complete-task" => {
                if let Some(task_id) = cmd.get("taskId").and_then(|v| v.as_i64()) {
                    engine::complete_task(&app, task_id);
                }
            }
            "open-todos" => {
                show_main_window_with_action(&app, Some("goto-todo"));
            }
            "open-schedule" => {
                show_main_window_with_action(&app, Some("goto-schedule"));
            }
            "media-toggle" => {
                media_control::dispatch_action(&app, "toggle", None);
            }
            "media-prev" => {
                media_control::dispatch_action(&app, "previous", None);
            }
            "media-next" => {
                media_control::dispatch_action(&app, "next", None);
            }
            _ => {
                let _ = app.emit_to("main", "floating-action", cmd);
            }
        }
    })
    .await;
}

#[tauri::command]
pub fn resize_floating_window(app: AppHandle, width: f64, height: f64) -> String {
    floating::resize_floating(&app, width, height)
}

#[tauri::command]
pub fn set_floating_hit_rects(app: AppHandle, rects: Vec<floating::FloatingHitRect>) {
    floating::set_hit_rects(&app, rects);
}

#[tauri::command]
pub fn start_floating_drag(app: AppHandle) {
    floating::start_drag(&app);
}

#[tauri::command]
pub fn move_floating_drag(app: AppHandle) {
    floating::move_drag(&app);
}

#[tauri::command]
pub fn end_floating_drag(app: AppHandle) {
    floating::end_drag(&app);
}

#[tauri::command]
pub fn sync_window_theme(app: AppHandle, theme: String) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let is_light = theme == "light";
    let _ = win.set_theme(Some(if is_light {
        Theme::Light
    } else {
        Theme::Dark
    }));
    let _ = win.set_background_color(Some(crate::theme_bg_color(&theme)));
}

#[tauri::command]
pub fn sync_tray_state(app: AppHandle, state: State<AppState>, payload: TrayStatePayload) {
    let (tooltip_changed, icon_changed, menu_changed) = {
        let mut last = state.last_tray_state.lock().unwrap();
        let prev_active = last.active && !last.paused;
        let prev_is_focusing = last.active && last.mode == "focus";
        let prev_paused = last.paused;
        let prev_min = if last.default_min.is_finite() && last.default_min > 0.0 {
            last.default_min.round() as u32
        } else {
            25
        };

        let next_active = payload.active && !payload.paused;
        let next_is_focusing = payload.active && payload.mode == "focus";
        let next_paused = payload.paused;
        let next_min = if payload.default_min.is_finite() && payload.default_min > 0.0 {
            payload.default_min.round() as u32
        } else {
            25
        };

        let tip = tray::format_tooltip(&payload);
        let mut last_tip = state.last_tray_tooltip.lock().unwrap();
        let t_changed = tip != *last_tip;
        if t_changed {
            *last_tip = tip;
        }
        *last = payload.clone();

        (
            t_changed,
            prev_active != next_active,
            prev_is_focusing != next_is_focusing
                || prev_paused != next_paused
                || prev_min != next_min,
        )
    };
    let floating_open = app.get_webview_window(FLOATING_LABEL).is_some();
    tray::update_tray(
        &app,
        &payload,
        tooltip_changed,
        icon_changed,
        menu_changed,
        floating_open,
    );
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle, title: Option<String>) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let dialog_title = title
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "选择 Obsidian 日志文件夹".to_string());
    app.dialog()
        .file()
        .set_title(dialog_title)
        .pick_folder(move |res| {
            let _ = tx.send(res.map(|p| p.to_string()));
        });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub fn storage_get_info(app: AppHandle) -> StorageInfo {
    storage::get_storage_info(&app)
}

#[tauri::command]
pub async fn storage_read_db(app: AppHandle) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || storage::read_db_json(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn storage_write_db(app: AppHandle, payload: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || storage::write_db_json(&app, &payload))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn storage_migrate(
    app: AppHandle,
    target_dir: String,
) -> Result<StorageMigrateResult, String> {
    tauri::async_runtime::spawn_blocking(move || storage::migrate_storage_dir(&app, target_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn storage_finalize_legacy_migration(
    app: AppHandle,
) -> Result<LegacyMigrationReport, String> {
    tauri::async_runtime::spawn_blocking(move || storage::finalize_legacy_electron_migration(&app))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn storage_open_dir(app: AppHandle) -> Result<(), String> {
    storage::open_storage_dir(&app)
}

fn is_valid_daily_filename(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() == 13
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[4] == b'-'
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[7] == b'-'
        && b[8..10].iter().all(|c| c.is_ascii_digit())
        && &b[10..13] == b".md"
}

#[tauri::command]
pub fn write_daily_note(
    base_dir: String,
    file_name: String,
    content: String,
) -> Result<String, String> {
    if base_dir.is_empty() || file_name.is_empty() {
        return Err("参数不完整".to_string());
    }
    if !is_valid_daily_filename(&file_name) {
        return Err("文件名必须是 YYYY-MM-DD.md".to_string());
    }
    let rel = Path::new(&file_name);
    if rel.components().count() != 1 || !matches!(rel.components().next(), Some(Component::Normal(_)))
    {
        return Err("非法文件名".to_string());
    }
    let root = PathBuf::from(&base_dir);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let canon_root = fs::canonicalize(&root).map_err(|e| e.to_string())?;
    let target = canon_root.join(&file_name);
    if target.parent() != Some(canon_root.as_path()) {
        return Err("非法路径".to_string());
    }
    fs::write(&target, content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn check_folder(folder: String) -> CheckFolderResult {
    if folder.is_empty() {
        return CheckFolderResult {
            ok: false,
            reason: "未设置".to_string(),
        };
    }
    let dir = Path::new(&folder);
    if !dir.is_dir() {
        return CheckFolderResult {
            ok: false,
            reason: "文件夹不可写或不存在".to_string(),
        };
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
            CheckFolderResult {
                ok: true,
                reason: String::new(),
            }
        }
        Err(_) => CheckFolderResult {
            ok: false,
            reason: "文件夹不可写或不存在".to_string(),
        },
    }
}

#[tauri::command]
pub async fn quit_ready(app: AppHandle) {
    let state = app.state::<AppState>();
    if !state.quit_confirmed.swap(true, Ordering::SeqCst) {
        app.exit(0);
    }
}

#[tauri::command]
pub fn main_minimize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.minimize();
        let _ = app.emit_to("main", "window-visibility", false);
    }
}

#[tauri::command]
pub fn main_toggle_maximize(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_maximized().unwrap_or(false) {
            let _ = win.unmaximize();
        } else {
            let _ = win.maximize();
        }
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
        }
    }
}

#[tauri::command]
pub async fn main_close(app: AppHandle) {
    hide_or_destroy_main(&app);
}

#[tauri::command]
pub fn sync_engine_context(app: AppHandle, ctx: EngineContext) {
    engine::sync_context(&app, ctx);
}

#[tauri::command]
pub fn get_engine_snapshot(app: AppHandle, state: State<AppState>) -> EngineSnapshot {
    let pending = state.pending_app_action.lock().unwrap().take();
    engine::snapshot(&app, pending)
}

#[tauri::command]
pub fn drain_engine_commits(app: AppHandle) -> Vec<EngineCommit> {
    engine::drain_commits(&app)
}

#[tauri::command]
pub fn ack_engine_commits(app: AppHandle, up_to_seq: u64) {
    engine::ack_commits(&app, up_to_seq);
}

#[tauri::command]
pub async fn engine_start_focus(app: AppHandle, opts: StartFocusOptions) -> EngineSnapshot {
    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || engine::start_focus(&app_bg, opts))
        .await
        .unwrap_or_else(|_| engine::snapshot(&app, None))
}

#[tauri::command]
pub fn engine_pause_focus(app: AppHandle) -> EngineSnapshot {
    engine::pause_focus(&app)
}

#[tauri::command]
pub fn engine_resume_focus(app: AppHandle) -> EngineSnapshot {
    engine::resume_focus(&app)
}

#[tauri::command]
pub fn engine_extend_focus(app: AppHandle, extra_min: i64) -> EngineSnapshot {
    engine::extend_focus(&app, extra_min)
}

#[tauri::command]
pub fn engine_set_focus_note(app: AppHandle, note: String) -> EngineSnapshot {
    engine::set_focus_note(&app, note)
}

#[tauri::command]
pub fn engine_set_focus_tasks(app: AppHandle, task_ids: Vec<i64>) -> EngineSnapshot {
    engine::set_focus_tasks(&app, task_ids)
}

#[tauri::command]
pub fn engine_finish_focus(app: AppHandle, status: String) -> FinishFocusResult {
    engine::finish_focus(&app, &status)
}

#[tauri::command]
pub fn engine_cancel_focus(app: AppHandle) -> EngineSnapshot {
    engine::cancel_focus(&app)
}

#[tauri::command]
pub fn engine_start_break(app: AppHandle, kind: String, planned_min: Option<i64>) -> EngineSnapshot {
    engine::start_break(&app, &kind, planned_min, false)
}

#[tauri::command]
pub fn engine_extend_break(app: AppHandle, extra_min: i64) -> EngineSnapshot {
    engine::extend_break(&app, extra_min)
}

#[tauri::command]
pub fn engine_skip_break(app: AppHandle) -> EngineSnapshot {
    engine::skip_break(&app)
}

#[tauri::command]
pub fn engine_dismiss_banner(app: AppHandle) -> EngineSnapshot {
    engine::dismiss_banner(&app)
}

#[tauri::command]
pub fn engine_dismiss_ending_soon(app: AppHandle, prompt_key: Option<String>) -> EngineSnapshot {
    engine::dismiss_ending_soon(&app, prompt_key)
}

#[tauri::command]
pub fn engine_dismiss_break_completed(app: AppHandle) -> EngineSnapshot {
    engine::dismiss_break_completed(&app)
}

#[tauri::command]
pub fn engine_confirm_next_focus(app: AppHandle) -> EngineSnapshot {
    engine::confirm_next_focus(&app)
}

#[tauri::command]
pub fn engine_snooze_schedule(app: AppHandle, key: String, minutes: i64) {
    engine::snooze_schedule(&app, key, minutes);
}

#[tauri::command]
pub fn media_get_state(app: AppHandle) -> MediaStatePayload {
    media_control::get_state(&app)
}

#[tauri::command]
pub async fn media_control_action(
    app: AppHandle,
    action: String,
    app_id: Option<String>,
) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        media_control::dispatch_action(&app, &action, app_id)
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub fn engine_reset_runtime(app: AppHandle) {
    engine::reset_runtime(&app);
}
