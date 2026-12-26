export type Priority = 'low' | 'medium' | 'high'
export type TaskStatus = 'todo' | 'doing' | 'done'
export type Recurrence = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly'
export type TimeCategory = 'focus' | 'meeting' | 'admin' | 'learning' | 'other'
export type TimeSource = 'focus' | 'manual' | 'auto'
export type FocusStatus = 'running' | 'completed' | 'aborted'
export type FocusMode = 'countdown' | 'stopwatch'
export type EventType = 'meeting' | 'task' | 'personal' | 'break'
export type ThemeMode = 'dark' | 'light'
export type AccentPreset = 'indigo' | 'mist' | 'cyan' | 'emerald' | 'amber'
export type AnalyticsTab = 'overview' | 'insights' | 'weekly' | 'client'

export type ViewRoute =
  | { type: 'focus' }
  | { type: 'schedule'; day?: number }
  | { type: 'todo' }
  | { type: 'analytics'; tab?: AnalyticsTab; clientProjectId?: number | 'all' }
  | { type: 'settings'; section?: SettingsSection }
  | { type: 'project'; id: number }

export type SettingsSection =
  | 'appearance'
  | 'focus'
  | 'tracking'
  | 'smart'
  | 'obsidian'
  | 'shortcuts'
  | 'data'
  | 'about'

export interface Subtask {
  id: string
  title: string
  done: boolean
}

export interface Project {
  id?: number
  name: string
  color: string
  createdAt: number
  description?: string
  /** 可选小时费率，用于客户工时报告自动核算预计费用 */
  hourlyRate?: number
  archived?: boolean
}

export interface Task {
  id?: number
  title: string
  projectId?: number
  priority: Priority
  status: TaskStatus
  estimatedMin?: number
  dueDate?: number
  tags: string[]
  note?: string
  createdAt: number
  completedAt?: number
  subtasks?: Subtask[]
  recurrence?: Recurrence
  seriesId?: string
}

export interface FocusAppUsage {
  app: string
  category: TimeCategory
  durationSec: number
  lastTitle?: string
}

export interface TimeEntry {
  id?: number
  taskId?: number
  /** 并行专注关联的多个待办 ID（含主 taskId） */
  taskIds?: number[]
  projectId?: number
  category: TimeCategory
  startAt: number
  endAt: number
  durationSec: number
  source: TimeSource
  note?: string
  createdAt: number
  sourceApp?: string
  sourceTitle?: string
  appBreakdown?: FocusAppUsage[]
}

export interface FocusSession {
  id?: number
  taskId?: number
  /** 并行专注关联的多个待办 ID（含主 taskId） */
  taskIds?: number[]
  plannedMin: number
  startAt: number
  endAt?: number
  pauseCount: number
  status: FocusStatus
  mode?: FocusMode
  note?: string
  distractionCount?: number
  appBreakdown?: FocusAppUsage[]
}

export interface CalendarEvent {
  id?: number
  title: string
  startAt: number
  endAt: number
  type: EventType
  color?: string
  taskId?: number
  projectId?: number
  note?: string
}

export interface Setting {
  key: string
  value: unknown
}

export interface ClassifyRule {
  id: string
  keyword: string
  category: TimeCategory
  enabled: boolean
  scope?: 'app' | 'title' | 'both'
  learned?: boolean
}

export interface BlockRule {
  keyword: string
  scope: 'app' | 'title' | 'both'
  enabled: boolean
}

export interface ObsidianConfig {
  enabled: boolean
  folder: string
  writeTime: string
  template: string
}

export type GlassIntensity = 'standard' | 'high'

export type FloatingWidgetStyle = 'timer' | 'work-hours' | 'expanded' | 'minimal'

export interface FloatingUpcomingEvent {
  id: number
  title: string
  type: EventType
  plannedMin: number
  startAt: number
  endAt?: number
  minsUntil: number
  isLive: boolean
  color: string
  taskId?: number
  projectId?: number
}

export interface FloatingHitRect {
  x: number
  y: number
  width: number
  height: number
  radius?: number
}

export interface FloatingTodoItem {
  id: number
  title: string
  priority: Priority
  status: TaskStatus
  projectId?: number
  projectName?: string
  projectColor?: string
  estimatedMin?: number
  dueDate?: number
  isFocusing: boolean
}

