use crate::commands::AppState;
use crate::floating::{self, FLOATING_LABEL};
use crate::tray::{self, TrayStatePayload};
use crate::win_monitor::{self, ActiveWindowInfo};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

const AUTO_MAX_AGE_MS: i64 = 5 * 60 * 1000;
const AUTO_SEGMENT_MAX_MS: i64 = 15 * 60 * 1000;
const MAX_FOCUS_APP_SEGMENT_MS: i64 = 15 * 60 * 1000;
const FOCUS_APP_POLL_CAP_SEC: i64 = 15;
const MAX_BREAKDOWN_ITEMS: usize = 20;
const SCHEDULE_WINDOW_MS: i64 = 3 * 60 * 1000;
const GUARD_COOLDOWN_MS: i64 = 30 * 1000;
const INITIAL_SESSION_ID: i64 = 1_000_000_000_000;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    s.chars().take(max_chars).collect()
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) {
    let Ok(data) = serde_json::to_vec(value) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, &data).is_ok() {
        if fs::rename(&tmp, path).is_ok() {
            return;
        }
        let _ = fs::remove_file(&tmp);
    }
    let _ = fs::write(path, &data);
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y as i32, m as u32, d as u32)
}

fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

#[cfg(windows)]
fn current_local_offset_ms() -> i64 {
    use windows_sys::Win32::Foundation::SYSTEMTIME;
    use windows_sys::Win32::System::SystemInformation::{GetLocalTime, GetSystemTime};
    unsafe {
        let mut local: SYSTEMTIME = std::mem::zeroed();
        let mut utc: SYSTEMTIME = std::mem::zeroed();
        GetLocalTime(&mut local);
        GetSystemTime(&mut utc);
        let to_ms = |st: &SYSTEMTIME| -> i64 {
            let days = days_from_civil(st.wYear as i32, st.wMonth as u32, st.wDay as u32);
            days * 86_400_000
                + (st.wHour as i64 * 3600 + st.wMinute as i64 * 60 + st.wSecond as i64) * 1000
                + st.wMilliseconds as i64
        };
        to_ms(&local) - to_ms(&utc)
    }
}

#[cfg(not(windows))]
fn current_local_offset_ms() -> i64 {
    0
}

fn day_info_from_offset(ts_ms: i64, offset_ms: i64) -> (String, i64) {
    let shifted = ts_ms + offset_ms;
    let days = shifted.div_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let midnight_ms = days * 86_400_000 - offset_ms;
    (format!("{y:04}-{m:02}-{d:02}"), midnight_ms)
}

pub fn local_day_info(ts_ms: i64) -> (String, i64) {
    day_info_from_offset(ts_ms, current_local_offset_ms())
}

pub fn fmt_clock(sec: f64) -> String {
    let s = if sec.is_finite() && sec > 0.0 {
        sec.floor() as i64
    } else {
        0
    };
    let h = s / 3600;
    let m = (s % 3600) / 60;
    let ss = s % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{ss:02}")
    } else {
        format!("{m:02}:{ss:02}")
    }
}

fn event_dot_color(event_type: &str) -> &'static str {
    match event_type {
        "meeting" => "#4A8796",
        "task" => "#3F6FA2",
        "personal" => "#3A7D54",
        "break" => "#A67534",
        _ => "#3F6FA2",
    }
}

