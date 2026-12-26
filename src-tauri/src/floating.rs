use crate::commands::AppState;
use crate::win_monitor;
use crate::window_state::{is_rect_visible_on_monitors, save_window_state};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

pub const FLOATING_LABEL: &str = "floating";

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingHitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub radius: f64,
}

#[derive(Debug, Clone)]
pub struct FloatingDragSession {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub cursor_x: i32,
    pub cursor_y: i32,
    pub active: bool,
}

pub struct FloatingRuntime {
    pub align: String,
    pub expanded: bool,
    pub pre_expand_y: Option<i32>,
    pub ignore_moved_until: Option<Instant>,
    pub drag_session: Option<FloatingDragSession>,
    pub hover_active: bool,
    pub hover_flag: Option<Arc<AtomicBool>>,
    pub drag_flag: Option<Arc<AtomicBool>>,
    pub hit_rects: Vec<FloatingHitRect>,
    pub ignore_cursor: bool,
}

impl Default for FloatingRuntime {
    fn default() -> Self {
        Self {
            align: "right".to_string(),
            expanded: false,
            pre_expand_y: None,
            ignore_moved_until: None,
            drag_session: None,
            hover_active: false,
            hover_flag: None,
            drag_flag: None,
            hit_rects: Vec::new(),
            ignore_cursor: false,
        }
    }
}

pub fn point_in_rounded_rect(px: f64, py: f64, r: &FloatingHitRect, pad: f64) -> bool {
    if r.width <= 0.0 || r.height <= 0.0 {
        return false;
    }
    let left = r.x - pad;
    let top = r.y - pad;
    let right = r.x + r.width + pad;
    let bottom = r.y + r.height + pad;
    if px < left || px > right || py < top || py > bottom {
        return false;
    }
    let w = right - left;
    let h = bottom - top;
    let rad = (r.radius + pad).max(0.0).min(w * 0.5).min(h * 0.5);
    if rad <= 0.5 {
        return true;
    }
    let cx = if px < left + rad {
        left + rad
    } else if px > right - rad {
        right - rad
    } else {
        return true;
    };
    let cy = if py < top + rad {
        top + rad
    } else if py > bottom - rad {
        bottom - rad
    } else {
        return true;
    };
    let dx = px - cx;
    let dy = py - cy;
    dx * dx + dy * dy <= rad * rad
}

pub fn point_in_any_hit_rect(px: f64, py: f64, rects: &[FloatingHitRect], pad: f64) -> bool {
    rects.iter().any(|r| point_in_rounded_rect(px, py, r, pad))
}

pub fn compute_should_ignore_cursor(
    locked: bool,
    dragging: bool,
    cur_ignored: bool,
    mouse_down: bool,
    lx: f64,
    ly: f64,
    rects: &[FloatingHitRect],
) -> bool {
    if locked {
        return true;
    }
    if dragging || rects.is_empty() {
        return false;
    }
    if !cur_ignored && mouse_down {
        return false;
    }
    !point_in_any_hit_rect(lx, ly, rects, 1.0)
}