export interface FloatingScheduleItem {
  id: number
  title: string
  type: EventType
  startAt: number
  endAt: number
  plannedMin: number
  color: string
  taskId?: number
  projectId?: number
  isLive: boolean
  isPast: boolean
}

export interface FloatingCompletedPrompt {
  sessionId: number
  durationSec: number
  status: 'completed' | 'aborted'
  taskTitle?: string
  taskCount: number
  shortBreakMin: number
  longBreakMin: number
  recommendedBreak: 'short' | 'long'
  completedAt: number
}

export interface FloatingEndingSoonPrompt {
  sessionId: number
  plannedMin: number
  remainingSec: number
  promptKey: string
  label: string
}

export interface BreakCompletedPrompt {
  breakKind: 'short' | 'long'
  breakPlannedMin: number
  completedAt: number
  nextFocusMin: number
  nextTaskId?: number
  nextTaskIds?: number[]
  nextTaskTitle?: string
  nextTaskCount: number
  nextProjectId?: number
  nextCustomLabel?: string
}

export interface FloatingStatePayload {
  active: boolean
  paused: boolean
  mode: 'focus' | 'break' | 'idle'
  label: string
  timeText: string
  progress: number
  theme: ThemeMode
  accent: AccentPreset
  glassOpacity?: number
  floatingOpacity?: number
  floatingScale?: number
  defaultMin: number
  projectName?: string
  projectColor?: string
  todayFocusSec: number
  dailyFocusGoalMin: number
  todayGoalPct: number
  todaySessions: number
  overdueBreak: boolean
  upcomingEvent?: FloatingUpcomingEvent | null
  completedPrompt?: FloatingCompletedPrompt | null
  endingSoonPrompt?: FloatingEndingSoonPrompt | null
  breakCompletedPrompt?: BreakCompletedPrompt | null
  continuousMode?: boolean
  presets: number[]
  widgetStyle: FloatingWidgetStyle
  autoHideOnHover: boolean
  locked?: boolean
  showTodos?: boolean
  todos?: FloatingTodoItem[]
  totalTodoCount?: number
  focusTaskId?: number | null
  focusTaskIds?: number[]
  showSchedule?: boolean
  scheduleEvents?: FloatingScheduleItem[]
  totalScheduleCount?: number
}

export interface MediaSessionOption {
  id: string
  appName: string
  title: string
  playing: boolean
}

export interface MediaStatePayload {
  supported: boolean
  hasSession: boolean
  playing: boolean
  status: 'playing' | 'paused' | 'stopped' | 'idle'
  title: string
  artist: string
  album: string
  sourceAppId: string
  sourceAppName: string
  thumbnail: string | null
  positionSec: number
  durationSec: number
  sampledAtMs: number
  canPlayPause: boolean
  canNext: boolean
  canPrevious: boolean
  sessions: MediaSessionOption[]
}

export type MediaControlAction =
  | 'toggle'
  | 'play'
  | 'pause'
  | 'next'
  | 'previous'
  | 'select-session'
  | 'refresh'

export type FloatingCommand =
  | { type: 'start'; plannedMin?: number; taskId?: number; taskIds?: number[]; projectId?: number; label?: string; replaceActive?: boolean }
  | { type: 'toggle-focus-task'; taskId: number }
  | { type: 'start-break'; kind?: 'short' | 'long'; plannedMin?: number; replaceActive?: boolean }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'extend'; minutes: number }
  | { type: 'extend-break'; minutes: number }
  | { type: 'finish' }
  | { type: 'skip-break' }
  | { type: 'dismiss-completed' }
  | { type: 'dismiss-ending-soon'; promptKey?: string }
  | { type: 'dismiss-break-completed' }
  | { type: 'confirm-next-focus' }
  | { type: 'set-continuous-mode'; enabled: boolean }
  | { type: 'show-main' }
  | { type: 'close-floating' }
  | { type: 'set-style'; style: FloatingWidgetStyle }
  | { type: 'set-auto-hide'; enabled: boolean }
  | { type: 'set-locked'; enabled: boolean }
  | { type: 'set-show-todos'; enabled: boolean }
  | { type: 'set-show-schedule'; enabled: boolean }
  | { type: 'set-floating-opacity'; opacity: number }
  | { type: 'set-floating-scale'; scale: number }
  | { type: 'complete-task'; taskId: number }
  | { type: 'open-todos' }
  | { type: 'open-schedule' }
  | { type: 'media-toggle' }
  | { type: 'media-prev' }
  | { type: 'media-next' }

