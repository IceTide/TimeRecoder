mod commands;
mod engine;
mod floating;
mod leveldb_rekey;
mod media_control;
mod storage;
mod tray;
mod win_monitor;
mod window_state;

use commands::AppState;
use engine::EngineHandle;
use std::sync::atomic::Ordering;
use tauri::window::Color;
use tauri::{
    AppHandle, LogicalSize, Manager, PhysicalPosition, Theme, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use window_state::{is_rect_visible_on_monitors, load_window_state_from_dir};

pub fn theme_bg_color(theme: &str) -> Color {
    if theme == "light" {
        Color(242, 242, 245, 255)
    } else {
        Color(20, 20, 22, 255)
    }
}

pub fn configure_main_window(app: &AppHandle, win: &WebviewWindow, show: bool) {
    let saved = {
        let state = app.state::<AppState>();
        let ws = state.window_state.lock().unwrap().clone();
        ws
    };
    let theme = engine::get_theme(app);
    let _ = win.set_theme(Some(if theme == "light" {
        Theme::Light
    } else {
        Theme::Dark
    }));
    let _ = win.set_background_color(Some(theme_bg_color(&theme)));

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

    if saved.is_maximized.unwrap_or(false) && show {
        let _ = win.maximize();
    }

    let app_evt = app.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let state = app_evt.state::<AppState>();
            commands::persist_main_bounds(&app_evt);
            if !state.is_quitting.load(Ordering::SeqCst) {
                api.prevent_close();
                commands::hide_or_destroy_main(&app_evt);
            }
        }
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
            commands::schedule_persist_main_bounds(&app_evt);
        }
        _ => {}
    });

    if show {
        let _ = win.show();
        let _ = win.set_focus();
    }
    win_monitor::disable_webview2_non_client_regions(win);
    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
        win_monitor::install_smooth_resize_subclass(hwnd.0 as isize, app.clone(), false);
    }
}

pub fn create_main_window(app: &AppHandle, show: bool) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window("main") {
        if show {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            #[cfg(windows)]
            if let Ok(hwnd) = existing.hwnd() {
                win_monitor::enable_flicker_free_resize(hwnd.0 as isize);
            }
        }
        return Ok(existing);
    }

    let state = app.state::<AppState>();
    if state
        .creating_main
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(tauri::Error::WindowNotFound);
    }
    let _reset = commands::ResetBool(state.creating_main.clone());

    let (w_log, h_log) = {
        let ws = state.window_state.lock().unwrap();
        (ws.width.max(920) as f64, ws.height.max(620) as f64)
    };
    let bg = theme_bg_color(&engine::get_theme(app));

    let win = match WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("TimeRecoder")
        .inner_size(w_log, h_log)
        .min_inner_size(920.0, 620.0)
        .decorations(false)
        .shadow(true)
        .visible(false)
        .background_color(bg)
        .build()
    {
        Ok(w) => w,
        Err(e) => {
            eprintln!("[main] create failed: {e}");
            return Err(e);
        }
    };

    configure_main_window(app, &win, show);
    Ok(win)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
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
                    let lock_sc = Shortcut::new(
                        Some(Modifiers::CONTROL | Modifiers::SHIFT),
                        Code::KeyL,
                    );
                    if shortcut == &focus_sc {
                        let app_bg = app.clone();
                        std::thread::spawn(move || {
                            engine::toggle_focus_shortcut(&app_bg);
                        });
                    } else if shortcut == &toggle_sc {
                        let app_bg = app.clone();
                        std::thread::spawn(move || {
                            commands::toggle_main_window(&app_bg);
                        });
                    } else if shortcut == &lock_sc {
                        let app_bg = app.clone();
                        std::thread::spawn(move || {
                            engine::toggle_floating_locked(&app_bg, true);
                        });
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            let migration_state = storage::prepare_legacy_electron_migration(&handle);
            let data_dir = storage::load_initial_data_dir(&handle);
            let saved = load_window_state_from_dir(&data_dir);
            app.manage(AppState::new(saved, data_dir.clone(), migration_state));
            app.manage(EngineHandle::new(data_dir));
            app.manage(media_control::MediaControlHandle::new());
            engine::seed_initial_caches(&handle);

            if let Some(win) = app.get_webview_window("main") {
                configure_main_window(&handle, &win, true);
            } else {
                let _ = create_main_window(&handle, true);
            }

            let _ = tray::init_tray(&handle);

            let sc_focus = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyF);
            let sc_toggle = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);
            let sc_lock = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyL);
            let _ = app.global_shortcut().register(sc_focus);
            let _ = app.global_shortcut().register(sc_toggle);
            let _ = app.global_shortcut().register(sc_lock);

            engine::spawn_engine_loop(handle.clone());
            media_control::spawn_media_worker(handle.clone());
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
            commands::set_floating_hit_rects,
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
            commands::sync_engine_context,
            commands::get_engine_snapshot,
            commands::drain_engine_commits,
            commands::ack_engine_commits,
            commands::engine_start_focus,
            commands::engine_pause_focus,
            commands::engine_resume_focus,
            commands::engine_extend_focus,
            commands::engine_set_focus_note,
            commands::engine_set_focus_tasks,
            commands::engine_finish_focus,
            commands::engine_cancel_focus,
            commands::engine_start_break,
            commands::engine_extend_break,
            commands::engine_skip_break,
            commands::engine_dismiss_banner,
            commands::engine_dismiss_ending_soon,
            commands::engine_dismiss_break_completed,
            commands::engine_confirm_next_focus,
            commands::engine_snooze_schedule,
            commands::media_get_state,
            commands::media_control_action,
            commands::engine_reset_runtime,
            commands::storage_get_info,
            commands::storage_read_db,
            commands::storage_write_db,
            commands::storage_migrate,
            commands::storage_finalize_legacy_migration,
            commands::storage_open_dir,
        ])
        .build(tauri::generate_context!())
        .expect("error while building TimeRecoder");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<AppState>();
            if !state.is_quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}