fn is_floating_locked_cached(state: &AppState) -> bool {
    state
        .last_floating_state
        .lock()
        .unwrap()
        .get("locked")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

pub fn compute_align(win: &WebviewWindow) -> String {
    let Ok(pos) = win.outer_position() else {
        return "right".to_string();
    };
    let Ok(sz) = win.outer_size() else {
        return "right".to_string();
    };
    let Ok(Some(mon)) = win.current_monitor() else {
        return "right".to_string();
    };
    let area = mon.work_area();
    let dist_left = pos.x - area.position.x;
    let dist_right = (area.position.x + area.size.width as i32) - (pos.x + sz.width as i32);
    if dist_left < dist_right {
        "left".to_string()
    } else {
        "right".to_string()
    }
}

pub fn stop_hover_watcher(app: &AppHandle, reset_state: bool) {
    let state = app.state::<AppState>();
    let was_active = {
        let mut rt = state.floating.lock().unwrap();
        if let Some(flag) = rt.hover_flag.take() {
            flag.store(false, Ordering::Relaxed);
        }
        let prev = rt.hover_active;
        rt.hover_active = false;
        prev
    };
    if reset_state && was_active {
        let _ = app.emit_to(FLOATING_LABEL, "floating-hover", false);
    }
}

pub fn stop_drag_timer(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut rt = state.floating.lock().unwrap();
    if let Some(flag) = rt.drag_flag.take() {
        flag.store(false, Ordering::Relaxed);
    }
}

fn is_cursor_inside(
    cur: (i32, i32),
    pos: PhysicalPosition<i32>,
    sz: PhysicalSize<u32>,
    scale: f64,
    expanded_halo: bool,
) -> bool {
    let w = sz.width as i32;
    let h = sz.height as i32;
    if expanded_halo {
        let halo = (10.0 * scale).round() as i32;
        return cur.0 >= pos.x - halo
            && cur.0 <= pos.x + w + halo
            && cur.1 >= pos.y - halo
            && cur.1 <= pos.y + h + halo;
    }
    let pad_x = if w > 16 { (4.0 * scale).round() as i32 } else { 0 };
    let pad_top = if h > 20 { (4.0 * scale).round() as i32 } else { 0 };
    let pad_bottom = if h > 26 { (8.0 * scale).round() as i32 } else { 0 };
    cur.0 >= pos.x + pad_x
        && cur.0 <= pos.x + w - pad_x
        && cur.1 >= pos.y + pad_top
        && cur.1 <= pos.y + h - pad_bottom
}

fn apply_click_through_once(app: &AppHandle, win: &WebviewWindow) -> bool {
    let state = app.state::<AppState>();
    let locked = is_floating_locked_cached(&state);
    let (dragging, cur_ignored, rects) = {
        let rt = state.floating.lock().unwrap();
        let d = rt.drag_session.as_ref().map(|s| s.active).unwrap_or(false)
            || win_monitor::is_floating_in_size_move();
        (d, rt.ignore_cursor, rt.hit_rects.clone())
    };

    if locked {
        if !cur_ignored {
            if win.set_ignore_cursor_events(true).is_ok() {
                state.floating.lock().unwrap().ignore_cursor = true;
            }
        }
        return false;
    }

    let Some(cur) = win_monitor::get_cursor_pos() else {
        return false;
    };
    let pos = win.inner_position().or_else(|_| win.outer_position());
    let sz = win.inner_size().or_else(|_| win.outer_size());
    let (Ok(pos), Ok(sz)) = (pos, sz) else {
        return false;
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let approach = (32.0 * scale).round() as i32;
    let near_window = cur.0 >= pos.x - approach
        && cur.0 <= pos.x + sz.width as i32 + approach
        && cur.1 >= pos.y - approach
        && cur.1 <= pos.y + sz.height as i32 + approach;

    let lx = (cur.0 - pos.x) as f64 / scale;
    let ly = (cur.1 - pos.y) as f64 / scale;

    let should_ignore = compute_should_ignore_cursor(
        false,
        dragging,
        cur_ignored,
        win_monitor::is_mouse_button_down(),
        lx,
        ly,
        &rects,
    );

    if should_ignore != cur_ignored {
        if win.set_ignore_cursor_events(should_ignore).is_ok() {
            state.floating.lock().unwrap().ignore_cursor = should_ignore;
        }
    }
    near_window
}

pub fn sync_lock_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let locked = is_floating_locked_cached(&state);
    if locked {
        stop_drag_timer(app);
        let was_hover = {
            let mut rt = state.floating.lock().unwrap();
            rt.drag_session = None;
            let prev = rt.hover_active;
            rt.hover_active = false;
            prev
        };
        if was_hover {
            let _ = app.emit_to(FLOATING_LABEL, "floating-hover", false);
        }
    }
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let _ = apply_click_through_once(app, &win);
    }
    let floating_open = app.get_webview_window(FLOATING_LABEL).is_some();
    let tray_state = state.last_tray_state.lock().unwrap().clone();
    crate::tray::refresh_tray_menu(app, &tray_state, floating_open);
}