export interface AppSettings {
  theme: ThemeMode
  accent: AccentPreset
  enableParticles: boolean
  glassIntensity: GlassIntensity
  glassOpacity: number
  floatingWidgetStyle: FloatingWidgetStyle
  floatingAutoHide: boolean
  floatingLocked: boolean
  floatingShowTodos: boolean
  floatingShowSchedule: boolean
  floatingOpacity: number
  floatingScale: number
  focusPresets: number[]
  shortBreakMin: number
  longBreakMin: number
  longBreakEvery: number
  breakReminderMin: number
  dailyFocusGoalMin: number
  autoCompleteTaskOnFocus: boolean
  playCompletionSound: boolean
  autoStartBreak: boolean
  continuousMode: boolean
  autoPauseMediaOnFocus: boolean
  autoShowFloatingOnFocus: boolean
  scheduleReminderEnabled: boolean
  autoStartScheduleFocus: boolean
  focusGuardEnabled: boolean
  focusGuardIntervalSec: number
  focusGuardRules: BlockRule[]
  autoEnabled: boolean
  autoIntervalSec: number
  autoMinSec: number
  /** 无操作自动暂停自动追踪的阈值（秒），0 表示关闭 */
  autoIdlePauseSec: number
  autoRules: ClassifyRule[]
  obsidianConfig: ObsidianConfig
  currencySymbol: string
}

export interface TrayStatePayload {
  active: boolean
  paused: boolean
  mode: 'focus' | 'break' | 'idle'
  label: string
  timeText: string
  defaultMin: number
}

export type SystemPowerEvent = 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen'

export interface EngineSettingsPayload {
  theme: ThemeMode
  accent: AccentPreset
  glassOpacity: number
  floatingWidgetStyle: FloatingWidgetStyle
  floatingAutoHide: boolean
  floatingLocked: boolean
  floatingShowTodos: boolean
  floatingShowSchedule: boolean
  floatingOpacity: number
  floatingScale: number
  focusPresets: number[]
  shortBreakMin: number
  longBreakMin: number
  longBreakEvery: number
  breakReminderMin: number
  dailyFocusGoalMin: number
  autoCompleteTaskOnFocus: boolean
  playCompletionSound: boolean
  autoStartBreak: boolean
  continuousMode: boolean
  autoPauseMediaOnFocus: boolean
  autoShowFloatingOnFocus: boolean
  scheduleReminderEnabled: boolean
  autoStartScheduleFocus: boolean
  focusGuardEnabled: boolean
  focusGuardIntervalSec: number
  focusGuardRules: BlockRule[]
  autoEnabled: boolean
  autoIntervalSec: number
  autoMinSec: number
  autoIdlePauseSec: number
  autoRules: ClassifyRule[]
}

export interface EngineContextPayload {
  settings: EngineSettingsPayload
  tasks: {
    id: number
    title: string
    projectId?: number
    status: TaskStatus
    priority?: Priority
    estimatedMin?: number
    dueDate?: number
    createdAt?: number
  }[]
  projects: { id: number; name: string; color: string }[]
  events: {
    id?: number
    title: string
    startAt: number
    endAt: number
    type: EventType
    color?: string
    taskId?: number
    projectId?: number
  }[]
  todayBaseDayKey: string
  todayFocusSecBase: number
  todayCompletedSessionsBase: number
  syncedThroughSeq: number
}

export interface EngineStartFocusOptions {
  mode?: FocusMode
  plannedMin?: number
  taskId?: number
  taskIds?: number[]
  projectId?: number
  customLabel?: string
  replaceActive?: boolean
}

export interface EngineFocusSnapshot {
  sessionId: number
  mode: FocusMode
  taskId?: number
  taskIds?: number[]
  projectId?: number
  customLabel?: string
  plannedMin: number
  startAt: number
  accumulatedSec: number
  segmentStartAt: number | null
  pauseCount: number
  sessionNote: string
  distractionCount: number
  appUsage: FocusAppUsage[]
  activeAppSegment: { app: string; title: string; category: TimeCategory; startAt: number } | null
  elapsedSec: number
}

