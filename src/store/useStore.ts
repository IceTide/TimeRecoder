import { create } from 'zustand'
import * as repo from '../db/database'
import { classifyWindow, DEFAULT_AUTO_RULES, isSelfWindow, makeRuleId } from '../domain/classify'
import {
  CORRECTIONS_MAX, isTimeCategory, learnedRuleKey, sanitizeCorrections, sanitizeDismissedKeys,
  type ClassifyCorrection, type CorrectionInput, type LearnedRule,
} from '../domain/smartClassify'
import { DEFAULT_BLOCK_RULES, DEFAULT_GUARD_INTERVAL_SEC, sanitizeBlockRules } from '../domain/focusGuard'
import {
  closeActiveAppSegment, finalizeFocusAppBreakdown, MAX_FOCUS_APP_SEGMENT_MS,
  sanitizeFocusAppSegment, sanitizeFocusAppUsage, type FocusAppSegment,
} from '../domain/focusApps'
import { DEFAULT_WRITE_TIME, isValidWriteTime } from '../domain/obsidianLog'
import { newSubtaskId, nextOccurrence } from '../domain/taskInput'
import {
  getLinkedTaskIds, normalizeTaskIds, removeTaskIdFromRecord,
  resolveFocusProjectId, resolveLinkedTasks, toggleTaskIdInList,
} from '../domain/focusTasks'
import {
  buildBreakCompletedPrompt, evaluateEndingSoonPrompt, type CycleContext,
} from '../domain/continuousLoop'
import {
  ACCENT_STORAGE_KEY, AUTO_STORAGE_KEY, FOCUS_STORAGE_KEY, GLASS_OPACITY_STORAGE_KEY,
  LAST_SEEN_VERSION_KEY, THEME_STORAGE_KEY,
} from '../domain/storageKeys'
import { APP_FALLBACK_VERSION, shouldShowWhatsNew } from '../domain/changelog'
import {
  applyGlassOpacityToDom, clampFloatingOpacity, clampFloatingScale, clampGlassOpacity,
  DEFAULT_FLOATING_OPACITY, DEFAULT_FLOATING_SCALE, DEFAULT_GLASS_OPACITY,
} from '../domain/glass'
import { playCompletionChime } from '../domain/chime'
import { buildDemoDataset } from '../domain/demoData'
import { showToast } from './useToastStore'
import { useUIStore } from './useUIStore'
import type {
  AccentPreset,
  AppSettings,
  BreakCompletedPrompt,
  CalendarEvent,
  ClassifyRule,
  EngineCommit,
  EngineContextPayload,
  EngineSnapshot,
  FloatingEndingSoonPrompt,
  FloatingWidgetStyle,
  FocusAppUsage,
  FocusMode,
  FocusSession,
  LegacyMigrationReport,
  ObsidianConfig,
  Project,
  Task,
  ThemeMode,
  TimeCategory,
  TimeEntry,
} from '../types'

let finishing = false
let starting = false
let autoPolling = false
let shuttingDown = false
let ingestChain: Promise<void> = Promise.resolve()
const ingestedSeqs = new Set<number>()
let lastIngestedEngineSeq = 0

export function getLastIngestedEngineSeq(): number {
  return lastIngestedEngineSeq
}

const AUTO_MAX_AGE_MS = 5 * 60 * 1000
const AUTO_SEGMENT_MAX_MS = 15 * 60 * 1000

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  accent: 'indigo',
  enableParticles: true,
  glassIntensity: 'high',
  glassOpacity: DEFAULT_GLASS_OPACITY,
  floatingWidgetStyle: 'timer',
  floatingAutoHide: false,
  floatingLocked: false,
  floatingShowTodos: false,
  floatingShowSchedule: false,
  floatingOpacity: DEFAULT_FLOATING_OPACITY,
  floatingScale: DEFAULT_FLOATING_SCALE,
  focusPresets: [25, 50, 90],
  shortBreakMin: 5,
  longBreakMin: 15,
  longBreakEvery: 4,
  breakReminderMin: 45,
  dailyFocusGoalMin: 120,
  autoCompleteTaskOnFocus: false,
  playCompletionSound: true,
  autoStartBreak: false,
  continuousMode: false,
  autoPauseMediaOnFocus: false,
  autoShowFloatingOnFocus: true,
  scheduleReminderEnabled: true,
  autoStartScheduleFocus: false,
  focusGuardEnabled: false,
  focusGuardIntervalSec: DEFAULT_GUARD_INTERVAL_SEC,
  focusGuardRules: DEFAULT_BLOCK_RULES.map((r) => ({ ...r })),
  autoEnabled: false,
  autoIntervalSec: 60,
  autoMinSec: 60,
  autoIdlePauseSec: 300,
  autoRules: DEFAULT_AUTO_RULES.map((r) => ({ ...r })),
  obsidianConfig: {
    enabled: false,
    folder: '',
    writeTime: DEFAULT_WRITE_TIME,
    template: '',
  },
  currencySymbol: '¥',
}

interface PersistedFocus {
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
  activeAppSegment: FocusAppSegment | null
}

export interface FocusState extends PersistedFocus {
  elapsedSec: number
}

export interface BreakState {
  kind: 'short' | 'long'
  plannedMin: number
  startedAt: number
  elapsedSec: number
}

export interface CompletedBanner {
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

export interface AutoSegment {
  app: string
  title: string
  category: TimeCategory
  startAt: number
}

export interface StartFocusOptions {
  mode?: FocusMode
  plannedMin?: number
  taskId?: number
  taskIds?: number[]
  projectId?: number
  customLabel?: string
  replaceActive?: boolean
}

export function applyThemeToDom(
  theme: ThemeMode,
  accent: AccentPreset,
  glassIntensity: 'standard' | 'high' = 'high',
  glassOpacity: number = DEFAULT_GLASS_OPACITY,
): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.accent = accent
  document.documentElement.dataset.glass = glassIntensity
  const safeOpacity = applyGlassOpacityToDom(glassOpacity)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', theme === 'light' ? '#F2F2F5' : '#141416')
  window.electronAPI?.syncWindowTheme?.(theme)
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme)
    localStorage.setItem(ACCENT_STORAGE_KEY, accent)
    localStorage.setItem(GLASS_OPACITY_STORAGE_KEY, String(safeOpacity))
  } catch {
    // ignore
  }
}

function loadPersistedFocus(): PersistedFocus | null {
  try {
    const raw = localStorage.getItem(FOCUS_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PersistedFocus>
    if (!parsed || !parsed.sessionId || !parsed.startAt) return null
    const taskIds = normalizeTaskIds(parsed.taskIds, parsed.taskId)
    return {
      sessionId: parsed.sessionId,
      mode: parsed.mode === 'stopwatch' ? 'stopwatch' : 'countdown',
      taskId: taskIds[0],
      taskIds: taskIds.length > 0 ? taskIds : undefined,
      projectId: parsed.projectId,
      customLabel: typeof parsed.customLabel === 'string' && parsed.customLabel.trim() ? parsed.customLabel.trim().slice(0, 60) : undefined,
      plannedMin: Number.isFinite(parsed.plannedMin) && (parsed.plannedMin ?? 0) > 0 ? parsed.plannedMin! : 25,
      startAt: parsed.startAt,
      accumulatedSec: Number.isFinite(parsed.accumulatedSec) ? parsed.accumulatedSec! : 0,
      segmentStartAt: parsed.segmentStartAt ?? null,
      pauseCount: Number.isFinite(parsed.pauseCount) ? parsed.pauseCount! : 0,
      sessionNote: typeof parsed.sessionNote === 'string' ? parsed.sessionNote : '',
      distractionCount: Number.isFinite(parsed.distractionCount) ? parsed.distractionCount! : 0,
      appUsage: sanitizeFocusAppUsage(parsed.appUsage),
      activeAppSegment: sanitizeFocusAppSegment(parsed.activeAppSegment),
    }
  } catch {
    return null
  }
}

function savePersistedFocus(f: PersistedFocus | null) {
  try {
    if (f) localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(f))
    else localStorage.removeItem(FOCUS_STORAGE_KEY)
  } catch {
    // ignore
  }
}

function loadPersistedAuto(): AutoSegment | null {
  try {
    const raw = localStorage.getItem(AUTO_STORAGE_KEY)
    if (!raw) return null
    const seg = JSON.parse(raw) as AutoSegment
    if (!seg || !seg.startAt || Date.now() - seg.startAt > AUTO_MAX_AGE_MS) {
      savePersistedAuto(null)
      return null
    }
    return seg
  } catch {
    return null
  }
}

function savePersistedAuto(s: AutoSegment | null) {
  try {
    if (s) localStorage.setItem(AUTO_STORAGE_KEY, JSON.stringify(s))
    else localStorage.removeItem(AUTO_STORAGE_KEY)
  } catch {
    // ignore
  }
}