pub fn set_hit_rects(app: &AppHandle, rects: Vec<FloatingHitRect>) {
    let clean: Vec<FloatingHitRect> = rects
        .into_iter()
        .filter(|r| {
            r.x.is_finite()
                && r.y.is_finite()
                && r.width.is_finite()
                && r.height.is_finite()
                && r.width > 0.0
                && r.height > 0.0
        })
        .take(16)
        .collect();
    let state = app.state::<AppState>();
    {
        state.floating.lock().unwrap().hit_rects = clean;
    }
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        let _ = apply_click_through_once(app, &win);
    }
}

pub fn sync_hover_watcher(app: &AppHandle, seed_from_halo: bool) {
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        stop_hover_watcher(app, false);
        return;
    };
    let state = app.state::<AppState>();
    let auto_hide = state
        .last_floating_state
        .lock()
        .unwrap()
        .get("autoHideOnHover")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !auto_hide {
        let was_hover = {
            let mut rt = state.floating.lock().unwrap();
            let prev = rt.hover_active;
            rt.hover_active = false;
            prev
        };
        if was_hover {
            let _ = app.emit_to(FLOATING_LABEL, "floating-hover", false);
        }
    } else if seed_from_halo {
        if let (Some(cur), Ok(pos), Ok(sz)) = (
            win_monitor::get_cursor_pos(),
            win.inner_position().or_else(|_| win.outer_position()),
            win.inner_size().or_else(|_| win.outer_size()),
        ) {
            let scale = win.scale_factor().unwrap_or(1.0);
            let rects = state.floating.lock().unwrap().hit_rects.clone();
            let inside = if !rects.is_empty() {
                let lx = (cur.0 - pos.x) as f64 / scale;
                let ly = (cur.1 - pos.y) as f64 / scale;
                point_in_any_hit_rect(lx, ly, &rects, 10.0)
            } else {
                is_cursor_inside(cur, pos, sz, scale, true)
            };
            {
                let mut rt = state.floating.lock().unwrap();
                rt.hover_active = inside;
            }
            let _ = app.emit_to(FLOATING_LABEL, "floating-hover", inside);
        }
    }

    let flag = {
        let mut rt = state.floating.lock().unwrap();
        if rt.hover_flag.is_some() {
            return;
        }
        let flag = Arc::new(AtomicBool::new(true));
        rt.hover_flag = Some(flag.clone());
        flag
    };

    let app_handle = app.clone();
    std::thread::Builder::new()
        .name("tr-floating-cursor".to_string())
        .spawn(move || {
            let mut leave_at: Option<Instant> = None;
            let mut near_window = false;
            while flag.load(Ordering::Relaxed) {
                let sleep_ms = if near_window { 15 } else { 75 };
                std::thread::sleep(Duration::from_millis(sleep_ms));
                if !flag.load(Ordering::Relaxed) {
                    break;
                }
                let Some(win) = app_handle.get_webview_window(FLOATING_LABEL) else {
                    break;
                };
                near_window = apply_click_through_once(&app_handle, &win);

                let state = app_handle.state::<AppState>();
                let (auto_hide, locked) = {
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
                if !auto_hide || locked {
                    leave_at = None;
                    continue;
                }

                let (dragging, hover_active, rects) = {
                    let rt = state.floating.lock().unwrap();
                    let d = rt.drag_session.as_ref().map(|s| s.active).unwrap_or(false)
                        || win_monitor::is_floating_in_size_move();
                    (d, rt.hover_active, rt.hit_rects.clone())
                };
                if dragging {
                    leave_at = None;
                    continue;
                }
                let (Some(cur), Ok(pos), Ok(sz)) = (
                    win_monitor::get_cursor_pos(),
                    win.inner_position().or_else(|_| win.outer_position()),
                    win.inner_size().or_else(|_| win.outer_size()),
                ) else {
                    continue;
                };
                let scale = win.scale_factor().unwrap_or(1.0);
                let inside = if !rects.is_empty() {
                    let lx = (cur.0 - pos.x) as f64 / scale;
                    let ly = (cur.1 - pos.y) as f64 / scale;
                    let pad = if hover_active { 10.0 } else { 1.0 };
                    point_in_any_hit_rect(lx, ly, &rects, pad)
                } else {
                    is_cursor_inside(cur, pos, sz, scale, hover_active)
                };
                if inside {
                    leave_at = None;
                    if !hover_active {
                        {
                            let mut rt = state.floating.lock().unwrap();
                            rt.hover_active = true;
                        }
                        let _ = app_handle.emit_to(FLOATING_LABEL, "floating-hover", true);
                    }
                } else if hover_active {
                    match leave_at {
                        None => leave_at = Some(Instant::now()),
                        Some(t) if t.elapsed() >= Duration::from_millis(280) => {
                            leave_at = None;
                            {
                                let mut rt = state.floating.lock().unwrap();
                                rt.hover_active = false;
                            }
                            let _ = app_handle.emit_to(FLOATING_LABEL, "floating-hover", false);
                        }
                        _ => {}
                    }
                }
            }
        })
        .ok();
}

