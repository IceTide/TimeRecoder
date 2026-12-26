use serde::{Deserialize, Serialize};
use std::f32::consts::PI;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub const TRAY_ID: &str = "timerecoder-tray";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayStatePayload {
    pub active: bool,
    pub paused: bool,
    pub mode: String,
    pub label: String,
    pub time_text: String,
    pub default_min: f64,
}

impl Default for TrayStatePayload {
    fn default() -> Self {
        Self {
            active: false,
            paused: false,
            mode: "idle".to_string(),
            label: String::new(),
            time_text: String::new(),
            default_min: 25.0,
        }
    }
}

/// Generate a crisp 32x32 RGBA tray icon matching the Candidate A clock-arc design.
pub fn make_tray_icon(active: bool) -> Image<'static> {
    let size: usize = 32;
    let mut rgba = vec![0u8; size * size * 4];
    let cx = 15.5f32;
    let cy = 15.5f32;
    let radius = 12.2f32;

    let set_px = |buf: &mut [u8], x: usize, y: usize, r: u8, g: u8, b: u8, a: f32| {
        if x >= size || y >= size || a <= 0.0 {
            return;
        }
        let idx = (y * size + x) * 4;
        let sa = a.clamp(0.0, 1.0);
        let da = buf[idx + 3] as f32 / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 0.0 {
            return;
        }
        let blend = |src: u8, dst: u8| -> u8 {
            (((src as f32 * sa) + (dst as f32 * da * (1.0 - sa))) / out_a)
                .round()
                .clamp(0.0, 255.0) as u8
        };
        buf[idx] = blend(r, buf[idx]);
        buf[idx + 1] = blend(g, buf[idx + 1]);
        buf[idx + 2] = blend(b, buf[idx + 2]);
        buf[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
    };

    for y in 0..size {
        for x in 0..size {
            let px = x as f32 + 0.5;
            let py = y as f32 + 0.5;

            // Rounded squircle dark obsidian background
            let rx = (px - 16.0).abs() - 8.2;
            let ry = (py - 16.0).abs() - 8.2;
            let d_box = (rx.max(0.0).powi(2) + ry.max(0.0).powi(2)).sqrt() + rx.max(ry).min(0.0) - 6.8;
            if d_box < 0.7 {
                let cov = (0.7 - d_box).clamp(0.0, 1.0);
                set_px(&mut rgba, x, y, 22, 22, 25, cov);
            }
            // Subtle glass rim
            let rim = (d_box + 0.6).abs();
            if rim < 0.9 && d_box <= 0.5 {
                let cov = (1.0 - rim / 0.9).clamp(0.0, 1.0) * 0.28;
                set_px(&mut rgba, x, y, 255, 255, 255, cov);
            }

            let dx = px - cx;
            let dy = py - cy;
            let dist = (dx * dx + dy * dy).sqrt();

            // Subtle base track circle
            let track_r = 8.4f32;
            let d_track = (dist - track_r).abs();
            if d_track < 1.35 {
                let cov = (1.35 - d_track).clamp(0.0, 1.0) * 0.22;
                set_px(&mut rgba, x, y, 236, 236, 240, cov);
            }

            // Signature bright arc from 12 o'clock sweeping 265° clockwise
            if d_track < 1.55 {
                let mut angle = dy.atan2(dx) + PI * 0.5;
                if angle < 0.0 {
                    angle += 2.0 * PI;
                }
                let sweep = 265.0 * PI / 180.0;
                if angle <= sweep {
                    let cov = (1.55 - d_track).clamp(0.0, 1.0);
                    let (ar, ag, ab) = if active {
                        (107u8, 154u8, 202u8)
                    } else {
                        (242u8, 242u8, 246u8)
                    };
                    set_px(&mut rgba, x, y, ar, ag, ab, cov);
                }
            }

            // Tiny center hub dot
            if dist < 2.2 {
                let cov = (2.2 - dist).clamp(0.0, 1.0);
                set_px(&mut rgba, x, y, 242, 242, 246, cov);
            }

            // Active live indicator dot at top-right
            if active {
                let adx = px - 24.5;
                let ady = py - 7.5;
                let ad = (adx * adx + ady * ady).sqrt();
                if ad < radius * 0.34 {
                    let cov = (radius * 0.34 - ad).clamp(0.0, 1.0);
                    set_px(&mut rgba, x, y, 107, 154, 202, cov);
                }
            }
        }
    }

    Image::new_owned(rgba, size as u32, size as u32)
}

