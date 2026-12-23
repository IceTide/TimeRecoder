use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const MAX_THUMBNAIL_BYTES: u64 = 512 * 1024;
const WINDOWS_EPOCH_OFFSET_TICKS: i64 = 116_444_736_000_000_000;
const TICKS_PER_SEC: f64 = 10_000_000.0;
const TICKS_PER_MS: i64 = 10_000;
const MAX_EXTRAPOLATE_MS: i64 = 6 * 3600 * 1000;
const SEEK_EMIT_THRESHOLD_SEC: f64 = 2.5;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSessionOption {
    pub id: String,
    pub app_name: String,
    pub title: String,
    pub playing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaStatePayload {
    pub supported: bool,
    pub has_session: bool,
    pub playing: bool,
    pub status: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub source_app_id: String,
    pub source_app_name: String,
    pub thumbnail: Option<String>,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub sampled_at_ms: i64,
    pub can_play_pause: bool,
    pub can_next: bool,
    pub can_previous: bool,
    pub sessions: Vec<MediaSessionOption>,
}

impl MediaStatePayload {
    pub fn empty(supported: bool) -> Self {
        Self {
            supported,
            has_session: false,
            playing: false,
            status: "idle".to_string(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            source_app_id: String::new(),
            source_app_name: String::new(),
            thumbnail: None,
            position_sec: 0.0,
            duration_sec: 0.0,
            sampled_at_ms: 0,
            can_play_pause: false,
            can_next: false,
            can_previous: false,
            sessions: Vec::new(),
        }
    }
}

#[derive(Debug)]
enum MediaCmd {
    Wake,
    Refresh,
    Action {
        action: String,
        app_id: Option<String>,
    },
    AutoPlayForFocus,
    AutoPauseIfStartedByFocus,
}

pub struct MediaControlHandle {
    tx: Mutex<Option<Sender<MediaCmd>>>,
    latest: Arc<Mutex<MediaStatePayload>>,
}

impl MediaControlHandle {
    pub fn new() -> Self {
        Self {
            tx: Mutex::new(None),
            latest: Arc::new(Mutex::new(MediaStatePayload::empty(cfg!(windows)))),
        }
    }
}

fn send_cmd(app: &AppHandle, cmd: MediaCmd) -> bool {
    let handle = app.state::<MediaControlHandle>();
    let tx = handle.tx.lock().unwrap().clone();
    if let Some(sender) = tx {
        sender.send(cmd).is_ok()
    } else {
        false
    }
}

pub fn get_state(app: &AppHandle) -> MediaStatePayload {
    let handle = app.state::<MediaControlHandle>();
    let snapshot = handle.latest.lock().unwrap().clone();
    let _ = send_cmd(app, MediaCmd::Refresh);
    snapshot
}

pub fn dispatch_action(app: &AppHandle, action: &str, app_id: Option<String>) -> bool {
    let normalized = action.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "toggle" | "play" | "pause" | "next" | "previous" | "select-session" | "refresh" => {
            send_cmd(
                app,
                MediaCmd::Action {
                    action: normalized,
                    app_id,
                },
            )
        }
        _ => false,
    }
}

pub fn auto_play_for_focus(app: &AppHandle) {
    let _ = send_cmd(app, MediaCmd::AutoPlayForFocus);
}

pub fn auto_pause_if_started_by_focus(app: &AppHandle) {
    let _ = send_cmd(app, MediaCmd::AutoPauseIfStartedByFocus);
}

pub fn wake(app: &AppHandle) {
    let _ = send_cmd(app, MediaCmd::Wake);
}

pub fn spawn_media_worker(app: AppHandle) {
    let (tx, rx) = mpsc::channel::<MediaCmd>();
    let tx_events = tx.clone();
    let latest = {
        let handle = app.state::<MediaControlHandle>();
        *handle.tx.lock().unwrap() = Some(tx);
        handle.latest.clone()
    };

    #[cfg(windows)]
    {
        let _ = std::thread::Builder::new()
            .name("media-control-worker".to_string())
            .spawn(move || win_worker::run(app, rx, tx_events, latest));
    }

    #[cfg(not(windows))]
    {
        let _ = (app, rx, tx_events, latest);
    }
}

// =========================================================================
// Pure helpers (cross-platform & unit-tested)
// =========================================================================

pub fn format_source_app_name(app_id: &str) -> String {
    let raw = app_id.trim();
    if raw.is_empty() {
        return "系统媒体".to_string();
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("cloudmusic") || lower.contains("netease") {
        return "网易云音乐".to_string();
    }
    if lower.contains("qqmusic") {
        return "QQ音乐".to_string();
    }
    if lower.contains("kugou") {
        return "酷狗音乐".to_string();
    }
    if lower.contains("kwmusic") {
        return "酷我音乐".to_string();
    }
    if lower.contains("spotify") {
        return "Spotify".to_string();
    }
    if lower.contains("applemusic") || lower.contains("apple music") {
        return "Apple Music".to_string();
    }
    if lower.contains("yesplaymusic") {
        return "YesPlayMusic".to_string();
    }
    if lower.contains("lx-music") || lower.contains("lxmusic") {
        return "落雪音乐".to_string();
    }
    if lower.contains("listen1") {
        return "Listen 1".to_string();
    }
    if lower.contains("sodamusic") || lower.contains("qishuimusic") {
        return "汽水音乐".to_string();
    }
    if lower.contains("msedge") {
        return "Edge".to_string();
    }
    if lower.contains("chrome") {
        return "Chrome".to_string();
    }
    if lower.contains("firefox") {
        return "Firefox".to_string();
    }
    if lower.contains("brave") {
        return "Brave".to_string();
    }
    if lower.contains("potplayer") {
        return "PotPlayer".to_string();
    }
    if lower.contains("foobar2000") {
        return "foobar2000".to_string();
    }
    if lower.contains("vlc") {
        return "VLC".to_string();
    }
    if lower.contains("zunemusic") {
        return "媒体播放器".to_string();
    }
    if lower.contains("bilibili") {
        return "哔哩哔哩".to_string();
    }

    let base = raw.rsplit(['\\', '/']).next().unwrap_or(raw);
    let before_bang = base.split('!').next().unwrap_or(base);
    let before_pkg = if before_bang.contains('_') && before_bang.contains('.') {
        before_bang.split('_').next().unwrap_or(before_bang)
    } else {
        before_bang
    };
    let trimmed = before_pkg
        .strip_suffix(".exe")
        .or_else(|| before_pkg.strip_suffix(".EXE"))
        .unwrap_or(before_pkg)
        .trim();
    let tail = if trimmed.contains('.') {
        trimmed.rsplit('.').next().unwrap_or(trimmed).trim()
    } else {
        trimmed
    };
    if tail.is_empty() {
        "系统媒体".to_string()
    } else {
        tail.to_string()
    }
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn detect_image_mime(content_type: &str, bytes: &[u8]) -> &'static str {
    let ct = content_type.trim().to_ascii_lowercase();
    if ct.contains("png") {
        return "image/png";
    }
    if ct.contains("jpeg") || ct.contains("jpg") {
        return "image/jpeg";
    }
    if ct.contains("webp") {
        return "image/webp";
    }
    if ct.contains("gif") {
        return "image/gif";
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        return "image/png";
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return "image/jpeg";
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return "image/gif";
    }
    "image/png"
}

pub fn compute_timeline_position(
    start_ticks: i64,
    end_ticks: i64,
    pos_ticks: i64,
    last_updated_universal_time: i64,
    playing: bool,
    now_ms: i64,
) -> (f64, f64) {
    let duration_ticks = end_ticks.saturating_sub(start_ticks);
    if duration_ticks <= 0 {
        return (0.0, 0.0);
    }
    let duration_sec = (duration_ticks as f64) / TICKS_PER_SEC;
    let base_pos_ticks = pos_ticks.saturating_sub(start_ticks).max(0);
    let mut pos_sec = (base_pos_ticks as f64) / TICKS_PER_SEC;

    if playing && last_updated_universal_time > WINDOWS_EPOCH_OFFSET_TICKS {
        let last_updated_ms =
            (last_updated_universal_time - WINDOWS_EPOCH_OFFSET_TICKS) / TICKS_PER_MS;
        let delta_ms = now_ms - last_updated_ms;
        if delta_ms.abs() <= MAX_EXTRAPOLATE_MS {
            pos_sec += (delta_ms as f64) / 1000.0;
        }
    }

    (pos_sec.clamp(0.0, duration_sec), duration_sec)
}

pub fn should_emit_media_update(prev: &MediaStatePayload, next: &MediaStatePayload) -> bool {
    if prev.supported != next.supported
        || prev.has_session != next.has_session
        || prev.playing != next.playing
        || prev.status != next.status
        || prev.title != next.title
        || prev.artist != next.artist
        || prev.album != next.album
        || prev.source_app_id != next.source_app_id
        || prev.source_app_name != next.source_app_name
        || prev.thumbnail != next.thumbnail
        || prev.can_play_pause != next.can_play_pause
        || prev.can_next != next.can_next
        || prev.can_previous != next.can_previous
        || prev.sessions != next.sessions
        || (prev.duration_sec - next.duration_sec).abs() >= 0.5
    {
        return true;
    }

    if !next.has_session || next.duration_sec <= 0.0 {
        return false;
    }

    let expected_pos = if prev.playing && prev.sampled_at_ms > 0 && next.sampled_at_ms >= prev.sampled_at_ms {
        let elapsed_sec = ((next.sampled_at_ms - prev.sampled_at_ms) as f64) / 1000.0;
        (prev.position_sec + elapsed_sec).clamp(0.0, next.duration_sec)
    } else {
        prev.position_sec
    };

    (next.position_sec - expected_pos).abs() >= SEEK_EMIT_THRESHOLD_SEC
}

// =========================================================================
// Windows WinRT SMTC worker thread (MTA COM apartment)
// =========================================================================

#[cfg(windows)]
mod win_worker {
    use super::*;
    use crate::floating::FLOATING_LABEL;
    use tauri::Emitter;
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession as SmtcSession,
        GlobalSystemMediaTransportControlsSessionManager as SmtcManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
    };
    use windows::Storage::Streams::DataReader;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    struct ComGuard(bool);

    impl ComGuard {
        fn init_mta() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            Self(hr.is_ok())
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct SessionSubscription {
        app_id: String,
        session: SmtcSession,
        media_token: Option<i64>,
        playback_token: Option<i64>,
        timeline_token: Option<i64>,
    }

    impl SessionSubscription {
        fn detach(self) {
            if let Some(tok) = self.media_token {
                let _ = self.session.RemoveMediaPropertiesChanged(tok);
            }
            if let Some(tok) = self.playback_token {
                let _ = self.session.RemovePlaybackInfoChanged(tok);
            }
            if let Some(tok) = self.timeline_token {
                let _ = self.session.RemoveTimelinePropertiesChanged(tok);
            }
        }
    }

    struct ThumbnailCache {
        key: Option<(String, String, String, String)>,
        data_url: Option<String>,
        retried_empty: bool,
    }

    impl ThumbnailCache {
        fn new() -> Self {
            Self {
                key: None,
                data_url: None,
                retried_empty: false,
            }
        }

        fn clear(&mut self) {
            self.key = None;
            self.data_url = None;
            self.retried_empty = false;
        }
    }

    fn now_ms() -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64
    }

    fn is_ui_visible(app: &AppHandle) -> bool {
        let main_vis = app
            .get_webview_window("main")
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let float_open = app.get_webview_window(FLOATING_LABEL).is_some();
        main_vis || float_open
    }

    fn emit_state(app: &AppHandle, payload: &MediaStatePayload) {
        if let Some(main) = app.get_webview_window("main") {
            if main.is_visible().unwrap_or(false) {
                let _ = app.emit_to("main", "media-state", payload);
            }
        }
        if app.get_webview_window(FLOATING_LABEL).is_some() {
            let _ = app.emit_to(FLOATING_LABEL, "media-state", payload);
        }
    }

    fn status_info(session: &SmtcSession) -> (String, bool, bool, bool, bool) {
        let Ok(info) = session.GetPlaybackInfo() else {
            return ("idle".to_string(), false, true, true, true);
        };
        let (status, playing) = match info.PlaybackStatus() {
            Ok(PlaybackStatus::Playing) => ("playing".to_string(), true),
            Ok(PlaybackStatus::Paused) => ("paused".to_string(), false),
            Ok(PlaybackStatus::Stopped) => ("stopped".to_string(), false),
            _ => ("idle".to_string(), false),
        };
        let (can_pp, can_next, can_prev) = match info.Controls() {
            Ok(ctrl) => {
                let pp = ctrl.IsPlayPauseToggleEnabled().unwrap_or(false)
                    || ctrl.IsPlayEnabled().unwrap_or(false)
                    || ctrl.IsPauseEnabled().unwrap_or(false);
                let next = ctrl.IsNextEnabled().unwrap_or(false);
                let prev = ctrl.IsPreviousEnabled().unwrap_or(false);
                (pp, next, prev)
            }
            Err(_) => (true, true, true),
        };
        (status, playing, can_pp, can_next, can_prev)
    }

    fn list_sessions(manager: &SmtcManager) -> Vec<(String, SmtcSession)> {
        let Ok(vec_view) = manager.GetSessions() else {
            return Vec::new();
        };
        let count = vec_view.Size().unwrap_or(0);
        let mut out = Vec::with_capacity(count as usize);
        for i in 0..count {
            if let Ok(session) = vec_view.GetAt(i) {
                let id = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                out.push((id, session));
            }
        }
        out
    }

    fn pick_session(
        manager: &SmtcManager,
        sessions: &[(String, SmtcSession)],
        preferred_app_id: &mut Option<String>,
    ) -> Option<(String, SmtcSession)> {
        if let Some(pref) = preferred_app_id.as_deref() {
            if let Some(found) = sessions.iter().find(|(id, _)| id == pref) {
                return Some(found.clone());
            }
            *preferred_app_id = None;
        }
        if let Ok(current) = manager.GetCurrentSession() {
            let id = current
                .SourceAppUserModelId()
                .map(|s| s.to_string())
                .unwrap_or_default();
            return Some((id, current));
        }
        if let Some(playing) = sessions.iter().find(|(_, s)| status_info(s).1) {
            return Some(playing.clone());
        }
        sessions.first().cloned()
    }

    fn read_thumbnail(
        props: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
    ) -> Option<String> {
        let thumb_ref = props.Thumbnail().ok()?;
        let stream = thumb_ref.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()?;
        if size == 0 || size > MAX_THUMBNAIL_BYTES {
            return None;
        }
        let content_type = stream.ContentType().map(|s| s.to_string()).unwrap_or_default();
        let input = stream.GetInputStreamAt(0).ok()?;
        let reader = DataReader::CreateDataReader(&input).ok()?;
        let loaded = reader.LoadAsync(size as u32).ok()?.join().ok()?;
        if loaded == 0 || (loaded as u64) > MAX_THUMBNAIL_BYTES {
            return None;
        }
        let mut buf = vec![0u8; loaded as usize];
        reader.ReadBytes(&mut buf).ok()?;
        let mime = detect_image_mime(&content_type, &buf);
        Some(format!("data:{mime};base64,{}", encode_base64(&buf)))
    }

    fn ensure_manager(
        manager: &mut Option<SmtcManager>,
        tx_events: &Sender<MediaCmd>,
    ) -> Option<SmtcManager> {
        if let Some(m) = manager.as_ref() {
            return Some(m.clone());
        }
        let op = SmtcManager::RequestAsync().ok()?;
        let m = op.join().ok()?;
        let tx1 = tx_events.clone();
        let _ = m.SessionsChanged(&TypedEventHandler::new(move |_, _| {
            let _ = tx1.send(MediaCmd::Refresh);
            Ok(())
        }));
        let tx2 = tx_events.clone();
        let _ = m.CurrentSessionChanged(&TypedEventHandler::new(move |_, _| {
            let _ = tx2.send(MediaCmd::Refresh);
            Ok(())
        }));
        *manager = Some(m.clone());
        Some(m)
    }

    fn sync_session_subscription(
        sub: &mut Option<SessionSubscription>,
        selected: Option<&(String, SmtcSession)>,
        tx_events: &Sender<MediaCmd>,
    ) {
        let Some((id, session)) = selected else {
            if let Some(prev) = sub.take() {
                prev.detach();
            }
            return;
        };
        if sub.as_ref().is_some_and(|s| s.app_id == *id) {
            return;
        }
        if let Some(prev) = sub.take() {
            prev.detach();
        }
        let tx1 = tx_events.clone();
        let media_token = session
            .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = tx1.send(MediaCmd::Refresh);
                Ok(())
            }))
            .ok();
        let tx2 = tx_events.clone();
        let playback_token = session
            .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
                let _ = tx2.send(MediaCmd::Refresh);
                Ok(())
            }))
            .ok();
        let tx3 = tx_events.clone();
        let timeline_token = session
            .TimelinePropertiesChanged(&TypedEventHandler::new(move |_, _| {
                let _ = tx3.send(MediaCmd::Refresh);
                Ok(())
            }))
            .ok();
        *sub = Some(SessionSubscription {
            app_id: id.clone(),
            session: session.clone(),
            media_token,
            playback_token,
            timeline_token,
        });
    }

    fn build_session_options(
        sessions: &[(String, SmtcSession)],
        selected_id: &str,
        selected_title: &str,
    ) -> Vec<MediaSessionOption> {
        let mut opts = Vec::with_capacity(sessions.len());
        for (id, session) in sessions {
            let (_, playing, _, _, _) = status_info(session);
            let title = if id == selected_id {
                selected_title.to_string()
            } else {
                session
                    .TryGetMediaPropertiesAsync()
                    .ok()
                    .and_then(|op| op.join().ok())
                    .and_then(|p| p.Title().ok())
                    .map(|t| t.to_string())
                    .unwrap_or_default()
            };
            opts.push(MediaSessionOption {
                id: id.clone(),
                app_name: format_source_app_name(id),
                title,
                playing,
            });
        }
        opts
    }

    fn query_state(
        manager: &mut Option<SmtcManager>,
        sub: &mut Option<SessionSubscription>,
        preferred_app_id: &mut Option<String>,
        thumb_cache: &mut ThumbnailCache,
        tx_events: &Sender<MediaCmd>,
    ) -> (MediaStatePayload, Option<SmtcSession>) {
        let Some(mgr) = ensure_manager(manager, tx_events) else {
            sync_session_subscription(sub, None, tx_events);
            thumb_cache.clear();
            return (MediaStatePayload::empty(true), None);
        };
        let sessions = list_sessions(&mgr);
        let selected = pick_session(&mgr, &sessions, preferred_app_id);
        sync_session_subscription(sub, selected.as_ref(), tx_events);

        let Some((app_id, session)) = selected else {
            thumb_cache.clear();
            return (MediaStatePayload::empty(true), None);
        };

        let (status, playing, can_pp, can_next, can_prev) = status_info(&session);
        let props_opt = session
            .TryGetMediaPropertiesAsync()
            .ok()
            .and_then(|op| op.join().ok());
        let (title, artist, album) = if let Some(props) = props_opt.as_ref() {
            (
                props.Title().map(|s| s.to_string()).unwrap_or_default(),
                props.Artist().map(|s| s.to_string()).unwrap_or_default(),
                props.AlbumTitle().map(|s| s.to_string()).unwrap_or_default(),
            )
        } else {
            (String::new(), String::new(), String::new())
        };

        let track_key = (app_id.clone(), title.clone(), artist.clone(), album.clone());
        let need_thumb = if thumb_cache.key.as_ref() != Some(&track_key) {
            thumb_cache.key = Some(track_key);
            thumb_cache.data_url = None;
            thumb_cache.retried_empty = false;
            true
        } else if thumb_cache.data_url.is_none() && !thumb_cache.retried_empty {
            thumb_cache.retried_empty = true;
            true
        } else {
            false
        };
        if need_thumb {
            if let Some(props) = props_opt.as_ref() {
                thumb_cache.data_url = read_thumbnail(props);
            }
        }

        let ts_now = now_ms();
        let (position_sec, duration_sec) = match session.GetTimelineProperties() {
            Ok(tl) => {
                let start_ticks = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
                let end_ticks = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
                let pos_ticks = tl.Position().map(|t| t.Duration).unwrap_or(0);
                let updated = tl.LastUpdatedTime().map(|d| d.UniversalTime).unwrap_or(0);
                compute_timeline_position(start_ticks, end_ticks, pos_ticks, updated, playing, ts_now)
            }
            Err(_) => (0.0, 0.0),
        };

        let session_opts = build_session_options(&sessions, &app_id, &title);
        let payload = MediaStatePayload {
            supported: true,
            has_session: true,
            playing,
            status,
            title,
            artist,
            album,
            source_app_name: format_source_app_name(&app_id),
            source_app_id: app_id,
            thumbnail: thumb_cache.data_url.clone(),
            position_sec,
            duration_sec,
            sampled_at_ms: ts_now,
            can_play_pause: can_pp,
            can_next,
            can_previous: can_prev,
            sessions: session_opts,
        };
        (payload, Some(session))
    }

    fn execute_playback_action(session: &SmtcSession, action: &str, currently_playing: bool) -> bool {
        match action {
            "toggle" => session
                .TryTogglePlayPauseAsync()
                .ok()
                .and_then(|op| op.join().ok())
                .unwrap_or(false),
            "play" => {
                if currently_playing {
                    return true;
                }
                let ok = session
                    .TryPlayAsync()
                    .ok()
                    .and_then(|op| op.join().ok())
                    .unwrap_or(false);
                if ok {
                    true
                } else {
                    session
                        .TryTogglePlayPauseAsync()
                        .ok()
                        .and_then(|op| op.join().ok())
                        .unwrap_or(false)
                }
            }
            "pause" => {
                if !currently_playing {
                    return true;
                }
                let ok = session
                    .TryPauseAsync()
                    .ok()
                    .and_then(|op| op.join().ok())
                    .unwrap_or(false);
                if ok {
                    true
                } else {
                    session
                        .TryTogglePlayPauseAsync()
                        .ok()
                        .and_then(|op| op.join().ok())
                        .unwrap_or(false)
                }
            }
            "next" => session
                .TrySkipNextAsync()
                .ok()
                .and_then(|op| op.join().ok())
                .unwrap_or(false),
            "previous" => session
                .TrySkipPreviousAsync()
                .ok()
                .and_then(|op| op.join().ok())
                .unwrap_or(false),
            _ => false,
        }
    }

    fn schedule_follow_up_refresh(pending_refreshes: &mut Vec<Instant>) {
        let now = Instant::now();
        pending_refreshes.push(now + Duration::from_millis(200));
        pending_refreshes.push(now + Duration::from_millis(750));
    }

    fn next_timeout(
        ui_visible: bool,
        playing: bool,
        pending_refreshes: &[Instant],
    ) -> Option<Duration> {
        let follow_up = pending_refreshes.iter().min().map(|t| {
            t.saturating_duration_since(Instant::now())
        });
        if !ui_visible {
            return follow_up;
        }
        let poll = if playing {
            Duration::from_millis(1500)
        } else {
            Duration::from_millis(3000)
        };
        Some(match follow_up {
            Some(d) => d.min(poll),
            None => poll,
        })
    }

    pub fn run(
        app: AppHandle,
        rx: Receiver<MediaCmd>,
        tx_events: Sender<MediaCmd>,
        latest: Arc<Mutex<MediaStatePayload>>,
    ) {
        let _com = ComGuard::init_mta();
        let mut manager: Option<SmtcManager> = None;
        let mut sub: Option<SessionSubscription> = None;
        let mut preferred_app_id: Option<String> = None;
        let mut thumb_cache = ThumbnailCache::new();
        let mut auto_resumed_by_focus = false;
        let mut pending_refreshes: Vec<Instant> = Vec::new();

        let (initial, _) = query_state(
            &mut manager,
            &mut sub,
            &mut preferred_app_id,
            &mut thumb_cache,
            &tx_events,
        );
        *latest.lock().unwrap() = initial.clone();
        let mut last_payload = initial;
        if is_ui_visible(&app) {
            emit_state(&app, &last_payload);
        }

        loop {
            let ui_visible = is_ui_visible(&app);
            let msg = match next_timeout(ui_visible, last_payload.playing, &pending_refreshes) {
                Some(dur) => match rx.recv_timeout(dur) {
                    Ok(m) => Some(m),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                },
                None => match rx.recv() {
                    Ok(m) => Some(m),
                    Err(_) => break,
                },
            };

            let mut need_refresh = false;
            let mut force_emit = false;
            let mut actions: Vec<(String, Option<String>)> = Vec::new();
            let mut auto_play_req = false;
            let mut auto_pause_req = false;

            let mut consume = |m: MediaCmd| match m {
                MediaCmd::Wake => {
                    need_refresh = true;
                    force_emit = true;
                }
                MediaCmd::Refresh => {
                    need_refresh = true;
                }
                MediaCmd::Action { action, app_id } => {
                    actions.push((action, app_id));
                }
                MediaCmd::AutoPlayForFocus => {
                    auto_play_req = true;
                }
                MediaCmd::AutoPauseIfStartedByFocus => {
                    auto_pause_req = true;
                }
            };

            if let Some(first) = msg {
                consume(first);
                while let Ok(more) = rx.try_recv() {
                    consume(more);
                }
            } else {
                need_refresh = true;
            }

            let now_inst = Instant::now();
            if pending_refreshes.iter().any(|t| *t <= now_inst) {
                pending_refreshes.retain(|t| *t > now_inst);
                need_refresh = true;
            }

            if !actions.is_empty() || auto_play_req || auto_pause_req {
                for (action, app_id) in actions {
                    if action == "select-session" {
                        preferred_app_id = app_id.filter(|s| !s.trim().is_empty());
                        thumb_cache.clear();
                        need_refresh = true;
                        force_emit = true;
                    } else if action == "refresh" {
                        thumb_cache.retried_empty = false;
                        need_refresh = true;
                        force_emit = true;
                    } else {
                        let (cur, session_opt) = query_state(
                            &mut manager,
                            &mut sub,
                            &mut preferred_app_id,
                            &mut thumb_cache,
                            &tx_events,
                        );
                        if let Some(session) = session_opt {
                            let ok = execute_playback_action(&session, &action, cur.playing);
                            if ok && action == "pause" {
                                auto_resumed_by_focus = false;
                            }
                            schedule_follow_up_refresh(&mut pending_refreshes);
                        }
                        need_refresh = true;
                        force_emit = true;
                    }
                }

                if auto_play_req {
                    let (cur, session_opt) = query_state(
                        &mut manager,
                        &mut sub,
                        &mut preferred_app_id,
                        &mut thumb_cache,
                        &tx_events,
                    );
                    if let Some(session) = session_opt {
                        if !cur.playing {
                            let ok = execute_playback_action(&session, "play", false);
                            auto_resumed_by_focus = ok;
                            if ok {
                                schedule_follow_up_refresh(&mut pending_refreshes);
                            }
                        } else {
                            auto_resumed_by_focus = false;
                        }
                    } else {
                        auto_resumed_by_focus = false;
                    }
                    need_refresh = true;
                }

                if auto_pause_req && auto_resumed_by_focus {
                    auto_resumed_by_focus = false;
                    let (cur, session_opt) = query_state(
                        &mut manager,
                        &mut sub,
                        &mut preferred_app_id,
                        &mut thumb_cache,
                        &tx_events,
                    );
                    if let Some(session) = session_opt {
                        if cur.playing {
                            let _ = execute_playback_action(&session, "pause", true);
                            schedule_follow_up_refresh(&mut pending_refreshes);
                        }
                    }
                    need_refresh = true;
                }
            }

            if need_refresh {
                let (next_state, _) = query_state(
                    &mut manager,
                    &mut sub,
                    &mut preferred_app_id,
                    &mut thumb_cache,
                    &tx_events,
                );
                let changed = should_emit_media_update(&last_payload, &next_state);
                *latest.lock().unwrap() = next_state.clone();
                last_payload = next_state;
                if (changed || force_emit) && is_ui_visible(&app) {
                    emit_state(&app, &last_payload);
                }
            }
        }

        if let Some(prev) = sub.take() {
            prev.detach();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_common_chinese_and_global_media_apps() {
        assert_eq!(format_source_app_name("cloudmusic.exe"), "网易云音乐");
        assert_eq!(format_source_app_name("QQMusic.exe"), "QQ音乐");
        assert_eq!(
            format_source_app_name("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"),
            "Spotify"
        );
        assert_eq!(
            format_source_app_name("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"),
            "Apple Music"
        );
        assert_eq!(format_source_app_name("MSEdge"), "Edge");
        assert_eq!(format_source_app_name("C:\\Tools\\MyPlayer.exe"), "MyPlayer");
        assert_eq!(format_source_app_name(""), "系统媒体");
    }

    #[test]
    fn encodes_rfc4648_base64() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn detects_image_mime_from_header_or_magic_bytes() {
        assert_eq!(detect_image_mime("image/jpeg", &[]), "image/jpeg");
        assert_eq!(
            detect_image_mime("", &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
            "image/png"
        );
        assert_eq!(detect_image_mime("", &[0xff, 0xd8, 0xff, 0xe0]), "image/jpeg");
        assert_eq!(detect_image_mime("", b"RIFFxxxxWEBP"), "image/webp");
        assert_eq!(detect_image_mime("", b"GIF89a"), "image/gif");
    }

    #[test]
    fn computes_extrapolated_timeline_position() {
        let now_ms = 1_700_000_000_000i64;
        let last_updated_ticks = WINDOWS_EPOCH_OFFSET_TICKS + (now_ms - 5_000) * TICKS_PER_MS;
        let (pos, dur) = compute_timeline_position(
            0,
            240 * 10_000_000,
            60 * 10_000_000,
            last_updated_ticks,
            true,
            now_ms,
        );
        assert!((dur - 240.0).abs() < 0.001);
        assert!((pos - 65.0).abs() < 0.001);

        let (pos_paused, _) = compute_timeline_position(
            0,
            240 * 10_000_000,
            60 * 10_000_000,
            last_updated_ticks,
            false,
            now_ms,
        );
        assert!((pos_paused - 60.0).abs() < 0.001);

        let (pos_zero, dur_zero) = compute_timeline_position(0, 0, 10_000_000, 0, true, now_ms);
        assert_eq!((pos_zero, dur_zero), (0.0, 0.0));
    }

    #[test]
    fn emits_only_on_meaningful_diff_or_seek() {
        let mut prev = MediaStatePayload::empty(true);
        prev.has_session = true;
        prev.playing = true;
        prev.status = "playing".to_string();
        prev.title = "Song A".to_string();
        prev.duration_sec = 200.0;
        prev.position_sec = 10.0;
        prev.sampled_at_ms = 10_000;

        let mut normal_tick = prev.clone();
        normal_tick.position_sec = 11.5;
        normal_tick.sampled_at_ms = 11_500;
        assert!(!should_emit_media_update(&prev, &normal_tick));

        let mut seeked = prev.clone();
        seeked.position_sec = 30.0;
        seeked.sampled_at_ms = 11_500;
        assert!(should_emit_media_update(&prev, &seeked));

        let mut renamed = normal_tick.clone();
        renamed.title = "Song B".to_string();
        assert!(should_emit_media_update(&prev, &renamed));
    }
}