pub fn create_floating_window(app: &AppHandle, inactive: bool) -> tauri::Result<()> {
    crate::engine::refresh_floating_cache(app);
    if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
        if inactive {
            #[cfg(windows)]
            if let Ok(hwnd) = win.hwnd() {
                win_monitor::show_window_no_activate(hwnd.0 as isize);
            } else {
                let _ = win.show();
            }
            #[cfg(not(windows))]
            let _ = win.show();
        } else {
            let _ = win.show();
            let _ = win.set_focus();
        }
        sync_hover_watcher(app, false);
        return Ok(());
    }

    let state = app.state::<AppState>();
    if state
        .creating_floating
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _reset = crate::commands::ResetBool(state.creating_floating.clone());

    let (auto_hide, style_minimal) = {
        let last = state.last_floating_state.lock().unwrap();
        let ah = last
            .get("autoHideOnHover")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let min = last
            .get("widgetStyle")
            .and_then(|v| v.as_str())
            .map(|s| s == "minimal")
            .unwrap_or(false);
        (ah, min)
    };
    let w_logical = if auto_hide || style_minimal { 72.0 } else { 276.0 };
    let h_logical = 74.0;

    let saved = state.window_state.lock().unwrap().clone();
    let monitors = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten();
    let primary_scale = primary.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0);
    let w_phys = (w_logical * primary_scale).round() as i32;
    let h_phys = (h_logical * primary_scale).round() as i32;

    let mut pos_phys: Option<(i32, i32)> = None;
    if let Some(sy) = saved.floating_y {
        let cand_x = if saved.floating_align.as_deref() == Some("left") {
            saved.floating_x
        } else {
            saved
                .floating_right
                .map(|r| r - w_phys)
                .or(saved.floating_x)
        };
        if let Some(cx) = cand_x {
            if is_rect_visible_on_monitors(cx, sy, w_phys, h_phys, &monitors, 40) {
                pos_phys = Some((cx, sy));
            }
        }
    }

    if pos_phys.is_none() {
        if let Some(pm) = primary {
            let area = pm.work_area();
            let margin = (12.0 * pm.scale_factor()).round() as i32;
            let x = area.position.x + area.size.width as i32 - w_phys - margin;
            let y = area.position.y + margin;
            pos_phys = Some((x, y));
        }
    }

    {
        let mut rt = state.floating.lock().unwrap();
        rt.expanded = false;
        rt.pre_expand_y = None;
        rt.ignore_moved_until = Some(Instant::now() + Duration::from_millis(200));
        rt.drag_session = None;
        rt.hover_active = false;
        rt.hit_rects.clear();
        rt.ignore_cursor = false;
    }

    let win = WebviewWindowBuilder::new(
        app,
        FLOATING_LABEL,
        WebviewUrl::App("floating.html".into()),
    )
    .title("TimeRecoder Floating")
    .inner_size(w_logical, h_logical)
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .visible(false)
    .focused(!inactive)
    .build()?;

    if let Some((px, py)) = pos_phys {
        let _ = win.set_position(PhysicalPosition::new(px, py));
    }
    win_monitor::disable_webview2_non_client_regions(&win);
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        win_monitor::install_smooth_resize_subclass(hwnd.0 as isize, app.clone(), true);
    }
    let align = compute_align(&win);
    {
        let mut rt = state.floating.lock().unwrap();
        rt.align = align.clone();
    }

    let app_evt = app.clone();
    let win_evt = win.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => {
            let state = app_evt.state::<AppState>();
            let should_ignore = {
                let rt = state.floating.lock().unwrap();
                let timed = rt
                    .ignore_moved_until
                    .map(|t| Instant::now() < t)
                    .unwrap_or(false);
                timed || rt.drag_session.is_some() || win_monitor::is_floating_in_size_move()
            };
            if should_ignore {
                return;
            }
            let (Ok(pos), Ok(sz)) = (win_evt.outer_position(), win_evt.outer_size()) else {
                return;
            };
            let is_expanded = state.floating.lock().unwrap().expanded;
            let computed_align = if !is_expanded {
                Some(compute_align(&win_evt))
            } else {
                None
            };
            let next_align = {
                let mut rt = state.floating.lock().unwrap();
                rt.pre_expand_y = None;
                if let Some(a) = computed_align {
                    if !rt.expanded {
                        let changed = a != rt.align;
                        rt.align = a.clone();
                        if changed {
                            Some(a)
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some(a) = next_align {
                let _ = app_evt.emit_to(FLOATING_LABEL, "floating-align", a);
            }
            let cur_align = state.floating.lock().unwrap().align.clone();
            let snapshot = {
                let mut ws = state.window_state.lock().unwrap();
                ws.floating_x = Some(pos.x);
                ws.floating_y = Some(pos.y);
                ws.floating_right = Some(pos.x + sz.width as i32);
                ws.floating_align = Some(cur_align);
                ws.clone()
            };
            save_window_state(&app_evt, &snapshot);
        }
        WindowEvent::Destroyed => {
            stop_drag_timer(&app_evt);
            stop_hover_watcher(&app_evt, false);
            let state = app_evt.state::<AppState>();
            {
                let mut rt = state.floating.lock().unwrap();
                rt.drag_session = None;
                rt.expanded = false;
                rt.pre_expand_y = None;
                rt.align = "right".to_string();
                rt.hit_rects.clear();
                rt.ignore_cursor = false;
            }
            let _ = app_evt.emit_to("main", "floating-open-change", false);
            let tray_state = state.last_tray_state.lock().unwrap().clone();
            crate::tray::refresh_tray_menu(&app_evt, &tray_state, false);
        }
        _ => {}
    });

    if inactive {
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            win_monitor::show_window_no_activate(hwnd.0 as isize);
        } else {
            let _ = win.show();
        }
        #[cfg(not(windows))]
        let _ = win.show();
    } else {
        let _ = win.show();
        let _ = win.set_focus();
    }

    let _ = app.emit_to(FLOATING_LABEL, "floating-align", align);
    let _ = app.emit_to("main", "floating-open-change", true);
    let _ = apply_click_through_once(app, &win);
    let tray_state = state.last_tray_state.lock().unwrap().clone();
    crate::tray::refresh_tray_menu(app, &tray_state, true);
    sync_hover_watcher(app, false);
    crate::media_control::wake(app);
    Ok(())
}

