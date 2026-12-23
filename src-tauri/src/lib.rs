mod commands;
mod floating;
mod tray;
mod win_monitor;
mod window_state;

use commands::AppState;
use std::sync::atomic::Ordering;
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use window_state::{is_rect_visible_on_monitors, load_window_state};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            commands::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    let focus_sc = Shortcut::new(
                        Some(Modifiers::CONTROL | Modifiers::SHIFT),
                        Code::KeyF,
                    );
                    let toggle_sc = Shortcut::new(
                        Some(Modifiers::CONTROL | Modifiers::SHIFT),
                        Code::KeyD,
                    );
                    if shortcut == &focus_sc {
                        let _ = app.emit_to("main", "app-action", "toggle-focus");
                    } else if shortcut == &toggle_sc {
                        commands::toggle_main_window(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let saved = load_window_state(&handle);
            app.manage(AppState::new(saved.clone()));

            if let Some(win) = app.get_webview_window("main") {
                let scale = win.scale_factor().unwrap_or(1.0);
                let w_log = saved.width.max(920) as f64;
                let h_log = saved.height.max(620) as f64;
                let _ = win.set_size(LogicalSize::new(w_log, h_log));

                if let (Some(sx), Some(sy)) = (saved.x, saved.y) {
                    let monitors = app.available_monitors().unwrap_or_default();
                    let wp = (w_log * scale).round() as i32;
                    let hp = (h_log * scale).round() as i32;
                    if is_rect_visible_on_monitors(sx, sy, wp, hp, &monitors, 80) {
                        let _ = win.set_position(PhysicalPosition::new(sx, sy));
                    } else {
                        let _ = win.center();
                    }
                } else {
                    let _ = win.center();
                }

                if saved.is_maximized.unwrap_or(false) {
                    let _ = win.maximize();
                }

                let app_evt = handle.clone();
                let win_evt = win.clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        let state = app_evt.state::<AppState>();
                        commands::persist_main_bounds(&app_evt);
                        if !state.is_quitting.load(Ordering::Relaxed) {
                            api.prevent_close();
                            let _ = win_evt.hide();
                            let _ = app_evt.emit_to("main", "window-visibility", false);
                        }
                    }
                    WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                        commands::persist_main_bounds(&app_evt);
                    }
                    _ => {}
                });

                let _ = win.show();
            }

            let _ = tray::init_tray(&handle);

            let sc_focus = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyF);
            let sc_toggle = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);
            let _ = app.global_shortcut().register(sc_focus);
            let _ = app.global_shortcut().register(sc_toggle);

            win_monitor::spawn_power_listener(handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_external,
            commands::notify,
            commands::app_version,
            commands::is_dev,
            commands::active_window_info,
            commands::active_window_title,
            commands::set_mini_mode,
            commands::toggle_floating_window,
            commands::is_floating_open,
            commands::sync_floating_state,
            commands::get_floating_state,
            commands::send_floating_command,
            commands::resize_floating_window,
            commands::start_floating_drag,
            commands::move_floating_drag,
            commands::end_floating_drag,
            commands::sync_window_theme,
            commands::sync_tray_state,
            commands::pick_folder,
            commands::write_daily_note,
            commands::check_folder,
            commands::quit_ready,
            commands::main_minimize,
            commands::main_toggle_maximize,
            commands::main_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TimeRecoder");
}
