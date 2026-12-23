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
    use std::sync::OnceLock;
    use tauri::{AppHandle, Emitter};
    use windows_sys::Win32::Foundation::{CloseHandle, LPARAM, LRESULT, POINT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, WTSUnRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClassLongPtrW, GetCursorPos,
        GetForegroundWindow, GetMessageW, GetWindowLongPtrW, GetWindowTextW,
        GetWindowThreadProcessId, RegisterClassW, SetClassLongPtrW, SetWindowLongPtrW,
        SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW, CS_VREDRAW, GCL_STYLE, GWL_STYLE,
        HWND_MESSAGE, MSG, PBT_APMRESUMEAUTOMATIC, PBT_APMSUSPEND, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNOACTIVATE, WM_POWERBROADCAST,
        WM_WTSSESSION_CHANGE, WNDCLASSW, WS_CLIPCHILDREN, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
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
    use tauri::AppHandle;

    pub fn get_active_window_info() -> ActiveWindowInfo {
        ActiveWindowInfo::default()
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }

    pub fn show_window_no_activate(_hwnd: isize) {}

    pub fn enable_flicker_free_resize(_hwnd: isize) {}

    pub fn spawn_power_listener(_app: AppHandle) {}
}

pub use imp::{
    enable_flicker_free_resize, get_active_window_info, get_cursor_pos, show_window_no_activate,
    spawn_power_listener,
};