pub fn toggle_floating_blocking(app: &AppHandle, show: Option<bool>, inactive: bool) -> bool {
    let is_open = app.get_webview_window(FLOATING_LABEL).is_some();
    let target = show.unwrap_or(!is_open);
    if target {
        if let Err(e) = create_floating_window(app, inactive) {
            eprintln!("[floating] create failed: {e}");
        }
        app.get_webview_window(FLOATING_LABEL).is_some()
    } else {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            persist_floating_bounds(app, &win);
            if win.close().is_err() {
                let _ = win.destroy();
            }
        }
        false
    }
}

pub fn toggle_floating_spawn(app: &AppHandle, show: Option<bool>, inactive: bool) -> bool {
    let is_open = app.get_webview_window(FLOATING_LABEL).is_some();
    let target = show.unwrap_or(!is_open);
    let app_bg = app.clone();
    std::thread::spawn(move || {
        toggle_floating_blocking(&app_bg, Some(target), inactive);
    });
    target
}

pub fn persist_floating_bounds(app: &AppHandle, win: &WebviewWindow) {
    let (Ok(pos), Ok(sz)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    let state = app.state::<AppState>();
    let align = state.floating.lock().unwrap().align.clone();
    let snapshot = {
        let mut ws = state.window_state.lock().unwrap();
        ws.floating_x = Some(pos.x);
        ws.floating_y = Some(pos.y);
        ws.floating_right = Some(pos.x + sz.width as i32);
        ws.floating_align = Some(align);
        ws.clone()
    };
    save_window_state(app, &snapshot);
}

pub fn resize_floating(app: &AppHandle, width: f64, height: f64) -> String {
    let state = app.state::<AppState>();
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return state.floating.lock().unwrap().align.clone();
    };
    let scale = win.scale_factor().unwrap_or(1.0);
    let req_w_log = width.clamp(58.0, 560.0);
    let req_h_log = height.clamp(54.0, 820.0);
    let next_w = (req_w_log * scale).round() as i32;
    let next_h = (req_h_log * scale).round() as i32;

    let (Ok(pos), Ok(sz)) = (win.outer_position(), win.outer_size()) else {
        return state.floating.lock().unwrap().align.clone();
    };
    let cur_w = sz.width as i32;
    let cur_h = sz.height as i32;
    let next_expanded = req_h_log > 110.0;

    let area = win
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.work_area().clone())
        .unwrap_or(tauri::PhysicalRect {
            position: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(1920, 1080),
        });
    let area_left = area.position.x;
    let area_top = area.position.y;
    let area_right = area_left + area.size.width as i32;
    let area_bottom = area_top + area.size.height as i32;
    let edge = (6.0 * scale).round() as i32;

    let (align_used, move_resize) = {
        let mut rt = state.floating.lock().unwrap();
        let mut align_used = rt.align.clone();
        if next_w > cur_w {
            if align_used == "right"
                && pos.x + cur_w - next_w < area_left + edge
                && pos.x + next_w <= area_right - edge
            {
                align_used = "left".to_string();
            } else if align_used == "left"
                && pos.x + next_w > area_right - edge
                && pos.x + cur_w - next_w >= area_left + edge
            {
                align_used = "right".to_string();
            }
        }

        if !rt.expanded && next_expanded && pos.y + next_h > area_bottom - edge {
            rt.pre_expand_y = Some(pos.y);
        }

        let mut next_x = if align_used == "left" {
            pos.x
        } else {
            pos.x + cur_w - next_w
        };
        if next_w > cur_w || next_expanded {
            next_x = next_x.max(area_left).min(area_right - next_w);
        }

        let mut next_y = pos.y;
        if next_expanded {
            if next_y + next_h > area_bottom - edge {
                next_y = (area_bottom - next_h - edge).max(area_top);
            }
        } else if rt.expanded {
            if let Some(prev_y) = rt.pre_expand_y.take() {
                next_y = prev_y;
            }
        }

        let changed = pos.x != next_x || pos.y != next_y || cur_w != next_w || cur_h != next_h;
        if changed {
            rt.ignore_moved_until = Some(Instant::now() + Duration::from_millis(160));
        }

        if let Some(ds) = rt.drag_session.as_mut() {
            ds.width = next_w;
            ds.height = next_h;
            ds.origin_x += next_x - pos.x;
            ds.origin_y += next_y - pos.y;
        }

        rt.align = align_used.clone();
        rt.expanded = next_expanded;
        (align_used, if changed { Some((next_x, next_y, next_w, next_h)) } else { None })
    };

    // Release state.floating mutex before SetWindowPos to avoid synchronous WM_MOVE self-deadlock
    if let Some((next_x, next_y, next_w, next_h)) = move_resize {
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            win_monitor::set_window_bounds_atomic(hwnd.0 as isize, next_x, next_y, next_w, next_h);
        } else {
            let _ = win.set_position(PhysicalPosition::new(next_x, next_y));
            let _ = win.set_size(PhysicalSize::new(next_w as u32, next_h as u32));
        }
        #[cfg(not(windows))]
        {
            let _ = win.set_position(PhysicalPosition::new(next_x, next_y));
            let _ = win.set_size(PhysicalSize::new(next_w as u32, next_h as u32));
        }
    }

    let _ = LogicalPosition::<f64>::new(0.0, 0.0);
    let _ = LogicalSize::<f64>::new(0.0, 0.0);
    align_used
}