function toFocusState(p: PersistedFocus): FocusState {
  const live = p.segmentStartAt ? (Date.now() - p.segmentStartAt) / 1000 : 0
  return { ...p, elapsedSec: Math.max(0, p.accumulatedSec + live) }
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

function parseSettings(rows: { key: string; value: unknown }[]): AppSettings {
  const map = new Map(rows.map((r) => [r.key, r.value]))
  const get = <T>(k: string, fallback: T): T => (map.has(k) ? (map.get(k) as T) : fallback)

  let localTheme: ThemeMode | null = null
  let localAccent: AccentPreset | null = null
  try {
    const lt = localStorage.getItem(THEME_STORAGE_KEY)
    if (lt === 'light' || lt === 'dark') localTheme = lt
    const la = localStorage.getItem(ACCENT_STORAGE_KEY)
    if (la === 'indigo' || la === 'mist' || la === 'cyan' || la === 'emerald' || la === 'amber') localAccent = la
  } catch {
    // ignore
  }

  const rawTheme = get<string>('theme', localTheme ?? DEFAULT_SETTINGS.theme)
  const theme: ThemeMode = rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : 'dark'
  const rawAccent = get<string>('accent', localAccent ?? DEFAULT_SETTINGS.accent)
  const accent: AccentPreset =
    rawAccent === 'indigo' || rawAccent === 'mist' || rawAccent === 'cyan' || rawAccent === 'emerald' || rawAccent === 'amber'
      ? rawAccent
      : 'indigo'

  const rawPresets = get<unknown>('focusPresets', DEFAULT_SETTINGS.focusPresets)
  const focusPresets = Array.isArray(rawPresets)
    ? rawPresets.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 240).slice(0, 6)
    : [...DEFAULT_SETTINGS.focusPresets]

  const rawAutoRules = get<unknown>('autoRules', DEFAULT_AUTO_RULES)
  const autoRules = Array.isArray(rawAutoRules) && rawAutoRules.length > 0
    ? (rawAutoRules as ClassifyRule[])
    : DEFAULT_AUTO_RULES.map((r) => ({ ...r }))

  const rawObs = get<Partial<ObsidianConfig>>('obsidianLogConfig', {})
  const obsidianConfig: ObsidianConfig = {
    enabled: rawObs?.enabled === true,
    folder: typeof rawObs?.folder === 'string' ? rawObs.folder : '',
    writeTime: isValidWriteTime(rawObs?.writeTime || '') ? rawObs!.writeTime! : DEFAULT_WRITE_TIME,
    template: typeof rawObs?.template === 'string' ? rawObs.template : '',
  }

  const rawWidgetStyle = get<string>('floatingWidgetStyle', 'timer')
  const floatingWidgetStyle: FloatingWidgetStyle =
    rawWidgetStyle === 'work-hours' || rawWidgetStyle === 'expanded' || rawWidgetStyle === 'minimal'
      ? rawWidgetStyle
      : 'timer'

  return {
    theme,
    accent,
    enableParticles: get<boolean>('enableParticles', true) !== false,
    glassIntensity: get<string>('glassIntensity', 'high') === 'standard' ? 'standard' : 'high',
    glassOpacity: clampGlassOpacity(get('glassOpacity', DEFAULT_GLASS_OPACITY)),
    floatingWidgetStyle,
    floatingAutoHide: get<boolean>('floatingAutoHide', false) === true,
    floatingLocked: get<boolean>('floatingLocked', false) === true,
    floatingShowTodos: get<boolean>('floatingShowTodos', false) === true,
    floatingShowSchedule: get<boolean>('floatingShowSchedule', false) === true,
    floatingOpacity: clampFloatingOpacity(get('floatingOpacity', DEFAULT_FLOATING_OPACITY)),
    floatingScale: clampFloatingScale(get('floatingScale', DEFAULT_FLOATING_SCALE)),
    focusPresets: focusPresets.length ? focusPresets : [25, 50, 90],
    shortBreakMin: clampNum(get('shortBreakMin', DEFAULT_SETTINGS.shortBreakMin), 1, 60, 5),
    longBreakMin: clampNum(get('longBreakMin', DEFAULT_SETTINGS.longBreakMin), 5, 90, 15),
    longBreakEvery: clampNum(get('longBreakEvery', DEFAULT_SETTINGS.longBreakEvery), 2, 10, 4),
    breakReminderMin: clampNum(get('breakReminderMin', DEFAULT_SETTINGS.breakReminderMin), 10, 180, 45),
    dailyFocusGoalMin: clampNum(get('dailyFocusGoalMin', DEFAULT_SETTINGS.dailyFocusGoalMin), 10, 1440, 120),
    autoCompleteTaskOnFocus: get<boolean>('autoCompleteTaskOnFocus', DEFAULT_SETTINGS.autoCompleteTaskOnFocus) === true,
    playCompletionSound: get<boolean>('playCompletionSound', DEFAULT_SETTINGS.playCompletionSound) !== false,
    autoStartBreak: get<boolean>('autoStartBreak', DEFAULT_SETTINGS.autoStartBreak) === true,
    continuousMode: get<boolean>('continuousMode', DEFAULT_SETTINGS.continuousMode) === true,
    autoPauseMediaOnFocus: get<boolean>('autoPauseMediaOnFocus', DEFAULT_SETTINGS.autoPauseMediaOnFocus) === true,
    autoShowFloatingOnFocus: get<boolean>('autoShowFloatingOnFocus', DEFAULT_SETTINGS.autoShowFloatingOnFocus) !== false,
    scheduleReminderEnabled: get<boolean>('scheduleReminderEnabled', DEFAULT_SETTINGS.scheduleReminderEnabled) !== false,
    autoStartScheduleFocus: get<boolean>('autoStartScheduleFocus', DEFAULT_SETTINGS.autoStartScheduleFocus) === true,
    focusGuardEnabled: get<boolean>('focusGuardEnabled', false) === true,
    focusGuardIntervalSec: clampNum(get('focusGuardIntervalSec', DEFAULT_GUARD_INTERVAL_SEC), 2, 30, DEFAULT_GUARD_INTERVAL_SEC),
    focusGuardRules: sanitizeBlockRules(get('focusGuardRules', DEFAULT_BLOCK_RULES)),
    autoEnabled: get<boolean>('autoEnabled', false) === true,
    autoIntervalSec: clampNum(get('autoIntervalSec', 60), 10, 600, 60),
    autoMinSec: clampNum(get('autoMinSec', 60), 10, 600, 60),
    autoIdlePauseSec: clampNum(get('autoIdlePauseSec', 300), 0, 3600, 300),
    autoRules,
    obsidianConfig,
    currencySymbol: typeof get('currencySymbol', '¥') === 'string' && String(get('currencySymbol', '¥')).trim()
      ? String(get('currencySymbol', '¥')).trim().slice(0, 4)
      : '¥',
  }
}

interface State {
  projects: Project[]
  tasks: Task[]
  entries: TimeEntry[]
  sessions: FocusSession[]
  events: CalendarEvent[]
  settings: AppSettings
  focus: FocusState | null
  breakTimer: BreakState | null
  completedBanner: CompletedBanner | null
  endingSoonPrompt: FloatingEndingSoonPrompt | null
  breakCompletedPrompt: BreakCompletedPrompt | null
  endingSoonDismissedKey: string | null
  cycleContext: CycleContext | null
  loaded: boolean

  autoCurrent: AutoSegment | null
  autoIdle: boolean
  classifyCorrections: ClassifyCorrection[]
  dismissedRuleKeys: string[]

  loadAll: () => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>

  addProject: (p: Project) => Promise<number>
  updateProject: (id: number, c: Partial<Project>) => Promise<void>
  deleteProject: (id: number) => Promise<Project | undefined>
  restoreProject: (p: Project) => Promise<void>

  addTask: (t: Task) => Promise<number>
  updateTask: (id: number, c: Partial<Task>) => Promise<void>
  completeTask: (id: number) => Promise<void>
  deleteTask: (id: number) => Promise<Task | undefined>
  restoreTask: (t: Task) => Promise<void>

  addEntry: (e: TimeEntry) => Promise<number>
  updateEntry: (id: number, c: Partial<TimeEntry>) => Promise<void>
  deleteEntry: (id: number) => Promise<TimeEntry | undefined>
  restoreEntry: (e: TimeEntry) => Promise<void>

  addEvent: (e: CalendarEvent) => Promise<number>
  addEvents: (events: CalendarEvent[]) => Promise<void>
  updateEvent: (id: number, c: Partial<CalendarEvent>) => Promise<void>
  deleteEvent: (id: number) => Promise<CalendarEvent | undefined>
  restoreEvent: (e: CalendarEvent) => Promise<void>