export interface EngineBreakSnapshot {
  kind: 'short' | 'long'
  plannedMin: number
  startedAt: number
  elapsedSec: number
}

export interface EngineDueEventPrompt {
  key: string
  eventId?: number
  title: string
  type: EventType
  plannedMin: number
  startAt: number
  endAt: number
  taskId?: number
  projectId?: number
  color: string
}

export interface EngineCompletedBanner {
  sessionId: number
  taskId?: number
  taskIds?: number[]
  taskTitle?: string
  taskTitles?: string[]
  durationSec: number
  mode: FocusMode
  status: 'completed' | 'aborted'
  completedAt: number
  distractionCount: number
  appBreakdown?: FocusAppUsage[]
}

export interface EngineSnapshot {
  focus: EngineFocusSnapshot | null
  breakTimer: EngineBreakSnapshot | null
  autoCurrent: { app: string; title: string; category: TimeCategory; startAt: number } | null
  autoIdle: boolean
  completedBanner: EngineCompletedBanner | null
  endingSoonPrompt?: FloatingEndingSoonPrompt | null
  breakCompletedPrompt?: BreakCompletedPrompt | null
  focusGuardLastHit: string | null
  dueEventPrompt: EngineDueEventPrompt | null
  pendingAction?: string
}

export interface EngineFinishResult {
  bookedSec: number | null
  snapshot: EngineSnapshot
}

export type EngineCommit =
  | {
      kind: 'focus_finish'
      seq: number
      session: FocusSession
      entry?: TimeEntry
      completeTaskId?: number
      completeTaskIds?: number[]
      playChime: boolean
    }
  | {
      kind: 'auto_entry'
      seq: number
      entry: TimeEntry
    }
  | {
      kind: 'setting_patch'
      seq: number
      floatingWidgetStyle?: FloatingWidgetStyle
      floatingAutoHide?: boolean
      floatingLocked?: boolean
      floatingShowTodos?: boolean
      floatingShowSchedule?: boolean
      floatingOpacity?: number
      floatingScale?: number
      continuousMode?: boolean
    }
  | {
      kind: 'task_complete'
      seq: number
      taskId: number
    }

export type EngineEvent =
  | { type: 'focus-completed'; plannedMin: number }
  | { type: 'break-completed'; playChime: boolean }
  | { type: 'break-reminder'; minutes: number }
  | { type: 'focus-guard-hit'; keyword: string }
  | { type: 'schedule-auto-started'; title: string; plannedMin: number }
  | { type: 'schedule-due'; prompt: EngineDueEventPrompt; canAct: boolean }
  | { type: 'floating-lock-changed'; locked: boolean }
  | { type: 'focus-ending-soon'; remainingSec: number; label: string }

export interface StorageInfo {
  currentDir: string
  defaultDir: string
  isCustom: boolean
  dbSizeBytes: number
  totalSizeBytes: number
}

export interface StorageMigrateResult {
  oldDir: string
  newDir: string
  isCustom: boolean
  migratedFiles: string[]
  info: StorageInfo
}

export interface LegacyMigrationReport {
  status: 'none' | 'migrated' | 'cleaned_cache' | 'kept_backup' | 'failed'
  migrated: boolean
  cleanedLegacyDir: boolean
  targetDir: string
  projectsCount: number
  tasksCount: number
  entriesCount: number
  sessionsCount: number
  eventsCount: number
  backupPath: string | null
  message: string | null
}