pub fn start_drag(app: &AppHandle) {
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return;
    };
    let (Ok(pos), Ok(sz), Some(cur)) = (
        win.outer_position(),
        win.outer_size(),
        win_monitor::get_cursor_pos(),
    ) else {
        return;
    };
    stop_drag_timer(app);
    let state = app.state::<AppState>();
    let mut rt = state.floating.lock().unwrap();
    rt.drag_session = Some(FloatingDragSession {
        origin_x: pos.x,
        origin_y: pos.y,
        width: sz.width as i32,
        height: sz.height as i32,
        cursor_x: cur.0,
        cursor_y: cur.1,
        active: false,
    });
}

fn apply_drag_step(app: &AppHandle) {
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return;
    };
    let Some(cur) = win_monitor::get_cursor_pos() else {
        return;
    };
    let state = app.state::<AppState>();
    let target = {
        let mut rt = state.floating.lock().unwrap();
        let Some(ds) = rt.drag_session.as_ref() else {
            return;
        };
        if !ds.active {
            return;
        }
        let nx = ds.origin_x + (cur.0 - ds.cursor_x);
        let ny = ds.origin_y + (cur.1 - ds.cursor_y);
        let nw = ds.width;
        let nh = ds.height;
        rt.ignore_moved_until = Some(Instant::now() + Duration::from_millis(90));
        (nx, ny, nw, nh)
    };
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        win_monitor::set_window_bounds_atomic(hwnd.0 as isize, target.0, target.1, target.2, target.3);
        return;
    }
    let _ = win.set_position(PhysicalPosition::new(target.0, target.1));
    if let Ok(sz) = win.outer_size() {
        if sz.width as i32 != target.2 || sz.height as i32 != target.3 {
            let _ = win.set_size(PhysicalSize::new(target.2 as u32, target.3 as u32));
        }
    }
}