  startFocus: (opts?: StartFocusOptions | number, legacyTaskId?: number) => Promise<void>
  pauseFocus: () => void
  resumeFocus: () => void
  extendFocus: (extraMin: number) => void
  setFocusNote: (note: string) => void
  setFocusTasks: (taskIds: number[]) => void
  toggleFocusTask: (taskId: number) => void
  incrementFocusDistraction: () => void
  finishFocus: (status: 'completed' | 'aborted') => Promise<number | undefined>
  cancelFocus: () => Promise<void>
  tickFocus: () => void

  startBreak: (kind: 'short' | 'long', plannedMin?: number) => void
  extendBreak: (extraMin: number) => void
  tickBreak: () => void
  skipBreak: () => void
  completeBreak: () => void
  dismissCompletedBanner: () => void
  dismissEndingSoon: (promptKey?: string) => void
  dismissBreakCompleted: () => void
  confirmNextFocus: () => Promise<void>

  pollAuto: () => Promise<void>
  flushAuto: () => Promise<void>
  flushFocusAppSegment: () => void
  prepareShutdown: () => Promise<void>

  recordCorrection: (input: CorrectionInput) => Promise<void>
  adoptLearnedRule: (rule: LearnedRule) => Promise<void>
  dismissLearnedRule: (rule: LearnedRule) => Promise<void>

  seedDemoData: () => Promise<void>
  resetAllData: () => Promise<void>
  applyEngineSnapshot: (snap: EngineSnapshot) => void
  ingestEngineCommits: (commits: EngineCommit[], opts?: { silent?: boolean }) => Promise<void>
}

export function buildEngineContextPayload(
  state: Pick<State, 'settings' | 'tasks' | 'projects' | 'events' | 'entries' | 'sessions'>,
): EngineContextPayload {
  const now = new Date()
  const dayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const dayStart = new Date(now)
  dayStart.setHours(0, 0, 0, 0)
  const dayStartMs = dayStart.getTime()

  const todayFocusSecBase = state.entries
    .filter((e) => e.category === 'focus' && e.startAt >= dayStartMs && e.durationSec > 0)
    .reduce((sum, e) => sum + e.durationSec, 0)
  const todayCompletedSessionsBase = state.sessions.filter(
    (s) => s.startAt >= dayStartMs && s.status === 'completed',
  ).length

  const s = state.settings
  return {
    settings: {
      theme: s.theme,
      accent: s.accent,
      glassOpacity: s.glassOpacity,
      floatingWidgetStyle: s.floatingWidgetStyle,
      floatingAutoHide: s.floatingAutoHide,
      floatingLocked: s.floatingLocked,
      floatingShowTodos: s.floatingShowTodos,
      floatingShowSchedule: s.floatingShowSchedule,
      floatingOpacity: s.floatingOpacity,
      floatingScale: s.floatingScale,
      focusPresets: s.focusPresets,
      shortBreakMin: s.shortBreakMin,
      longBreakMin: s.longBreakMin,
      longBreakEvery: s.longBreakEvery,
      breakReminderMin: s.breakReminderMin,
      dailyFocusGoalMin: s.dailyFocusGoalMin,
      autoCompleteTaskOnFocus: s.autoCompleteTaskOnFocus,
      playCompletionSound: s.playCompletionSound,
      autoStartBreak: s.autoStartBreak,
      continuousMode: s.continuousMode,
      autoPauseMediaOnFocus: s.autoPauseMediaOnFocus,
      autoShowFloatingOnFocus: s.autoShowFloatingOnFocus,
      scheduleReminderEnabled: s.scheduleReminderEnabled,
      autoStartScheduleFocus: s.autoStartScheduleFocus,
      focusGuardEnabled: s.focusGuardEnabled,
      focusGuardIntervalSec: s.focusGuardIntervalSec,
      focusGuardRules: s.focusGuardRules,
      autoEnabled: s.autoEnabled,
      autoIntervalSec: s.autoIntervalSec,
      autoMinSec: s.autoMinSec,
      autoIdlePauseSec: s.autoIdlePauseSec,
      autoRules: s.autoRules,
    },
    tasks: state.tasks
      .filter((t): t is Task & { id: number } => typeof t.id === 'number')
      .map((t) => ({
        id: t.id,
        title: t.title,
        projectId: t.projectId,
        status: t.status,
        priority: t.priority,
        estimatedMin: t.estimatedMin,
        dueDate: t.dueDate,
        createdAt: t.createdAt,
      })),
    projects: state.projects
      .filter((p): p is Project & { id: number } => typeof p.id === 'number')
      .map((p) => ({ id: p.id, name: p.name, color: p.color })),
    events: state.events.map((ev) => ({
      id: ev.id,
      title: ev.title,
      startAt: ev.startAt,
      endAt: ev.endAt,
      type: ev.type,
      color: ev.color,
      taskId: ev.taskId,
      projectId: ev.projectId,
    })),
    todayBaseDayKey: dayKey,
    todayFocusSecBase: Math.round(todayFocusSecBase),
    todayCompletedSessionsBase,
    syncedThroughSeq: lastIngestedEngineSeq,
  }
}