declare global {
  interface Window {
    electronAPI?: {
      platform?: string
      openExternal: (url: string) => Promise<void>
      notify: (title: string, body: string) => Promise<void>
      getVersion: () => Promise<string>
      isDev: () => Promise<boolean>
      activeWindowTitle: () => Promise<string>
      activeWindowInfo: () => Promise<string>
      setMiniMode: (enabled: boolean) => Promise<boolean>
      toggleFloatingWindow: (show?: boolean, opts?: { inactive?: boolean }) => Promise<boolean>
      syncFloatingState: (payload: FloatingStatePayload) => void
      getFloatingState: () => Promise<FloatingStatePayload | null>
      sendFloatingCommand: (cmd: FloatingCommand) => void
      onFloatingState: (handler: (payload: FloatingStatePayload) => void) => () => void
      setFloatingIgnoreMouse: (ignore: boolean) => void
      setFloatingHitRects?: (rects: FloatingHitRect[]) => void
      resizeFloatingWindow: (width: number, height: number) => Promise<'left' | 'right'>
      onFloatingHover: (handler: (hovered: boolean) => void) => () => void
      onFloatingAlign: (handler: (align: 'left' | 'right') => void) => () => void
      onFloatingToggleMenu: (handler: () => void) => () => void
      startFloatingDrag: () => void
      moveFloatingDrag: (dx: number, dy: number) => void
      endFloatingDrag: () => void
      onFloatingAction: (handler: (cmd: FloatingCommand) => void) => () => void
      syncWindowTheme: (theme: 'dark' | 'light') => void
      syncTrayState: (payload: TrayStatePayload) => void
      pickFolder: (title?: string) => Promise<string | null>
      writeDailyNote: (baseDir: string, fileName: string, content: string) => Promise<string>
      checkFolder: (folder: string) => Promise<{ ok: boolean; reason: string }>
      onAppAction: (handler: (action: string) => void) => () => void
      onPowerEvent: (handler: (event: SystemPowerEvent) => void) => () => void
      onWindowVisibility: (handler: (visible: boolean) => void) => () => void
      onWindowSizeMove?: (handler: (active: boolean) => void) => () => void
      onFloatingOpenChange: (handler: (open: boolean) => void) => () => void
      isFloatingOpen: () => Promise<boolean>
      quitReady: () => void
      isTauri?: boolean
      startNativeDrag?: () => void
      windowMinimize?: () => void
      windowToggleMaximize?: () => void
      windowClose?: () => void
      syncEngineContext?: (ctx: EngineContextPayload) => Promise<void>
      getEngineSnapshot?: () => Promise<EngineSnapshot>
      drainEngineCommits?: () => Promise<EngineCommit[]>
      ackEngineCommits?: (upToSeq: number) => Promise<void>
      engineStartFocus?: (opts: EngineStartFocusOptions) => Promise<EngineSnapshot>
      enginePauseFocus?: () => Promise<EngineSnapshot>
      engineResumeFocus?: () => Promise<EngineSnapshot>
      engineExtendFocus?: (extraMin: number) => Promise<EngineSnapshot>
      engineSetFocusNote?: (note: string) => Promise<EngineSnapshot>
      engineSetFocusTasks?: (taskIds: number[]) => Promise<EngineSnapshot>
      engineFinishFocus?: (status: 'completed' | 'aborted') => Promise<EngineFinishResult>
      engineCancelFocus?: () => Promise<EngineSnapshot>
      engineStartBreak?: (kind: 'short' | 'long', plannedMin?: number) => Promise<EngineSnapshot>
      engineExtendBreak?: (extraMin: number) => Promise<EngineSnapshot>
      engineSkipBreak?: () => Promise<EngineSnapshot>
      engineDismissBanner?: () => Promise<EngineSnapshot>
      engineDismissEndingSoon?: (promptKey?: string) => Promise<EngineSnapshot>
      engineDismissBreakCompleted?: () => Promise<EngineSnapshot>
      engineConfirmNextFocus?: () => Promise<EngineSnapshot>
      engineSnoozeSchedule?: (key: string, minutes: number) => Promise<void>
      mediaGetState?: () => Promise<MediaStatePayload>
      mediaControl?: (action: MediaControlAction, appId?: string) => Promise<boolean>
      onMediaState?: (handler: (state: MediaStatePayload) => void) => () => void
      engineResetRuntime?: () => Promise<void>
      onEngineState?: (handler: (snap: EngineSnapshot) => void) => () => void
      onEngineCommit?: (handler: (commits: EngineCommit[]) => void) => () => void
      onEngineEvent?: (handler: (event: EngineEvent) => void) => () => void
      storageGetInfo?: () => Promise<StorageInfo>
      storageReadDb?: () => Promise<unknown | null>
      storageWriteDb?: (payload: unknown) => Promise<void>
      storageMigrate?: (targetDir: string) => Promise<StorageMigrateResult>
      storageFinalizeLegacyMigration?: () => Promise<LegacyMigrationReport>
      storageOpenDir?: () => Promise<void>
    }
  }
}