pub fn format_tooltip(s: &TrayStatePayload) -> String {
    if !s.active {
        "TimeRecoder · 待机中".to_string()
    } else if s.mode == "break" {
        format!("TimeRecoder · 休息中 {}", s.time_text)
    } else {
        let verb = if s.paused { "已暂停" } else { "专注中" };
        if s.label.is_empty() {
            format!("TimeRecoder · {verb} {}", s.time_text)
        } else {
            format!("TimeRecoder · {verb} {} · {}", s.time_text, s.label)
        }
    }
}

pub fn build_tray_menu(
    app: &AppHandle,
    s: &TrayStatePayload,
    floating_open: bool,
) -> tauri::Result<Menu<tauri::Wry>> {
    let is_focusing = s.active && s.mode == "focus";
    let show_item = MenuItem::with_id(app, "toggle-win", "显示 / 隐藏窗口", true, None::<&str>)?;
    let float_label = if floating_open {
        "关闭桌面悬浮窗"
    } else {
        "打开桌面悬浮窗"
    };
    let float_item = MenuItem::with_id(app, "toggle-float", float_label, true, None::<&str>)?;
    let floating_locked = app
        .try_state::<crate::commands::AppState>()
        .and_then(|st| {
            st.last_floating_state
                .lock()
                .ok()
                .and_then(|v| v.get("locked").and_then(|b| b.as_bool()))
        })
        .unwrap_or(false);
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let settings_item = MenuItem::with_id(app, "settings", "打开设置", true, None::<&str>)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出 TimeRecoder", true, None::<&str>)?;

    let menu = Menu::new(app)?;
    menu.append(&show_item)?;
    menu.append(&float_item)?;
    if floating_open || floating_locked {
        let lock_label = if floating_locked {
            "解锁悬浮窗 (Ctrl+Shift+L)"
        } else {
            "锁定悬浮窗（鼠标穿透）"
        };
        let lock_item = MenuItem::with_id(app, "toggle-float-lock", lock_label, true, None::<&str>)?;
        menu.append(&lock_item)?;
    }
    menu.append(&sep1)?;

    if is_focusing {
        let pr_label = if s.paused { "继续专注" } else { "暂停专注" };
        let pr_item = MenuItem::with_id(app, "pause-resume", pr_label, true, None::<&str>)?;
        let fin_item = MenuItem::with_id(app, "finish-focus", "结束当前专注", true, None::<&str>)?;
        menu.append(&pr_item)?;
        menu.append(&fin_item)?;
    } else {
        let mins = if s.default_min.is_finite() && s.default_min > 0.0 {
            s.default_min.round() as u32
        } else {
            25
        };
        let start_item = MenuItem::with_id(
            app,
            "start-focus",
            format!("开始专注（{mins} 分钟）"),
            true,
            None::<&str>,
        )?;
        menu.append(&start_item)?;
    }

    menu.append(&sep2)?;
    menu.append(&settings_item)?;
    menu.append(&sep3)?;
    menu.append(&quit_item)?;
    Ok(menu)
}

pub fn init_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_tray_menu(app, &TrayStatePayload::default(), false)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(make_tray_icon(false))
        .tooltip("TimeRecoder · 待机中")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let app_bg = app.clone();
            let id = event.id().as_ref().to_string();
            std::thread::spawn(move || {
                crate::commands::handle_tray_menu_event(&app_bg, &id);
            });
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app_bg = tray.app_handle().clone();
                std::thread::spawn(move || {
                    crate::commands::toggle_main_window(&app_bg);
                });
            }
        })
        .build(app)?;
    Ok(())
}

pub fn update_tray(
    app: &AppHandle,
    state: &TrayStatePayload,
    tooltip_changed: bool,
    icon_changed: bool,
    menu_changed: bool,
    floating_open: bool,
) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    if icon_changed {
        let active = state.active && !state.paused;
        let _ = tray.set_icon(Some(make_tray_icon(active)));
    }
    if tooltip_changed {
        let _ = tray.set_tooltip(Some(format_tooltip(state)));
    }
    if menu_changed {
        if let Ok(menu) = build_tray_menu(app, state, floating_open) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub fn refresh_tray_menu(app: &AppHandle, state: &TrayStatePayload, floating_open: bool) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, state, floating_open) {
            let _ = tray.set_menu(Some(menu));
        }
    }
    let _ = app.app_handle();
}
