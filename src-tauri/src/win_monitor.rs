use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindowInfo {
    pub app: String,
    pub title: String,
    pub idle_sec: u32,
}

impl Default for ActiveWindowInfo {
    fn default() -> Self {
        Self {
            app: String::new(),
            title: String::new(),
            idle_sec: 0,
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::ActiveWindowInfo;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
    use windows_sys::Win32::Foundation::{CloseHandle, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::System::Threading::{
        GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, GetLastInputInfo, LASTINPUTINFO, VK_LBUTTON, VK_RBUTTON,
    };
    use windows_sys::Win32::UI::Shell::{
        DefSubclassProc, GetWindowSubclass, RemoveWindowSubclass, SetWindowSubclass,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowExW, GetClassLongPtrW,
        GetCursorPos, GetForegroundWindow, GetMessageW, GetWindowLongPtrW, GetWindowTextW,
        GetWindowThreadProcessId, IsWindow, KillTimer, PostMessageW, RegisterClassW,
        SetClassLongPtrW, SetTimer, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        TranslateMessage, CS_HREDRAW, CS_VREDRAW, GCL_STYLE, GWL_STYLE, HWND_MESSAGE, MSG,
        PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, SIZE_MAXIMIZED, SIZE_MINIMIZED, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WM_APP,
        WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_POWERBROADCAST,
        WM_SIZE, WM_TIMER, WM_WTSSESSION_CHANGE, WNDCLASSW, WS_CLIPCHILDREN, WTS_SESSION_LOCK,
        WTS_SESSION_UNLOCK,
    };

    static POWER_APP: OnceLock<AppHandle> = OnceLock::new();

    pub fn get_active_window_info() -> ActiveWindowInfo {
        unsafe {
            let hwnd = GetForegroundWindow();
            let mut app = String::new();
            let mut title = String::new();

            if !hwnd.is_null() {
                let mut pid: u32 = 0;
                GetWindowThreadProcessId(hwnd, &mut pid);
                if pid > 0 {
                    let h_proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    if !h_proc.is_null() {
                        let mut buf = [0u16; 1024];
                        let mut size = buf.len() as u32;
                        if QueryFullProcessImageNameW(h_proc, 0, buf.as_mut_ptr(), &mut size) != 0
                            && size > 0
                        {
                            let full = String::from_utf16_lossy(&buf[..size as usize]);
                            let file = full
                                .rsplit(['\\', '/'])
                                .next()
                                .unwrap_or(full.as_str());
                            let stripped = if file.len() > 4
                                && file[file.len() - 4..].eq_ignore_ascii_case(".exe")
                            {
                                &file[..file.len() - 4]
                            } else {
                                file
                            };
                            app = stripped.to_string();
                        }
                        CloseHandle(h_proc);
                    }
                }

                let mut tbuf = [0u16; 512];
                let tlen = GetWindowTextW(hwnd, tbuf.as_mut_ptr(), tbuf.len() as i32);
                if tlen > 0 {
                    title = String::from_utf16_lossy(&tbuf[..tlen as usize]);
                }
            }

            let mut idle_sec: u32 = 0;
            let mut lii = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };
            if GetLastInputInfo(&mut lii) != 0 {
                let elapsed_ms = GetTickCount().wrapping_sub(lii.dwTime);
                idle_sec = elapsed_ms / 1000;
            }

            ActiveWindowInfo {
                app,
                title,
                idle_sec,
            }
        }
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt) != 0 {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    pub fn is_mouse_button_down() -> bool {
        unsafe {
            (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0
                || (GetAsyncKeyState(VK_RBUTTON as i32) as u16 & 0x8000) != 0
        }
    }

    pub fn show_window_no_activate(hwnd: isize) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            ShowWindow(hwnd as *mut c_void, SW_SHOWNOACTIVATE);
        }
    }

    pub fn enable_flicker_free_resize(hwnd: isize) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            let h = hwnd as *mut c_void;
            let style = GetWindowLongPtrW(h, GWL_STYLE);
            let next_style = style | (WS_CLIPCHILDREN as isize);
            let mut changed = false;
            if next_style != style {
                SetWindowLongPtrW(h, GWL_STYLE, next_style);
                changed = true;
            }
            let class_style = GetClassLongPtrW(h, GCL_STYLE);
            let strip = (CS_HREDRAW | CS_VREDRAW) as usize;
            let next_class_style = class_style & !strip;
            if next_class_style != class_style {
                SetClassLongPtrW(h, GCL_STYLE, next_class_style as isize);
                changed = true;
            }
            if changed {
                SetWindowPos(
                    h,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            let wry_class: Vec<u16> = "WRY_WEBVIEW\0".encode_utf16().collect();
            let wry_hwnd = FindWindowExW(
                h,
                std::ptr::null_mut(),
                wry_class.as_ptr(),
                std::ptr::null(),
            );
            if !wry_hwnd.is_null() {
                let wry_cs = GetClassLongPtrW(wry_hwnd, GCL_STYLE);
                let next_wry_cs = wry_cs & !strip;
                if next_wry_cs != wry_cs {
                    SetClassLongPtrW(wry_hwnd, GCL_STYLE, next_wry_cs as isize);
                }
            }
        }
    }

    pub fn set_window_bounds_atomic(hwnd: isize, x: i32, y: i32, width: i32, height: i32) {
        if hwnd == 0 || width <= 0 || height <= 0 {
            return;
        }
        unsafe {
            SetWindowPos(
                hwnd as *mut c_void,
                std::ptr::null_mut(),
                x,
                y,
                width,
                height,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }

    pub fn disable_webview2_non_client_regions(win: &WebviewWindow) {
        let _ = win.with_webview(|wv| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings9;
            use windows_core::Interface;
            if let Ok(core) = wv.controller().CoreWebView2() {
                if let Ok(settings) = core.Settings() {
                    if let Ok(settings9) = settings.cast::<ICoreWebView2Settings9>() {
                        let _ = settings9.SetIsNonClientRegionSupportEnabled(false);
                    }
                }
            }
        });
    }

    pub fn sync_webview_visibility(win: &WebviewWindow, visible: bool) {
        let _ = win.with_webview(move |wv| unsafe {
            let _ = wv.controller().SetIsVisible(visible);
        });
    }

    const RESIZE_SUBCLASS_ID: usize = 0x5452_5253;
    const RESIZE_COALESCE_TIMER_ID: usize = 0x5452_5254;
    const MOVE_COALESCE_TIMER_ID: usize = 0x5452_5255;
    const WM_APP_SYNC_MAIN_VIS: u32 = WM_APP + 0x54;

    static FLOATING_IN_SIZE_MOVE: AtomicBool = AtomicBool::new(false);

    pub fn is_floating_in_size_move() -> bool {
        FLOATING_IN_SIZE_MOVE.load(Ordering::Relaxed)
    }

    fn next_resize_cooldown_ms(dt: Duration) -> u64 {
        let dt_ms = dt.as_millis() as u64;
        if dt_ms > 25 {
            (dt_ms * 2).clamp(90, 160)
        } else {
            64
        }
    }

    struct SmoothResizeState {
        app: AppHandle,
        is_floating: bool,
        in_size_move: bool,
        last_wparam: usize,
        last_forwarded_at: Option<Instant>,
        cooldown: Duration,
        pending_size: Option<(WPARAM, LPARAM)>,
        size_timer_armed: bool,
        last_move_at: Option<Instant>,
        pending_move: Option<(WPARAM, LPARAM)>,
        move_timer_armed: bool,
        forwarding: bool,
    }

    unsafe extern "system" fn smooth_resize_subclass_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uid_subclass: usize,
        dw_ref_data: usize,
    ) -> LRESULT {
        let st = dw_ref_data as *mut SmoothResizeState;
        if st.is_null() {
            return DefSubclassProc(hwnd, msg, wparam, lparam);
        }
        match msg {
            WM_ENTERSIZEMOVE => {
                (*st).in_size_move = true;
                let is_float = (*st).is_floating;
                let app_clone = if !is_float {
                    Some((*st).app.clone())
                } else {
                    None
                };
                if is_float {
                    FLOATING_IN_SIZE_MOVE.store(true, Ordering::Relaxed);
                } else if let Some(app) = app_clone {
                    let _ = app.emit_to("main", "window-sizemove", true);
                }
                DefSubclassProc(hwnd, msg, wparam, lparam)
            }
            WM_MOVING => {
                // Skip wry's synchronous NotifyParentWindowPositionChanged() COM IPC storm while dragging
                1
            }
            WM_MOVE => {
                if (*st).in_size_move || (*st).forwarding {
                    (*st).pending_move = Some((wparam, lparam));
                    return 0;
                }
                let ready = (*st)
                    .last_move_at
                    .map(|t| t.elapsed() >= Duration::from_millis(32))
                    .unwrap_or(true);
                if ready {
                    if (*st).move_timer_armed {
                        KillTimer(hwnd, MOVE_COALESCE_TIMER_ID);
                        (*st).move_timer_armed = false;
                    }
                    (*st).pending_move = None;
                    (*st).last_move_at = Some(Instant::now());
                    DefSubclassProc(hwnd, msg, wparam, lparam)
                } else {
                    (*st).pending_move = Some((wparam, lparam));
                    if !(*st).move_timer_armed {
                        SetTimer(hwnd, MOVE_COALESCE_TIMER_ID, 32, None);
                        (*st).move_timer_armed = true;
                    }
                    0
                }
            }
            WM_SIZE => {
                let prev_wp = (*st).last_wparam;
                let vis_transition = if !(*st).is_floating {
                    super::compute_minimized_visibility_transition(
                        prev_wp,
                        wparam,
                        SIZE_MINIMIZED as usize,
                    )
                } else {
                    None
                };
                if wparam == SIZE_MINIMIZED as usize {
                    if (*st).size_timer_armed {
                        KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                        (*st).size_timer_armed = false;
                    }
                    (*st).pending_size = None;
                    (*st).last_wparam = wparam;
                    if vis_transition == Some(false) {
                        PostMessageW(hwnd, WM_APP_SYNC_MAIN_VIS, 0, 0);
                    }
                    return DefSubclassProc(hwnd, msg, wparam, lparam);
                }
                if vis_transition == Some(true) {
                    PostMessageW(hwnd, WM_APP_SYNC_MAIN_VIS, 1, 0);
                }
                if (*st).forwarding {
                    (*st).pending_size = Some((wparam, lparam));
                    if !(*st).size_timer_armed {
                        SetTimer(hwnd, RESIZE_COALESCE_TIMER_ID, 20, None);
                        (*st).size_timer_armed = true;
                    }
                    return 0;
                }
                (*st).last_wparam = wparam;
                let is_state_change = wparam == SIZE_MAXIMIZED as usize
                    || prev_wp == SIZE_MAXIMIZED as usize
                    || prev_wp == SIZE_MINIMIZED as usize;
                if is_state_change {
                    if (*st).size_timer_armed {
                        KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                        (*st).size_timer_armed = false;
                    }
                    (*st).pending_size = None;
                    (*st).forwarding = true;
                    let res = DefSubclassProc(hwnd, msg, wparam, lparam);
                    (*st).forwarding = false;
                    (*st).last_forwarded_at = Some(Instant::now());
                    (*st).cooldown = Duration::from_millis(64);
                    return res;
                }
                // Check elapsed directly without !size_timer_armed so WM_MOUSEMOVE cannot starve WM_TIMER
                let elapsed = (*st).last_forwarded_at.map(|t| t.elapsed());
                let ready = elapsed.map(|e| e >= (*st).cooldown).unwrap_or(true);
                if ready {
                    if (*st).size_timer_armed {
                        KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                        (*st).size_timer_armed = false;
                    }
                    (*st).pending_size = None;
                    (*st).forwarding = true;
                    let t0 = Instant::now();
                    let res = DefSubclassProc(hwnd, msg, wparam, lparam);
                    let dt = t0.elapsed();
                    (*st).forwarding = false;
                    let cd_ms = next_resize_cooldown_ms(dt);
                    (*st).cooldown = Duration::from_millis(cd_ms);
                    (*st).last_forwarded_at = Some(Instant::now());
                    if (*st).pending_size.is_some() && !(*st).size_timer_armed {
                        SetTimer(hwnd, RESIZE_COALESCE_TIMER_ID, cd_ms as u32, None);
                        (*st).size_timer_armed = true;
                    }
                    res
                } else {
                    (*st).pending_size = Some((wparam, lparam));
                    if !(*st).size_timer_armed {
                        let rem = elapsed
                            .map(|e| (*st).cooldown.saturating_sub(e))
                            .unwrap_or((*st).cooldown)
                            .as_millis()
                            .clamp(24, 160) as u32;
                        SetTimer(hwnd, RESIZE_COALESCE_TIMER_ID, rem, None);
                        (*st).size_timer_armed = true;
                    }
                    0
                }
            }
            WM_TIMER if wparam == RESIZE_COALESCE_TIMER_ID => {
                if (*st).forwarding {
                    return 0;
                }
                KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                (*st).size_timer_armed = false;
                if let Some((wp, lp)) = (*st).pending_size.take() {
                    (*st).forwarding = true;
                    let t0 = Instant::now();
                    let _ = DefSubclassProc(hwnd, WM_SIZE, wp, lp);
                    let dt = t0.elapsed();
                    (*st).forwarding = false;
                    let cd_ms = next_resize_cooldown_ms(dt);
                    (*st).cooldown = Duration::from_millis(cd_ms);
                    (*st).last_forwarded_at = Some(Instant::now());
                    if (*st).pending_size.is_some() && !(*st).size_timer_armed {
                        SetTimer(hwnd, RESIZE_COALESCE_TIMER_ID, cd_ms as u32, None);
                        (*st).size_timer_armed = true;
                    }
                }
                0
            }
            WM_TIMER if wparam == MOVE_COALESCE_TIMER_ID => {
                if (*st).forwarding {
                    return 0;
                }
                KillTimer(hwnd, MOVE_COALESCE_TIMER_ID);
                (*st).move_timer_armed = false;
                if let Some((wp, lp)) = (*st).pending_move.take() {
                    (*st).last_move_at = Some(Instant::now());
                    let _ = DefSubclassProc(hwnd, WM_MOVE, wp, lp);
                }
                0
            }
            WM_APP_SYNC_MAIN_VIS => {
                if !(*st).is_floating {
                    let app_clone = (*st).app.clone();
                    if let Some(win) = app_clone.get_webview_window("main") {
                        let is_min = win.is_minimized().unwrap_or(false);
                        let is_vis = win.is_visible().unwrap_or(true);
                        let should_render = is_vis && !is_min;
                        sync_webview_visibility(&win, should_render);
                        let _ = app_clone.emit_to("main", "window-visibility", should_render);
                    }
                }
                0
            }
            WM_EXITSIZEMOVE => {
                (*st).in_size_move = false;
                let is_float = (*st).is_floating;
                if (*st).size_timer_armed {
                    KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                    (*st).size_timer_armed = false;
                }
                if (*st).move_timer_armed {
                    KillTimer(hwnd, MOVE_COALESCE_TIMER_ID);
                    (*st).move_timer_armed = false;
                }
                if !(*st).forwarding {
                    if let Some((wp, lp)) = (*st).pending_size.take() {
                        (*st).forwarding = true;
                        let _ = DefSubclassProc(hwnd, WM_SIZE, wp, lp);
                        (*st).forwarding = false;
                        (*st).last_forwarded_at = Some(Instant::now());
                    }
                    if let Some((wp, lp)) = (*st).pending_move.take() {
                        (*st).last_move_at = Some(Instant::now());
                        let _ = DefSubclassProc(hwnd, WM_MOVE, wp, lp);
                    }
                }
                (*st).cooldown = Duration::from_millis(64);
                let res = DefSubclassProc(hwnd, msg, wparam, lparam);
                let app_clone = (*st).app.clone();
                if is_float {
                    FLOATING_IN_SIZE_MOVE.store(false, Ordering::Relaxed);
                    crate::floating::on_floating_native_drag_end(&app_clone);
                } else {
                    let _ = app_clone.emit_to("main", "window-sizemove", false);
                }
                res
            }
            WM_NCDESTROY => {
                if (*st).is_floating {
                    FLOATING_IN_SIZE_MOVE.store(false, Ordering::Relaxed);
                }
                if (*st).size_timer_armed {
                    KillTimer(hwnd, RESIZE_COALESCE_TIMER_ID);
                }
                if (*st).move_timer_armed {
                    KillTimer(hwnd, MOVE_COALESCE_TIMER_ID);
                }
                RemoveWindowSubclass(
                    hwnd,
                    Some(smooth_resize_subclass_proc),
                    RESIZE_SUBCLASS_ID,
                );
                let res = DefSubclassProc(hwnd, msg, wparam, lparam);
                drop(Box::from_raw(st));
                res
            }
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }

    fn install_smooth_resize_subclass_on_owner_thread(
        hwnd: isize,
        app: AppHandle,
        is_floating: bool,
    ) {
        if hwnd == 0 {
            return;
        }
        unsafe {
            let h = hwnd as *mut c_void;
            if IsWindow(h) == 0 {
                return;
            }
            let mut existing: usize = 0;
            if GetWindowSubclass(
                h,
                Some(smooth_resize_subclass_proc),
                RESIZE_SUBCLASS_ID,
                &mut existing,
            ) != 0
            {
                return;
            }
            let st = Box::into_raw(Box::new(SmoothResizeState {
                app,
                is_floating,
                in_size_move: false,
                last_wparam: 0,
                last_forwarded_at: None,
                cooldown: Duration::from_millis(64),
                pending_size: None,
                size_timer_armed: false,
                last_move_at: None,
                pending_move: None,
                move_timer_armed: false,
                forwarding: false,
            }));
            if SetWindowSubclass(
                h,
                Some(smooth_resize_subclass_proc),
                RESIZE_SUBCLASS_ID,
                st as usize,
            ) == 0
            {
                drop(Box::from_raw(st));
            }
        }
    }

    pub fn install_smooth_resize_subclass(hwnd: isize, app: AppHandle, is_floating: bool) {
        if hwnd == 0 {
            return;
        }
        let on_owner_thread = unsafe {
            let mut pid: u32 = 0;
            let owner_tid = GetWindowThreadProcessId(hwnd as *mut c_void, &mut pid);
            owner_tid != 0 && owner_tid == GetCurrentThreadId()
        };
        if on_owner_thread {
            install_smooth_resize_subclass_on_owner_thread(hwnd, app, is_floating);
        } else {
            let app_mt = app.clone();
            let _ = app.run_on_main_thread(move || {
                install_smooth_resize_subclass_on_owner_thread(hwnd, app_mt, is_floating);
            });
        }
    }

    unsafe extern "system" fn power_wndproc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let evt = match msg {
            WM_POWERBROADCAST => match wparam as u32 {
                PBT_APMSUSPEND => Some("suspend"),
                PBT_APMRESUMEAUTOMATIC => Some("resume"),
                _ => None,
            },
            WM_WTSSESSION_CHANGE => match wparam as u32 {
                WTS_SESSION_LOCK => Some("lock-screen"),
                WTS_SESSION_UNLOCK => Some("unlock-screen"),
                _ => None,
            },
            _ => None,
        };
        if let Some(name) = evt {
            if let Some(app) = POWER_APP.get() {
                if name == "suspend" || name == "lock-screen" {
                    let app_flush = app.clone();
                    std::thread::spawn(move || {
                        crate::engine::flush_for_power_event(&app_flush);
                    });
                } else if name == "resume" || name == "unlock-screen" {
                    let app_wake = app.clone();
                    std::thread::spawn(move || {
                        crate::engine::wake_and_resync(&app_wake);
                        crate::media_control::wake(&app_wake);
                    });
                }
                let _ = app.emit_to("main", "system-power", name);
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn spawn_power_listener(app: AppHandle) {
        let _ = POWER_APP.set(app);
        std::thread::Builder::new()
            .name("tr-power-listener".to_string())
            .spawn(|| unsafe {
                let class_name: Vec<u16> = "TimeRecoderPowerListener\0".encode_utf16().collect();
                let h_instance = GetModuleHandleW(std::ptr::null());
                let wc = WNDCLASSW {
                    style: 0,
                    lpfnWndProc: Some(power_wndproc),
                    cbClsExtra: 0,
                    cbWndExtra: 0,
                    hInstance: h_instance,
                    hIcon: std::ptr::null_mut(),
                    hCursor: std::ptr::null_mut(),
                    hbrBackground: std::ptr::null_mut(),
                    lpszMenuName: std::ptr::null(),
                    lpszClassName: class_name.as_ptr(),
                };
                RegisterClassW(&wc);
                let hwnd = CreateWindowExW(
                    0,
                    class_name.as_ptr(),
                    class_name.as_ptr(),
                    0,
                    0,
                    0,
                    0,
                    0,
                    HWND_MESSAGE,
                    std::ptr::null_mut(),
                    h_instance,
                    std::ptr::null(),
                );
                if hwnd.is_null() {
                    return;
                }
                let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = WTSUnRegisterSessionNotification(hwnd);
            })
            .ok();
    }
}

#[cfg(not(windows))]
mod imp {
    use super::ActiveWindowInfo;
    use tauri::{AppHandle, WebviewWindow};

    pub fn get_active_window_info() -> ActiveWindowInfo {
        ActiveWindowInfo::default()
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }

    pub fn is_mouse_button_down() -> bool {
        false
    }

    pub fn show_window_no_activate(_hwnd: isize) {}

    pub fn enable_flicker_free_resize(_hwnd: isize) {}

    pub fn set_window_bounds_atomic(_hwnd: isize, _x: i32, _y: i32, _width: i32, _height: i32) {}

    pub fn disable_webview2_non_client_regions(_win: &WebviewWindow) {}

    pub fn sync_webview_visibility(_win: &WebviewWindow, _visible: bool) {}

    pub fn install_smooth_resize_subclass(_hwnd: isize, _app: AppHandle, _is_floating: bool) {}

    pub fn is_floating_in_size_move() -> bool {
        false
    }

    pub fn spawn_power_listener(_app: AppHandle) {}
}

pub fn compute_minimized_visibility_transition(
    prev_wparam: usize,
    next_wparam: usize,
    size_minimized: usize,
) -> Option<bool> {
    if prev_wparam != size_minimized && next_wparam == size_minimized {
        Some(false)
    } else if prev_wparam == size_minimized && next_wparam != size_minimized {
        Some(true)
    } else {
        None
    }
}

pub use imp::{
    disable_webview2_non_client_regions, enable_flicker_free_resize, get_active_window_info,
    get_cursor_pos, install_smooth_resize_subclass, is_floating_in_size_move, is_mouse_button_down,
    set_window_bounds_atomic, show_window_no_activate, spawn_power_listener,
    sync_webview_visibility,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimized_visibility_transition_detects_minimize_and_restore_only() {
        const RESTORED: usize = 0;
        const MINIMIZED: usize = 1;
        const MAXIMIZED: usize = 2;

        // Entering minimized -> hide WebView2
        assert_eq!(
            compute_minimized_visibility_transition(RESTORED, MINIMIZED, MINIMIZED),
            Some(false)
        );
        assert_eq!(
            compute_minimized_visibility_transition(MAXIMIZED, MINIMIZED, MINIMIZED),
            Some(false)
        );
        // Staying minimized -> no duplicate event
        assert_eq!(
            compute_minimized_visibility_transition(MINIMIZED, MINIMIZED, MINIMIZED),
            None
        );
        // Leaving minimized -> restore WebView2 visibility
        assert_eq!(
            compute_minimized_visibility_transition(MINIMIZED, RESTORED, MINIMIZED),
            Some(true)
        );
        assert_eq!(
            compute_minimized_visibility_transition(MINIMIZED, MAXIMIZED, MINIMIZED),
            Some(true)
        );
        // Normal resize / maximize / restore between visible states -> no visibility toggle
        assert_eq!(
            compute_minimized_visibility_transition(RESTORED, RESTORED, MINIMIZED),
            None
        );
        assert_eq!(
            compute_minimized_visibility_transition(RESTORED, MAXIMIZED, MINIMIZED),
            None
        );
        assert_eq!(
            compute_minimized_visibility_transition(MAXIMIZED, RESTORED, MINIMIZED),
            None
        );
    }
}