pub fn move_drag(app: &AppHandle) {
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return;
    };
    let state = app.state::<AppState>();
    let has_session = state.floating.lock().unwrap().drag_session.is_some();
    let fallback_session = if !has_session {
        if let (Ok(pos), Ok(sz), Some(cur)) = (
            win.outer_position(),
            win.outer_size(),
            win_monitor::get_cursor_pos(),
        ) {
            Some(FloatingDragSession {
                origin_x: pos.x,
                origin_y: pos.y,
                width: sz.width as i32,
                height: sz.height as i32,
                cursor_x: cur.0,
                cursor_y: cur.1,
                active: true,
            })
        } else {
            None
        }
    } else {
        None
    };

    let need_spawn = {
        let mut rt = state.floating.lock().unwrap();
        if let Some(ds) = rt.drag_session.as_mut() {
            ds.active = true;
        } else if let Some(ds) = fallback_session {
            rt.drag_session = Some(ds);
        }
        if rt.drag_flag.is_none() {
            let flag = Arc::new(AtomicBool::new(true));
            rt.drag_flag = Some(flag.clone());
            Some(flag)
        } else {
            None
        }
    };
    apply_drag_step(app);
    if let Some(flag) = need_spawn {
        let app_handle = app.clone();
        std::thread::Builder::new()
            .name("tr-floating-drag".to_string())
            .spawn(move || {
                while flag.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(12));
                    if !flag.load(Ordering::Relaxed) {
                        break;
                    }
                    apply_drag_step(&app_handle);
                }
            })
            .ok();
    }
}