fn default_focus_presets() -> Vec<i64> {
    vec![25, 50, 90]
}
fn default_true() -> bool {
    true
}
fn default_theme() -> String {
    "dark".to_string()
}
fn default_accent() -> String {
    "indigo".to_string()
}
fn default_glass_opacity() -> i64 {
    60
}
fn default_floating_opacity() -> i64 {
    76
}
fn default_floating_scale() -> i64 {
    100
}
fn default_widget_style() -> String {
    "timer".to_string()
}
fn default_priority() -> String {
    "medium".to_string()
}
fn default_short_break() -> i64 {
    5
}
fn default_long_break() -> i64 {
    15
}
fn default_long_break_every() -> i64 {
    4
}
fn default_break_reminder() -> i64 {
    45
}
fn default_daily_goal() -> i64 {
    120
}
fn default_guard_interval() -> i64 {
    4
}
fn default_auto_interval() -> i64 {
    60
}
fn default_auto_min() -> i64 {
    60
}
fn default_auto_idle() -> i64 {
    300
}
fn default_session_id() -> i64 {
    INITIAL_SESSION_ID
}
fn default_next_seq() -> u64 {
    1
}
fn default_mode_countdown() -> String {
    "countdown".to_string()
}
fn default_scope_both() -> String {
    "both".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyRule {
    pub id: String,
    pub keyword: String,
    pub category: String,
    pub enabled: bool,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockRule {
    pub keyword: String,
    #[serde(default = "default_scope_both")]
    pub scope: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_accent")]
    pub accent: String,
    #[serde(default = "default_glass_opacity")]
    pub glass_opacity: i64,
    #[serde(default = "default_widget_style")]
    pub floating_widget_style: String,
    #[serde(default)]
    pub floating_auto_hide: bool,
    #[serde(default)]
    pub floating_locked: bool,
    #[serde(default)]
    pub floating_show_todos: bool,
    #[serde(default)]
    pub floating_show_schedule: bool,
    #[serde(default = "default_floating_opacity")]
    pub floating_opacity: i64,
    #[serde(default = "default_floating_scale")]
    pub floating_scale: i64,
    #[serde(default = "default_focus_presets")]
    pub focus_presets: Vec<i64>,
    #[serde(default = "default_short_break")]
    pub short_break_min: i64,
    #[serde(default = "default_long_break")]
    pub long_break_min: i64,
    #[serde(default = "default_long_break_every")]
    pub long_break_every: i64,
    #[serde(default = "default_break_reminder")]
    pub break_reminder_min: i64,
    #[serde(default = "default_daily_goal")]
    pub daily_focus_goal_min: i64,
    #[serde(default)]
    pub auto_complete_task_on_focus: bool,
    #[serde(default = "default_true")]
    pub play_completion_sound: bool,
    #[serde(default)]
    pub auto_start_break: bool,
    #[serde(default)]
    pub continuous_mode: bool,
    #[serde(default)]
    pub auto_pause_media_on_focus: bool,
    #[serde(default = "default_true")]
    pub auto_show_floating_on_focus: bool,
    #[serde(default = "default_true")]
    pub schedule_reminder_enabled: bool,
    #[serde(default)]
    pub auto_start_schedule_focus: bool,
    #[serde(default)]
    pub focus_guard_enabled: bool,
    #[serde(default = "default_guard_interval")]
    pub focus_guard_interval_sec: i64,
    #[serde(default)]
    pub focus_guard_rules: Vec<BlockRule>,
    #[serde(default)]
    pub auto_enabled: bool,
    #[serde(default = "default_auto_interval")]
    pub auto_interval_sec: i64,
    #[serde(default = "default_auto_min")]
    pub auto_min_sec: i64,
    #[serde(default = "default_auto_idle")]
    pub auto_idle_pause_sec: i64,
    #[serde(default)]
    pub auto_rules: Vec<ClassifyRule>,
}

impl Default for EngineSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            accent: default_accent(),
            glass_opacity: default_glass_opacity(),
            floating_widget_style: default_widget_style(),
            floating_auto_hide: false,
            floating_locked: false,
            floating_show_todos: false,
            floating_show_schedule: false,
            floating_opacity: default_floating_opacity(),
            floating_scale: default_floating_scale(),
            focus_presets: default_focus_presets(),
            short_break_min: default_short_break(),
            long_break_min: default_long_break(),
            long_break_every: default_long_break_every(),
            break_reminder_min: default_break_reminder(),
            daily_focus_goal_min: default_daily_goal(),
            auto_complete_task_on_focus: false,
            play_completion_sound: true,
            auto_start_break: false,
            continuous_mode: false,
            auto_pause_media_on_focus: false,
            auto_show_floating_on_focus: true,
            schedule_reminder_enabled: true,
            auto_start_schedule_focus: false,
            focus_guard_enabled: false,
            focus_guard_interval_sec: default_guard_interval(),
            focus_guard_rules: Vec::new(),
            auto_enabled: false,
            auto_interval_sec: default_auto_interval(),
            auto_min_sec: default_auto_min(),
            auto_idle_pause_sec: default_auto_idle(),
            auto_rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    pub id: i64,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    pub status: String,
    #[serde(default = "default_priority")]
    pub priority: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due_date: Option<i64>,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: i64,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    pub title: String,
    pub start_at: i64,
    pub end_at: i64,
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineContext {
    #[serde(default)]
    pub settings: EngineSettings,
    #[serde(default)]
    pub tasks: Vec<TaskSummary>,
    #[serde(default)]
    pub projects: Vec<ProjectSummary>,
    #[serde(default)]
    pub events: Vec<EventSummary>,
    #[serde(default)]
    pub today_base_day_key: String,
    #[serde(default)]
    pub today_focus_sec_base: i64,
    #[serde(default)]
    pub today_completed_sessions_base: i64,
    #[serde(default)]
    pub synced_through_seq: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusAppUsage {
    pub app: String,
    pub category: String,
    pub duration_sec: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusAppSegment {
    pub app: String,
    pub title: String,
    pub category: String,
    pub start_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusRuntime {
    pub session_id: i64,
    #[serde(default = "default_mode_countdown")]
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_label: Option<String>,
    pub planned_min: i64,
    pub start_at: i64,
    pub accumulated_sec: f64,
    #[serde(default)]
    pub segment_start_at: Option<i64>,
    #[serde(default)]
    pub pause_count: i64,
    #[serde(default)]
    pub session_note: String,
    #[serde(default)]
    pub distraction_count: i64,
    #[serde(default)]
    pub app_usage: Vec<FocusAppUsage>,
    #[serde(default)]
    pub active_app_segment: Option<FocusAppSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSnapshot {
    pub session_id: i64,
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_label: Option<String>,
    pub planned_min: i64,
    pub start_at: i64,
    pub accumulated_sec: f64,
    pub segment_start_at: Option<i64>,
    pub pause_count: i64,
    pub session_note: String,
    pub distraction_count: i64,
    pub app_usage: Vec<FocusAppUsage>,
    pub active_app_segment: Option<FocusAppSegment>,
    pub elapsed_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakRuntime {
    pub kind: String,
    pub planned_min: i64,
    pub started_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakSnapshot {
    pub kind: String,
    pub planned_min: i64,
    pub started_at: i64,
    pub elapsed_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSegment {
    pub app: String,
    pub title: String,
    pub category: String,
    pub start_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedBanner {
    pub session_id: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_title: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_titles: Vec<String>,
    pub duration_sec: i64,
    pub mode: String,
    pub status: String,
    pub completed_at: i64,
    pub distraction_count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_breakdown: Option<Vec<FocusAppUsage>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DueEventPrompt {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_id: Option<i64>,
    pub title: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub planned_min: i64,
    pub start_at: i64,
    pub end_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndingSoonPrompt {
    pub session_id: i64,
    pub planned_min: i64,
    pub remaining_sec: i64,
    pub prompt_key: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakCompletedPrompt {
    pub break_kind: String,
    pub break_planned_min: i64,
    pub completed_at: i64,
    pub next_focus_min: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub next_task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_task_title: Option<String>,
    pub next_task_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_project_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_custom_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CycleContext {
    pub planned_min: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSnapshot {
    pub focus: Option<FocusSnapshot>,
    pub break_timer: Option<BreakSnapshot>,
    pub auto_current: Option<AutoSegment>,
    pub auto_idle: bool,
    pub completed_banner: Option<CompletedBanner>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ending_soon_prompt: Option<EndingSoonPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub break_completed_prompt: Option<BreakCompletedPrompt>,
    pub focus_guard_last_hit: Option<String>,
    pub due_event_prompt: Option<DueEventPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishFocusResult {
    pub booked_sec: Option<f64>,
    pub snapshot: EngineSnapshot,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartFocusOptions {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub planned_min: Option<i64>,
    #[serde(default)]
    pub task_id: Option<i64>,
    #[serde(default)]
    pub task_ids: Option<Vec<i64>>,
    #[serde(default)]
    pub project_id: Option<i64>,
    #[serde(default)]
    pub custom_label: Option<String>,
    #[serde(default)]
    pub replace_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusSessionRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    pub planned_min: i64,
    pub start_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_at: Option<i64>,
    pub pause_count: i64,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distraction_count: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_breakdown: Option<Vec<FocusAppUsage>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeEntryRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub task_ids: Vec<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<i64>,
    pub category: String,
    pub start_at: i64,
    pub end_at: i64,
    pub duration_sec: i64,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_app: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_breakdown: Option<Vec<FocusAppUsage>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EngineCommit {
    #[serde(rename_all = "camelCase")]
    FocusFinish {
        seq: u64,
        session: FocusSessionRecord,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        entry: Option<TimeEntryRecord>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        complete_task_id: Option<i64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        complete_task_ids: Vec<i64>,
        play_chime: bool,
    },
    #[serde(rename_all = "camelCase")]
    AutoEntry { seq: u64, entry: TimeEntryRecord },
    #[serde(rename_all = "camelCase")]
    SettingPatch {
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_widget_style: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_auto_hide: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_locked: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_show_todos: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_show_schedule: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_opacity: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        floating_scale: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        continuous_mode: Option<bool>,
    },
    #[serde(rename_all = "camelCase")]
    TaskComplete { seq: u64, task_id: i64 },
}

impl EngineCommit {
    pub fn seq(&self) -> u64 {
        match self {
            EngineCommit::FocusFinish { seq, .. } => *seq,
            EngineCommit::AutoEntry { seq, .. } => *seq,
            EngineCommit::SettingPatch { seq, .. } => *seq,
            EngineCommit::TaskComplete { seq, .. } => *seq,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineRuntimeDisk {
    #[serde(default = "default_session_id")]
    pub next_session_id: i64,
    #[serde(default)]
    pub focus: Option<FocusRuntime>,
    #[serde(default)]
    pub break_timer: Option<BreakRuntime>,
    #[serde(default)]
    pub auto_current: Option<AutoSegment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cycle_context: Option<CycleContext>,
}

impl Default for EngineRuntimeDisk {
    fn default() -> Self {
        Self {
            next_session_id: default_session_id(),
            focus: None,
            break_timer: None,
            auto_current: None,
            cycle_context: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalState {
    #[serde(default = "default_next_seq")]
    pub next_seq: u64,
    #[serde(default)]
    pub commits: Vec<EngineCommit>,
}

impl Default for JournalState {
    fn default() -> Self {
        Self {
            next_seq: 1,
            commits: Vec::new(),
        }
    }
}

impl JournalState {
    fn alloc_seq(&mut self) -> u64 {
        let s = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        s
    }

    fn ack_up_to(&mut self, up_to_seq: u64) -> bool {
        let before = self.commits.len();
        self.commits.retain(|c| c.seq() > up_to_seq);
        self.commits.len() != before
    }
}

// =========================================================================
// Pure domain helpers (1:1 parity with src/domain/*.ts)
// =========================================================================

pub fn classify_window(app: &str, title: &str, rules: &[ClassifyRule]) -> String {
    let app_lower = app.to_lowercase();
    let title_lower = title.to_lowercase();
    for rule in rules {
        if !rule.enabled {
            continue;
        }
        let kw = rule.keyword.trim().to_lowercase();
        if kw.is_empty() {
            continue;
        }
        let scope = rule.scope.as_deref().unwrap_or("both");
        if scope == "app" && app_lower.contains(&kw) {
            return rule.category.clone();
        }
        if scope == "title" && title_lower.contains(&kw) {
            return rule.category.clone();
        }
        if scope == "both" && (app_lower.contains(&kw) || title_lower.contains(&kw)) {
            return rule.category.clone();
        }
    }
    "other".to_string()
}

pub fn is_self_window(app: &str, title: &str) -> bool {
    let a = app.to_lowercase();
    let t = title.to_lowercase();
    if a.contains("timerecoder") {
        return true;
    }
    a.contains("electron") && (t.contains("timerecoder") || t.contains("时间控制台"))
}

pub fn match_blocked<'a>(app: &str, title: &str, rules: &'a [BlockRule]) -> Option<&'a BlockRule> {
    let a = app.to_lowercase();
    let t = title.to_lowercase();
    if a.is_empty() && t.is_empty() {
        return None;
    }
    for rule in rules {
        if !rule.enabled {
            continue;
        }
        let kw = rule.keyword.trim().to_lowercase();
        if kw.is_empty() {
            continue;
        }
        let hit_app = a.contains(&kw);
        let hit_title = t.contains(&kw);
        if (rule.scope == "app" && hit_app)
            || (rule.scope == "title" && hit_title)
            || (rule.scope == "both" && (hit_app || hit_title))
        {
            return Some(rule);
        }
    }
    None
}

pub fn merge_focus_app_segment(
    list: &[FocusAppUsage],
    app: &str,
    title: &str,
    category: &str,
    duration_sec: i64,
) -> Vec<FocusAppUsage> {
    let app_clean = truncate_chars(app.trim(), 200);
    if app_clean.is_empty() || duration_sec <= 0 {
        return list.to_vec();
    }
    let title_clean = truncate_chars(title.trim(), 200);
    let key = app_clean.to_lowercase();
    let mut next: Vec<FocusAppUsage> = list.to_vec();
    if let Some(prev) = next.iter_mut().find(|item| item.app.to_lowercase() == key) {
        if duration_sec >= prev.duration_sec {
            prev.category = category.to_string();
        }
        prev.duration_sec += duration_sec;
        if !title_clean.is_empty() {
            prev.last_title = Some(title_clean);
        }
    } else {
        next.push(FocusAppUsage {
            app: app_clean,
            category: category.to_string(),
            duration_sec,
            last_title: if title_clean.is_empty() {
                None
            } else {
                Some(title_clean)
            },
        });
    }
    next.retain(|item| item.duration_sec > 0);
    next.sort_by(|a, b| b.duration_sec.cmp(&a.duration_sec));
    next.truncate(MAX_BREAKDOWN_ITEMS);
    next
}

pub fn close_active_app_segment(
    list: &[FocusAppUsage],
    active: Option<&FocusAppSegment>,
    now: i64,
) -> Vec<FocusAppUsage> {
    let Some(seg) = active else {
        return list.to_vec();
    };
    let elapsed_ms = (now - seg.start_at).clamp(0, MAX_FOCUS_APP_SEGMENT_MS);
    let elapsed_sec = ((elapsed_ms as f64) / 1000.0).round() as i64;
    if elapsed_sec < 1 {
        return list.to_vec();
    }
    merge_focus_app_segment(list, &seg.app, &seg.title, &seg.category, elapsed_sec)
}

pub fn finalize_focus_app_breakdown(
    list: &[FocusAppUsage],
    active: Option<&FocusAppSegment>,
    now: i64,
    max_total_sec: Option<i64>,
) -> Vec<FocusAppUsage> {
    let mut closed = close_active_app_segment(list, active, now);
    closed.retain(|item| !item.app.trim().is_empty() && item.duration_sec >= 1);
    closed.sort_by(|a, b| b.duration_sec.cmp(&a.duration_sec));
    if closed.is_empty() {
        return closed;
    }
    let Some(cap) = max_total_sec else {
        return closed;
    };
    if cap <= 0 {
        return Vec::new();
    }
    let total: i64 = closed.iter().map(|i| i.duration_sec).sum();
    if total <= cap {
        return closed;
    }
    let mut scaled: Vec<FocusAppUsage> = closed
        .into_iter()
        .map(|mut item| {
            let s = ((item.duration_sec as f64 / total as f64) * cap as f64).round() as i64;
            item.duration_sec = s.max(1);
            item
        })
        .collect();
    let mut scaled_total: i64 = scaled.iter().map(|i| i.duration_sec).sum();
    while scaled_total > cap && !scaled.is_empty() {
        if let Some(pos) = scaled.iter().rposition(|i| i.duration_sec > 1) {
            scaled[pos].duration_sec -= 1;
        } else {
            scaled.pop();
        }
        scaled_total -= 1;
    }
    scaled.retain(|i| i.duration_sec >= 1);
    scaled.sort_by(|a, b| b.duration_sec.cmp(&a.duration_sec));
    scaled
}

pub fn compute_auto_poll_interval_sec(base_interval_sec: i64, is_focusing_running: bool) -> i64 {
    let safe_base = base_interval_sec.max(10);
    if is_focusing_running {
        safe_base.min(FOCUS_APP_POLL_CAP_SEC)
    } else {
        safe_base
    }
}

pub fn calc_event_focus_minutes(ev: &EventSummary, now: i64, fallback_min: i64) -> i64 {
    let safe_fallback = if fallback_min > 0 {
        fallback_min.clamp(1, 1440)
    } else {
        25
    };
    if ev.end_at <= ev.start_at {
        return safe_fallback;
    }
    let is_live = ev.start_at <= now && ev.end_at > now;
    let raw_min = if is_live {
        (ev.end_at - now) as f64 / 60_000.0
    } else {
        (ev.end_at - ev.start_at) as f64 / 60_000.0
    };
    if !raw_min.is_finite() || raw_min <= 0.0 {
        return safe_fallback;
    }
    (raw_min.round() as i64).clamp(1, 1440)
}

pub fn event_trigger_key(ev: &EventSummary) -> String {
    match ev.id {
        Some(id) => format!("{id}:{}", ev.start_at),
        None => format!("ev:{}", ev.start_at),
    }
}

pub fn find_due_schedule_event<'a>(
    events: &'a [EventSummary],
    now: i64,
    handled_keys: &HashSet<String>,
    snoozed_until: &HashMap<String, i64>,
) -> Option<&'a EventSummary> {
    let mut best: Option<(&'a EventSummary, i64)> = None;
    for ev in events {
        if ev.end_at <= now + 60_000 {
            continue;
        }
        let key = event_trigger_key(ev);
        if handled_keys.contains(&key) {
            continue;
        }
        let trigger_at = snoozed_until.get(&key).copied().unwrap_or(ev.start_at);
        if now < trigger_at || now > trigger_at + SCHEDULE_WINDOW_MS {
            continue;
        }
        if best.map(|(_, t)| trigger_at < t).unwrap_or(true) {
            best = Some((ev, trigger_at));
        }
    }
    best.map(|(ev, _)| ev)
}

pub fn should_auto_start_schedule(
    ev: &EventSummary,
    auto_start_enabled: bool,
    has_active_focus: bool,
    has_active_break: bool,
    is_idle_afk: bool,
) -> bool {
    auto_start_enabled
        && ev.event_type == "task"
        && !has_active_focus
        && !has_active_break
        && !is_idle_afk
}

pub fn is_event_already_active(
    ev: &EventSummary,
    focus: Option<&FocusRuntime>,
    has_active_break: bool,
    tasks: &[TaskSummary],
) -> bool {
    if ev.event_type == "break" {
        return has_active_break;
    }
    let Some(f) = focus else {
        return false;
    };
    let active_ids = focus_task_ids(f);
    if let Some(tid) = ev.task_id {
        if active_ids.contains(&tid) {
            return true;
        }
    }
    let ev_title = ev.title.trim().to_lowercase();
    if ev_title.is_empty() {
        return false;
    }
    if let Some(lbl) = f.custom_label.as_deref() {
        if lbl.trim().to_lowercase() == ev_title {
            return true;
        }
    }
    for tid in active_ids {
        if let Some(t) = tasks.iter().find(|t| t.id == tid) {
            if t.title.trim().to_lowercase() == ev_title {
                return true;
            }
        }
    }
    false
}

fn normalize_task_ids(task_ids: Option<&[i64]>, legacy_task_id: Option<i64>) -> Vec<i64> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(ids) = task_ids {
        for &id in ids {
            if id > 0 && seen.insert(id) && out.len() < 16 {
                out.push(id);
            }
        }
    }
    if out.is_empty() {
        if let Some(id) = legacy_task_id {
            if id > 0 {
                out.push(id);
            }
        }
    }
    out
}

fn focus_task_ids(f: &FocusRuntime) -> Vec<i64> {
    normalize_task_ids(Some(&f.task_ids), f.task_id)
}

fn priority_rank(priority: &str) -> u8 {
    match priority {
        "high" => 0,
        "low" => 2,
        _ => 1,
    }
}

pub fn build_floating_todos(
    tasks: &[TaskSummary],
    projects: &[ProjectSummary],
    focus_task_ids: &[i64],
    limit: usize,
) -> (Vec<Value>, usize) {
    let focus_set: HashSet<i64> = focus_task_ids.iter().copied().collect();
    let project_map: HashMap<i64, &ProjectSummary> = projects.iter().map(|p| (p.id, p)).collect();
    let mut unfinished: Vec<&TaskSummary> = tasks.iter().filter(|t| t.status != "done").collect();
    unfinished.sort_by(|a, b| {
        let a_focus = u8::from(!focus_set.contains(&a.id));
        let b_focus = u8::from(!focus_set.contains(&b.id));
        if a_focus != b_focus {
            return a_focus.cmp(&b_focus);
        }
        let a_doing = u8::from(a.status != "doing");
        let b_doing = u8::from(b.status != "doing");
        if a_doing != b_doing {
            return a_doing.cmp(&b_doing);
        }
        let a_prio = priority_rank(&a.priority);
        let b_prio = priority_rank(&b.priority);
        if a_prio != b_prio {
            return a_prio.cmp(&b_prio);
        }
        match (a.due_date, b.due_date) {
            (Some(da), Some(db)) if da != db => da.cmp(&db),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            _ => a.id.cmp(&b.id),
        }
    });
    let total_count = unfinished.len();
    let items: Vec<Value> = unfinished
        .into_iter()
        .take(limit)
        .map(|t| {
            let proj = t.project_id.and_then(|pid| project_map.get(&pid)).copied();
            let mut item = json!({
                "id": t.id,
                "title": t.title,
                "priority": if matches!(t.priority.as_str(), "high" | "medium" | "low") {
                    t.priority.as_str()
                } else {
                    "medium"
                },
                "status": t.status,
                "isFocusing": focus_set.contains(&t.id),
            });
            if let Some(map) = item.as_object_mut() {
                if let Some(pid) = t.project_id {
                    map.insert("projectId".to_string(), json!(pid));
                }
                if let Some(p) = proj {
                    map.insert("projectName".to_string(), json!(p.name));
                    map.insert("projectColor".to_string(), json!(p.color));
                }
                if let Some(est) = t.estimated_min {
                    map.insert("estimatedMin".to_string(), json!(est));
                }
                if let Some(due) = t.due_date {
                    map.insert("dueDate".to_string(), json!(due));
                }
            }
            item
        })
        .collect();
    (items, total_count)
}

pub fn build_floating_schedule(
    events: &[EventSummary],
    day_start_ms: i64,
    now: i64,
    default_min: i64,
    limit: usize,
) -> (Vec<Value>, usize) {
    let day_end_ms = day_start_ms + 86_400_000;
    let mut todays: Vec<&EventSummary> = events
        .iter()
        .filter(|ev| ev.end_at > day_start_ms && ev.start_at < day_end_ms)
        .collect();
    todays.sort_by(|a, b| {
        a.start_at
            .cmp(&b.start_at)
            .then_with(|| a.end_at.cmp(&b.end_at))
            .then_with(|| a.id.unwrap_or(0).cmp(&b.id.unwrap_or(0)))
    });
    let total_count = todays.len();
    let chosen: Vec<&EventSummary> = if todays.len() > limit {
        let upcoming: Vec<&EventSummary> = todays.iter().copied().filter(|ev| ev.end_at > now).collect();
        let past: Vec<&EventSummary> = todays.iter().copied().filter(|ev| ev.end_at <= now).collect();
        if upcoming.len() >= limit {
            upcoming.into_iter().take(limit).collect()
        } else {
            let need_past = limit.saturating_sub(upcoming.len());
            let start_past = past.len().saturating_sub(need_past);
            past[start_past..].iter().copied().chain(upcoming).collect()
        }
    } else {
        todays
    };

    let items: Vec<Value> = chosen
        .into_iter()
        .enumerate()
        .map(|(idx, ev)| {
            let color = ev
                .color
                .clone()
                .filter(|c| !c.is_empty())
                .unwrap_or_else(|| event_dot_color(&ev.event_type).to_string());
            let mut item = json!({
                "id": ev.id.unwrap_or(ev.start_at + idx as i64),
                "title": ev.title,
                "type": ev.event_type,
                "startAt": ev.start_at,
                "endAt": ev.end_at,
                "plannedMin": calc_event_focus_minutes(ev, now, default_min),
                "color": color,
                "isLive": ev.start_at <= now && ev.end_at > now,
                "isPast": ev.end_at <= now,
            });
            if let Some(map) = item.as_object_mut() {
                if let Some(tid) = ev.task_id {
                    map.insert("taskId".to_string(), json!(tid));
                }
                if let Some(pid) = ev.project_id {
                    map.insert("projectId".to_string(), json!(pid));
                }
            }
            item
        })
        .collect();
    (items, total_count)
}

fn calc_focus_elapsed(f: &FocusRuntime, now: i64) -> f64 {
    let live = match f.segment_start_at {
        Some(start) => (now - start) as f64 / 1000.0,
        None => 0.0,
    };
    (f.accumulated_sec + live).max(0.0)
}

fn to_focus_snapshot(f: &FocusRuntime, now: i64) -> FocusSnapshot {
    let task_ids = focus_task_ids(f);
    FocusSnapshot {
        session_id: f.session_id,
        mode: f.mode.clone(),
        task_id: task_ids.first().copied(),
        task_ids,
        project_id: f.project_id,
        custom_label: f.custom_label.clone(),
        planned_min: f.planned_min,
        start_at: f.start_at,
        accumulated_sec: f.accumulated_sec,
        segment_start_at: f.segment_start_at,
        pause_count: f.pause_count,
        session_note: f.session_note.clone(),
        distraction_count: f.distraction_count,
        app_usage: f.app_usage.clone(),
        active_app_segment: f.active_app_segment.clone(),
        elapsed_sec: calc_focus_elapsed(f, now),
    }
}

fn to_break_snapshot(b: &BreakRuntime, now: i64) -> BreakSnapshot {
    BreakSnapshot {
        kind: b.kind.clone(),
        planned_min: b.planned_min,
        started_at: b.started_at,
        elapsed_sec: ((now - b.started_at) as f64 / 1000.0).max(0.0),
    }
}

fn compute_today_stats(
    context: &EngineContext,
    journal: &JournalState,
    day_key: &str,
    day_start_ms: i64,
) -> (i64, i64) {
    let mut focus_sec = if context.today_base_day_key == day_key {
        context.today_focus_sec_base
    } else {
        0
    };
    let mut completed_sessions = if context.today_base_day_key == day_key {
        context.today_completed_sessions_base
    } else {
        0
    };
    for commit in &journal.commits {
        if commit.seq() <= context.synced_through_seq {
            continue;
        }
        if let EngineCommit::FocusFinish { session, entry, .. } = commit {
            if let Some(e) = entry {
                if e.category == "focus" && e.start_at >= day_start_ms && e.duration_sec > 0 {
                    focus_sec += e.duration_sec;
                }
            }
            if session.status == "completed" && session.start_at >= day_start_ms {
                completed_sessions += 1;
            }
        }
    }
    (focus_sec, completed_sessions)
}

// =========================================================================
// Stateful Headless Engine
// =========================================================================

struct EngineInner {
    data_dir: Option<PathBuf>,
    context: EngineContext,
    runtime: EngineRuntimeDisk,
    journal: JournalState,
    auto_idle: bool,
    completed_banner: Option<CompletedBanner>,
    break_completed_prompt: Option<BreakCompletedPrompt>,
    ending_soon_dismissed_key: Option<String>,
    ending_soon_notified_key: Option<String>,
    focus_guard_last_hit: Option<String>,
    due_event_prompt: Option<DueEventPrompt>,
    last_break_reminder_at: i64,
    next_auto_poll_at: i64,
    next_guard_poll_at: i64,
    next_schedule_check_at: i64,
    handled_schedule_keys: HashSet<String>,
    snoozed_schedule_map: HashMap<String, i64>,
    last_guard_alert: Option<(String, i64)>,
    last_tray_key: String,
    last_tray_tooltip: String,
    last_tray_active: bool,
    last_tray_is_focusing: bool,
    last_tray_paused: bool,
    last_tray_min: u32,
    last_float_key: String,
    last_main_key: String,
    shutting_down: bool,
}

impl EngineInner {
    fn context_path(&self) -> Option<PathBuf> {
        self.data_dir.as_ref().map(|d| d.join("engine-context.json"))
    }
    fn runtime_path(&self) -> Option<PathBuf> {
        self.data_dir.as_ref().map(|d| d.join("engine-runtime.json"))
    }
    fn journal_path(&self) -> Option<PathBuf> {
        self.data_dir.as_ref().map(|d| d.join("bg-journal.json"))
    }

    fn persist_context(&self) {
        if let Some(p) = self.context_path() {
            atomic_write_json(&p, &self.context);
        }
    }
    fn persist_runtime(&self) {
        if let Some(p) = self.runtime_path() {
            atomic_write_json(&p, &self.runtime);
        }
    }
    fn persist_journal(&self) {
        if let Some(p) = self.journal_path() {
            atomic_write_json(&p, &self.journal);
        }
    }

    fn default_min(&self) -> i64 {
        self.context
            .settings
            .focus_presets
            .first()
            .copied()
            .filter(|m| *m > 0)
            .unwrap_or(25)
    }

    fn compute_ending_soon_prompt(&self, now: i64) -> Option<EndingSoonPrompt> {
        if !self.context.settings.continuous_mode {
            return None;
        }
        let f = self.runtime.focus.as_ref()?;
        if f.mode != "countdown" || f.segment_start_at.is_none() {
            return None;
        }
        let planned_min = f.planned_min.max(1);
        let remaining_sec = ((planned_min * 60) as f64 - calc_focus_elapsed(f, now)).ceil() as i64;
        let threshold = if planned_min >= 2 { 60 } else { 30 };
        if remaining_sec <= 0 || remaining_sec > threshold {
            return None;
        }
        let prompt_key = format!("{}:{}", f.session_id, planned_min);
        if self.ending_soon_dismissed_key.as_deref() == Some(prompt_key.as_str()) {
            return None;
        }
        let linked_titles: Vec<String> = focus_task_ids(f)
            .iter()
            .filter_map(|tid| self.context.tasks.iter().find(|t| t.id == *tid))
            .map(|t| t.title.clone())
            .collect();
        let label = match linked_titles.len() {
            0 => f
                .custom_label
                .clone()
                .unwrap_or_else(|| "自由专注".to_string()),
            1 => linked_titles[0].clone(),
            n => format!("{} 等 {} 项", linked_titles[0], n),
        };
        Some(EndingSoonPrompt {
            session_id: f.session_id,
            planned_min,
            remaining_sec,
            prompt_key,
            label,
        })
    }

    fn build_break_completed_prompt(
        &self,
        break_kind: &str,
        break_planned_min: i64,
        completed_at: i64,
    ) -> BreakCompletedPrompt {
        let default_min = self.default_min().clamp(1, 1440);
        let cycle = self.runtime.cycle_context.as_ref();
        let next_focus_min = cycle
            .map(|c| c.planned_min)
            .filter(|m| *m > 0)
            .unwrap_or(default_min)
            .clamp(1, 1440);
        let raw_ids: Vec<i64> = cycle.map(|c| c.task_ids.clone()).unwrap_or_default();
        let remaining_ids: Vec<i64> = raw_ids
            .into_iter()
            .filter(|id| {
                self.context
                    .tasks
                    .iter()
                    .any(|t| t.id == *id && t.status != "done")
            })
            .collect();
        let linked_titles: Vec<String> = remaining_ids
            .iter()
            .filter_map(|id| self.context.tasks.iter().find(|t| t.id == *id))
            .map(|t| t.title.clone())
            .collect();
        let next_custom_label = if remaining_ids.is_empty() {
            cycle.and_then(|c| c.custom_label.clone())
        } else {
            None
        };
        let next_task_title = match linked_titles.len() {
            0 => next_custom_label.clone(),
            1 => Some(linked_titles[0].clone()),
            n => Some(format!("{} 等 {} 项", linked_titles[0], n)),
        };
        let task_proj = remaining_ids
            .iter()
            .filter_map(|id| self.context.tasks.iter().find(|t| t.id == *id))
            .find_map(|t| t.project_id);
        let next_project_id = task_proj.or_else(|| cycle.and_then(|c| c.project_id));
        BreakCompletedPrompt {
            break_kind: if break_kind == "long" {
                "long".to_string()
            } else {
                "short".to_string()
            },
            break_planned_min: break_planned_min.max(1),
            completed_at,
            next_focus_min,
            next_task_id: remaining_ids.first().copied(),
            next_task_count: remaining_ids.len(),
            next_task_ids: remaining_ids,
            next_task_title,
            next_project_id,
            next_custom_label,
        }
    }

    fn snapshot(&self, now: i64, pending_action: Option<String>) -> EngineSnapshot {
        let ending_soon_prompt = self.compute_ending_soon_prompt(now);
        let break_completed_prompt = if self.runtime.focus.is_none()
            && self.runtime.break_timer.is_none()
            && self.context.settings.continuous_mode
        {
            self.break_completed_prompt.clone()
        } else {
            None
        };
        EngineSnapshot {
            focus: self.runtime.focus.as_ref().map(|f| to_focus_snapshot(f, now)),
            break_timer: self
                .runtime
                .break_timer
                .as_ref()
                .map(|b| to_break_snapshot(b, now)),
            auto_current: self.runtime.auto_current.clone(),
            auto_idle: self.auto_idle,
            completed_banner: self.completed_banner.clone(),
            ending_soon_prompt,
            break_completed_prompt,
            focus_guard_last_hit: self.focus_guard_last_hit.clone(),
            due_event_prompt: self.due_event_prompt.clone(),
            pending_action,
        }
    }

    fn build_tray_payload(&self, now: i64) -> TrayStatePayload {
        let default_min = self.default_min() as f64;
        if let Some(f) = &self.runtime.focus {
            let elapsed = calc_focus_elapsed(f, now);
            let linked_titles: Vec<String> = focus_task_ids(f)
                .iter()
                .filter_map(|tid| self.context.tasks.iter().find(|t| t.id == *tid))
                .map(|t| t.title.clone())
                .collect();
            let task_title = match linked_titles.len() {
                0 => None,
                1 => Some(linked_titles[0].clone()),
                n => Some(format!("{} 等 {} 项", linked_titles[0], n)),
            };
            let label = task_title
                .or_else(|| f.custom_label.clone())
                .unwrap_or_else(|| {
                    if f.mode == "stopwatch" {
                        "自由正计时".to_string()
                    } else {
                        "自由专注".to_string()
                    }
                });
            let time_text = if f.mode == "stopwatch" {
                fmt_clock(elapsed)
            } else {
                fmt_clock(((f.planned_min * 60) as f64 - elapsed).max(0.0))
            };
            return TrayStatePayload {
                active: true,
                paused: f.segment_start_at.is_none(),
                mode: "focus".to_string(),
                label,
                time_text,
                default_min,
            };
        }
        if let Some(b) = &self.runtime.break_timer {
            let elapsed = ((now - b.started_at) as f64 / 1000.0).max(0.0);
            return TrayStatePayload {
                active: true,
                paused: false,
                mode: "break".to_string(),
                label: if b.kind == "long" {
                    "长休息".to_string()
                } else {
                    "短休息".to_string()
                },
                time_text: fmt_clock(((b.planned_min * 60) as f64 - elapsed).max(0.0)),
                default_min,
            };
        }
        TrayStatePayload {
            active: false,
            paused: false,
            mode: "idle".to_string(),
            label: "准备专注".to_string(),
            time_text: fmt_clock(default_min * 60.0),
            default_min,
        }
    }

    fn build_floating_payload(&self, now: i64, tray: &TrayStatePayload) -> Value {
        let (day_key, day_start_ms) = local_day_info(now);
        let (today_focus_sec, today_sessions) =
            compute_today_stats(&self.context, &self.journal, &day_key, day_start_ms);
        let default_min = self.default_min();
        let daily_goal_min = self.context.settings.daily_focus_goal_min.max(1);
        let today_goal_pct = (((today_focus_sec as f64) / ((daily_goal_min * 60) as f64)) * 100.0)
            .round()
            .clamp(0.0, 100.0) as i64;
        let presets: Vec<i64> = {
            let p: Vec<i64> = self
                .context
                .settings
                .focus_presets
                .iter()
                .copied()
                .take(3)
                .collect();
            if p.is_empty() {
                default_focus_presets()
            } else {
                p
            }
        };

        let reminder_min = self.context.settings.break_reminder_min;
        let overdue_break = reminder_min >= 10
            && (self
                .runtime
                .focus
                .as_ref()
                .map(|f| {
                    f.segment_start_at.is_some()
                        && calc_focus_elapsed(f, now) >= (reminder_min * 60) as f64
                })
                .unwrap_or(false)
                || (self.runtime.focus.is_none()
                    && self.runtime.break_timer.is_none()
                    && self.runtime.auto_current.is_some()
                    && now - self.last_break_reminder_at >= reminder_min * 60_000));

        let upcoming_event = self
            .context
            .events
            .iter()
            .filter(|ev| {
                ev.end_at > now
                    && ev.start_at >= now - 3 * 60_000
                    && ev.start_at <= now + 10 * 60_000
                    && !is_event_already_active(
                        ev,
                        self.runtime.focus.as_ref(),
                        self.runtime.break_timer.is_some(),
                        &self.context.tasks,
                    )
            })
            .min_by_key(|ev| ev.start_at)
            .map(|ev| {
                let mins_until = (((ev.start_at - now) as f64) / 60_000.0).ceil().max(0.0) as i64;
                let color = ev
                    .color
                    .as_deref()
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| event_dot_color(&ev.event_type));
                json!({
                    "id": ev.id.unwrap_or(ev.start_at),
                    "title": ev.title,
                    "type": ev.event_type,
                    "plannedMin": calc_event_focus_minutes(ev, now, default_min),
                    "startAt": ev.start_at,
                    "endAt": ev.end_at,
                    "minsUntil": mins_until,
                    "isLive": ev.start_at <= now && ev.end_at > now,
                    "color": color,
                    "taskId": ev.task_id,
                    "projectId": ev.project_id,
                })
            });

        let (progress, project_name, project_color) = if let Some(f) = &self.runtime.focus {
            let elapsed = calc_focus_elapsed(f, now);
            let prog = if f.mode == "stopwatch" {
                ((elapsed / 3600.0) * 100.0).clamp(0.0, 100.0)
            } else {
                ((elapsed / ((f.planned_min * 60).max(1) as f64)) * 100.0).clamp(0.0, 100.0)
            };
            let task_proj = focus_task_ids(f)
                .iter()
                .filter_map(|tid| self.context.tasks.iter().find(|t| t.id == *tid))
                .find_map(|t| t.project_id);
            let proj = f
                .project_id
                .or(task_proj)
                .and_then(|pid| self.context.projects.iter().find(|p| p.id == pid));
            (
                prog,
                proj.map(|p| Value::String(p.name.clone())),
                proj.map(|p| Value::String(p.color.clone())),
            )
        } else if let Some(b) = &self.runtime.break_timer {
            let elapsed = ((now - b.started_at) as f64 / 1000.0).max(0.0);
            let prog = ((elapsed / ((b.planned_min * 60).max(1) as f64)) * 100.0).clamp(0.0, 100.0);
            (prog, None, None)
        } else {
            (0.0, None, None)
        };

        let active_focus_task_ids: Vec<i64> = self
            .runtime
            .focus
            .as_ref()
            .map(focus_task_ids)
            .unwrap_or_default();
        let focus_task_id = active_focus_task_ids.first().copied();
        let (todos, total_todo_count) =
            build_floating_todos(&self.context.tasks, &self.context.projects, &active_focus_task_ids, 12);
        let (schedule_events, total_schedule_count) =
            build_floating_schedule(&self.context.events, day_start_ms, now, default_min, 8);

        let completed_prompt = if self.runtime.focus.is_none() && self.runtime.break_timer.is_none() {
            self.completed_banner.as_ref().map(|b| {
                let short_break_min = self.context.settings.short_break_min.clamp(1, 60);
                let long_break_min = self.context.settings.long_break_min.clamp(5, 90);
                let every = self.context.settings.long_break_every.max(2);
                let recommended = if today_sessions > 0 && today_sessions % every == 0 {
                    "long"
                } else {
                    "short"
                };
                let mut cp = json!({
                    "sessionId": b.session_id,
                    "durationSec": b.duration_sec,
                    "status": b.status,
                    "taskCount": b.task_ids.len(),
                    "shortBreakMin": short_break_min,
                    "longBreakMin": long_break_min,
                    "recommendedBreak": recommended,
                    "completedAt": b.completed_at,
                });
                if let Some(title) = b.task_title.as_deref().filter(|s| !s.is_empty()) {
                    if let Some(map) = cp.as_object_mut() {
                        map.insert("taskTitle".to_string(), json!(title));
                    }
                }
                cp
            })
        } else {
            None
        };

        let ending_soon_prompt = self.compute_ending_soon_prompt(now);
        let break_completed_prompt = if self.runtime.focus.is_none()
            && self.runtime.break_timer.is_none()
            && self.context.settings.continuous_mode
        {
            self.break_completed_prompt.clone()
        } else {
            None
        };

        let mut obj = json!({
            "active": tray.active,
            "paused": tray.paused,
            "mode": tray.mode,
            "label": tray.label,
            "timeText": tray.time_text,
            "progress": progress,
            "theme": self.context.settings.theme,
            "accent": self.context.settings.accent,
            "glassOpacity": self.context.settings.glass_opacity.clamp(25, 92),
            "floatingOpacity": self.context.settings.floating_opacity.clamp(20, 100),
            "floatingScale": self.context.settings.floating_scale.clamp(80, 135),
            "defaultMin": default_min,
            "todayFocusSec": today_focus_sec,
            "dailyFocusGoalMin": daily_goal_min,
            "todayGoalPct": today_goal_pct,
            "todaySessions": today_sessions,
            "overdueBreak": overdue_break,
            "upcomingEvent": upcoming_event,
            "completedPrompt": completed_prompt,
            "endingSoonPrompt": ending_soon_prompt,
            "breakCompletedPrompt": break_completed_prompt,
            "continuousMode": self.context.settings.continuous_mode,
            "presets": presets,
            "widgetStyle": self.context.settings.floating_widget_style,
            "autoHideOnHover": self.context.settings.floating_auto_hide,
            "locked": self.context.settings.floating_locked,
            "showTodos": self.context.settings.floating_show_todos,
            "todos": todos,
            "totalTodoCount": total_todo_count,
            "focusTaskId": focus_task_id,
            "focusTaskIds": active_focus_task_ids,
            "showSchedule": self.context.settings.floating_show_schedule,
            "scheduleEvents": schedule_events,
            "totalScheduleCount": total_schedule_count,
        });
        if let Some(map) = obj.as_object_mut() {
            if let Some(pn) = project_name {
                map.insert("projectName".to_string(), pn);
            }
            if let Some(pc) = project_color {
                map.insert("projectColor".to_string(), pc);
            }
        }
        obj
    }

    fn flush_auto_locked(&mut self, now: i64, min_sec: i64) -> Option<EngineCommit> {
        let seg = self.runtime.auto_current.take()?;
        let duration_sec = ((now - seg.start_at) as f64 / 1000.0).round() as i64;
        self.persist_runtime();
        if duration_sec < min_sec {
            return None;
        }
        let seq = self.journal.alloc_seq();
        let entry = TimeEntryRecord {
            task_id: None,
            task_ids: Vec::new(),
            project_id: None,
            category: seg.category,
            start_at: seg.start_at,
            end_at: now,
            duration_sec,
            source: "auto".to_string(),
            note: Some(truncate_chars(&format!("{} · {}", seg.app, seg.title), 120)),
            created_at: now,
            source_app: Some(truncate_chars(&seg.app, 200)),
            source_title: Some(truncate_chars(&seg.title, 200)),
            app_breakdown: None,
        };
        let commit = EngineCommit::AutoEntry { seq, entry };
        self.journal.commits.push(commit.clone());
        self.persist_journal();
        Some(commit)
    }

    fn flush_focus_app_segment_locked(&mut self, now: i64) -> bool {
        let Some(f) = self.runtime.focus.as_mut() else {
            return false;
        };
        if f.active_app_segment.is_none() {
            return false;
        }
        let closed = close_active_app_segment(&f.app_usage, f.active_app_segment.as_ref(), now);
        f.app_usage = closed;
        f.active_app_segment = None;
        self.persist_runtime();
        true
    }

    fn finish_focus_locked(&mut self, status: &str, now: i64) -> Option<(f64, EngineCommit, bool, i64)> {
        let f = self.runtime.focus.take()?;
        let elapsed_sec = calc_focus_elapsed(&f, now);
        let planned_sec = (f.planned_min * 60) as f64;
        let is_completed = status == "completed";
        let is_countdown = f.mode == "countdown";
        let booked_sec = if is_completed && is_countdown && elapsed_sec > planned_sec {
            planned_sec
        } else {
            elapsed_sec
        };
        let overtime_sec = if is_completed && is_countdown {
            (elapsed_sec - planned_sec).max(0.0)
        } else {
            0.0
        };
        let end_at = if overtime_sec > 0.0 {
            let min_end = f.start_at + (booked_sec * 1000.0).round() as i64;
            let trimmed = now - (overtime_sec * 1000.0).round() as i64;
            min_end.max(trimmed)
        } else {
            now
        };

        let linked_ids = focus_task_ids(&f);
        let linked_tasks: Vec<&TaskSummary> = linked_ids
            .iter()
            .filter_map(|tid| self.context.tasks.iter().find(|t| t.id == *tid))
            .collect();
        let primary_task_id = linked_ids.first().copied();
        let task_titles: Vec<String> = linked_tasks.iter().map(|t| t.title.clone()).collect();
        let task_title = task_titles.first().cloned();
        let project_id = f
            .project_id
            .or_else(|| linked_tasks.iter().find_map(|t| t.project_id));
        let custom_note = f.session_note.trim().to_string();

        let breakdown = finalize_focus_app_breakdown(
            &f.app_usage,
            f.active_app_segment.as_ref(),
            now,
            Some(booked_sec.round() as i64),
        );
        let app_breakdown = if breakdown.is_empty() {
            None
        } else {
            Some(breakdown)
        };

        let session_record = FocusSessionRecord {
            task_id: primary_task_id,
            task_ids: linked_ids.clone(),
            planned_min: f.planned_min,
            start_at: f.start_at,
            end_at: Some(end_at),
            pause_count: f.pause_count,
            status: status.to_string(),
            mode: Some(f.mode.clone()),
            note: if custom_note.is_empty() {
                None
            } else {
                Some(custom_note.clone())
            },
            distraction_count: Some(f.distraction_count),
            app_breakdown: app_breakdown.clone(),
        };

        let entry = if booked_sec >= 1.0 {
            let mins = ((booked_sec / 60.0).round() as i64).max(1);
            let note = if !custom_note.is_empty() {
                custom_note
            } else {
                match f.custom_label.as_deref() {
                    Some(lbl) if is_completed => format!("{lbl} · 专注 {mins} 分钟"),
                    Some(lbl) => format!("{lbl} · 中断 · 实际 {mins} 分钟"),
                    None if is_completed => format!("专注 {mins} 分钟"),
                    None => format!("专注中断 · 实际 {mins} 分钟"),
                }
            };
            Some(TimeEntryRecord {
                task_id: primary_task_id,
                task_ids: linked_ids.clone(),
                project_id,
                category: "focus".to_string(),
                start_at: f.start_at,
                end_at,
                duration_sec: booked_sec.round() as i64,
                source: "focus".to_string(),
                note: Some(note),
                created_at: now,
                source_app: None,
                source_title: None,
                app_breakdown: app_breakdown.clone(),
            })
        } else {
            None
        };

        let complete_task_ids: Vec<i64> =
            if is_completed && self.context.settings.auto_complete_task_on_focus {
                linked_tasks
                    .iter()
                    .filter(|t| t.status != "done")
                    .map(|t| t.id)
                    .collect()
            } else {
                Vec::new()
            };
        let complete_task_id = complete_task_ids.first().copied();

        let play_chime = is_completed && self.context.settings.play_completion_sound;

        let seq = self.journal.alloc_seq();
        let commit = EngineCommit::FocusFinish {
            seq,
            session: session_record,
            entry,
            complete_task_id,
            complete_task_ids,
            play_chime,
        };
        self.journal.commits.push(commit.clone());

        if is_countdown {
            self.runtime.cycle_context = Some(CycleContext {
                planned_min: f.planned_min,
                task_ids: linked_ids.clone(),
                project_id,
                custom_label: f.custom_label.clone(),
            });
        }

        if booked_sec >= 5.0 {
            self.completed_banner = Some(CompletedBanner {
                session_id: f.session_id,
                task_id: primary_task_id,
                task_ids: linked_ids,
                task_title,
                task_titles,
                duration_sec: booked_sec.round() as i64,
                mode: f.mode,
                status: status.to_string(),
                completed_at: end_at,
                distraction_count: f.distraction_count,
                app_breakdown,
            });
        }

        self.ending_soon_dismissed_key = None;
        self.ending_soon_notified_key = None;
        self.break_completed_prompt = None;
        self.focus_guard_last_hit = None;
        self.last_guard_alert = None;
        self.last_break_reminder_at = now;

        if is_completed
            && self.context.settings.auto_start_break
            && !self.context.settings.continuous_mode
        {
            let (day_key, day_start_ms) = local_day_info(now);
            let (_, completed_today) =
                compute_today_stats(&self.context, &self.journal, &day_key, day_start_ms);
            let every = self.context.settings.long_break_every.max(2);
            let kind = if completed_today > 0 && completed_today % every == 0 {
                "long"
            } else {
                "short"
            };
            let planned_min = if kind == "long" {
                self.context.settings.long_break_min.clamp(5, 90)
            } else {
                self.context.settings.short_break_min.clamp(1, 60)
            };
            self.auto_idle = false;
            self.completed_banner = None;
            self.due_event_prompt = None;
            self.runtime.break_timer = Some(BreakRuntime {
                kind: kind.to_string(),
                planned_min,
                started_at: now,
            });
        }

        self.persist_runtime();
        self.persist_journal();
        Some((booked_sec, commit, is_completed, f.planned_min))
    }

    fn start_focus_locked(&mut self, opts: StartFocusOptions, now: i64) -> Option<(Option<EngineCommit>, bool, bool)> {
        if self.runtime.focus.is_some() {
            return None;
        }
        let auto_commit = if self.runtime.auto_current.is_some() {
            let min_sec = self.context.settings.auto_min_sec;
            self.flush_auto_locked(now, min_sec)
        } else {
            None
        };
        let mode = if opts.mode.as_deref() == Some("stopwatch") {
            "stopwatch".to_string()
        } else {
            "countdown".to_string()
        };
        let default_min = self.default_min();
        let planned_min = if mode == "stopwatch" {
            opts.planned_min.unwrap_or(60).max(1)
        } else {
            opts.planned_min.unwrap_or(default_min).clamp(1, 1440)
        };
        let task_ids = normalize_task_ids(opts.task_ids.as_deref(), opts.task_id);
        let primary_task_id = task_ids.first().copied();
        let task_proj = task_ids
            .iter()
            .filter_map(|tid| self.context.tasks.iter().find(|t| t.id == *tid))
            .find_map(|t| t.project_id);
        let project_id = opts.project_id.or(task_proj);
        let custom_label = opts
            .custom_label
            .map(|s| truncate_chars(s.trim(), 60))
            .filter(|s| !s.is_empty());

        if mode == "countdown" {
            self.runtime.cycle_context = Some(CycleContext {
                planned_min,
                task_ids: task_ids.clone(),
                project_id,
                custom_label: custom_label.clone(),
            });
        }
        let session_id = self.runtime.next_session_id;
        self.runtime.next_session_id = self.runtime.next_session_id.saturating_add(1);
        self.runtime.focus = Some(FocusRuntime {
            session_id,
            mode,
            task_id: primary_task_id,
            task_ids,
            project_id,
            custom_label,
            planned_min,
            start_at: now,
            accumulated_sec: 0.0,
            segment_start_at: Some(now),
            pause_count: 0,
            session_note: String::new(),
            distraction_count: 0,
            app_usage: Vec::new(),
            active_app_segment: None,
        });
        self.runtime.break_timer = None;
        self.completed_banner = None;
        self.break_completed_prompt = None;
        self.ending_soon_dismissed_key = None;
        self.ending_soon_notified_key = None;
        self.due_event_prompt = None;
        self.focus_guard_last_hit = None;
        self.last_guard_alert = None;
        self.next_auto_poll_at = now;
        self.next_guard_poll_at = now + self.context.settings.focus_guard_interval_sec.max(2) * 1000;
        self.persist_runtime();
        Some((
            auto_commit,
            self.context.settings.auto_show_floating_on_focus,
            self.context.settings.auto_pause_media_on_focus,
        ))
    }

    fn prepare_sync_outputs(&mut self, now: i64, main_exists: bool, floating_open: bool, force_main: bool) -> SyncOutputs {
        let tray = self.build_tray_payload(now);
        let tip = tray::format_tooltip(&tray);
        let next_active = tray.active && !tray.paused;
        let next_is_focusing = tray.active && tray.mode == "focus";
        let next_paused = tray.paused;
        let next_min = if tray.default_min.is_finite() && tray.default_min > 0.0 {
            tray.default_min.round() as u32
        } else {
            25
        };
        let tray_key = format!(
            "{}|{}|{}|{}|{}|{}",
            tray.active, tray.paused, tray.mode, tray.time_text, tray.label, tray.default_min
        );
        let tray_changed = tray_key != self.last_tray_key;
        let tooltip_changed = tip != self.last_tray_tooltip;
        let icon_changed = next_active != self.last_tray_active;
        let menu_changed = next_is_focusing != self.last_tray_is_focusing
            || next_paused != self.last_tray_paused
            || next_min != self.last_tray_min;
        if tray_changed {
            self.last_tray_key = tray_key.clone();
            self.last_tray_tooltip = tip;
            self.last_tray_active = next_active;
            self.last_tray_is_focusing = next_is_focusing;
            self.last_tray_paused = next_paused;
            self.last_tray_min = next_min;
        }

        let floating_payload = self.build_floating_payload(now, &tray);
        let float_emit = if floating_open {
            let fk = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                tray_key,
                floating_payload["theme"].as_str().unwrap_or(""),
                floating_payload["accent"].as_str().unwrap_or(""),
                floating_payload["glassOpacity"].as_i64().unwrap_or(60),
                floating_payload["floatingOpacity"].as_i64().unwrap_or(76),
                floating_payload["floatingScale"].as_i64().unwrap_or(100),
                floating_payload["todayFocusSec"].as_i64().unwrap_or(0),
                floating_payload["todayGoalPct"].as_i64().unwrap_or(0),
                floating_payload["overdueBreak"].as_bool().unwrap_or(false),
                floating_payload["upcomingEvent"],
                floating_payload["completedPrompt"],
                floating_payload["endingSoonPrompt"],
                floating_payload["breakCompletedPrompt"],
                floating_payload["continuousMode"].as_bool().unwrap_or(false),
                floating_payload["widgetStyle"].as_str().unwrap_or(""),
                floating_payload["autoHideOnHover"].as_bool().unwrap_or(false),
                floating_payload["locked"].as_bool().unwrap_or(false),
                floating_payload["presets"],
                floating_payload["showTodos"].as_bool().unwrap_or(false),
                floating_payload["totalTodoCount"].as_u64().unwrap_or(0),
                floating_payload["focusTaskIds"],
                floating_payload["todos"],
                floating_payload["showSchedule"].as_bool().unwrap_or(false),
                floating_payload["totalScheduleCount"].as_u64().unwrap_or(0),
                floating_payload["scheduleEvents"],
            );
            if fk != self.last_float_key {
                self.last_float_key = fk;
                Some(floating_payload.clone())
            } else {
                None
            }
        } else {
            self.last_float_key.clear();
            None
        };

        let main_snapshot = if main_exists {
            let snap = self.snapshot(now, None);
            let timer_running = self
                .runtime
                .focus
                .as_ref()
                .map(|f| f.segment_start_at.is_some())
                .unwrap_or(false)
                || self.runtime.break_timer.is_some();
            let mk = format!(
                "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}",
                if timer_running { now / 1000 } else { 0 },
                snap.focus
                    .as_ref()
                    .map(|f| format!(
                        "{}:{}:{}:{:?}:{}:{:?}:{:?}:{:?}",
                        f.session_id,
                        f.planned_min,
                        f.pause_count,
                        f.segment_start_at,
                        f.distraction_count,
                        f.task_ids,
                        f.active_app_segment,
                        f.app_usage
                    ))
                    .unwrap_or_default(),
                snap.break_timer
                    .as_ref()
                    .map(|b| format!("{}:{}:{}", b.kind, b.planned_min, b.started_at))
                    .unwrap_or_default(),
                snap.auto_current
                    .as_ref()
                    .map(|a| format!("{}:{}:{}:{}", a.app, a.title, a.category, a.start_at))
                    .unwrap_or_default(),
                snap.auto_idle,
                snap.completed_banner
                    .as_ref()
                    .map(|b| b.session_id.to_string())
                    .unwrap_or_default(),
                snap.ending_soon_prompt
                    .as_ref()
                    .map(|p| format!("{}:{}", p.prompt_key, p.remaining_sec))
                    .unwrap_or_default(),
                snap.break_completed_prompt
                    .as_ref()
                    .map(|p| format!("{}:{}:{}", p.completed_at, p.next_focus_min, p.next_task_count))
                    .unwrap_or_default(),
                snap.focus_guard_last_hit.as_deref().unwrap_or(""),
                snap.due_event_prompt
                    .as_ref()
                    .map(|d| d.key.as_str())
                    .unwrap_or(""),
            );
            if force_main || mk != self.last_main_key {
                self.last_main_key = mk;
                Some(snap)
            } else {
                None
            }
        } else {
            self.last_main_key.clear();
            None
        };

        SyncOutputs {
            tray: if tray_changed {
                Some((tray, tooltip_changed, icon_changed, menu_changed))
            } else {
                None
            },
            floating_cache: floating_payload,
            floating_emit: float_emit,
            main_snapshot,
            floating_open,
        }
    }
}

struct SyncOutputs {
    tray: Option<(TrayStatePayload, bool, bool, bool)>,
    floating_cache: Value,
    floating_emit: Option<Value>,
    main_snapshot: Option<EngineSnapshot>,
    floating_open: bool,
}

fn apply_sync_outputs(app: &AppHandle, out: SyncOutputs) {
    let state = app.state::<AppState>();
    let (prev_auto_hide, prev_locked) = {
        let mut last = state.last_floating_state.lock().unwrap();
        let prev_ah = last
            .get("autoHideOnHover")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let prev_lk = last
            .get("locked")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        *last = out.floating_cache;
        (prev_ah, prev_lk)
    };
    let (next_auto_hide, next_locked) = {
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

    if let Some((tray, tip_changed, icon_changed, menu_changed)) = out.tray {
        let tip = tray::format_tooltip(&tray);
        *state.last_tray_state.lock().unwrap() = tray.clone();
        *state.last_tray_tooltip.lock().unwrap() = tip;
        tray::update_tray(
            app,
            &tray,
            tip_changed,
            icon_changed,
            menu_changed,
            out.floating_open,
        );
    }

    if let Some(payload) = out.floating_emit {
        let _ = app.emit_to(FLOATING_LABEL, "floating-state", payload);
        floating::sync_hover_watcher(app, !prev_auto_hide && next_auto_hide);
    }

    if prev_locked != next_locked {
        floating::sync_lock_state(app);
    }

    if let Some(snap) = out.main_snapshot {
        let _ = app.emit_to("main", "engine-state", snap);
    }
}

pub struct EngineHandle {
    inner: Mutex<EngineInner>,
    wake: Condvar,
}

impl EngineHandle {
    pub fn new(initial_dir: PathBuf) -> Self {
        let now = now_ms();
        let _ = fs::create_dir_all(&initial_dir);
        let data_dir = Some(initial_dir);
        let context: EngineContext = data_dir
            .as_ref()
            .and_then(|d| read_json(&d.join("engine-context.json")))
            .unwrap_or_default();
        let mut runtime: EngineRuntimeDisk = data_dir
            .as_ref()
            .and_then(|d| read_json(&d.join("engine-runtime.json")))
            .unwrap_or_default();
        let journal: JournalState = data_dir
            .as_ref()
            .and_then(|d| read_json(&d.join("bg-journal.json")))
            .unwrap_or_default();

        if let Some(seg) = &runtime.auto_current {
            if now - seg.start_at > AUTO_MAX_AGE_MS || seg.start_at > now + 60_000 {
                runtime.auto_current = None;
            }
        }
        if let Some(f) = runtime.focus.as_mut() {
            if let Some(seg) = &f.active_app_segment {
                if now - seg.start_at > MAX_FOCUS_APP_SEGMENT_MS || seg.start_at > now + 60_000 {
                    f.active_app_segment = None;
                }
            }
        }

        Self {
            inner: Mutex::new(EngineInner {
                data_dir,
                context,
                runtime,
                journal,
                auto_idle: false,
                completed_banner: None,
                break_completed_prompt: None,
                ending_soon_dismissed_key: None,
                ending_soon_notified_key: None,
                focus_guard_last_hit: None,
                due_event_prompt: None,
                last_break_reminder_at: now,
                next_auto_poll_at: now,
                next_guard_poll_at: now,
                next_schedule_check_at: now,
                handled_schedule_keys: HashSet::new(),
                snoozed_schedule_map: HashMap::new(),
                last_guard_alert: None,
                last_tray_key: String::new(),
                last_tray_tooltip: String::new(),
                last_tray_active: false,
                last_tray_is_focusing: false,
                last_tray_paused: false,
                last_tray_min: 25,
                last_float_key: String::new(),
                last_main_key: String::new(),
                shutting_down: false,
            }),
            wake: Condvar::new(),
        }
    }
}

fn emit_commits_if_main(app: &AppHandle, commits: Vec<EngineCommit>) {
    if commits.is_empty() {
        return;
    }
    if app.get_webview_window("main").is_some() {
        let _ = app.emit_to("main", "engine-commit", commits);
    }
}

fn emit_event_if_main(app: &AppHandle, payload: Value) {
    if app.get_webview_window("main").is_some() {
        let _ = app.emit_to("main", "engine-event", payload);
    }
}

fn send_notification(app: &AppHandle, title: &str, body: &str) {
    let _ = app.notification().builder().title(title).body(body).show();
}

pub fn build_live_floating_state(app: &AppHandle) -> Value {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let payload = {
        let mut inner = engine.inner.lock().unwrap();
        let tray = inner.build_tray_payload(now);
        let payload = inner.build_floating_payload(now, &tray);
        inner.last_float_key.clear();
        payload
    };
    let state = app.state::<AppState>();
    *state.last_floating_state.lock().unwrap() = payload.clone();
    payload
}

pub fn wake_and_resync(app: &AppHandle) {
    let engine = app.state::<EngineHandle>();
    {
        let mut inner = engine.inner.lock().unwrap();
        inner.last_float_key.clear();
    }
    engine.wake.notify_all();
    push_sync(app, false);
}

pub fn refresh_floating_cache(app: &AppHandle) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let payload = {
        let inner = engine.inner.lock().unwrap();
        let tray = inner.build_tray_payload(now);
        inner.build_floating_payload(now, &tray)
    };
    let state = app.state::<AppState>();
    *state.last_floating_state.lock().unwrap() = payload;
}

pub fn seed_initial_caches(app: &AppHandle) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let (tray, tip, floating_payload) = {
        let inner = engine.inner.lock().unwrap();
        let tray = inner.build_tray_payload(now);
        let tip = tray::format_tooltip(&tray);
        let floating_payload = inner.build_floating_payload(now, &tray);
        (tray, tip, floating_payload)
    };
    let state = app.state::<AppState>();
    *state.last_tray_state.lock().unwrap() = tray;
    *state.last_tray_tooltip.lock().unwrap() = tip;
    *state.last_floating_state.lock().unwrap() = floating_payload;
}

pub fn get_theme(app: &AppHandle) -> String {
    let engine = app.state::<EngineHandle>();
    let theme = engine.inner.lock().unwrap().context.settings.theme.clone();
    theme
}

pub fn push_sync(app: &AppHandle, force_main: bool) {
    let now = now_ms();
    let main_exists = app.get_webview_window("main").is_some();
    let floating_open = app.get_webview_window(FLOATING_LABEL).is_some();
    let engine = app.state::<EngineHandle>();
    let out = {
        let mut inner = engine.inner.lock().unwrap();
        inner.prepare_sync_outputs(now, main_exists, floating_open, force_main)
    };
    apply_sync_outputs(app, out);
}

pub fn sync_context(app: &AppHandle, ctx: EngineContext) {
    let now = now_ms();
    let main_exists = app.get_webview_window("main").is_some();
    let floating_open = app.get_webview_window(FLOATING_LABEL).is_some();
    let engine = app.state::<EngineHandle>();
    let (auto_commit, out) = {
        let mut inner = engine.inner.lock().unwrap();
        let rules_changed = inner.context.settings.auto_rules != ctx.settings.auto_rules;
        let auto_disabled = inner.context.settings.auto_enabled && !ctx.settings.auto_enabled;
        let mut auto_commit = None;
        if auto_disabled || rules_changed {
            if inner.runtime.auto_current.is_some() {
                let min_sec = inner.context.settings.auto_min_sec;
                auto_commit = inner.flush_auto_locked(now, min_sec);
            }
            inner.flush_focus_app_segment_locked(now);
        }
        if !ctx.settings.continuous_mode {
            inner.break_completed_prompt = None;
        }
        inner.context = ctx;
        inner.next_auto_poll_at = now;
        inner.next_guard_poll_at = now;
        inner.next_schedule_check_at = now;
        inner.persist_context();
        let out = inner.prepare_sync_outputs(now, main_exists, floating_open, false);
        (auto_commit, out)
    };
    engine.wake.notify_all();
    if let Some(c) = auto_commit {
        emit_commits_if_main(app, vec![c]);
    }
    apply_sync_outputs(app, out);
}

pub fn snapshot(app: &AppHandle, pending_action: Option<String>) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = engine.inner.lock().unwrap().snapshot(now, pending_action);
    snap
}

pub fn drain_commits(app: &AppHandle) -> Vec<EngineCommit> {
    let engine = app.state::<EngineHandle>();
    let commits = engine.inner.lock().unwrap().journal.commits.clone();
    commits
}

pub fn ack_commits(app: &AppHandle, up_to_seq: u64) {
    let engine = app.state::<EngineHandle>();
    let mut inner = engine.inner.lock().unwrap();
    if inner.journal.ack_up_to(up_to_seq) {
        inner.persist_journal();
    }
}

pub fn start_focus(app: &AppHandle, opts: StartFocusOptions) -> EngineSnapshot {
    let now = now_ms();
    let main_exists = app.get_webview_window("main").is_some();
    let engine = app.state::<EngineHandle>();
    let replace_active = opts.replace_active;
    let (commits, started, snap) = {
        let mut inner = engine.inner.lock().unwrap();
        let mut commits: Vec<EngineCommit> = Vec::new();
        if replace_active && inner.runtime.focus.is_some() {
            if let Some((_, finish_commit, _, _)) = inner.finish_focus_locked("aborted", now) {
                commits.push(finish_commit);
            }
        }
        let started = inner.start_focus_locked(opts, now);
        if let Some((Some(ref auto_c), _, _)) = started {
            commits.push(auto_c.clone());
        }
        (commits, started, inner.snapshot(now, None))
    };
    engine.wake.notify_all();
    if !commits.is_empty() {
        emit_commits_if_main(app, commits);
    }
    if let Some((_, show_floating, pause_media)) = started {
        if show_floating {
            floating::toggle_floating_spawn(app, Some(true), true);
        }
        if pause_media {
            crate::media_control::auto_pause_for_focus(app);
        }
    }
    push_sync(app, main_exists);
    snap
}

pub fn start_focus_default(app: &AppHandle) {
    let default_min = {
        let engine = app.state::<EngineHandle>();
        let mins = engine.inner.lock().unwrap().default_min();
        mins
    };
    let _ = start_focus(
        app,
        StartFocusOptions {
            mode: Some("countdown".to_string()),
            planned_min: Some(default_min),
            ..Default::default()
        },
    );
}

pub fn pause_focus(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if let Some(f) = inner.runtime.focus.as_mut() {
            if let Some(start) = f.segment_start_at.take() {
                f.accumulated_sec += ((now - start) as f64 / 1000.0).max(0.0);
                f.app_usage =
                    close_active_app_segment(&f.app_usage, f.active_app_segment.as_ref(), now);
                f.active_app_segment = None;
                inner.persist_runtime();
            }
        }
        inner.snapshot(now, None)
    };
    engine.wake.notify_all();
    push_sync(app, true);
    snap
}

pub fn resume_focus(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if let Some(f) = inner.runtime.focus.as_mut() {
            if f.segment_start_at.is_none() {
                f.segment_start_at = Some(now);
                f.pause_count += 1;
                inner.next_auto_poll_at = now;
                inner.next_guard_poll_at =
                    now + inner.context.settings.focus_guard_interval_sec.max(2) * 1000;
                inner.persist_runtime();
            }
        }
        inner.snapshot(now, None)
    };
    engine.wake.notify_all();
    push_sync(app, true);
    snap
}

pub fn toggle_pause_resume(app: &AppHandle) {
    let is_paused = {
        let engine = app.state::<EngineHandle>();
        let inner = engine.inner.lock().unwrap();
        inner
            .runtime
            .focus
            .as_ref()
            .map(|f| f.segment_start_at.is_none())
    };
    match is_paused {
        Some(true) => {
            let _ = resume_focus(app);
        }
        Some(false) => {
            let _ = pause_focus(app);
        }
        None => {}
    }
}

pub fn toggle_focus_shortcut(app: &AppHandle) {
    let has_focus = {
        let engine = app.state::<EngineHandle>();
        let active = engine.inner.lock().unwrap().runtime.focus.is_some();
        active
    };
    if has_focus {
        let _ = finish_focus(app, "aborted");
    } else {
        start_focus_default(app);
    }
}

pub fn extend_focus(app: &AppHandle, extra_min: i64) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if extra_min > 0 {
            if let Some(f) = inner.runtime.focus.as_mut() {
                if f.mode != "stopwatch" {
                    f.planned_min = (f.planned_min + extra_min).min(1440);
                    inner.persist_runtime();
                }
            }
        }
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn set_focus_note(app: &AppHandle, note: String) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if let Some(f) = inner.runtime.focus.as_mut() {
            f.session_note = truncate_chars(&note, 200);
            inner.persist_runtime();
        }
        inner.snapshot(now, None)
    };
    snap
}

pub fn set_focus_tasks(app: &AppHandle, task_ids: Vec<i64>) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        let norm = normalize_task_ids(Some(&task_ids), None);
        let derived_proj = norm
            .iter()
            .filter_map(|tid| inner.context.tasks.iter().find(|t| t.id == *tid))
            .find_map(|t| t.project_id);
        if let Some(f) = inner.runtime.focus.as_mut() {
            f.task_id = norm.first().copied();
            f.task_ids = norm.clone();
            if derived_proj.is_some() {
                f.project_id = derived_proj;
            } else if f.task_ids.is_empty() {
                f.project_id = None;
            }
            let updated_proj = f.project_id;
            if let Some(c) = inner.runtime.cycle_context.as_mut() {
                c.task_ids = norm;
                c.project_id = updated_proj;
            }
            inner.persist_runtime();
        }
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn toggle_focus_task(app: &AppHandle, task_id: i64) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if let Some(current) = inner.runtime.focus.as_ref().map(focus_task_ids) {
            let mut next = current;
            if let Some(pos) = next.iter().position(|id| *id == task_id) {
                next.remove(pos);
            } else if task_id > 0 && next.len() < 16 {
                next.push(task_id);
            }
            let derived_proj = next
                .iter()
                .filter_map(|tid| inner.context.tasks.iter().find(|t| t.id == *tid))
                .find_map(|t| t.project_id);
            if let Some(f) = inner.runtime.focus.as_mut() {
                f.task_id = next.first().copied();
                f.task_ids = next.clone();
                if derived_proj.is_some() {
                    f.project_id = derived_proj;
                } else if f.task_ids.is_empty() {
                    f.project_id = None;
                }
                let updated_proj = f.project_id;
                if let Some(c) = inner.runtime.cycle_context.as_mut() {
                    c.task_ids = next;
                    c.project_id = updated_proj;
                }
                inner.persist_runtime();
            }
        }
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn finish_focus(app: &AppHandle, status: &str) -> FinishFocusResult {
    let now = now_ms();
    let normalized = if status == "completed" {
        "completed"
    } else {
        "aborted"
    };
    let engine = app.state::<EngineHandle>();
    let (finished, snap) = {
        let mut inner = engine.inner.lock().unwrap();
        let res = inner.finish_focus_locked(normalized, now);
        (res, inner.snapshot(now, None))
    };
    engine.wake.notify_all();
    let booked_sec = finished.as_ref().map(|(b, _, _, _)| *b);
    if let Some((_, commit, is_completed, planned_min)) = finished {
        emit_commits_if_main(app, vec![commit]);
        if is_completed {
            send_notification(
                app,
                "专注完成",
                &format!("已完成 {planned_min} 分钟专注，休息一下吧"),
            );
            emit_event_if_main(
                app,
                json!({
                    "type": "focus-completed",
                    "plannedMin": planned_min
                }),
            );
        }
    }
    push_sync(app, true);
    FinishFocusResult {
        booked_sec,
        snapshot: snap,
    }
}

pub fn cancel_focus(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        let had = inner.runtime.focus.take().is_some();
        if had {
            inner.focus_guard_last_hit = None;
            inner.last_guard_alert = None;
            inner.persist_runtime();
        }
        inner.snapshot(now, None)
    };
    engine.wake.notify_all();
    push_sync(app, true);
    snap
}

pub fn start_break(
    app: &AppHandle,
    kind: &str,
    custom_planned_min: Option<i64>,
    replace_active: bool,
) -> EngineSnapshot {
    let now = now_ms();
    let norm = if kind == "long" { "long" } else { "short" };
    let engine = app.state::<EngineHandle>();
    let (commits, snap) = {
        let mut inner = engine.inner.lock().unwrap();
        let mut commits: Vec<EngineCommit> = Vec::new();
        if replace_active && inner.runtime.focus.is_some() {
            if let Some((_, finish_commit, _, _)) = inner.finish_focus_locked("aborted", now) {
                commits.push(finish_commit);
            }
        }
        if inner.runtime.auto_current.is_some() {
            let min_sec = inner.context.settings.auto_min_sec;
            if let Some(c) = inner.flush_auto_locked(now, min_sec) {
                commits.push(c);
            }
        }
        let planned_min = match custom_planned_min.filter(|m| *m > 0) {
            Some(m) => m.clamp(1, 1440),
            None if norm == "long" => inner.context.settings.long_break_min.clamp(5, 90),
            None => inner.context.settings.short_break_min.clamp(1, 60),
        };
        inner.auto_idle = false;
        inner.completed_banner = None;
        inner.break_completed_prompt = None;
        inner.due_event_prompt = None;
        inner.runtime.break_timer = Some(BreakRuntime {
            kind: norm.to_string(),
            planned_min,
            started_at: now,
        });
        inner.persist_runtime();
        (commits, inner.snapshot(now, None))
    };
    engine.wake.notify_all();
    if !commits.is_empty() {
        emit_commits_if_main(app, commits);
    }
    push_sync(app, true);
    snap
}

pub fn skip_break(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if let Some(b) = inner.runtime.break_timer.take() {
            if inner.context.settings.continuous_mode {
                inner.break_completed_prompt =
                    Some(inner.build_break_completed_prompt(&b.kind, b.planned_min, now));
            }
            inner.persist_runtime();
        }
        inner.snapshot(now, None)
    };
    engine.wake.notify_all();
    push_sync(app, true);
    snap
}

pub fn extend_break(app: &AppHandle, extra_min: i64) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        if extra_min > 0 {
            if let Some(b) = inner.runtime.break_timer.as_mut() {
                b.planned_min = (b.planned_min + extra_min).min(180);
                inner.persist_runtime();
            }
        }
        inner.snapshot(now, None)
    };
    engine.wake.notify_all();
    push_sync(app, true);
    snap
}

pub fn dismiss_banner(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        inner.completed_banner = None;
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn dismiss_ending_soon(app: &AppHandle, prompt_key: Option<String>) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        let key = prompt_key.or_else(|| {
            inner
                .runtime
                .focus
                .as_ref()
                .map(|f| format!("{}:{}", f.session_id, f.planned_min.max(1)))
        });
        inner.ending_soon_dismissed_key = key;
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn dismiss_break_completed(app: &AppHandle) -> EngineSnapshot {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let snap = {
        let mut inner = engine.inner.lock().unwrap();
        inner.break_completed_prompt = None;
        inner.runtime.cycle_context = None;
        inner.persist_runtime();
        inner.snapshot(now, None)
    };
    push_sync(app, true);
    snap
}

pub fn confirm_next_focus(app: &AppHandle) -> EngineSnapshot {
    let opts = {
        let engine = app.state::<EngineHandle>();
        let inner = engine.inner.lock().unwrap();
        if let Some(p) = inner.break_completed_prompt.as_ref() {
            StartFocusOptions {
                mode: Some("countdown".to_string()),
                planned_min: Some(p.next_focus_min),
                task_id: p.next_task_id,
                task_ids: if p.next_task_ids.is_empty() {
                    None
                } else {
                    Some(p.next_task_ids.clone())
                },
                project_id: p.next_project_id,
                custom_label: p.next_custom_label.clone(),
                replace_active: false,
            }
        } else {
            let prompt = inner.build_break_completed_prompt("short", 5, now_ms());
            StartFocusOptions {
                mode: Some("countdown".to_string()),
                planned_min: Some(prompt.next_focus_min),
                task_id: prompt.next_task_id,
                task_ids: if prompt.next_task_ids.is_empty() {
                    None
                } else {
                    Some(prompt.next_task_ids)
                },
                project_id: prompt.next_project_id,
                custom_label: prompt.next_custom_label,
                replace_active: false,
            }
        }
    };
    start_focus(app, opts)
}

pub fn set_continuous_mode(app: &AppHandle, enabled: bool) {
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.continuous_mode = enabled;
        if !enabled {
            inner.break_completed_prompt = None;
        }
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: None,
            floating_opacity: None,
            floating_scale: None,
            continuous_mode: Some(enabled),
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, true);
}

pub fn snooze_schedule(app: &AppHandle, key: String, minutes: i64) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    {
        let mut inner = engine.inner.lock().unwrap();
        inner.handled_schedule_keys.remove(&key);
        inner
            .snoozed_schedule_map
            .insert(key.clone(), now + minutes.max(1) * 60_000);
        if inner
            .due_event_prompt
            .as_ref()
            .map(|d| d.key == key)
            .unwrap_or(false)
        {
            inner.due_event_prompt = None;
        }
    }
    push_sync(app, true);
}

pub fn set_floating_style(app: &AppHandle, style: String) {
    let valid = match style.as_str() {
        "work-hours" | "expanded" | "minimal" => style,
        _ => "timer".to_string(),
    };
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.floating_widget_style = valid.clone();
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: Some(valid),
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: None,
            floating_opacity: None,
            floating_scale: None,
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn set_floating_auto_hide(app: &AppHandle, enabled: bool) {
    let engine = app.state::<EngineHandle>();
    let (prev, commit) = {
        let mut inner = engine.inner.lock().unwrap();
        let prev = inner.context.settings.floating_auto_hide;
        inner.context.settings.floating_auto_hide = enabled;
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: Some(enabled),
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: None,
            floating_opacity: None,
            floating_scale: None,
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        (prev, c)
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
    floating::sync_hover_watcher(app, !prev && enabled);
}

pub fn set_floating_locked(app: &AppHandle, enabled: bool, notify_user: bool) {
    let engine = app.state::<EngineHandle>();
    let (changed, commit) = {
        let mut inner = engine.inner.lock().unwrap();
        let prev = inner.context.settings.floating_locked;
        if prev == enabled {
            (false, None)
        } else {
            inner.context.settings.floating_locked = enabled;
            inner.persist_context();
            let seq = inner.journal.alloc_seq();
            let c = EngineCommit::SettingPatch {
                seq,
                floating_widget_style: None,
                floating_auto_hide: None,
                floating_locked: Some(enabled),
                floating_show_todos: None,
                floating_show_schedule: None,
                floating_opacity: None,
                floating_scale: None,
                continuous_mode: None,
            };
            inner.journal.commits.push(c.clone());
            inner.persist_journal();
            (true, Some(c))
        }
    };
    if let Some(c) = commit {
        emit_commits_if_main(app, vec![c]);
    }
    push_sync(app, false);
    floating::sync_lock_state(app);
    if changed {
        emit_event_if_main(
            app,
            json!({
                "type": "floating-lock-changed",
                "locked": enabled,
            }),
        );
        if notify_user {
            if enabled {
                send_notification(
                    app,
                    "悬浮窗已锁定（鼠标穿透）",
                    "点击将直接穿透至下方应用；按 Ctrl+Shift+L 或右键托盘图标即可解锁",
                );
            } else {
                send_notification(app, "悬浮窗已解锁", "已恢复悬浮窗拖拽与点击交互");
            }
        }
    }
}

pub fn toggle_floating_locked(app: &AppHandle, from_shortcut: bool) {
    let current = {
        let engine = app.state::<EngineHandle>();
        let v = engine.inner.lock().unwrap().context.settings.floating_locked;
        v
    };
    let floating_open = app.get_webview_window(FLOATING_LABEL).is_some();
    if from_shortcut && !floating_open && !current {
        return;
    }
    let next = !current;
    set_floating_locked(app, next, from_shortcut || next);
}

pub fn set_floating_show_todos(app: &AppHandle, enabled: bool) {
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.floating_show_todos = enabled;
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: Some(enabled),
            floating_show_schedule: None,
            floating_opacity: None,
            floating_scale: None,
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn set_floating_show_schedule(app: &AppHandle, enabled: bool) {
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.floating_show_schedule = enabled;
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: Some(enabled),
            floating_opacity: None,
            floating_scale: None,
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn set_floating_opacity(app: &AppHandle, opacity: i64) {
    let clamped = opacity.clamp(20, 100);
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.floating_opacity = clamped;
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: None,
            floating_opacity: Some(clamped),
            floating_scale: None,
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn set_floating_scale(app: &AppHandle, scale: i64) {
    let clamped = scale.clamp(80, 135);
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        inner.context.settings.floating_scale = clamped;
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::SettingPatch {
            seq,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: None,
            floating_show_todos: None,
            floating_show_schedule: None,
            floating_opacity: None,
            floating_scale: Some(clamped),
            continuous_mode: None,
        };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn complete_task(app: &AppHandle, task_id: i64) {
    let engine = app.state::<EngineHandle>();
    let commit = {
        let mut inner = engine.inner.lock().unwrap();
        let Some(task) = inner.context.tasks.iter_mut().find(|t| t.id == task_id) else {
            return;
        };
        if task.status == "done" {
            return;
        }
        task.status = "done".to_string();
        inner.persist_context();
        let seq = inner.journal.alloc_seq();
        let c = EngineCommit::TaskComplete { seq, task_id };
        inner.journal.commits.push(c.clone());
        inner.persist_journal();
        c
    };
    emit_commits_if_main(app, vec![commit]);
    push_sync(app, false);
}

pub fn reset_runtime(app: &AppHandle) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    {
        let mut inner = engine.inner.lock().unwrap();
        inner.runtime = EngineRuntimeDisk::default();
        inner.journal = JournalState::default();
        inner.auto_idle = false;
        inner.completed_banner = None;
        inner.break_completed_prompt = None;
        inner.ending_soon_dismissed_key = None;
        inner.ending_soon_notified_key = None;
        inner.focus_guard_last_hit = None;
        inner.due_event_prompt = None;
        inner.handled_schedule_keys.clear();
        inner.snoozed_schedule_map.clear();
        inner.last_guard_alert = None;
        inner.last_break_reminder_at = now;
        inner.persist_runtime();
        inner.persist_journal();
    }
    engine.wake.notify_all();
    push_sync(app, true);
}

pub fn flush_for_power_event(app: &AppHandle) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    let auto_commit = {
        let mut inner = engine.inner.lock().unwrap();
        let min_sec = inner.context.settings.auto_min_sec;
        let c = if inner.runtime.auto_current.is_some() {
            inner.flush_auto_locked(now, min_sec)
        } else {
            None
        };
        inner.flush_focus_app_segment_locked(now);
        c
    };
    if let Some(c) = auto_commit {
        emit_commits_if_main(app, vec![c]);
    }
    push_sync(app, false);
}

pub fn flush_for_migration(app: &AppHandle) {
    let engine = app.state::<EngineHandle>();
    let inner = engine.inner.lock().unwrap();
    inner.persist_context();
    inner.persist_runtime();
    inner.persist_journal();
}

pub fn set_data_dir(app: &AppHandle, new_dir: PathBuf) {
    let engine = app.state::<EngineHandle>();
    let mut inner = engine.inner.lock().unwrap();
    inner.data_dir = Some(new_dir);
}

pub fn prepare_shutdown(app: &AppHandle) {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();
    {
        let mut inner = engine.inner.lock().unwrap();
        inner.shutting_down = true;
        let min_sec = inner.context.settings.auto_min_sec;
        if inner.runtime.auto_current.is_some() {
            let _ = inner.flush_auto_locked(now, min_sec);
        }
        inner.flush_focus_app_segment_locked(now);
        inner.persist_runtime();
        inner.persist_journal();
    }
    engine.wake.notify_all();
}

// =========================================================================
// Adaptive Background Loop
// =========================================================================

fn step_engine(app: &AppHandle) -> Duration {
    let now = now_ms();
    let engine = app.state::<EngineHandle>();

    // Phase 1: check timers, decide which polls are due (under lock, fast)
    let (
        focus_done,
        ending_soon_alert,
        break_done,
        break_play_chime,
        break_continuous_next_min,
        need_auto_poll,
        need_guard_poll,
        due_schedule,
        break_reminder,
    ) = {
        let mut inner = engine.inner.lock().unwrap();
        if inner.shutting_down {
            return Duration::from_millis(500);
        }

        let focus_done = if let Some(f) = &inner.runtime.focus {
            if f.segment_start_at.is_some()
                && f.mode == "countdown"
                && calc_focus_elapsed(f, now) >= (f.planned_min * 60) as f64
            {
                inner.finish_focus_locked("completed", now)
            } else {
                None
            }
        } else {
            None
        };

        let ending_soon_alert = if let Some(prompt) = inner.compute_ending_soon_prompt(now) {
            if inner.ending_soon_notified_key.as_deref() != Some(prompt.prompt_key.as_str()) {
                inner.ending_soon_notified_key = Some(prompt.prompt_key.clone());
                Some(prompt)
            } else {
                None
            }
        } else {
            None
        };

        let (break_done, break_play_chime, break_continuous_next_min) =
            if let Some(b) = &inner.runtime.break_timer {
                let elapsed = ((now - b.started_at) as f64 / 1000.0).max(0.0);
                if elapsed >= (b.planned_min * 60) as f64 {
                    let b_kind = b.kind.clone();
                    let b_planned = b.planned_min;
                    inner.runtime.break_timer = None;
                    inner.last_break_reminder_at = now;
                    let next_min = if inner.context.settings.continuous_mode {
                        let prompt = inner.build_break_completed_prompt(&b_kind, b_planned, now);
                        let m = prompt.next_focus_min;
                        inner.break_completed_prompt = Some(prompt);
                        Some(m)
                    } else {
                        None
                    };
                    inner.persist_runtime();
                    (true, inner.context.settings.play_completion_sound, next_min)
                } else {
                    (false, false, None)
                }
            } else {
                (false, false, None)
            };

        let is_focus_running = inner
            .runtime
            .focus
            .as_ref()
            .map(|f| f.segment_start_at.is_some())
            .unwrap_or(false);
        let is_breaking = inner.runtime.break_timer.is_some();

        let need_auto_poll = if inner.context.settings.auto_enabled && now >= inner.next_auto_poll_at
        {
            let interval_sec = compute_auto_poll_interval_sec(
                inner.context.settings.auto_interval_sec,
                is_focus_running,
            );
            inner.next_auto_poll_at = now + interval_sec * 1000;
            true
        } else {
            false
        };

        let has_guard_rules = inner
            .context
            .settings
            .focus_guard_rules
            .iter()
            .any(|r| r.enabled);
        let need_guard_poll = if is_focus_running
            && inner.context.settings.focus_guard_enabled
            && has_guard_rules
            && now >= inner.next_guard_poll_at
        {
            let g_sec = inner.context.settings.focus_guard_interval_sec.max(2);
            inner.next_guard_poll_at = now + g_sec * 1000;
            true
        } else {
            false
        };

        let due_schedule = if (inner.context.settings.schedule_reminder_enabled
            || inner.context.settings.auto_start_schedule_focus)
            && now >= inner.next_schedule_check_at
        {
            let sched_interval = if is_focus_running || is_breaking {
                5_000
            } else {
                15_000
            };
            inner.next_schedule_check_at = now + sched_interval;
            find_due_schedule_event(
                &inner.context.events,
                now,
                &inner.handled_schedule_keys,
                &inner.snoozed_schedule_map,
            )
            .cloned()
        } else {
            None
        };

        let reminder_min = inner.context.settings.break_reminder_min;
        let break_reminder = if inner.runtime.focus.is_none()
            && inner.runtime.break_timer.is_none()
            && inner.runtime.auto_current.is_some()
            && reminder_min >= 10
            && now - inner.last_break_reminder_at >= reminder_min * 60_000
        {
            inner.last_break_reminder_at = now;
            Some(reminder_min)
        } else {
            None
        };

        (
            focus_done,
            ending_soon_alert,
            break_done,
            break_play_chime,
            break_continuous_next_min,
            need_auto_poll,
            need_guard_poll,
            due_schedule,
            break_reminder,
        )
    };

    // Emit timer completion side-effects outside lock
    if let Some(prompt) = ending_soon_alert {
        send_notification(
            app,
            "专注即将结束（剩余 1 分钟）",
            &format!("正在「{}」· 可在悬浮窗或主窗口一键延长 5 / 10 / 15 分钟", prompt.label),
        );
        emit_event_if_main(
            app,
            json!({
                "type": "focus-ending-soon",
                "remainingSec": prompt.remaining_sec,
                "label": prompt.label,
            }),
        );
    }

    if let Some((_, commit, is_completed, planned_min)) = focus_done {
        emit_commits_if_main(app, vec![commit]);
        if is_completed {
            send_notification(
                app,
                "专注完成",
                &format!("已完成 {planned_min} 分钟专注，休息一下吧"),
            );
            emit_event_if_main(
                app,
                json!({
                    "type": "focus-completed",
                    "plannedMin": planned_min
                }),
            );
        }
    }

    if break_done {
        let body = if let Some(next_min) = break_continuous_next_min {
            format!("点击悬浮窗或主窗口确认进入下一轮 {next_min} 分钟专注")
        } else {
            "准备好继续下一段专注了吗？".to_string()
        };
        send_notification(app, "休息结束", &body);
        emit_event_if_main(
            app,
            json!({
                "type": "break-completed",
                "playChime": break_play_chime
            }),
        );
    }

    if let Some(mins) = break_reminder {
        send_notification(
            app,
            "久坐提醒",
            &format!("已连续工作 {mins} 分钟，起来喝口水活动一下"),
        );
        emit_event_if_main(
            app,
            json!({
                "type": "break-reminder",
                "minutes": mins
            }),
        );
    }

    // Phase 2: Win32 foreground sampling OUTSIDE lock (reuse sample across auto/guard/schedule)
    let sampled_info: Option<ActiveWindowInfo> =
        if need_auto_poll || need_guard_poll || due_schedule.is_some() {
            Some(win_monitor::get_active_window_info())
        } else {
            None
        };

    // Phase 3: Apply auto-tracking, focus guard, and schedule triggers
    let mut pending_commits: Vec<EngineCommit> = Vec::new();
    let mut guard_alert: Option<String> = None;
    let mut sched_auto_started: Option<(String, i64, bool, bool)> = None;
    let mut sched_due_emit: Option<(DueEventPrompt, bool)> = None;

    {
        let mut inner = engine.inner.lock().unwrap();
        let now2 = now_ms();

        // 3a) Auto activity tracking
        if need_auto_poll && inner.context.settings.auto_enabled && !inner.shutting_down {
            let info = sampled_info.as_ref().unwrap();
            let app_name = info.app.trim();
            let title = info.title.trim();
            let idle_threshold = inner.context.settings.auto_idle_pause_sec;
            let is_afk = idle_threshold > 0 && (info.idle_sec as i64) >= idle_threshold;

            if inner.runtime.break_timer.is_some() {
                if inner.runtime.auto_current.is_some() {
                    let min_sec = inner.context.settings.auto_min_sec;
                    if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                        pending_commits.push(c);
                    }
                }
                inner.auto_idle = false;
            } else if let Some(f_paused) = inner
                .runtime
                .focus
                .as_ref()
                .map(|f| f.segment_start_at.is_none())
            {
                if f_paused {
                    inner.flush_focus_app_segment_locked(now2);
                    if inner.runtime.auto_current.is_some() {
                        let min_sec = inner.context.settings.auto_min_sec;
                        if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                            pending_commits.push(c);
                        }
                    }
                } else {
                    // Running focus: track appBreakdown only (NEVER emit standalone auto entry)
                    if inner.runtime.auto_current.is_some() {
                        let min_sec = inner.context.settings.auto_min_sec;
                        if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                            pending_commits.push(c);
                        }
                    }
                    if is_afk {
                        inner.flush_focus_app_segment_locked(now2);
                        inner.auto_idle = true;
                    } else {
                        inner.auto_idle = false;
                        if (app_name.is_empty() && title.is_empty())
                            || is_self_window(app_name, title)
                        {
                            inner.flush_focus_app_segment_locked(now2);
                        } else {
                            let category =
                                classify_window(app_name, title, &inner.context.settings.auto_rules);
                            if let Some(f) = inner.runtime.focus.as_mut() {
                                let keep = f.active_app_segment.as_ref().map(|active| {
                                    active.app.to_lowercase() == app_name.to_lowercase()
                                        && active.category == category
                                        && (now2 - active.start_at) < MAX_FOCUS_APP_SEGMENT_MS
                                });
                                if keep == Some(true) {
                                    if let Some(active) = f.active_app_segment.as_mut() {
                                        active.title = title.to_string();
                                    }
                                } else {
                                    let updated = close_active_app_segment(
                                        &f.app_usage,
                                        f.active_app_segment.as_ref(),
                                        now2,
                                    );
                                    f.app_usage = updated;
                                    f.active_app_segment = Some(FocusAppSegment {
                                        app: app_name.to_string(),
                                        title: title.to_string(),
                                        category,
                                        start_at: now2,
                                    });
                                }
                                inner.persist_runtime();
                            }
                        }
                    }
                }
            } else {
                // Idle (no focus, no break): standalone auto entries
                if is_afk {
                    if inner.runtime.auto_current.is_some() {
                        let min_sec = inner.context.settings.auto_min_sec;
                        if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                            pending_commits.push(c);
                        }
                    }
                    inner.auto_idle = true;
                } else {
                    inner.auto_idle = false;
                    if (app_name.is_empty() && title.is_empty()) || is_self_window(app_name, title)
                    {
                        if inner.runtime.auto_current.is_some() {
                            let min_sec = inner.context.settings.auto_min_sec;
                            if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                                pending_commits.push(c);
                            }
                        }
                    } else {
                        let category =
                            classify_window(app_name, title, &inner.context.settings.auto_rules);
                        let same_and_fresh = inner.runtime.auto_current.as_ref().map(|cur| {
                            cur.app.to_lowercase() == app_name.to_lowercase()
                                && cur.category == category
                                && (now2 - cur.start_at) < AUTO_SEGMENT_MAX_MS
                        });
                        if same_and_fresh == Some(true) {
                            if let Some(cur) = inner.runtime.auto_current.as_mut() {
                                cur.title = title.to_string();
                            }
                            inner.persist_runtime();
                        } else {
                            if inner.runtime.auto_current.is_some() {
                                let min_sec = inner.context.settings.auto_min_sec;
                                if let Some(c) = inner.flush_auto_locked(now2, min_sec) {
                                    pending_commits.push(c);
                                }
                            }
                            inner.runtime.auto_current = Some(AutoSegment {
                                app: app_name.to_string(),
                                title: title.to_string(),
                                category,
                                start_at: now2,
                            });
                            inner.persist_runtime();
                        }
                    }
                }
            }
        }

        // 3b) Focus Guard
        if need_guard_poll && inner.context.settings.focus_guard_enabled {
            let info = sampled_info.as_ref().unwrap();
            let is_running = inner
                .runtime
                .focus
                .as_ref()
                .map(|f| f.segment_start_at.is_some())
                .unwrap_or(false);
            if is_running && !is_self_window(&info.app, &info.title) {
                if let Some(hit) = match_blocked(
                    &info.app,
                    &info.title,
                    &inner.context.settings.focus_guard_rules,
                ) {
                    let kw = hit.keyword.clone();
                    let in_cooldown = inner
                        .last_guard_alert
                        .as_ref()
                        .map(|(last_kw, at)| *last_kw == kw && now2 - *at < GUARD_COOLDOWN_MS)
                        .unwrap_or(false);
                    if !in_cooldown {
                        inner.last_guard_alert = Some((kw.clone(), now2));
                        inner.focus_guard_last_hit = Some(kw.clone());
                        if let Some(f) = inner.runtime.focus.as_mut() {
                            f.distraction_count += 1;
                            inner.persist_runtime();
                        }
                        guard_alert = Some(kw);
                    }
                }
            }
        }

        // 3c) Schedule reminders & optional auto-start
        if let Some(due) = due_schedule {
            let info = sampled_info.as_ref().unwrap();
            let key = event_trigger_key(&due);
            inner.handled_schedule_keys.insert(key.clone());
            inner.snoozed_schedule_map.remove(&key);
            if !is_event_already_active(
                &due,
                inner.runtime.focus.as_ref(),
                inner.runtime.break_timer.is_some(),
                &inner.context.tasks,
            ) {
            let default_min = inner.default_min();
            let mins = calc_event_focus_minutes(&due, now2, default_min);
            let custom_label = if due.task_id.is_none() {
                Some(due.title.clone())
            } else {
                None
            };
            let is_idle_afk = info.idle_sec >= 120;
            if should_auto_start_schedule(
                &due,
                inner.context.settings.auto_start_schedule_focus,
                inner.runtime.focus.is_some(),
                inner.runtime.break_timer.is_some(),
                is_idle_afk,
            ) {
                if let Some((auto_commit, show_floating, pause_media)) = inner.start_focus_locked(
                    StartFocusOptions {
                        mode: Some("countdown".to_string()),
                        planned_min: Some(mins),
                        task_id: due.task_id,
                        task_ids: due.task_id.map(|id| vec![id]),
                        project_id: due.project_id,
                        custom_label,
                        replace_active: false,
                    },
                    now2,
                ) {
                    if let Some(c) = auto_commit {
                        pending_commits.push(c);
                    }
                    sched_auto_started = Some((due.title, mins, show_floating, pause_media));
                }
            } else if inner.context.settings.schedule_reminder_enabled {
                let color = due
                    .color
                    .clone()
                    .filter(|c| !c.is_empty())
                    .unwrap_or_else(|| event_dot_color(&due.event_type).to_string());
                let prompt = DueEventPrompt {
                    key,
                    event_id: due.id,
                    title: due.title,
                    event_type: due.event_type,
                    planned_min: mins,
                    start_at: due.start_at,
                    end_at: due.end_at,
                    task_id: due.task_id,
                    project_id: due.project_id,
                    color,
                };
                let can_act =
                    inner.runtime.focus.is_none() && inner.runtime.break_timer.is_none();
                inner.due_event_prompt = Some(prompt.clone());
                sched_due_emit = Some((prompt, can_act));
            }
            }
        }
    }

    // Outside lock: notifications & events
    if !pending_commits.is_empty() {
        emit_commits_if_main(app, pending_commits);
    }
    if let Some(kw) = guard_alert {
        send_notification(app, "专注守护", &format!("检测到干扰：{kw}"));
        emit_event_if_main(
            app,
            json!({
                "type": "focus-guard-hit",
                "keyword": kw
            }),
        );
    }
    if let Some((title, mins, show_floating, pause_media)) = sched_auto_started {
        if show_floating {
            floating::toggle_floating_spawn(app, Some(true), true);
        }
        if pause_media {
            crate::media_control::auto_pause_for_focus(app);
        }
        send_notification(
            app,
            "已按日程自动开始专注",
            &format!("「{title}」 · {mins} 分钟"),
        );
        emit_event_if_main(
            app,
            json!({
                "type": "schedule-auto-started",
                "title": title,
                "plannedMin": mins
            }),
        );
    }
    if let Some((prompt, can_act)) = sched_due_emit {
        match prompt.event_type.as_str() {
            "task" => send_notification(
                app,
                &format!("日程到点：{}", prompt.title),
                &format!("计划 {} 分钟，点击可进入专注", prompt.planned_min),
            ),
            "break" => send_notification(
                app,
                &format!("休息时间：{}", prompt.title),
                "起身活动一下，放松眼睛",
            ),
            _ => send_notification(
                app,
                &format!("日程提醒：{}", prompt.title),
                &format!(
                    "{}已到开始时间",
                    if prompt.event_type == "meeting" {
                        "会议"
                    } else {
                        "日程"
                    }
                ),
            ),
        }
        emit_event_if_main(
            app,
            json!({
                "type": "schedule-due",
                "prompt": prompt,
                "canAct": can_act
            }),
        );
    }

    push_sync(app, false);

    // Compute adaptive sleep duration
    let after = now_ms();
    let inner = engine.inner.lock().unwrap();
    let timer_active = inner
        .runtime
        .focus
        .as_ref()
        .map(|f| f.segment_start_at.is_some())
        .unwrap_or(false)
        || inner.runtime.break_timer.is_some();
    if timer_active {
        let focus_seg_start = inner.runtime.focus.as_ref().and_then(|f| f.segment_start_at);
        let focus_acc = inner
            .runtime
            .focus
            .as_ref()
            .map(|f| f.accumulated_sec)
            .unwrap_or(0.0);
        let break_started = inner.runtime.break_timer.as_ref().map(|b| b.started_at);
        let mut wait_ms = compute_active_timer_wait_ms(after, focus_seg_start, focus_acc, break_started);
        if inner.context.settings.focus_guard_enabled {
            wait_ms = wait_ms.min((inner.next_guard_poll_at - after).max(200));
        }
        Duration::from_millis(wait_ms as u64)
    } else {
        let mut next_wake = after + 5_000;
        if inner.context.settings.auto_enabled {
            next_wake = next_wake.min(inner.next_auto_poll_at);
        }
        if inner.context.settings.schedule_reminder_enabled
            || inner.context.settings.auto_start_schedule_focus
        {
            next_wake = next_wake.min(inner.next_schedule_check_at);
        }
        let wait_ms = (next_wake - after).clamp(250, 5_000);
        Duration::from_millis(wait_ms as u64)
    }
}

pub fn compute_active_timer_wait_ms(
    now_ms: i64,
    focus_segment_start_at: Option<i64>,
    focus_accumulated_sec: f64,
    break_started_at: Option<i64>,
) -> i64 {
    let elapsed_ms = if let Some(start) = focus_segment_start_at {
        let acc_ms = if focus_accumulated_sec.is_finite() && focus_accumulated_sec > 0.0 {
            (focus_accumulated_sec * 1000.0).round() as i64
        } else {
            0
        };
        acc_ms + (now_ms - start).max(0)
    } else if let Some(started) = break_started_at {
        (now_ms - started).max(0)
    } else {
        return 1000;
    };
    let rem_ms = 1000 - elapsed_ms.rem_euclid(1000) + 20;
    rem_ms.clamp(50, 1020)
}

pub fn spawn_engine_loop(app: AppHandle) {
    std::thread::Builder::new()
        .name("tr-rust-engine".to_string())
        .spawn(move || loop {
            let sleep_dur = step_engine(&app);
            let engine = app.state::<EngineHandle>();
            let inner = engine.inner.lock().unwrap();
            if inner.shutting_down {
                break;
            }
            let _ = engine.wake.wait_timeout(inner, sleep_dur);
        })
        .ok();
}

// =========================================================================
// Unit Tests
// =========================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fmt_clock_matches_ts() {
        assert_eq!(fmt_clock(0.0), "00:00");
        assert_eq!(fmt_clock(65.9), "01:05");
        assert_eq!(fmt_clock(3599.0), "59:59");
        assert_eq!(fmt_clock(3661.0), "01:01:01");
        assert_eq!(fmt_clock(-5.0), "00:00");
    }

    #[test]
    fn active_timer_wait_aligns_to_second_boundary() {
        // .000s -> 1020ms
        assert_eq!(compute_active_timer_wait_ms(10_000, Some(5_000), 0.0, None), 1020);
        // .040s -> 980ms
        assert_eq!(compute_active_timer_wait_ms(10_040, Some(5_000), 0.0, None), 980);
        // .950s -> 70ms
        assert_eq!(compute_active_timer_wait_ms(10_950, Some(5_000), 0.0, None), 70);
        // .995s -> clamped to 50ms minimum
        assert_eq!(compute_active_timer_wait_ms(10_995, Some(5_000), 0.0, None), 50);
        // accumulated_sec offsets phase accurately
        assert_eq!(compute_active_timer_wait_ms(10_000, Some(9_800), 1.3, None), 520);
        // break timer alignment
        assert_eq!(compute_active_timer_wait_ms(10_250, None, 0.0, Some(8_000)), 770);
        // idle fallback
        assert_eq!(compute_active_timer_wait_ms(10_250, None, 0.0, None), 1000);
    }

    #[test]
    fn classify_and_self_window_work() {
        let rules = vec![
            ClassifyRule {
                id: "1".into(),
                keyword: "github".into(),
                category: "focus".into(),
                enabled: true,
                scope: Some("title".into()),
            },
            ClassifyRule {
                id: "2".into(),
                keyword: "chrome".into(),
                category: "learning".into(),
                enabled: true,
                scope: Some("app".into()),
            },
            ClassifyRule {
                id: "3".into(),
                keyword: "disabled".into(),
                category: "admin".into(),
                enabled: false,
                scope: Some("both".into()),
            },
        ];
        assert_eq!(classify_window("chrome", "GitHub PR", &rules), "focus");
        assert_eq!(classify_window("chrome", "Docs", &rules), "learning");
        assert_eq!(classify_window("disabled", "x", &rules), "other");
        assert!(is_self_window("TimeRecoder", "anything"));
        assert!(is_self_window("electron", "时间控制台"));
        assert!(!is_self_window("Code", "TimeRecoder - App.tsx"));
    }

    #[test]
    fn focus_app_breakdown_merges_and_caps_proportionally() {
        let list = merge_focus_app_segment(&[], "Code", "a.ts", "focus", 100);
        let list = merge_focus_app_segment(&list, "code", "b.ts", "focus", 200);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].duration_sec, 300);
        assert_eq!(list[0].last_title.as_deref(), Some("b.ts"));

        let list = merge_focus_app_segment(&list, "Chrome", "docs", "learning", 100);
        let active = FocusAppSegment {
            app: "Figma".into(),
            title: "Mock".into(),
            category: "focus".into(),
            start_at: 10_000,
        };
        let finalized = finalize_focus_app_breakdown(&list, Some(&active), 110_000, Some(250));
        let sum: i64 = finalized.iter().map(|i| i.duration_sec).sum();
        assert!(sum <= 250, "sum={sum}");
        assert_eq!(finalized[0].app, "Code");
    }

    #[test]
    fn focus_guard_matches_respecting_scope() {
        let rules = vec![
            BlockRule {
                keyword: "youtube".into(),
                scope: "title".into(),
                enabled: true,
            },
            BlockRule {
                keyword: "steam".into(),
                scope: "app".into(),
                enabled: true,
            },
        ];
        assert!(match_blocked("chrome", "YouTube Music", &rules).is_some());
        assert!(match_blocked("youtube", "other", &rules).is_none());
        assert!(match_blocked("Steam", "Library", &rules).is_some());
    }

    #[test]
    fn schedule_trigger_and_auto_start_rules() {
        let now = 1_000_000_000i64;
        let ev = EventSummary {
            id: Some(7),
            title: "Deep Work".into(),
            start_at: now - 30_000,
            end_at: now + 40 * 60_000,
            event_type: "task".into(),
            color: None,
            task_id: None,
            project_id: None,
        };
        assert_eq!(calc_event_focus_minutes(&ev, now, 25), 40);
        let short_ev = EventSummary {
            start_at: now + 60_000,
            end_at: now + 4 * 60_000,
            ..ev.clone()
        };
        assert_eq!(calc_event_focus_minutes(&short_ev, now, 25), 3);
        let long_ev = EventSummary {
            start_at: now + 60_000,
            end_at: now + 301 * 60_000,
            ..ev.clone()
        };
        assert_eq!(calc_event_focus_minutes(&long_ev, now, 25), 300);
        let huge_ev = EventSummary {
            start_at: now + 60_000,
            end_at: now + 2001 * 60_000,
            ..ev.clone()
        };
        assert_eq!(calc_event_focus_minutes(&huge_ev, now, 25), 1440);
        let handled = HashSet::new();
        let snoozed = HashMap::new();
        assert!(find_due_schedule_event(&[ev.clone()], now, &handled, &snoozed).is_some());
        assert!(should_auto_start_schedule(&ev, true, false, false, false));
        assert!(!should_auto_start_schedule(&ev, true, false, false, true));
        assert!(!should_auto_start_schedule(&ev, true, true, false, false));

        let active_focus = FocusRuntime {
            session_id: 1,
            mode: "countdown".into(),
            task_id: Some(7),
            task_ids: vec![7, 8],
            project_id: None,
            custom_label: Some("TR调整外观".into()),
            planned_min: 25,
            start_at: now,
            accumulated_sec: 0.0,
            segment_start_at: Some(now),
            pause_count: 0,
            session_note: String::new(),
            distraction_count: 0,
            app_usage: Vec::new(),
            active_app_segment: None,
        };
        let same_task_ev = EventSummary { task_id: Some(8), ..ev.clone() };
        let same_label_ev = EventSummary { title: "TR调整外观".into(), task_id: None, ..ev.clone() };
        let other_ev = EventSummary { title: "其他日程".into(), task_id: Some(99), ..ev.clone() };
        let break_ev = EventSummary { event_type: "break".into(), ..ev.clone() };
        assert!(is_event_already_active(&same_task_ev, Some(&active_focus), false, &[]));
        assert!(is_event_already_active(&same_label_ev, Some(&active_focus), false, &[]));
        assert!(!is_event_already_active(&other_ev, Some(&active_focus), false, &[]));
        assert!(is_event_already_active(&break_ev, None, true, &[]));
        assert!(!is_event_already_active(&break_ev, Some(&active_focus), false, &[]));
    }

    #[test]
    fn journal_round_trip_ack_and_anti_double_count() {
        let mut j = JournalState::default();
        let s1 = j.alloc_seq();
        let s2 = j.alloc_seq();
        j.commits.push(EngineCommit::FocusFinish {
            seq: s1,
            session: FocusSessionRecord {
                task_id: None,
                task_ids: Vec::new(),
                planned_min: 25,
                start_at: 1000,
                end_at: Some(2000),
                pause_count: 0,
                status: "completed".into(),
                mode: Some("countdown".into()),
                note: None,
                distraction_count: Some(0),
                app_breakdown: None,
            },
            entry: Some(TimeEntryRecord {
                task_id: None,
                task_ids: Vec::new(),
                project_id: None,
                category: "focus".into(),
                start_at: 1000,
                end_at: 2000,
                duration_sec: 1500,
                source: "focus".into(),
                note: Some("专注 25 分钟".into()),
                created_at: 2000,
                source_app: None,
                source_title: None,
                app_breakdown: None,
            }),
            complete_task_id: None,
            complete_task_ids: Vec::new(),
            play_chime: true,
        });
        j.commits.push(EngineCommit::AutoEntry {
            seq: s2,
            entry: TimeEntryRecord {
                task_id: None,
                task_ids: Vec::new(),
                project_id: None,
                category: "learning".into(),
                start_at: 3000,
                end_at: 63000,
                duration_sec: 60,
                source: "auto".into(),
                note: Some("中文测试".into()),
                created_at: 63000,
                source_app: Some("chrome".into()),
                source_title: Some("中文测试".into()),
                app_breakdown: None,
            },
        });

        let json_str = serde_json::to_string(&j).unwrap();
        assert!(json_str.contains(r#""kind":"focus_finish""#));
        assert!(json_str.contains(r#""plannedMin":25"#));
        let decoded: JournalState = serde_json::from_str(&json_str).unwrap();
        assert_eq!(decoded.commits.len(), 2);

        let ctx_unsynced = EngineContext {
            today_base_day_key: "2026-12-23".into(),
            today_focus_sec_base: 500,
            today_completed_sessions_base: 1,
            synced_through_seq: 0,
            ..Default::default()
        };
        assert_eq!(compute_today_stats(&ctx_unsynced, &decoded, "2026-12-23", 0), (2000, 2));

        let ctx_synced = EngineContext {
            synced_through_seq: s1,
            today_focus_sec_base: 2000,
            today_completed_sessions_base: 2,
            today_base_day_key: "2026-12-23".into(),
            ..Default::default()
        };
        assert_eq!(compute_today_stats(&ctx_synced, &decoded, "2026-12-23", 0), (2000, 2));

        let mut j2 = decoded;
        assert!(j2.ack_up_to(s1));
        assert_eq!(j2.commits.len(), 1);
        assert_eq!(j2.commits[0].seq(), s2);
    }

    #[test]
    fn truncate_chars_handles_multibyte_chinese() {
        let s = "你好世界时间管理";
        assert_eq!(truncate_chars(s, 4), "你好世界");
    }

    #[test]
    fn build_floating_todos_filters_sorts_enriches_and_limits() {
        let projects = vec![ProjectSummary {
            id: 10,
            name: "核心产品".into(),
            color: "#4C7BAE".into(),
        }];
        let tasks = vec![
            TaskSummary { id: 1, title: "已完成".into(), project_id: None, status: "done".into(), priority: "high".into(), estimated_min: None, due_date: None, created_at: 0 },
            TaskSummary { id: 2, title: "低优无期限".into(), project_id: None, status: "todo".into(), priority: "low".into(), estimated_min: None, due_date: None, created_at: 0 },
            TaskSummary { id: 3, title: "高优较晚".into(), project_id: None, status: "todo".into(), priority: "high".into(), estimated_min: None, due_date: Some(5000), created_at: 0 },
            TaskSummary { id: 4, title: "高优较早".into(), project_id: Some(10), status: "todo".into(), priority: "high".into(), estimated_min: Some(45), due_date: Some(2000), created_at: 0 },
            TaskSummary { id: 5, title: "进行中低优".into(), project_id: None, status: "doing".into(), priority: "low".into(), estimated_min: None, due_date: None, created_at: 0 },
            TaskSummary { id: 6, title: "当前专注".into(), project_id: None, status: "todo".into(), priority: "low".into(), estimated_min: None, due_date: None, created_at: 0 },
        ];
        let (items, total) = build_floating_todos(&tasks, &projects, &[6, 2], 4);
        assert_eq!(total, 5);
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["id"].as_i64(), Some(2));
        assert_eq!(items[0]["isFocusing"].as_bool(), Some(true));
        assert_eq!(items[1]["id"].as_i64(), Some(6));
        assert_eq!(items[1]["isFocusing"].as_bool(), Some(true));
        assert_eq!(items[2]["id"].as_i64(), Some(5));
        assert_eq!(items[3]["id"].as_i64(), Some(4));
        assert_eq!(items[3]["projectName"].as_str(), Some("核心产品"));
        assert_eq!(items[3]["estimatedMin"].as_i64(), Some(45));

        assert_eq!(normalize_task_ids(Some(&[10, 20, 10, 0, -2]), Some(99)), vec![10, 20]);
        assert_eq!(normalize_task_ids(None, Some(99)), vec![99]);

        // Legacy TaskSummary JSON without new fields still deserializes cleanly
        let legacy: TaskSummary = serde_json::from_str(r#"{"id":9,"title":"Legacy","status":"todo"}"#).unwrap();
        assert_eq!(legacy.priority, "medium");
        assert_eq!(legacy.estimated_min, None);
    }

    #[test]
    fn journal_round_trips_task_complete_and_show_todos_patch() {
        let mut j = JournalState::default();
        let s1 = j.alloc_seq();
        let s2 = j.alloc_seq();
        j.commits.push(EngineCommit::SettingPatch {
            seq: s1,
            floating_widget_style: None,
            floating_auto_hide: None,
            floating_locked: Some(true),
            floating_show_todos: Some(true),
            floating_show_schedule: Some(true),
            floating_opacity: Some(55),
            floating_scale: Some(115),
            continuous_mode: Some(true),
        });
        j.commits.push(EngineCommit::TaskComplete {
            seq: s2,
            task_id: 42,
        });
        let raw = serde_json::to_string(&j).unwrap();
        assert!(raw.contains(r#""floatingLocked":true"#));
        assert!(raw.contains(r#""continuousMode":true"#));
        assert!(raw.contains(r#""floatingShowTodos":true"#));
        assert!(raw.contains(r#""floatingShowSchedule":true"#));
        assert!(raw.contains(r#""floatingOpacity":55"#));
        assert!(raw.contains(r#""floatingScale":115"#));
        assert!(raw.contains(r#""kind":"task_complete""#));
        assert!(raw.contains(r#""taskId":42"#));
        let mut decoded: JournalState = serde_json::from_str(&raw).unwrap();
        assert_eq!(decoded.commits.len(), 2);
        assert!(decoded.ack_up_to(s1));
        assert_eq!(decoded.commits.len(), 1);
        assert_eq!(decoded.commits[0].seq(), s2);

        let day_start: i64 = 1_700_000_000_000;
        let now = day_start + 14 * 3_600_000 + 15 * 60_000;
        let evs = vec![
            EventSummary { id: Some(1), title: "过去".into(), start_at: day_start + 9 * 3_600_000, end_at: day_start + 10 * 3_600_000, event_type: "meeting".into(), color: None, task_id: None, project_id: None },
            EventSummary { id: Some(2), title: "进行中".into(), start_at: day_start + 14 * 3_600_000, end_at: day_start + 15 * 3_600_000, event_type: "task".into(), color: None, task_id: Some(7), project_id: None },
            EventSummary { id: Some(3), title: "晚间".into(), start_at: day_start + 20 * 3_600_000, end_at: day_start + 21 * 3_600_000, event_type: "personal".into(), color: None, task_id: None, project_id: None },
        ];
        let (sched, total_sched) = build_floating_schedule(&evs, day_start, now, 25, 2);
        assert_eq!(total_sched, 3);
        assert_eq!(sched.len(), 2);
        assert_eq!(sched[0]["id"].as_i64(), Some(2));
        assert_eq!(sched[0]["isLive"].as_bool(), Some(true));
        assert_eq!(sched[0]["plannedMin"].as_i64(), Some(45));
        assert_eq!(sched[1]["id"].as_i64(), Some(3));
    }

    #[test]
    fn floating_payload_includes_break_prompt_after_focus_completion() {
        let now = 1_700_000_000_000i64;
        let (day_key, _) = local_day_info(now);
        let mut inner = EngineInner {
            data_dir: None,
            context: EngineContext {
                settings: EngineSettings {
                    short_break_min: 5,
                    long_break_min: 15,
                    long_break_every: 4,
                    ..Default::default()
                },
                today_base_day_key: day_key.clone(),
                today_focus_sec_base: 3600,
                today_completed_sessions_base: 2,
                ..Default::default()
            },
            runtime: EngineRuntimeDisk::default(),
            journal: JournalState::default(),
            auto_idle: false,
            completed_banner: Some(CompletedBanner {
                session_id: 99,
                task_id: Some(7),
                task_ids: vec![7, 8],
                task_title: Some("重构悬浮窗".into()),
                task_titles: vec!["重构悬浮窗".into(), "补测试".into()],
                duration_sec: 1500,
                mode: "countdown".into(),
                status: "completed".into(),
                completed_at: now,
                distraction_count: 0,
                app_breakdown: None,
            }),
            break_completed_prompt: None,
            ending_soon_dismissed_key: None,
            ending_soon_notified_key: None,
            focus_guard_last_hit: None,
            due_event_prompt: None,
            last_break_reminder_at: now,
            next_auto_poll_at: now,
            next_guard_poll_at: now,
            next_schedule_check_at: now,
            handled_schedule_keys: HashSet::new(),
            snoozed_schedule_map: HashMap::new(),
            last_guard_alert: None,
            last_tray_key: String::new(),
            last_tray_tooltip: String::new(),
            last_tray_active: false,
            last_tray_is_focusing: false,
            last_tray_paused: false,
            last_tray_min: 25,
            last_float_key: String::new(),
            last_main_key: String::new(),
            shutting_down: false,
        };

        // 2nd session -> recommends short break
        let tray = inner.build_tray_payload(now);
        let payload = inner.build_floating_payload(now, &tray);
        assert_eq!(payload["completedPrompt"]["sessionId"].as_i64(), Some(99));
        assert_eq!(payload["completedPrompt"]["shortBreakMin"].as_i64(), Some(5));
        assert_eq!(payload["completedPrompt"]["longBreakMin"].as_i64(), Some(15));
        assert_eq!(payload["completedPrompt"]["recommendedBreak"].as_str(), Some("short"));
        assert_eq!(payload["completedPrompt"]["taskTitle"].as_str(), Some("重构悬浮窗"));
        assert_eq!(payload["completedPrompt"]["taskCount"].as_u64(), Some(2));

        // 4th session -> recommends long break
        inner.context.today_completed_sessions_base = 4;
        let payload2 = inner.build_floating_payload(now, &tray);
        assert_eq!(payload2["completedPrompt"]["recommendedBreak"].as_str(), Some("long"));

        // Once break starts, completedPrompt is hidden
        inner.runtime.break_timer = Some(BreakRuntime {
            kind: "short".into(),
            planned_min: 5,
            started_at: now,
        });
        let payload3 = inner.build_floating_payload(now, &tray);
        assert!(payload3["completedPrompt"].is_null());
    }

    #[test]
    fn auto_pause_media_on_focus_defaults_off_and_ignores_legacy_auto_play() {
        assert!(!EngineSettings::default().auto_pause_media_on_focus);

        let legacy: EngineSettings =
            serde_json::from_str(r#"{"autoPlayAmbientOnFocus":true}"#).unwrap();
        assert!(!legacy.auto_pause_media_on_focus);

        let enabled: EngineSettings =
            serde_json::from_str(r#"{"autoPauseMediaOnFocus":true}"#).unwrap();
        assert!(enabled.auto_pause_media_on_focus);

        let now = 1_700_000_000_000i64;
        let make_inner = |auto_pause: bool| EngineInner {
            data_dir: None,
            context: EngineContext {
                settings: EngineSettings {
                    auto_pause_media_on_focus: auto_pause,
                    ..Default::default()
                },
                ..Default::default()
            },
            runtime: EngineRuntimeDisk::default(),
            journal: JournalState::default(),
            auto_idle: false,
            completed_banner: None,
            break_completed_prompt: None,
            ending_soon_dismissed_key: None,
            ending_soon_notified_key: None,
            focus_guard_last_hit: None,
            due_event_prompt: None,
            last_break_reminder_at: now,
            next_auto_poll_at: now,
            next_guard_poll_at: now,
            next_schedule_check_at: now,
            handled_schedule_keys: HashSet::new(),
            snoozed_schedule_map: HashMap::new(),
            last_guard_alert: None,
            last_tray_key: String::new(),
            last_tray_tooltip: String::new(),
            last_tray_active: false,
            last_tray_is_focusing: false,
            last_tray_paused: false,
            last_tray_min: 25,
            last_float_key: String::new(),
            last_main_key: String::new(),
            shutting_down: false,
        };

        let mut inner_off = make_inner(false);
        let (_, _, pause_off) = inner_off
            .start_focus_locked(StartFocusOptions::default(), now)
            .expect("focus should start");
        assert!(!pause_off);

        let mut inner_on = make_inner(true);
        let (_, _, pause_on) = inner_on
            .start_focus_locked(StartFocusOptions::default(), now)
            .expect("focus should start");
        assert!(pause_on);

        let legacy_commit: EngineCommit = serde_json::from_str(
            r#"{"kind":"focus_finish","seq":1,"session":{"plannedMin":25,"startAt":1000,"endAt":2000,"pauseCount":0,"status":"completed"},"playChime":true,"stopAmbient":true}"#,
        )
        .unwrap();
        assert_eq!(legacy_commit.seq(), 1);
    }

    #[test]
    fn continuous_mode_prompts_extend_in_last_minute_and_requires_manual_confirm() {
        let now = 1_700_000_000_000i64;
        let mut inner = EngineInner {
            data_dir: None,
            context: EngineContext {
                settings: EngineSettings {
                    continuous_mode: true,
                    auto_start_break: true, // must be suppressed by continuous_mode manual confirmation
                    short_break_min: 5,
                    long_break_min: 15,
                    ..Default::default()
                },
                tasks: vec![
                    TaskSummary { id: 1, title: "已完成任务".into(), project_id: None, status: "done".into(), priority: "medium".into(), estimated_min: None, due_date: None, created_at: 0 },
                    TaskSummary { id: 2, title: "持续推进的任务".into(), project_id: Some(10), status: "doing".into(), priority: "high".into(), estimated_min: Some(30), due_date: None, created_at: 0 },
                ],
                ..Default::default()
            },
            runtime: EngineRuntimeDisk::default(),
            journal: JournalState::default(),
            auto_idle: false,
            completed_banner: None,
            break_completed_prompt: None,
            ending_soon_dismissed_key: None,
            ending_soon_notified_key: None,
            focus_guard_last_hit: None,
            due_event_prompt: None,
            last_break_reminder_at: now,
            next_auto_poll_at: now,
            next_guard_poll_at: now,
            next_schedule_check_at: now,
            handled_schedule_keys: HashSet::new(),
            snoozed_schedule_map: HashMap::new(),
            last_guard_alert: None,
            last_tray_key: String::new(),
            last_tray_tooltip: String::new(),
            last_tray_active: false,
            last_tray_is_focusing: false,
            last_tray_paused: false,
            last_tray_min: 25,
            last_float_key: String::new(),
            last_main_key: String::new(),
            shutting_down: false,
        };

        // Start 25m focus with tasks [1, 2]
        assert!(inner
            .start_focus_locked(
                StartFocusOptions {
                    mode: Some("countdown".into()),
                    planned_min: Some(25),
                    task_ids: Some(vec![1, 2]),
                    ..Default::default()
                },
                now,
            )
            .is_some());

        // At 23:30 elapsed (90s left) -> no endingSoonPrompt yet
        assert!(inner.compute_ending_soon_prompt(now + 23 * 60_000 + 30_000).is_none());

        // At 24:10 elapsed (50s left) -> shows endingSoonPrompt
        let p = inner
            .compute_ending_soon_prompt(now + 24 * 60_000 + 10_000)
            .expect("should prompt in last 60s");
        assert_eq!(p.remaining_sec, 50);
        assert_eq!(p.planned_min, 25);

        // Dismiss for this end time -> hidden
        inner.ending_soon_dismissed_key = Some(p.prompt_key.clone());
        assert!(inner.compute_ending_soon_prompt(now + 24 * 60_000 + 20_000).is_none());

        // Extend by +5m -> planned_min = 30 -> re-arms at 29:15 (45s left)
        inner.runtime.focus.as_mut().unwrap().planned_min = 30;
        let p2 = inner
            .compute_ending_soon_prompt(now + 29 * 60_000 + 15_000)
            .expect("should re-arm after extend");
        assert_eq!(p2.remaining_sec, 45);
        assert_eq!(p2.planned_min, 30);

        // Complete focus -> MUST NOT auto-start break (manual confirmation required!)
        assert!(inner.finish_focus_locked("completed", now + 30 * 60_000).is_some());
        assert!(inner.runtime.break_timer.is_none());
        assert!(inner.completed_banner.is_some());

        // Build next focus prompt after break -> filters out done task 1, keeps task 2!
        let next_prompt = inner.build_break_completed_prompt("short", 5, now + 35 * 60_000);
        assert_eq!(next_prompt.next_focus_min, 30);
        assert_eq!(next_prompt.next_task_ids, vec![2]);
        assert_eq!(next_prompt.next_task_title.as_deref(), Some("持续推进的任务"));
        assert_eq!(next_prompt.next_project_id, Some(10));
    }
}