export const useStore = create<State>((set, get) => ({
  projects: [],
  tasks: [],
  entries: [],
  sessions: [],
  events: [],
  settings: DEFAULT_SETTINGS,
  focus: null,
  breakTimer: null,
  completedBanner: null,
  endingSoonPrompt: null,
  breakCompletedPrompt: null,
  endingSoonDismissedKey: null,
  cycleContext: null,
  loaded: false,
  autoCurrent: null,
  autoIdle: false,
  classifyCorrections: [],
  dismissedRuleKeys: [],

  loadAll: async () => {
    const api = window.electronAPI
    let migrationReport: LegacyMigrationReport | null = null
    if (api?.isTauri) {
      const hydrateRes = await repo.hydrateFromDiskDb()
      if (api.storageFinalizeLegacyMigration && hydrateRes.diskReady) {
        migrationReport = await api.storageFinalizeLegacyMigration().catch(() => null)
      }
    }
    const [projects, tasks, entries, sessions, events, settingsRows] = await Promise.all([
      repo.getProjects(),
      repo.getTasks(),
      repo.getEntries(),
      repo.getSessions(),
      repo.getEvents(),
      repo.getAllSettings(),
    ])
    const settings = parseSettings(settingsRows)
    applyThemeToDom(settings.theme, settings.accent, settings.glassIntensity, settings.glassOpacity)

    const rowMap = new Map(settingsRows.map((r) => [r.key, r.value]))
    const lastSeenFromDb = typeof rowMap.get('lastSeenVersion') === 'string'
      ? (rowMap.get('lastSeenVersion') as string)
      : null
    let lastSeenLocal: string | null = null
    try {
      lastSeenLocal = localStorage.getItem(LAST_SEEN_VERSION_KEY)
    } catch {
      // ignore storage restrictions
    }
    const lastSeen = lastSeenFromDb ?? lastSeenLocal
    const currentVersion = (await api?.getVersion?.().catch(() => '')) || APP_FALLBACK_VERSION

    const notifyReleaseOrMigration = () => {
      if (shouldShowWhatsNew(currentVersion, lastSeen)) {
        useUIStore.getState().openWhatsNew(currentVersion, migrationReport)
      } else if (migrationReport?.migrated) {
        showToast('已自动从 v1.0.3 备份并迁移本地数据，冗余缓存已清理', { variant: 'success' })
      } else if (migrationReport?.status === 'kept_backup') {
        showToast('旧版数据迁移未自动清理，已完整保留备份以便核查', { variant: 'warning' })
      }
    }

    if (api?.isTauri && api.getEngineSnapshot) {
      savePersistedFocus(null)
      savePersistedAuto(null)
      set({
        projects,
        tasks,
        entries,
        sessions,
        events,
        settings,
        focus: null,
        breakTimer: null,
        autoCurrent: null,
        autoIdle: false,
        classifyCorrections: sanitizeCorrections(rowMap.get('classifyCorrections')),
        dismissedRuleKeys: sanitizeDismissedKeys(rowMap.get('classifyLearnedDismissed')),
      })
      try {
        const pending = (await api.drainEngineCommits?.()) ?? []
        if (pending.length) {
          await get().ingestEngineCommits(pending, { silent: true })
        }
        const snap = await api.getEngineSnapshot()
        get().applyEngineSnapshot(snap)
        await api.syncEngineContext?.(buildEngineContextPayload(get()))
        if (snap.pendingAction === 'goto-settings') {
          useUIStore.getState().navigate({ type: 'settings' })
        } else if (snap.pendingAction === 'goto-todo') {
          useUIStore.getState().navigate({ type: 'todo' })
        } else if (snap.pendingAction === 'goto-schedule') {
          useUIStore.getState().navigate({ type: 'schedule' })
        }
      } catch {
        // ignore transient IPC error during load
      }
      set({ loaded: true })
      notifyReleaseOrMigration()
      return
    }

    const pf = loadPersistedFocus()
    const valid = pf && pf.sessionId && sessions.some((s) => s.id === pf.sessionId && s.status === 'running')

    set({
      projects,
      tasks,
      entries,
      sessions,
      events,
      settings,
      focus: valid ? toFocusState(pf!) : null,
      autoCurrent: loadPersistedAuto(),
      autoIdle: false,
      classifyCorrections: sanitizeCorrections(rowMap.get('classifyCorrections')),
      dismissedRuleKeys: sanitizeDismissedKeys(rowMap.get('classifyLearnedDismissed')),
      loaded: true,
    })
    notifyReleaseOrMigration()
  },

  updateSettings: async (patch) => {
    const prev = get().settings
    const next: AppSettings = { ...prev, ...patch }
    // 规范化关键数值
    if (patch.breakReminderMin !== undefined) next.breakReminderMin = clampNum(patch.breakReminderMin, 10, 180, prev.breakReminderMin)
    if (patch.dailyFocusGoalMin !== undefined) next.dailyFocusGoalMin = clampNum(patch.dailyFocusGoalMin, 10, 1440, prev.dailyFocusGoalMin)
    if (patch.shortBreakMin !== undefined) next.shortBreakMin = clampNum(patch.shortBreakMin, 1, 60, prev.shortBreakMin)
    if (patch.longBreakMin !== undefined) next.longBreakMin = clampNum(patch.longBreakMin, 5, 90, prev.longBreakMin)
    if (patch.longBreakEvery !== undefined) next.longBreakEvery = clampNum(patch.longBreakEvery, 2, 10, prev.longBreakEvery)
    if (patch.autoIntervalSec !== undefined) next.autoIntervalSec = clampNum(patch.autoIntervalSec, 10, 600, prev.autoIntervalSec)
    if (patch.autoMinSec !== undefined) next.autoMinSec = clampNum(patch.autoMinSec, 10, 600, prev.autoMinSec)
    if (patch.autoIdlePauseSec !== undefined) next.autoIdlePauseSec = clampNum(patch.autoIdlePauseSec, 0, 3600, prev.autoIdlePauseSec)
    if (patch.glassOpacity !== undefined) next.glassOpacity = clampGlassOpacity(patch.glassOpacity, prev.glassOpacity)
    if (patch.focusGuardIntervalSec !== undefined) next.focusGuardIntervalSec = clampNum(patch.focusGuardIntervalSec, 2, 30, prev.focusGuardIntervalSec)
    if (patch.focusGuardRules !== undefined) next.focusGuardRules = sanitizeBlockRules(patch.focusGuardRules)
    if (patch.focusPresets !== undefined) {
      const cleaned = patch.focusPresets.map((n) => Math.round(Number(n))).filter((n) => Number.isFinite(n) && n >= 1 && n <= 240).slice(0, 6)
      next.focusPresets = cleaned.length ? cleaned : prev.focusPresets
    }

    set({
      settings: next,
      ...(patch.continuousMode === false ? { endingSoonPrompt: null, breakCompletedPrompt: null } : {}),
    })

    if (patch.theme !== undefined || patch.accent !== undefined || patch.glassIntensity !== undefined || patch.glassOpacity !== undefined) {
      applyThemeToDom(next.theme, next.accent, next.glassIntensity, next.glassOpacity)
    }

    // 逐键写入 IndexedDB，兼容旧版单键结构
    const writes: Promise<unknown>[] = []
    for (const key of Object.keys(patch) as (keyof AppSettings)[]) {
      const dbKey = key === 'obsidianConfig' ? 'obsidianLogConfig' : key
      writes.push(repo.setSetting(dbKey, next[key]))
    }
    await Promise.all(writes)

    if (patch.autoEnabled === false && get().autoCurrent) {
      await get().flushAuto()
    }
    if (patch.autoEnabled === false && get().focus?.activeAppSegment) {
      get().flushFocusAppSegment()
    }
    if (patch.autoRules !== undefined && get().autoCurrent) {
      await get().flushAuto()
    }
    if (patch.autoRules !== undefined && get().focus?.activeAppSegment) {
      get().flushFocusAppSegment()
    }
  },

  // ---------- 项目（颗粒度内存更新） ----------
  addProject: async (p) => {
    const id = (await repo.addProject(p)) as number
    set((s) => ({ projects: [...s.projects, { ...p, id }] }))
    return id
  },
  updateProject: async (id, c) => {
    await repo.updateProject(id, c)
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? { ...p, ...c } : p)),
    }))
  },
  deleteProject: async (id) => {
    const snapshot = get().projects.find((p) => p.id === id)
    await repo.deleteProject(id)
    set((s) => ({
      projects: s.projects.filter((p) => p.id !== id),
      tasks: s.tasks.map((t) => (t.projectId === id ? { ...t, projectId: undefined } : t)),
      entries: s.entries.map((e) => (e.projectId === id ? { ...e, projectId: undefined } : e)),
      events: s.events.map((ev) => (ev.projectId === id ? { ...ev, projectId: undefined } : ev)),
    }))
    return snapshot
  },
  restoreProject: async (p) => {
    await repo.putProject(p)
    set((s) => ({
      projects: s.projects.some((x) => x.id === p.id)
        ? s.projects.map((x) => (x.id === p.id ? p : x))
        : [...s.projects, p],
    }))
  },

  // ---------- 任务（颗粒度内存更新 + Undo） ----------
  addTask: async (t) => {
    const id = (await repo.addTask(t)) as number
    set((s) => ({ tasks: [...s.tasks, { ...t, id }] }))
    return id
  },
  updateTask: async (id, c) => {
    await repo.updateTask(id, c)
    set((s) => ({
      tasks: s.tasks.map((t) => (t.id === id ? { ...t, ...c } : t)),
    }))
  },
  completeTask: async (id) => {
    const task = get().tasks.find((t) => t.id === id)
    if (!task || task.status === 'done') return
    const now = Date.now()
    await repo.updateTask(id, { status: 'done', completedAt: now })
    set((s) => ({
      tasks: s.tasks.map((t) => (t.id === id ? { ...t, status: 'done', completedAt: now } : t)),
    }))

    const recurrence = task.recurrence
    if (recurrence && recurrence !== 'none') {
      const template: Task = { ...task }
      delete template.id
      delete template.completedAt
      const seriesId = task.seriesId ?? `series-${id}-${now}`
      const nextTask: Task = {
        ...template,
        seriesId,
        status: 'todo',
        createdAt: now,
        dueDate: nextOccurrence(task.dueDate ?? now, recurrence),
        subtasks: task.subtasks?.map((s) => ({ ...s, id: newSubtaskId(), done: false })),
      }
      const nextId = (await repo.addTask(nextTask)) as number
      set((s) => ({ tasks: [...s.tasks, { ...nextTask, id: nextId }] }))
    }
  },
  deleteTask: async (id) => {
    const snapshot = get().tasks.find((t) => t.id === id)
    await repo.deleteTask(id)
    const activeFocus = get().focus
    if (activeFocus && getLinkedTaskIds(activeFocus).includes(id)) {
      const nextIds = getLinkedTaskIds(activeFocus).filter((tid) => tid !== id)
      get().setFocusTasks(nextIds)
    }
    set((s) => ({
      tasks: s.tasks.filter((t) => t.id !== id),
      entries: s.entries.map((e) => removeTaskIdFromRecord(e, id)),
      sessions: s.sessions.map((ss) => removeTaskIdFromRecord(ss, id)),
      events: s.events.map((ev) => (ev.taskId === id ? { ...ev, taskId: undefined } : ev)),
    }))
    return snapshot
  },
  restoreTask: async (t) => {
    await repo.putTask(t)
    set((s) => ({
      tasks: s.tasks.some((x) => x.id === t.id)
        ? s.tasks.map((x) => (x.id === t.id ? t : x))
        : [...s.tasks, t],
    }))
  },

  // ---------- 时间条目（颗粒度内存更新 + Undo） ----------
  addEntry: async (e) => {
    const id = (await repo.addEntry(e)) as number
    set((s) => ({ entries: [...s.entries, { ...e, id }] }))
    return id
  },
  updateEntry: async (id, c) => {
    await repo.updateEntry(id, c)
    set((s) => ({
      entries: s.entries.map((e) => (e.id === id ? { ...e, ...c } : e)),
    }))
  },
  deleteEntry: async (id) => {
    const snapshot = get().entries.find((e) => e.id === id)
    await repo.deleteEntry(id)
    set((s) => ({ entries: s.entries.filter((e) => e.id !== id) }))
    return snapshot
  },
  restoreEntry: async (e) => {
    await repo.putEntry(e)
    set((s) => ({
      entries: s.entries.some((x) => x.id === e.id)
        ? s.entries.map((x) => (x.id === e.id ? e : x))
        : [...s.entries, e],
    }))
  },

  // ---------- 日程（颗粒度内存更新 + Undo） ----------
  addEvent: async (e) => {
    const id = (await repo.addEvent(e)) as number
    set((s) => ({ events: [...s.events, { ...e, id }] }))
    return id
  },
  addEvents: async (events) => {
    if (!events.length) return
    const keys = await repo.addEvents(events)
    const inserted = events.map((ev, i) => ({ ...ev, id: keys[i] as number }))
    set((s) => ({ events: [...s.events, ...inserted] }))
  },
  updateEvent: async (id, c) => {
    await repo.updateEvent(id, c)
    set((s) => ({
      events: s.events.map((ev) => (ev.id === id ? { ...ev, ...c } : ev)),
    }))
  },
  deleteEvent: async (id) => {
    const snapshot = get().events.find((ev) => ev.id === id)
    await repo.deleteEvent(id)
    set((s) => ({ events: s.events.filter((ev) => ev.id !== id) }))
    return snapshot
  },
  restoreEvent: async (e) => {
    await repo.putEvent(e)
    set((s) => ({
      events: s.events.some((x) => x.id === e.id)
        ? s.events.map((x) => (x.id === e.id ? e : x))
        : [...s.events, e],
    }))
  },

  // ---------- 专注 & 休息状态机 ----------
  startFocus: async (opts, legacyTaskId) => {
    if (starting) return
    const normalizedRaw: StartFocusOptions =
      typeof opts === 'number'
        ? { mode: 'countdown', plannedMin: opts, taskId: legacyTaskId }
        : opts ?? {}
    const normalizedIds = normalizeTaskIds(normalizedRaw.taskIds, normalizedRaw.taskId)
    const normalized: StartFocusOptions = {
      ...normalizedRaw,
      taskId: normalizedIds[0],
      taskIds: normalizedIds.length > 0 ? normalizedIds : undefined,
    }

    if (get().focus && !normalized.replaceActive) return

    const api = window.electronAPI
    if (api?.isTauri && api.engineStartFocus) {
      starting = true
      try {
        const snap = await api.engineStartFocus(normalized)
        get().applyEngineSnapshot(snap)
      } finally {
        starting = false
      }
      return
    }

    if (get().focus && normalized.replaceActive) {
      await get().finishFocus('aborted')
    }
    if (get().focus) return

    starting = true
    try {
      const mode: FocusMode = normalized.mode === 'stopwatch' ? 'stopwatch' : 'countdown'
      const defaultMin = get().settings.focusPresets[0] || 25
      const plannedMin = mode === 'stopwatch'
        ? Math.max(1, normalized.plannedMin ?? 60)
        : Math.max(1, Math.min(1440, Math.round(normalized.plannedMin ?? defaultMin)))
      const taskIds = normalizeTaskIds(normalized.taskIds, normalized.taskId)
      const taskId = taskIds[0]
      const projectId = resolveFocusProjectId(get().tasks, taskIds, normalized.projectId)
      const customLabel = typeof normalized.customLabel === 'string' && normalized.customLabel.trim()
        ? normalized.customLabel.trim().slice(0, 60)
        : undefined

      if (get().autoCurrent) await get().flushAuto()
      const now = Date.now()
      const newSession: FocusSession = {
        taskId,
        taskIds: taskIds.length > 0 ? taskIds : undefined,
        plannedMin,
        startAt: now,
        pauseCount: 0,
        status: 'running',
        mode,
        distractionCount: 0,
      }
      const id = (await repo.addSession(newSession)) as number
      const pf: PersistedFocus = {
        sessionId: id,
        mode,
        taskId,
        taskIds: taskIds.length > 0 ? taskIds : undefined,
        projectId,
        customLabel,
        plannedMin,
        startAt: now,
        accumulatedSec: 0,
        segmentStartAt: now,
        pauseCount: 0,
        sessionNote: '',
        distractionCount: 0,
        appUsage: [],
        activeAppSegment: null,
      }
      savePersistedFocus(pf)
      set((s) => ({
        focus: { ...pf, elapsedSec: 0 },
        breakTimer: null,
        completedBanner: null,
        breakCompletedPrompt: null,
        endingSoonPrompt: null,
        endingSoonDismissedKey: null,
        cycleContext: mode === 'countdown'
          ? { plannedMin, taskIds, projectId, customLabel }
          : s.cycleContext,
        sessions: [...s.sessions, { ...newSession, id }],
      }))
    } finally {
      starting = false
    }
  },

  pauseFocus: () => {
    const api = window.electronAPI
    if (api?.isTauri && api.enginePauseFocus) {
      void api.enginePauseFocus().then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    if (!f || f.segmentStartAt === null) return
    const now = Date.now()
    const accumulatedSec = f.accumulatedSec + (now - f.segmentStartAt) / 1000
    const appUsage = closeActiveAppSegment(f.appUsage, f.activeAppSegment, now)
    const next: PersistedFocus = {
      ...f,
      accumulatedSec,
      segmentStartAt: null,
      appUsage,
      activeAppSegment: null,
    }
    savePersistedFocus(next)
    set({ focus: { ...next, elapsedSec: accumulatedSec } })
  },

  resumeFocus: () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineResumeFocus) {
      void api.engineResumeFocus().then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    if (!f || f.segmentStartAt !== null) return
    const next: PersistedFocus = { ...f, segmentStartAt: Date.now(), pauseCount: f.pauseCount + 1 }
    savePersistedFocus(next)
    set({ focus: toFocusState(next) })
  },

  extendFocus: (extraMin) => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineExtendFocus) {
      void api.engineExtendFocus(extraMin).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    if (!f || f.mode === 'stopwatch' || extraMin <= 0) return
    const next: PersistedFocus = { ...f, plannedMin: Math.min(240, f.plannedMin + Math.round(extraMin)) }
    savePersistedFocus(next)
    set({ focus: toFocusState(next) })
  },

  setFocusNote: (note) => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineSetFocusNote) {
      const f = get().focus
      if (f) set({ focus: { ...f, sessionNote: note.slice(0, 200) } })
      void api.engineSetFocusNote(note).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    if (!f) return
    const next: PersistedFocus = { ...f, sessionNote: note.slice(0, 200) }
    savePersistedFocus(next)
    set({ focus: { ...f, sessionNote: next.sessionNote } })
  },

  setFocusTasks: (rawTaskIds) => {
    const nextIds = normalizeTaskIds(rawTaskIds)
    const api = window.electronAPI
    if (api?.isTauri && api.engineSetFocusTasks) {
      const f = get().focus
      if (f) {
        const derivedProj = resolveFocusProjectId(get().tasks, nextIds)
        set({
          focus: {
            ...f,
            taskId: nextIds[0],
            taskIds: nextIds.length > 0 ? nextIds : undefined,
            projectId: derivedProj ?? (nextIds.length === 0 ? undefined : f.projectId),
          },
        })
      }
      void api.engineSetFocusTasks(nextIds).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    if (!f) return
    const derivedProj = resolveFocusProjectId(get().tasks, nextIds)
    const next: PersistedFocus = {
      ...f,
      taskId: nextIds[0],
      taskIds: nextIds.length > 0 ? nextIds : undefined,
      projectId: derivedProj ?? (nextIds.length === 0 ? undefined : f.projectId),
    }
    savePersistedFocus(next)
    set((s) => ({
      focus: toFocusState(next),
      sessions: s.sessions.map((ss) =>
        ss.id === f.sessionId
          ? { ...ss, taskId: next.taskId, taskIds: next.taskIds }
          : ss,
      ),
    }))
    void repo.updateSession(f.sessionId, { taskId: next.taskId, taskIds: next.taskIds })
  },

  toggleFocusTask: (taskId) => {
    const f = get().focus
    if (!f) return
    const nextIds = toggleTaskIdInList(getLinkedTaskIds(f), taskId)
    get().setFocusTasks(nextIds)
  },

  incrementFocusDistraction: () => {
    const f = get().focus
    if (!f) return
    const next: PersistedFocus = { ...f, distractionCount: f.distractionCount + 1 }
    savePersistedFocus(next)
    set({ focus: { ...f, distractionCount: next.distractionCount } })
  },

  finishFocus: async (status) => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineFinishFocus) {
      if (finishing) return undefined
      finishing = true
      try {
        const res = await api.engineFinishFocus(status)
        get().applyEngineSnapshot(res.snapshot)
        const pending = (await api.drainEngineCommits?.()) ?? []
        if (pending.length) {
          await get().ingestEngineCommits(pending)
        }
        return res.bookedSec ?? undefined
      } finally {
        finishing = false
      }
    }
    if (finishing) return undefined
    const f = get().focus
    if (!f) return undefined
    finishing = true
    try {
      const wallEndAt = Date.now()
      const elapsedSec = f.segmentStartAt !== null
        ? f.accumulatedSec + (wallEndAt - f.segmentStartAt) / 1000
        : f.accumulatedSec

      const plannedSec = f.plannedMin * 60
      const isCompleted = status === 'completed'
      const isCountdown = f.mode === 'countdown'
      const bookedSec = isCompleted && isCountdown && elapsedSec > plannedSec ? plannedSec : elapsedSec
      const overtimeSec = isCompleted && isCountdown ? Math.max(0, elapsedSec - plannedSec) : 0
      const endAt = overtimeSec > 0
        ? Math.max(f.startAt + Math.round(bookedSec * 1000), wallEndAt - Math.round(overtimeSec * 1000))
        : wallEndAt

      const linkedIds = getLinkedTaskIds(f)
      const linkedTasks = resolveLinkedTasks(get().tasks, linkedIds)
      const primaryTaskId = linkedIds[0]
      const projectId = resolveFocusProjectId(get().tasks, linkedIds, f.projectId)
      const customNote = f.sessionNote.trim()
      const rawBreakdown = finalizeFocusAppBreakdown(
        f.appUsage,
        f.activeAppSegment,
        wallEndAt,
        Math.round(bookedSec),
      )
      const appBreakdown = rawBreakdown.length > 0 ? rawBreakdown : undefined

      savePersistedFocus(null)
      set({ focus: null })

      await repo.updateSession(f.sessionId, {
        taskId: primaryTaskId,
        taskIds: linkedIds.length > 0 ? linkedIds : undefined,
        endAt,
        status,
        pauseCount: f.pauseCount,
        note: customNote || undefined,
        distractionCount: f.distractionCount,
        appBreakdown,
      })
      set((s) => ({
        sessions: s.sessions.map((ss) =>
          ss.id === f.sessionId
            ? {
                ...ss,
                taskId: primaryTaskId,
                taskIds: linkedIds.length > 0 ? linkedIds : undefined,
                endAt,
                status,
                pauseCount: f.pauseCount,
                note: customNote || undefined,
                distractionCount: f.distractionCount,
                appBreakdown,
              }
            : ss,
        ),
      }))

      if (bookedSec >= 1) {
        const entry: TimeEntry = {
          taskId: primaryTaskId,
          taskIds: linkedIds.length > 0 ? linkedIds : undefined,
          projectId,
          category: 'focus',
          startAt: f.startAt,
          endAt,
          durationSec: Math.round(bookedSec),
          source: 'focus',
          note: customNote || (f.customLabel
            ? isCompleted
              ? `${f.customLabel} · 专注 ${Math.max(1, Math.round(bookedSec / 60))} 分钟`
              : `${f.customLabel} · 中断 · 实际 ${Math.max(1, Math.round(bookedSec / 60))} 分钟`
            : isCompleted
              ? `专注 ${Math.max(1, Math.round(bookedSec / 60))} 分钟`
              : `专注中断 · 实际 ${Math.max(1, Math.round(bookedSec / 60))} 分钟`),
          createdAt: Date.now(),
          appBreakdown,
        }
        const entryId = (await repo.addEntry(entry)) as number
        set((s) => ({ entries: [...s.entries, { ...entry, id: entryId }] }))
      }

      if (isCompleted && get().settings.autoCompleteTaskOnFocus) {
        for (const t of linkedTasks) {
          if (t.id !== undefined && t.status !== 'done') {
            await get().completeTask(t.id)
          }
        }
      }

      if (isCompleted && get().settings.playCompletionSound) {
        playCompletionChime('focus')
      }

      if (bookedSec >= 5) {
        const titles = linkedTasks.map((t) => t.title)
        set((s) => ({
          completedBanner: {
            sessionId: f.sessionId,
            taskId: primaryTaskId,
            taskIds: linkedIds.length > 0 ? linkedIds : undefined,
            taskTitle: titles[0],
            taskTitles: titles.length > 0 ? titles : undefined,
            durationSec: Math.round(bookedSec),
            mode: f.mode,
            status,
            completedAt: endAt,
            distractionCount: f.distractionCount,
            appBreakdown,
          },
          endingSoonPrompt: null,
          endingSoonDismissedKey: null,
          breakCompletedPrompt: null,
          cycleContext: isCountdown
            ? { plannedMin: f.plannedMin, taskIds: linkedIds, projectId, customLabel: f.customLabel }
            : s.cycleContext,
        }))
      } else {
        set({
          endingSoonPrompt: null,
          endingSoonDismissedKey: null,
          breakCompletedPrompt: null,
        })
      }

      if (isCompleted && get().settings.autoStartBreak && !get().settings.continuousMode) {
        const todayStart = new Date()
        todayStart.setHours(0, 0, 0, 0)
        const completedToday = get().sessions.filter(
          (ss) => ss.status === 'completed' && ss.startAt >= todayStart.getTime(),
        ).length
        const kind = completedToday > 0 && completedToday % get().settings.longBreakEvery === 0 ? 'long' : 'short'
        get().startBreak(kind)
      }

      return bookedSec
    } finally {
      finishing = false
    }
  },

  cancelFocus: async () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineCancelFocus) {
      const snap = await api.engineCancelFocus()
      get().applyEngineSnapshot(snap)
      return
    }
    const f = get().focus
    if (!f) return
    savePersistedFocus(null)
    set((s) => ({
      focus: null,
      sessions: s.sessions.filter((ss) => ss.id !== f.sessionId),
    }))
    await repo.deleteSession(f.sessionId)
  },

  tickFocus: () => {
    const cur = get()
    const f = cur.focus
    if (!f || f.segmentStartAt === null) return
    const elapsedSec = Math.max(0, f.accumulatedSec + (Date.now() - f.segmentStartAt) / 1000)
    const focusTaskIds = getLinkedTaskIds(f)
    const fallbackLabel = f.customLabel || (f.mode === 'stopwatch' ? '自由正计时' : '自由专注')
    const firstTitle = focusTaskIds.length > 0
      ? (cur.tasks.find((t) => t.id === focusTaskIds[0])?.title ?? fallbackLabel)
      : fallbackLabel
    const label = focusTaskIds.length > 1 ? `${firstTitle} 等 ${focusTaskIds.length} 项` : firstTitle
    const endingSoonPrompt = evaluateEndingSoonPrompt({
      continuousMode: cur.settings.continuousMode,
      sessionId: f.sessionId,
      mode: f.mode,
      isPaused: false,
      plannedMin: f.plannedMin,
      elapsedSec,
      label,
      dismissedKey: cur.endingSoonDismissedKey,
    })
    set({ focus: { ...f, elapsedSec }, endingSoonPrompt })
  },

  startBreak: (kind, customPlannedMin) => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineStartBreak) {
      void api.engineStartBreak(kind, customPlannedMin).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    if (get().autoCurrent) void get().flushAuto()
    const { shortBreakMin, longBreakMin } = get().settings
    const plannedMin = customPlannedMin && Number.isFinite(customPlannedMin) && customPlannedMin > 0
      ? Math.max(1, Math.min(1440, Math.round(customPlannedMin)))
      : (kind === 'long' ? longBreakMin : shortBreakMin)
    set({
      autoIdle: false,
      breakTimer: {
        kind,
        plannedMin,
        startedAt: Date.now(),
        elapsedSec: 0,
      },
      completedBanner: null,
      breakCompletedPrompt: null,
    })
  },

  extendBreak: (extraMin) => {
    if (extraMin <= 0) return
    const api = window.electronAPI
    if (api?.isTauri && api.engineExtendBreak) {
      void api.engineExtendBreak(extraMin).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const b = get().breakTimer
    if (!b) return
    set({
      breakTimer: {
        ...b,
        plannedMin: Math.min(180, b.plannedMin + Math.round(extraMin)),
      },
    })
  },

  tickBreak: () => {
    const b = get().breakTimer
    if (!b) return
    const elapsedSec = Math.max(0, (Date.now() - b.startedAt) / 1000)
    set({ breakTimer: { ...b, elapsedSec } })
  },

  skipBreak: () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineSkipBreak) {
      void api.engineSkipBreak().then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const cur = get()
    const b = cur.breakTimer
    if (b && cur.settings.continuousMode) {
      const prompt = buildBreakCompletedPrompt({
        breakKind: b.kind,
        breakPlannedMin: b.plannedMin,
        completedAt: Date.now(),
        cycle: cur.cycleContext,
        tasks: cur.tasks,
        defaultFocusMin: cur.settings.focusPresets[0] || 25,
      })
      set({ breakTimer: null, breakCompletedPrompt: prompt })
      return
    }
    set({ breakTimer: null })
  },

  completeBreak: () => {
    const cur = get()
    const b = cur.breakTimer
    if (!b) return
    if (cur.settings.continuousMode) {
      const prompt = buildBreakCompletedPrompt({
        breakKind: b.kind,
        breakPlannedMin: b.plannedMin,
        completedAt: Date.now(),
        cycle: cur.cycleContext,
        tasks: cur.tasks,
        defaultFocusMin: cur.settings.focusPresets[0] || 25,
      })
      set({ breakTimer: null, breakCompletedPrompt: prompt })
    } else {
      set({ breakTimer: null })
    }
  },

  dismissCompletedBanner: () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineDismissBanner) {
      void api.engineDismissBanner().then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    set({ completedBanner: null })
  },

  dismissEndingSoon: (promptKey) => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineDismissEndingSoon) {
      void api.engineDismissEndingSoon(promptKey).then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    const f = get().focus
    const key = promptKey ?? (f ? `${f.sessionId}:${f.plannedMin}` : null)
    set({ endingSoonDismissedKey: key, endingSoonPrompt: null })
  },

  dismissBreakCompleted: () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineDismissBreakCompleted) {
      void api.engineDismissBreakCompleted().then((snap) => get().applyEngineSnapshot(snap))
      return
    }
    set({ breakCompletedPrompt: null, cycleContext: null })
  },

  confirmNextFocus: async () => {
    const api = window.electronAPI
    if (api?.isTauri && api.engineConfirmNextFocus) {
      const snap = await api.engineConfirmNextFocus()
      get().applyEngineSnapshot(snap)
      return
    }
    const cur = get()
    const p = cur.breakCompletedPrompt ?? buildBreakCompletedPrompt({
      breakKind: 'short',
      breakPlannedMin: cur.settings.shortBreakMin,
      completedAt: Date.now(),
      cycle: cur.cycleContext,
      tasks: cur.tasks,
      defaultFocusMin: cur.settings.focusPresets[0] || 25,
    })
    await cur.startFocus({
      mode: 'countdown',
      plannedMin: p.nextFocusMin,
      taskId: p.nextTaskId,
      taskIds: p.nextTaskIds,
      projectId: p.nextProjectId,
      customLabel: p.nextCustomLabel,
    })
  },

  // ---------- 自动活动追踪（含空闲 AFK 检测） ----------
  flushAuto: async () => {
    if (window.electronAPI?.isTauri) return
    const seg = get().autoCurrent
    if (!seg) return
    savePersistedAuto(null)
    set({ autoCurrent: null })
    const endAt = Date.now()
    const durationSec = Math.round((endAt - seg.startAt) / 1000)
    if (durationSec >= get().settings.autoMinSec) {
      const entry: TimeEntry = {
        category: seg.category,
        startAt: seg.startAt,
        endAt,
        durationSec,
        source: 'auto',
        note: `${seg.app} · ${seg.title}`.slice(0, 120),
        createdAt: endAt,
        sourceApp: seg.app.slice(0, 200),
        sourceTitle: seg.title.slice(0, 200),
      }
      const id = (await repo.addEntry(entry)) as number
      set((s) => ({ entries: [...s.entries, { ...entry, id }] }))
    }
  },

  flushFocusAppSegment: () => {
    if (window.electronAPI?.isTauri) return
    const f = get().focus
    if (!f || !f.activeAppSegment) return
    const appUsage = closeActiveAppSegment(f.appUsage, f.activeAppSegment, Date.now())
    const next: PersistedFocus = {
      ...f,
      appUsage,
      activeAppSegment: null,
    }
    savePersistedFocus(next)
    set({ focus: toFocusState(next) })
  },

  prepareShutdown: async () => {
    shuttingDown = true
    if (get().autoCurrent) await get().flushAuto()
    get().flushFocusAppSegment()
  },

  pollAuto: async () => {
    if (autoPolling || shuttingDown || !get().settings.autoEnabled) return
    autoPolling = true
    try {
      const state = get()
      // 休息期间：结算并暂停自动采集
      if (state.breakTimer) {
        if (state.autoCurrent) await get().flushAuto()
        if (state.autoIdle) set({ autoIdle: false })
        return
      }

      // 专注暂停期间：结算当前应用片段并暂停采集
      if (state.focus && state.focus.segmentStartAt === null) {
        get().flushFocusAppSegment()
        if (state.autoCurrent) await get().flushAuto()
        return
      }

      // 专注进行中：仅写入本次专注的应用组成明细，不写独立 auto 时间条目（防止双计工时）
      if (state.focus) {
        const focusSessionId = state.focus.sessionId
        if (state.autoCurrent) await get().flushAuto()

        let info: { app: string; title: string; idleSec: number } = { app: '', title: '', idleSec: 0 }
        try {
          const raw = await window.electronAPI?.activeWindowInfo?.()
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<{ app: string; title: string; idleSec: number }>
            info = {
              app: String(parsed.app ?? ''),
              title: String(parsed.title ?? ''),
              idleSec: Number.isFinite(parsed.idleSec) ? Number(parsed.idleSec) : 0,
            }
          }
        } catch {
          info = { app: '', title: '', idleSec: 0 }
        }

        const after = get()
        if (
          !after.settings.autoEnabled ||
          after.breakTimer ||
          !after.focus ||
          after.focus.sessionId !== focusSessionId
        ) {
          return
        }
        if (after.focus.segmentStartAt === null) {
          get().flushFocusAppSegment()
          return
        }

        const idleThreshold = after.settings.autoIdlePauseSec
        if (idleThreshold > 0 && info.idleSec >= idleThreshold) {
          get().flushFocusAppSegment()
          if (!after.autoIdle) set({ autoIdle: true })
          return
        }
        if (after.autoIdle) set({ autoIdle: false })

        const app = info.app.trim()
        const title = info.title.trim()
        if ((!app && !title) || isSelfWindow(app, title)) {
          get().flushFocusAppSegment()
          return
        }

        const category = classifyWindow(app, title, after.settings.autoRules)
        const now = Date.now()
        const active = after.focus.activeAppSegment
        if (active) {
          const sameApp = active.app.toLowerCase() === app.toLowerCase()
          const sameCat = active.category === category
          const tooLong = now - active.startAt >= MAX_FOCUS_APP_SEGMENT_MS
          if (sameApp && sameCat && !tooLong) {
            const next: PersistedFocus = {
              ...after.focus,
              activeAppSegment: { ...active, title },
            }
            savePersistedFocus(next)
            set({ focus: toFocusState(next) })
            return
          }
        }

        const appUsage = closeActiveAppSegment(after.focus.appUsage, active, now)
        const next: PersistedFocus = {
          ...after.focus,
          appUsage,
          activeAppSegment: { app, title, category, startAt: now },
        }
        savePersistedFocus(next)
        set({ focus: toFocusState(next) })
        return
      }

      let info: { app: string; title: string; idleSec: number } = { app: '', title: '', idleSec: 0 }
      try {
        const raw = await window.electronAPI?.activeWindowInfo?.()
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<{ app: string; title: string; idleSec: number }>
          info = {
            app: String(parsed.app ?? ''),
            title: String(parsed.title ?? ''),
            idleSec: Number.isFinite(parsed.idleSec) ? Number(parsed.idleSec) : 0,
          }
        }
      } catch {
        info = { app: '', title: '', idleSec: 0 }
      }

      const after = get()
      if (!after.settings.autoEnabled || after.focus || after.breakTimer) {
        if (after.autoCurrent) await get().flushAuto()
        return
      }

      // 空闲检测：离开键鼠超过阈值时暂停自动追踪，避免记入挂机脏数据
      const idleThreshold = after.settings.autoIdlePauseSec
      if (idleThreshold > 0 && info.idleSec >= idleThreshold) {
        if (after.autoCurrent) await get().flushAuto()
        if (!after.autoIdle) set({ autoIdle: true })
        return
      }
      if (after.autoIdle) set({ autoIdle: false })

      const app = info.app.trim()
      const title = info.title.trim()
      if ((!app && !title) || isSelfWindow(app, title)) {
        if (get().autoCurrent) await get().flushAuto()
        return
      }

      const category = classifyWindow(app, title, get().settings.autoRules)
      const now = Date.now()
      const current = get().autoCurrent

      if (current) {
        const sameApp = current.app.toLowerCase() === app.toLowerCase()
        const sameCat = current.category === category
        const tooLong = now - current.startAt >= AUTO_SEGMENT_MAX_MS
        if (sameApp && sameCat && !tooLong) {
          const next: AutoSegment = { ...current, title }
          savePersistedAuto(next)
          set({ autoCurrent: next })
          return
        }
        await get().flushAuto()
      }

      const next: AutoSegment = { app, title, category, startAt: now }
      savePersistedAuto(next)
      set({ autoCurrent: next })
    } finally {
      autoPolling = false
    }
  },

  // ---------- 本地智能归类学习 ----------
  recordCorrection: async (input) => {
    const { fromCategory, toCategory } = input
    if (!isTimeCategory(fromCategory) || !isTimeCategory(toCategory)) return
    if (fromCategory === toCategory) return

    const app = typeof input.sourceApp === 'string' ? input.sourceApp.trim().slice(0, 200) : ''
    let title = typeof input.sourceTitle === 'string' ? input.sourceTitle.trim().slice(0, 200) : ''
    if (!title && typeof input.note === 'string') {
      const parts = input.note.split('·').map((part) => part.trim())
      if (parts.length > 1) title = parts.slice(1).join(' · ').slice(0, 200)
    }
    if (!app && !title) return

    const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
    const correction: ClassifyCorrection = { app, title, fromCategory, toCategory, at }
    const next = [...get().classifyCorrections, correction].slice(-CORRECTIONS_MAX)
    await repo.setSetting('classifyCorrections', next)
    set({ classifyCorrections: next })
  },

  adoptLearnedRule: async (rule) => {
    const key = learnedRuleKey(rule.keyword, rule.scope)
    const rules = get().settings.autoRules
    const alreadyExists = rules.some(
      (r) => r.enabled && r.category === rule.category && learnedRuleKey(r.keyword, r.scope) === key,
    )
    if (!alreadyExists) {
      const learned: ClassifyRule = {
        id: makeRuleId(),
        keyword: rule.keyword,
        category: rule.category,
        enabled: true,
        scope: rule.scope,
        learned: true,
      }
      await get().updateSettings({ autoRules: [learned, ...rules] })
    }
    const nextKeys = sanitizeDismissedKeys([...get().dismissedRuleKeys, key])
    await repo.setSetting('classifyLearnedDismissed', nextKeys)
    set({ dismissedRuleKeys: nextKeys })
  },

  dismissLearnedRule: async (rule) => {
    const key = learnedRuleKey(rule.keyword, rule.scope)
    const nextKeys = sanitizeDismissedKeys([...get().dismissedRuleKeys, key])
    await repo.setSetting('classifyLearnedDismissed', nextKeys)
    set({ dismissedRuleKeys: nextKeys })
  },

  // ---------- 演示数据 & 重置 ----------
  seedDemoData: async () => {
    const demo = buildDemoDataset()
    const projIds: number[] = []
    for (const p of demo.projects) {
      projIds.push((await repo.addProject(p)) as number)
    }
    const taskIds: number[] = []
    for (const t of demo.tasks) {
      const { projectIdx, ...rest } = t
      const task: Task = {
        ...rest,
        projectId: projectIdx !== undefined ? projIds[projectIdx] : undefined,
      }
      taskIds.push((await repo.addTask(task)) as number)
    }
    const events: CalendarEvent[] = demo.events.map(({ taskIdx, projectIdx, ...rest }) => ({
      ...rest,
      taskId: taskIdx !== undefined ? taskIds[taskIdx] : undefined,
      projectId: projectIdx !== undefined ? projIds[projectIdx] : undefined,
    }))
    if (events.length) await repo.addEvents(events)

    for (const e of demo.entries) {
      const { taskIdx, projectIdx, ...rest } = e
      await repo.addEntry({
        ...rest,
        taskId: taskIdx !== undefined ? taskIds[taskIdx] : undefined,
        projectId: projectIdx !== undefined ? projIds[projectIdx] : undefined,
      })
    }
    for (const s of demo.sessions) {
      const { taskIdx, ...rest } = s
      await repo.addSession({
        ...rest,
        taskId: taskIdx !== undefined ? taskIds[taskIdx] : undefined,
      })
    }
    await repo.flushDiskDbSync()
    await get().loadAll()
  },

  resetAllData: async () => {
    await repo.clearAllData()
    await repo.flushDiskDbSync()
    if (window.electronAPI?.isTauri) {
      ingestedSeqs.clear()
      lastIngestedEngineSeq = 0
      await window.electronAPI.engineResetRuntime?.()
    }
    await get().loadAll()
  },

  applyEngineSnapshot: (snap) => {
    set({
      focus: snap.focus,
      breakTimer: snap.breakTimer,
      autoCurrent: snap.autoCurrent,
      autoIdle: snap.autoIdle,
      completedBanner: snap.completedBanner,
      endingSoonPrompt: snap.endingSoonPrompt ?? null,
      breakCompletedPrompt: snap.breakCompletedPrompt ?? null,
    })
    const ui = useUIStore.getState()
    const nextHit = snap.focusGuardLastHit ?? null
    if (ui.focusGuardLastHit !== nextHit) {
      ui.setFocusGuardLastHit(nextHit)
    }
    const nextDue = snap.dueEventPrompt ?? null
    if ((ui.dueEventPrompt?.key ?? null) !== (nextDue?.key ?? null)) {
      ui.setDueEventPrompt(nextDue)
    }
  },

  ingestEngineCommits: async (commits, opts) => {
    if (!commits.length) return
    const silent = opts?.silent === true
    const run = async () => {
      const api = window.electronAPI
      let maxSeq = 0
      let changedTodayBase = false
      for (const commit of commits) {
        if (commit.seq > maxSeq) maxSeq = commit.seq
        if (ingestedSeqs.has(commit.seq)) continue

        if (commit.kind === 'focus_finish') {
          const sessionId = (await repo.addSession(commit.session)) as number
          set((s) => ({ sessions: [...s.sessions, { ...commit.session, id: sessionId }] }))

          if (commit.entry) {
            const entryId = (await repo.addEntry(commit.entry)) as number
            set((s) => ({ entries: [...s.entries, { ...commit.entry!, id: entryId }] }))
          }

          const completeIds = normalizeTaskIds(commit.completeTaskIds, commit.completeTaskId)
          for (const cid of completeIds) {
            await get().completeTask(cid)
          }
          if (!silent && commit.playChime) {
            playCompletionChime('focus')
          }
          changedTodayBase = true
        } else if (commit.kind === 'auto_entry') {
          const entryId = (await repo.addEntry(commit.entry)) as number
          set((s) => ({ entries: [...s.entries, { ...commit.entry, id: entryId }] }))
        } else if (commit.kind === 'task_complete') {
          await get().completeTask(commit.taskId)
          changedTodayBase = true
        } else if (commit.kind === 'setting_patch') {
          const patch: Partial<AppSettings> = {}
          if (commit.floatingWidgetStyle !== undefined) {
            patch.floatingWidgetStyle = commit.floatingWidgetStyle
            await repo.setSetting('floatingWidgetStyle', commit.floatingWidgetStyle)
          }
          if (commit.floatingAutoHide !== undefined) {
            patch.floatingAutoHide = commit.floatingAutoHide
            await repo.setSetting('floatingAutoHide', commit.floatingAutoHide)
          }
          if (commit.floatingLocked !== undefined) {
            patch.floatingLocked = commit.floatingLocked
            await repo.setSetting('floatingLocked', commit.floatingLocked)
          }
          if (commit.floatingShowTodos !== undefined) {
            patch.floatingShowTodos = commit.floatingShowTodos
            await repo.setSetting('floatingShowTodos', commit.floatingShowTodos)
          }
          if (commit.floatingShowSchedule !== undefined) {
            patch.floatingShowSchedule = commit.floatingShowSchedule
            await repo.setSetting('floatingShowSchedule', commit.floatingShowSchedule)
          }
          if (commit.floatingOpacity !== undefined) {
            const clamped = clampFloatingOpacity(commit.floatingOpacity)
            patch.floatingOpacity = clamped
            await repo.setSetting('floatingOpacity', clamped)
          }
          if (commit.floatingScale !== undefined) {
            const clamped = clampFloatingScale(commit.floatingScale)
            patch.floatingScale = clamped
            await repo.setSetting('floatingScale', clamped)
          }
          if (commit.continuousMode !== undefined) {
            patch.continuousMode = commit.continuousMode
            await repo.setSetting('continuousMode', commit.continuousMode)
          }
          if (Object.keys(patch).length > 0) {
            set((s) => ({ settings: { ...s.settings, ...patch } }))
          }
        }

        ingestedSeqs.add(commit.seq)
        if (commit.seq > lastIngestedEngineSeq) {
          lastIngestedEngineSeq = commit.seq
        }
      }

      if (api?.isTauri && maxSeq > 0) {
        if (changedTodayBase) {
          await api.syncEngineContext?.(buildEngineContextPayload(get()))
        }
        await repo.flushDiskDbSync()
        await api.ackEngineCommits?.(maxSeq)
      }
    }
    ingestChain = ingestChain.then(run, run)
    await ingestChain
  },
}))