pub fn on_floating_native_drag_end(app: &AppHandle) {
    let Some(win) = app.get_webview_window(FLOATING_LABEL) else {
        return;
    };
    let state = app.state::<AppState>();
    let computed_align = compute_align(&win);
    let next_align = {
        let mut rt = state.floating.lock().unwrap();
        rt.pre_expand_y = None;
        let changed = computed_align != rt.align;
        rt.align = computed_align.clone();
        if changed {
            Some(computed_align)
        } else {
            None
        }
    };
    if let Some(a) = next_align {
        let _ = app.emit_to(FLOATING_LABEL, "floating-align", a);
    }
    persist_floating_bounds(app, &win);
}

pub fn end_drag(app: &AppHandle) {
    stop_drag_timer(app);
    let state = app.state::<AppState>();
    let was_active = {
        let mut rt = state.floating.lock().unwrap();
        let active = rt.drag_session.as_ref().map(|s| s.active).unwrap_or(false);
        rt.drag_session = None;
        active
    };
    if was_active {
        if let Some(win) = app.get_webview_window(FLOATING_LABEL) {
            let computed_align = compute_align(&win);
            let next_align = {
                let mut rt = state.floating.lock().unwrap();
                let changed = computed_align != rt.align;
                rt.align = computed_align.clone();
                if changed {
                    Some(computed_align)
                } else {
                    None
                }
            };
            if let Some(a) = next_align {
                let _ = app.emit_to(FLOATING_LABEL, "floating-align", a);
            }
            persist_floating_bounds(app, &win);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounded_rect_hit_test_passes_through_empty_corners_and_gaps() {
        let pill = FloatingHitRect {
            x: 80.0,
            y: 10.0,
            width: 180.0,
            height: 44.0,
            radius: 22.0,
        };
        let card = FloatingHitRect {
            x: 14.0,
            y: 61.0,
            width: 246.0,
            height: 120.0,
            radius: 16.0,
        };
        let rects = vec![pill, card];

        // Top-left empty space next to narrower pill (where underlying app's close X sits!) -> click-through
        assert!(!point_in_any_hit_rect(30.0, 28.0, &rects, 1.0));
        // Gap between pill and card -> click-through
        assert!(!point_in_any_hit_rect(120.0, 57.5, &rects, 1.0));
        // Outer curved corner of pill -> click-through
        assert!(!point_in_rounded_rect(81.0, 11.0, &pill, 0.0));
        // Center of pill and card -> interactive
        assert!(point_in_any_hit_rect(170.0, 32.0, &rects, 1.0));
        assert!(point_in_any_hit_rect(120.0, 110.0, &rects, 1.0));
    }

    #[test]
    fn lock_mode_forces_full_click_through_everywhere() {
        let pill = FloatingHitRect {
            x: 80.0,
            y: 10.0,
            width: 180.0,
            height: 44.0,
            radius: 22.0,
        };
        let rects = vec![pill];

        // Locked: even center of pill, dragging, or mouse button held MUST ignore cursor events
        assert!(compute_should_ignore_cursor(true, false, false, false, 170.0, 32.0, &rects));
        assert!(compute_should_ignore_cursor(true, true, false, true, 170.0, 32.0, &rects));
        assert!(compute_should_ignore_cursor(true, false, false, false, 170.0, 32.0, &[]));

        // Unlocked: center of pill is interactive, empty gap passes through
        assert!(!compute_should_ignore_cursor(false, false, false, false, 170.0, 32.0, &rects));
        assert!(compute_should_ignore_cursor(false, false, false, false, 20.0, 20.0, &rects));
        // Unlocked while dragging or holding mouse button over interactive window stays captured
        assert!(!compute_should_ignore_cursor(false, true, false, false, 20.0, 20.0, &rects));
        assert!(!compute_should_ignore_cursor(false, false, false, true, 20.0, 20.0, &rects));
        // Already ignored + mouse button held on underlying app stays pass-through
        assert!(compute_should_ignore_cursor(false, false, true, true, 20.0, 20.0, &rects));
    }
}
