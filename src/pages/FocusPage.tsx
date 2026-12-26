import { useEffect, useMemo, useRef, useState } from 'react'
import { format } from 'date-fns'
import {
  Activity, CalendarDays, Check, CheckCircle2, Clock, Coffee, Layers, ListTodo, Pause,
  PenLine, PictureInPicture2, Play, Plus, Repeat, Search, ShieldAlert, Square, Unlock, X,
} from 'lucide-react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { useTodayStart } from '../hooks/useTodayStart'
import { snoozeScheduleEvent } from '../hooks/useGlobalTimers'
import GroupedSelect from '../components/GroupedSelect'
import ParallelTaskStrip from '../components/ParallelTaskStrip'
import MediaControlCard from '../components/MediaControlCard'
import FocusDial from '../components/FocusDial'
import { MiniRing, SplitDuration, StreakDots } from '../components/DataVisuals'
import { buildTaskOptionGroups, FREE_FOCUS_VALUE } from '../domain/taskGroups'
import {
  formatParallelTasksJoined, formatParallelTasksLabel, getLinkedTaskIds,
  resolveFocusProjectId, resolveLinkedTasks,
} from '../domain/focusTasks'
import { calcEventFocusMinutes } from '../domain/scheduleTrigger'
import { formatFocusAppSummary } from '../domain/focusApps'
import { computeFocusStreaks, recentActiveDays } from '../domain/streak'
import {
  CATEGORY_COLOR, CATEGORY_LABEL, CATEGORY_LIST, fmtClock, fmtDate,
  fmtDuration, fmtDurationShort, fmtTime,
} from '../domain/time'
import type { EventType, FocusMode } from '../types'

const DEMO_DISMISS_KEY = 'tr_hide_demo_hint'

const EVENT_COLOR: Record<EventType, string> = {
  meeting: 'var(--cat-meeting)',
  task: 'var(--accent)',
  personal: 'var(--cat-learning)',
  break: 'var(--amber)',
}

function computeDialDiameter(): number {
  if (typeof window === 'undefined') return 292
  const w = window.innerWidth
  const h = window.innerHeight
  if (w >= 2100 && h >= 1100) return 368
  if (w >= 1680 && h >= 940) return 332
  if (w < 1000) return 232
  if (w < 1280 || h < 740) return 256
  return 292
}

export default function FocusPage() {
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const events = useStore((s) => s.events)
  const entries = useStore((s) => s.entries)
  const sessions = useStore((s) => s.sessions)
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const completedBanner = useStore((s) => s.completedBanner)
  const endingSoonPrompt = useStore((s) => s.endingSoonPrompt)
  const breakCompletedPrompt = useStore((s) => s.breakCompletedPrompt)
  const settings = useStore((s) => s.settings)

  const startFocus = useStore((s) => s.startFocus)
  const pauseFocus = useStore((s) => s.pauseFocus)
  const resumeFocus = useStore((s) => s.resumeFocus)
  const extendFocus = useStore((s) => s.extendFocus)
  const setFocusNote = useStore((s) => s.setFocusNote)
  const setFocusTasks = useStore((s) => s.setFocusTasks)
  const toggleFocusTask = useStore((s) => s.toggleFocusTask)
  const finishFocus = useStore((s) => s.finishFocus)
  const startBreak = useStore((s) => s.startBreak)
  const extendBreak = useStore((s) => s.extendBreak)
  const skipBreak = useStore((s) => s.skipBreak)
  const completeTask = useStore((s) => s.completeTask)
  const dismissCompletedBanner = useStore((s) => s.dismissCompletedBanner)
  const dismissEndingSoon = useStore((s) => s.dismissEndingSoon)
  const dismissBreakCompleted = useStore((s) => s.dismissBreakCompleted)
  const confirmNextFocus = useStore((s) => s.confirmNextFocus)
  const updateSettings = useStore((s) => s.updateSettings)

  const navigate = useUIStore((s) => s.navigate)
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen)
  const toggleFloating = useUIStore((s) => s.toggleFloating)
  const dueEventPrompt = useUIStore((s) => s.dueEventPrompt)
  const setDueEventPrompt = useUIStore((s) => s.setDueEventPrompt)
  const seedDemoData = useStore((s) => s.seedDemoData)
  const todayStart = useTodayStart()
  const lastHit = useUIStore((s) => s.focusGuardLastHit)

  const [mode, setMode] = useState<FocusMode>('countdown')
  const [preset, setPreset] = useState(settings.focusPresets[0] || 25)
  const [customMin, setCustomMin] = useState('')
  const [selectedTaskIds, setSelectedTaskIds] = useState<number[]>([])
  const [freeProjectId, setFreeProjectId] = useState<number | undefined>()
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [dialDiameter, setDialDiameter] = useState<number>(computeDialDiameter)
  const [breakChecks, setBreakChecks] = useState<Record<string, boolean>>({})
  const [hideDemoHint, setHideDemoHint] = useState(() => {
    try { return localStorage.getItem(DEMO_DISMISS_KEY) === '1' } catch { return false }
  })

  useEffect(() => {
    setBreakChecks({})
  }, [breakTimer?.startedAt])

  useEffect(() => {
    let raf = 0
    const onResize = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        const next = computeDialDiameter()
        setDialDiameter((prev) => (prev === next ? prev : next))
      })
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNowMs(Date.now())
    }
    const onVis = () => {
      if (!document.hidden) setNowMs(Date.now())
    }
    const id = window.setInterval(tick, 15_000)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  useEffect(() => {
    if (!focus && settings.focusPresets.length && !settings.focusPresets.includes(preset) && !customMin) {
      setPreset(settings.focusPresets[0])
    }
  }, [settings.focusPresets, preset, customMin, focus])

  const effectivePlannedMin = useMemo(() => {
    const parsed = Number(customMin)
    if (customMin.trim() && Number.isFinite(parsed) && parsed >= 1 && parsed <= 240) {
      return Math.round(parsed)
    }
    return preset
  }, [customMin, preset])

  const optionGroups = useMemo(() => buildTaskOptionGroups(tasks, projects), [tasks, projects])

  const liveSelectedTaskIds = useMemo(
    () => selectedTaskIds.filter((id) => tasks.some((t) => t.id === id && t.status !== 'done')),
    [selectedTaskIds, tasks],
  )

  const activeTaskIds = useMemo(
    () => (focus ? getLinkedTaskIds(focus) : liveSelectedTaskIds),
    [focus, liveSelectedTaskIds],
  )
  const activeTaskIdSet = useMemo(() => new Set(activeTaskIds), [activeTaskIds])
  const selectedTasks = useMemo(() => resolveLinkedTasks(tasks, activeTaskIds), [tasks, activeTaskIds])
  const activeProjectId = focus
    ? resolveFocusProjectId(tasks, activeTaskIds, focus.projectId)
    : resolveFocusProjectId(tasks, activeTaskIds, activeTaskIds.length === 0 ? freeProjectId : undefined)
  const selectedProject = activeProjectId !== undefined ? projects.find((p) => p.id === activeProjectId) : undefined

  const todayEntries = useMemo(
    () => entries.filter((e) => e.startAt >= todayStart && e.durationSec > 0),
    [entries, todayStart],
  )
  const todayFocusSec = useMemo(
    () => todayEntries.filter((e) => e.category === 'focus').reduce((s, e) => s + e.durationSec, 0),
    [todayEntries],
  )
  const todayTotalRecordedSec = useMemo(
    () => todayEntries.reduce((s, e) => s + e.durationSec, 0),
    [todayEntries],
  )
  const todayCatBreakdown = useMemo(() => {
    if (todayTotalRecordedSec <= 0) return []
    return CATEGORY_LIST.map((cat) => {
      const sec = todayEntries.filter((e) => e.category === cat).reduce((s, e) => s + e.durationSec, 0)
      return { cat, sec, pct: (sec / todayTotalRecordedSec) * 100, color: CATEGORY_COLOR[cat] }
    })
      .filter((item) => item.sec > 0)
      .sort((a, b) => b.sec - a.sec)
  }, [todayEntries, todayTotalRecordedSec])

  const todaySessions = useMemo(
    () => sessions.filter((s) => s.startAt >= todayStart && s.status === 'completed').length,
    [sessions, todayStart],
  )
  const focusDays = useMemo(
    () => entries.filter((e) => e.category === 'focus' && e.durationSec > 0).map((e) => fmtDate(e.startAt, 'yyyy-MM-dd')),
    [entries],
  )
  const streak = useMemo(() => computeFocusStreaks(focusDays), [focusDays])
  const recentDays = useMemo(() => recentActiveDays(focusDays, 7), [focusDays])

  const taskSpentMap = useMemo(() => {
    const map = new Map<number, number>()
    for (const e of entries) {
      const sec = Math.max(0, e.durationSec)
      for (const tid of getLinkedTaskIds(e)) {
        map.set(tid, (map.get(tid) ?? 0) + sec)
      }
    }
    return map
  }, [entries])

  const pendingCount = tasks.filter((t) => t.status !== 'done').length
  const goalPct = Math.min(100, Math.round((todayFocusSec / (Math.max(1, settings.dailyFocusGoalMin) * 60)) * 100))

  // 今日日程纵轴时间流：最多 4 条
  const { todayEvents, todayScheduleSec } = useMemo(() => {
    const dayEnd = todayStart + 86_400_000
    const todays = events
      .filter((ev) => ev.endAt > todayStart && ev.startAt < dayEnd)
      .sort((a, b) => a.startAt - b.startAt)
    const totalSec = todays.reduce((sum, ev) => {
      const s = Math.max(ev.startAt, todayStart)
      const e = Math.min(ev.endAt, dayEnd)
      return sum + Math.max(0, (e - s) / 1000)
    }, 0)
    if (todays.length <= 4) {
      return { todayEvents: todays, todayScheduleSec: totalSec }
    }
    const activeOrNext = todays.filter((ev) => ev.endAt > nowMs)
    const done = todays.filter((ev) => ev.endAt <= nowMs)
    const picked = activeOrNext.length >= 4
      ? activeOrNext.slice(0, 4)
      : [...done.slice(-(4 - activeOrNext.length)), ...activeOrNext]
    return {
      todayEvents: picked.sort((a, b) => a.startAt - b.startAt),
      todayScheduleSec: totalSec,
    }
  }, [events, todayStart, nowMs])

  // 今日最近 3 条已记录条目
  const todayLogEntries = useMemo(
    () => [...todayEntries].sort((a, b) => b.startAt - a.startAt).slice(0, 3),
    [todayEntries],
  )

  // 右栏宽幅待办推荐队列：最多 5 条
  const upNextTasks = useMemo(() => {
    const rank = { high: 0, medium: 1, low: 2 }
    return tasks
      .filter((t) => t.status !== 'done' && (t.id === undefined || !activeTaskIdSet.has(t.id)))
      .sort((a, b) => {
        if (a.status === 'doing' && b.status !== 'doing') return -1
        if (b.status === 'doing' && a.status !== 'doing') return 1
        return rank[a.priority] - rank[b.priority] || (a.dueDate ?? Infinity) - (b.dueDate ?? Infinity)
      })
      .slice(0, 5)
  }, [tasks, activeTaskIdSet])

  const now = focus || breakTimer ? Date.now() : nowMs

  const activeMode = focus ? focus.mode : mode
  const isStopwatch = activeMode === 'stopwatch'
  const totalSec = focus ? focus.plannedMin * 60 : effectivePlannedMin * 60
  const clockSec = breakTimer
    ? Math.max(0, breakTimer.plannedMin * 60 - breakTimer.elapsedSec)
    : focus
      ? isStopwatch
        ? focus.elapsedSec
        : Math.max(0, totalSec - focus.elapsedSec)
      : isStopwatch
        ? 0
        : totalSec
  const progressPct = breakTimer
    ? Math.min(100, (breakTimer.elapsedSec / Math.max(1, breakTimer.plannedMin * 60)) * 100)
    : focus
      ? isStopwatch
        ? Math.min(100, (focus.elapsedSec / 3600) * 100)
        : Math.min(100, (focus.elapsedSec / Math.max(1, totalSec)) * 100)
      : 0

  const statusLabel = breakTimer
    ? breakTimer.kind === 'long' ? '长休息' : '短休息'
    : !focus
      ? '待机'
      : focus.segmentStartAt === null
        ? '已暂停'
        : isStopwatch
          ? '正计时'
          : '专注中'

  const statusTone: 'accent' | 'live' | 'idle' | '' = breakTimer
    ? 'live'
    : focus && focus.segmentStartAt !== null
      ? 'accent'
      : focus
        ? 'idle'
        : ''

  const projectedEndText = fmtTime(now + clockSec * 1000)
  const startLabel = focus
    ? fmtTime(focus.startAt)
    : breakTimer
      ? fmtTime(breakTimer.startedAt)
      : fmtTime(now)
  const endLabel = isStopwatch ? '∞' : projectedEndText

  const dialSubLabel = breakTimer
    ? `计划 ${breakTimer.plannedMin} 分钟`
    : isStopwatch
      ? `已专注 ${fmtClock(focus?.elapsedSec ?? 0)}`
      : focus
        ? `已专注 ${fmtClock(focus.elapsedSec)}`
        : `计划 ${effectivePlannedMin} 分钟`

  const plannedLabel = breakTimer
    ? `${breakTimer.plannedMin} MIN`
    : isStopwatch
      ? 'FLOW'
      : `${focus ? focus.plannedMin : effectivePlannedMin} MIN`

  const currentRound = todaySessions + (focus ? 1 : 0)
  const roundLabel = `第 ${String(currentRound).padStart(2, '0')} 轮`

  const handleStart = async () => {
    const ids = liveSelectedTaskIds
    await startFocus({
      mode,
      plannedMin: effectivePlannedMin,
      taskId: ids[0],
      taskIds: ids.length > 0 ? ids : undefined,
      projectId: ids.length === 0 ? freeProjectId : undefined,
    })
    showToast(
      mode === 'stopwatch'
        ? (ids.length > 1 ? `已开始 ${ids.length} 项并行正计时` : '自由正计时已开始')
        : (ids.length > 1 ? `已开始 ${effectivePlannedMin} 分钟并行专注（${ids.length} 项）` : `已开始 ${effectivePlannedMin} 分钟专注`),
      { variant: 'success' },
    )
  }

  const spaceHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  spaceHandlerRef.current = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
    const el = e.target as HTMLElement | null
    if (el && (['input', 'textarea', 'select', 'button'].includes(el.tagName.toLowerCase()) || el.isContentEditable)) return
    if (breakTimer) return
    e.preventDefault()
    if (!focus) void handleStart()
    else if (focus.segmentStartAt === null) resumeFocus()
    else pauseFocus()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => spaceHandlerRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleFinish = async (status: 'completed' | 'aborted') => {
    const sec = await finishFocus(status)
    if (sec !== undefined) {
      showToast(
        sec >= 60 ? `已记录 ${fmtDuration(sec)} 专注` : '已结束本次专注',
        { variant: status === 'completed' ? 'success' : 'info' },
      )
    }
  }

  const bannerTasks = useMemo(
    () => (completedBanner ? resolveLinkedTasks(tasks, getLinkedTaskIds(completedBanner)) : []),
    [completedBanner, tasks],
  )
  const unfinishedBannerTasks = useMemo(
    () => bannerTasks.filter((t) => t.status !== 'done' && t.id !== undefined),
    [bannerTasks],
  )

  const showWelcomeHint = !hideDemoHint && entries.length === 0 && tasks.length === 0 && projects.length === 0
  const showEndingSoonBar = Boolean(endingSoonPrompt && focus && focus.segmentStartAt !== null)
  const showCompletedBar = Boolean(completedBanner && !focus && !breakTimer)
  const showBreakCompletedBar = Boolean(
    breakCompletedPrompt && settings.continuousMode && !focus && !breakTimer && !showCompletedBar,
  )

  return (
    <div className="bento-focus-wrap">
      {/* 极简无边框上下文信息条（无传统厚重顶栏） */}
      <header className="studio-context-bar" aria-label="工作台状态">
        <div className="ctx-left">
          <span className="ctx-date">{fmtDate(nowMs, 'M月d日 EEEE')}</span>
          <span className="ctx-sep" aria-hidden="true" />
          <span className={`status-dot ${statusTone}`} />
          <span className="ctx-status">{statusLabel}</span>
          <span className="ctx-muted tabular">· {roundLabel}</span>
          {selectedProject && (
            <span className="ctx-proj">
              <span className="proj-dot" style={{ background: selectedProject.color, width: 6, height: 6 }} />
              <span>{selectedProject.name}</span>
            </span>
          )}
        </div>

        <div className="ctx-right">
          {settings.floatingLocked && (
            <button
              className="ctx-pill-btn active"
              title="点击解除悬浮窗鼠标穿透锁定 (Ctrl+Shift+L)"
              onClick={() => {
                void updateSettings({ floatingLocked: false })
                showToast('悬浮窗已解锁，恢复拖拽与点击交互', { variant: 'info' })
              }}
            >
              <Unlock size={12.5} strokeWidth={1.85} />
              <span>解锁悬浮窗</span>
            </button>
          )}
          <button
            className={`ctx-pill-btn ${settings.continuousMode ? 'active' : ''}`}
            title="持续循环模式：专注↔休息手动确认循环，到期前 1 分钟自动询问是否延时"
            onClick={() => {
              const next = !settings.continuousMode
              void updateSettings({ continuousMode: next })
              showToast(
                next
                  ? '已开启持续循环模式：到期前 1 分钟将询问延时，切换均需手动确认'
                  : '已关闭持续循环模式',
                { variant: 'info' },
              )
            }}
          >
            <Repeat size={12.5} strokeWidth={1.8} />
            <span>持续循环</span>
          </button>
          <button
            className="ctx-pill-btn"
            title="打开 / 关闭独立桌面悬浮窗 (Ctrl+Shift+M)"
            onClick={() => void toggleFloating()}
          >
            <PictureInPicture2 size={12.5} strokeWidth={1.75} />
            <span>悬浮窗</span>
          </button>
          <button
            className="ctx-pill-btn"
            title="命令面板 (Ctrl+K)"
            onClick={() => setCommandPaletteOpen(true)}
          >
            <Search size={12.5} strokeWidth={1.75} />
            <span>命令</span>
            <kbd className="kbd">Ctrl K</kbd>
          </button>
        </div>
      </header>

      {showEndingSoonBar && endingSoonPrompt ? (
        <div className="focus-banner bento-complete-bar bento-ending-soon-bar" role="status">
          <div className="focus-banner-top">
            <div className="focus-banner-head">
              <Clock size={14} style={{ color: 'var(--amber)', flexShrink: 0 }} />
              <span className="focus-banner-label">
                专注即将结束（剩余 {fmtClock(endingSoonPrompt.remainingSec)}）
              </span>
              <span className="focus-banner-dur">· 是否需要延长本次专注？</span>
            </div>
            <div className="focus-banner-actions">
              {([5, 10, 15] as const).map((m) => (
                <button
                  key={m}
                  className={m === 5 ? 'btn sm tabular' : 'btn ghost sm tabular'}
                  onClick={() => {
                    extendFocus(m)
                    showToast(`已延长 ${m} 分钟`, { variant: 'success' })
                  }}
                >
                  +{m}m
                </button>
              ))}
              <button
                className="btn subtle sm"
                onClick={() => dismissEndingSoon(endingSoonPrompt.promptKey)}
              >
                无需延时
              </button>
            </div>
          </div>
        </div>
      ) : showCompletedBar && completedBanner ? (
        <div className={`focus-banner bento-complete-bar ${bannerTasks.length > 1 ? 'has-tasks' : ''}`} role="status">
          <div className="focus-banner-top">
            <div className="focus-banner-head">
              <CheckCircle2 size={14} style={{ color: 'var(--green)', flexShrink: 0 }} />
              <span className="focus-banner-label">
                {completedBanner.status === 'completed'
                  ? (settings.continuousMode ? '本轮专注已完成 · 确认休息' : '本轮专注已完成')
                  : '本轮已记录'}
              </span>
              <span className="focus-banner-dur tabular">· {fmtDuration(completedBanner.durationSec)}</span>
              {completedBanner.appBreakdown && completedBanner.appBreakdown.length > 0 && (
                <span
                  className="focus-banner-apps truncate"
                  title={formatFocusAppSummary(completedBanner.appBreakdown, 8)}
                >
                  · {formatFocusAppSummary(completedBanner.appBreakdown, 3)}
                </span>
              )}
            </div>
            <div className="focus-banner-actions">
              <button className="btn sm" onClick={() => startBreak('short')}>
                <Coffee size={13} />短休 {settings.shortBreakMin}m
              </button>
              <button className="btn ghost sm" onClick={() => startBreak('long')}>
                长休 {settings.longBreakMin}m
              </button>
              {settings.continuousMode && (
                <button
                  className="btn subtle sm"
                  onClick={() => void confirmNextFocus()}
                >
                  <Play size={12} fill="currentColor" />继续专注
                </button>
              )}
              {bannerTasks.length === 1 && unfinishedBannerTasks.length === 1 && (
                <button
                  className="btn subtle sm"
                  onClick={async () => {
                    const target = unfinishedBannerTasks[0]
                    await completeTask(target.id!)
                    showToast(`已完成任务「${target.title}」`, { variant: 'success' })
                    dismissCompletedBanner()
                  }}
                >
                  <CheckCircle2 size={13} />标记完成
                </button>
              )}
              {bannerTasks.length > 1 && unfinishedBannerTasks.length > 1 && (
                <button
                  className="btn subtle sm"
                  onClick={async () => {
                    for (const t of unfinishedBannerTasks) {
                      await completeTask(t.id!)
                    }
                    showToast(`已全部完成 ${unfinishedBannerTasks.length} 项并行待办`, { variant: 'success' })
                    dismissCompletedBanner()
                  }}
                >
                  <CheckCircle2 size={13} />全部完成 ({unfinishedBannerTasks.length})
                </button>
              )}
              <button
                className="icon-btn sm"
                aria-label="关闭提示"
                title="知道了"
                onClick={dismissCompletedBanner}
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {bannerTasks.length > 1 && (
            <div className="focus-banner-tasks" role="group" aria-label="本轮并行待办逐项勾选">
              <span className="focus-banner-tasks-label">本轮并行处理</span>
              <div className="focus-banner-task-chips">
                {bannerTasks.map((t) => {
                  const isDone = t.status === 'done'
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`focus-banner-task-chip ${isDone ? 'done' : ''}`}
                      disabled={isDone}
                      onClick={async () => {
                        if (isDone || t.id === undefined) return
                        await completeTask(t.id)
                        showToast(`已完成任务「${t.title}」`, { variant: 'success' })
                      }}
                    >
                      <span className={`focus-banner-check ${isDone ? 'done' : ''}`} aria-hidden="true">
                        {isDone && <Check size={9} strokeWidth={2.8} />}
                      </span>
                      <span className="truncate">{t.title}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      ) : showBreakCompletedBar && breakCompletedPrompt ? (
        <div className="focus-banner bento-complete-bar bento-next-focus-bar" role="status">
          <div className="focus-banner-top">
            <div className="focus-banner-head">
              <Repeat size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span className="focus-banner-label">休息已结束 · 确认进入下一轮专注</span>
              <span className="focus-banner-dur truncate">
                · {breakCompletedPrompt.nextTaskTitle
                  ? `${breakCompletedPrompt.nextTaskTitle} (${breakCompletedPrompt.nextFocusMin}m)`
                  : `自由专注 ${breakCompletedPrompt.nextFocusMin}m`}
              </span>
            </div>
            <div className="focus-banner-actions">
              <button
                className="btn sm tabular"
                onClick={() => void confirmNextFocus()}
              >
                <Play size={12} fill="currentColor" />确认专注 {breakCompletedPrompt.nextFocusMin}m
              </button>
              <button
                className="btn ghost sm"
                onClick={() => startBreak('short', 5)}
              >
                <Coffee size={13} />再休 5m
              </button>
              <button
                className="icon-btn sm"
                aria-label="结束本轮循环"
                title="暂不继续"
                onClick={dismissBreakCompleted}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        </div>
      ) : dueEventPrompt ? (
        <div className="focus-banner bento-complete-bar bento-schedule-prompt" role="status">
          <div className="focus-banner-head">
            <span className="bento-schedule-dot" style={{ background: dueEventPrompt.color }} aria-hidden="true" />
            <span className="focus-banner-label truncate">
              {dueEventPrompt.type === 'break' ? '休息时间' : '日程到点'} · {dueEventPrompt.title}
            </span>
            <span className="focus-banner-dur tabular">
              {fmtTime(dueEventPrompt.startAt)}–{fmtTime(dueEventPrompt.endAt)}
            </span>
          </div>
          <div className="focus-banner-actions">
            {dueEventPrompt.type === 'task' && !focus && (
              <button
                className="btn sm"
                onClick={async () => {
                  await startFocus({
                    mode: 'countdown',
                    plannedMin: dueEventPrompt.plannedMin,
                    taskId: dueEventPrompt.taskId,
                    projectId: dueEventPrompt.projectId,
                    customLabel: dueEventPrompt.taskId === undefined ? dueEventPrompt.title : undefined,
                  })
                  setDueEventPrompt(null)
                  showToast(`已按日程开始 ${dueEventPrompt.plannedMin} 分钟专注`, { variant: 'success' })
                }}
              >
                <Play size={12} fill="currentColor" />开始专注 {dueEventPrompt.plannedMin}m
              </button>
            )}
            {dueEventPrompt.type === 'break' && !focus && !breakTimer && (
              <>
                <button
                  className="btn sm"
                  onClick={() => {
                    startBreak('short', dueEventPrompt.plannedMin)
                    setDueEventPrompt(null)
                  }}
                >
                  <Coffee size={13} />休息 {dueEventPrompt.plannedMin}m
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    startBreak('long')
                    setDueEventPrompt(null)
                  }}
                >
                  长休 {settings.longBreakMin}m
                </button>
              </>
            )}
            {dueEventPrompt.type !== 'break' && (
              <button
                className="btn ghost sm"
                onClick={() => {
                  snoozeScheduleEvent(dueEventPrompt.key, 10)
                  showToast('将在 10 分钟后再次提醒')
                }}
              >
                延后 10m
              </button>
            )}
            <button
              className="icon-btn sm"
              aria-label={dueEventPrompt.type === 'task' ? '忽略日程提醒' : '知道了'}
              title="知道了"
              onClick={() => setDueEventPrompt(null)}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : showWelcomeHint ? (
        <div className="welcome-strip bento-welcome">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Layers size={14} style={{ color: 'var(--text-faint)', flexShrink: 0 }} />
            <span style={{ fontSize: 12.5, color: 'var(--text-sub)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              初次使用？一键载入近 14 天示例项目与日程
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              className="btn sm"
              onClick={async () => {
                await seedDemoData()
                showToast('已载入 14 天示例数据', { variant: 'success' })
              }}
            >
              载入体验数据
            </button>
            <button
              className="icon-btn sm"
              aria-label="关闭引导"
              onClick={() => {
                setHideDemoHint(true)
                try { localStorage.setItem(DEMO_DISMISS_KEY, '1') } catch { /* ignore */ }
              }}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}

      <div className="bento-studio-grid">
        {/* 左主列：光学玻璃主角主舱 + 下层并排双卡 */}
        <div className="bento-left-col">
          <section className={`card bento-hero ${breakTimer ? 'break-mode' : ''}`} aria-label={breakTimer ? '休息恢复主舞台' : '专注主舞台'}>
            <div className="hero-split">
              <div className="hero-dial-pane">
                <FocusDial
                  clockText={fmtClock(clockSec)}
                  subLabel={dialSubLabel}
                  progressPct={progressPct}
                  statusLabel={statusLabel}
                  statusTone={statusTone}
                  roundLabel={roundLabel}
                  plannedLabel={plannedLabel}
                  diameter={dialDiameter}
                  isBreak={!!breakTimer}
                  running={Boolean((focus && focus.segmentStartAt !== null) || breakTimer)}
                />
              </div>

              <div className={`hero-cockpit ${focus ? 'focusing' : ''} ${breakTimer ? 'breaking' : ''}`}>
                <div className="hero-top-meta">
                  <span className={`bento-window-tag mono tabular ${breakTimer ? 'break-tag' : ''}`}>
                    {isStopwatch && !focus && !breakTimer ? 'FLOWTIME' : `${startLabel} – ${endLabel}`}
                  </span>
                  {breakTimer ? (
                    <span className="bento-break-pill">
                      <Coffee size={11} strokeWidth={2} />
                      <span>自动追踪已暂停</span>
                    </span>
                  ) : (
                    <span className="bento-shortcut-hint">
                      <kbd className="kbd">Space</kbd> {focus ? (focus.segmentStartAt === null ? '继续' : '暂停') : '开始'}
                    </span>
                  )}
                </div>

                {breakTimer ? (
                  <>
                    <div className="hero-title-group">
                      <span className="hero-eyebrow break">
                        休息恢复中 · 远离屏幕片刻
                      </span>
                      <h1 className="hero-task-title">
                        {breakTimer.kind === 'long' ? '长休息' : '短休息'}
                      </h1>
                    </div>

                    <div className="break-ritual-card" role="group" aria-label="休息恢复小贴士">
                      <div className="break-ritual-list">
                        {([
                          ['eyes', '远眺 20 秒放松双眼'],
                          ['stretch', '起身舒展肩颈腰背'],
                          ['water', '喝一口水补充水分'],
                        ] as const).map(([id, label]) => {
                          const done = Boolean(breakChecks[id])
                          return (
                            <button
                              key={id}
                              type="button"
                              className={`break-ritual-chip ${done ? 'done' : ''}`}
                              onClick={() => setBreakChecks((prev) => ({ ...prev, [id]: !prev[id] }))}
                            >
                              <span className={`break-ritual-dot ${done ? 'done' : ''}`} aria-hidden="true">
                                {done && <Check size={9} strokeWidth={2.8} />}
                              </span>
                              <span>{label}</span>
                            </button>
                          )
                        })}
                      </div>
                      <div className="break-ritual-note">
                        休息倒计时结束时会自动轻声提示，可随时延长或提前回到专注
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="hero-title-group">
                      <span className="hero-eyebrow">
                        {selectedTasks.length > 1 ? `并行专注 · ${selectedTasks.length} 项待办` : '当前专注'}
                      </span>
                      <h1
                        className="hero-task-title"
                        title={selectedTasks.length > 1 ? formatParallelTasksJoined(tasks, activeTaskIds) : undefined}
                      >
                        {selectedTasks.length > 0
                          ? formatParallelTasksLabel(tasks, activeTaskIds)
                          : focus?.customLabel || '自由专注'}
                      </h1>
                    </div>

                    {focus ? (
                      <>
                        <ParallelTaskStrip
                          live
                          tasks={selectedTasks}
                          projects={projects}
                          maxInline={2}
                          onComplete={async (t) => {
                            if (t.status === 'done' || t.id === undefined) return
                            await completeTask(t.id)
                            showToast(`已完成「${t.title}」，当前专注继续计时`, { variant: 'success' })
                          }}
                          onRemove={(id) => setFocusTasks(activeTaskIds.filter((tid) => tid !== id))}
                          trailing={(
                            <GroupedSelect
                              multiple
                              groups={optionGroups}
                              values={activeTaskIds}
                              onChangeMultiple={(next) => {
                                const ids = next.filter((v): v is number => typeof v === 'number')
                                setFocusTasks(ids)
                              }}
                              ariaLabel="调整本轮并行待办"
                              maxPanelHeight={320}
                              compactTrigger={(
                                <span className="parallel-add-btn">
                                  <Plus size={11} />
                                  <span>{selectedTasks.length > 0 ? '并行' : '关联待办'}</span>
                                </span>
                              )}
                            />
                          )}
                        />

                        <label className="studio-note-field">
                          <PenLine size={13} strokeWidth={1.7} />
                          <input
                            placeholder="记下一句此刻进展或灵感…"
                            value={focus.sessionNote}
                            onChange={(e) => setFocusNote(e.target.value)}
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <div className="hero-select-row">
                          <div className="bento-task-select-wrap">
                            <GroupedSelect
                              multiple
                              groups={optionGroups}
                              values={liveSelectedTaskIds}
                              onChangeMultiple={(next) => {
                                const ids = next.filter((v): v is number => typeof v === 'number')
                                setSelectedTaskIds(ids)
                                if (ids.length === 1 && mode === 'countdown') {
                                  const t = tasks.find((x) => x.id === ids[0])
                                  if (t?.estimatedMin) {
                                    setCustomMin(String(Math.min(240, t.estimatedMin)))
                                  }
                                }
                              }}
                              placeholder="自由专注（不关联任务，支持多选并行）"
                              maxPanelHeight={360}
                              formatValue={(opt) => {
                                if (selectedTasks.length === 0 || !opt || opt.value === FREE_FOCUS_VALUE) {
                                  return <span className="gselect-option-label">自由专注（不关联任务）</span>
                                }
                                if (selectedTasks.length === 1) {
                                  const t = selectedTasks[0]
                                  const p = t.projectId !== undefined ? projects.find((x) => x.id === t.projectId) : undefined
                                  return (
                                    <>
                                      {p && <span className="gselect-dot" style={{ background: p.color }} />}
                                      <span className="gselect-option-label">{t.title}</span>
                                    </>
                                  )
                                }
                                return (
                                  <>
                                    <span className="gselect-parallel-badge">并行 {selectedTasks.length} 项</span>
                                    <span className="gselect-option-label">
                                      {selectedTasks[0].title} +{selectedTasks.length - 1}
                                    </span>
                                  </>
                                )
                              }}
                            />
                          </div>
                          {liveSelectedTaskIds.length === 0 && projects.length > 0 && (
                            <select
                              className="select bento-proj-select"
                              value={freeProjectId ?? ''}
                              onChange={(e) => setFreeProjectId(e.target.value ? Number(e.target.value) : undefined)}
                            >
                              <option value="">未分类</option>
                              {projects.map((p) => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                              ))}
                            </select>
                          )}
                        </div>

                        {selectedTasks.length > 1 && (
                          <ParallelTaskStrip
                            tasks={selectedTasks}
                            projects={projects}
                            maxInline={2}
                            onRemove={(id) => setSelectedTaskIds((prev) => prev.filter((tid) => tid !== id))}
                            onClearAll={() => setSelectedTaskIds([])}
                          />
                        )}
                      </>
                    )}
                  </>
                )}

                {!focus && !breakTimer && (
                  <div className="bento-preset-group" role="group" aria-label="时长与模式">
                    {settings.focusPresets.slice(0, 3).map((m) => {
                      const active = mode === 'countdown' && !customMin && preset === m
                      return (
                        <button
                          key={m}
                          className={`bento-preset-pill tabular ${active ? 'active' : ''}`}
                          onClick={() => {
                            setMode('countdown')
                            setCustomMin('')
                            setPreset(m)
                          }}
                        >
                          {m}m
                        </button>
                      )
                    })}
                    <input
                      className="bento-custom-input tabular"
                      type="number"
                      min="1"
                      max="240"
                      placeholder="自定"
                      aria-label="自定义分钟数"
                      value={customMin}
                      onChange={(e) => {
                        setMode('countdown')
                        setCustomMin(e.target.value)
                      }}
                    />
                    <button
                      className={`bento-preset-pill ${activeMode === 'stopwatch' ? 'active' : ''}`}
                      onClick={() => setMode('stopwatch')}
                    >
                      正计时
                    </button>
                  </div>
                )}

                <div className="hero-actions">
                  {breakTimer ? (
                    <>
                      <button
                        className="btn-orb-ghost"
                        title="延长休息 5 分钟"
                        onClick={() => {
                          extendBreak(5)
                          showToast('休息已延长 5 分钟', { variant: 'info' })
                        }}
                      >
                        <Plus size={13} />延长 5m
                      </button>
                      <button className="btn-orb-primary" onClick={skipBreak}>
                        提前结束休息
                      </button>
                    </>
                  ) : !focus ? (
                    <button className="btn-orb-primary wide" onClick={() => void handleStart()}>
                      <Play size={14} fill="currentColor" />
                      <span>{mode === 'stopwatch' ? '开始正计时' : `开始 ${effectivePlannedMin}m`}</span>
                    </button>
                  ) : (
                    <>
                      {focus.segmentStartAt === null ? (
                        <button className="btn-orb-primary" onClick={resumeFocus}>
                          <Play size={14} fill="currentColor" />
                          <span>继续</span>
                        </button>
                      ) : (
                        <button className="btn-orb-primary" onClick={pauseFocus}>
                          <span className="orb-live-bead" aria-hidden="true" />
                          <Pause size={14} fill="currentColor" />
                          <span>暂停</span>
                        </button>
                      )}
                      {focus.mode === 'countdown' && (
                        <button
                          className="btn-orb-ghost"
                          title="延长 5 分钟"
                          onClick={() => {
                            extendFocus(5)
                            showToast('已延长 5 分钟')
                          }}
                        >
                          <Plus size={13} />5m
                        </button>
                      )}
                      <button
                        className={focus.mode === 'stopwatch' ? 'btn-orb-ghost' : 'btn-orb-end'}
                        onClick={() => void handleFinish(focus.mode === 'stopwatch' ? 'completed' : 'aborted')}
                      >
                        {focus.mode === 'stopwatch' ? <CheckCircle2 size={14} /> : <Square size={11} fill="currentColor" />}
                        {focus.mode === 'stopwatch' ? '完成' : '结束'}
                      </button>
                    </>
                  )}
                </div>

                {focus && settings.autoEnabled && (focus.activeAppSegment || focus.appUsage.length > 0) && (
                  <div
                    className="focus-live-apps truncate"
                    title={formatFocusAppSummary(focus.appUsage, 8) || focus.activeAppSegment?.app}
                  >
                    <Activity size={12} strokeWidth={1.75} />
                    <span className="truncate">
                      {focus.activeAppSegment ? `应用采集：${focus.activeAppSegment.app}` : '应用采集'}
                      {focus.appUsage.length > 0 ? ` · ${formatFocusAppSummary(focus.appUsage, 2)}` : ''}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {focus && focus.distractionCount > 0 && (
              <div className="focus-guard-strip bento-guard-pill">
                <ShieldAlert size={13} />
                <span>检测到 {focus.distractionCount} 次干扰</span>
                {lastHit && <span style={{ opacity: 0.78 }}>· {lastHit}</span>}
              </div>
            )}
          </section>

          {/* 下层并排双卡：连续纵轴时间线日程流 + 立体声学触控矩阵 */}
          <div className="bento-left-bottom">
            <section className="card bento-schedule-card" aria-label="今日日程">
              <div className="bento-card-head">
                <div className="bento-card-title-row">
                  <CalendarDays size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
                  <span className="card-title">今日日程</span>
                  <span className="bento-date-tag tabular">{format(todayStart, 'M/d')}</span>
                  {todayScheduleSec > 0 && (
                    <span className="bento-sched-total tabular">{fmtDurationShort(todayScheduleSec)}</span>
                  )}
                </div>
                <button className="text-link-btn" onClick={() => navigate({ type: 'schedule' })}>全部</button>
              </div>

              {todayEvents.length > 0 ? (
                <div className="bento-event-list timeline-axis">
                  {todayEvents.map((ev) => {
                    const isNow = ev.startAt <= nowMs && ev.endAt > nowMs
                    const isDone = ev.endAt <= nowMs
                    const badgeText = isNow ? '进行中' : isDone ? '已完成' : '待开始'
                    const nodeColor = ev.color || EVENT_COLOR[ev.type]
                    const eventMins = calcEventFocusMinutes(ev, nowMs, effectivePlannedMin)
                    const canQuickFocus = !isDone && ev.type !== 'meeting' && ev.type !== 'break'
                    const canQuickBreak = !isDone && ev.type === 'break'
                    return (
                      <div
                        role="button"
                        tabIndex={0}
                        className={`bento-event-row ${isDone ? 'done' : isNow ? 'live' : ''}`}
                        key={ev.id ?? `${ev.title}-${ev.startAt}`}
                        onClick={() => navigate({ type: 'schedule' })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            navigate({ type: 'schedule' })
                          }
                        }}
                      >
                        <span className="bento-event-start mono tabular">{fmtTime(ev.startAt)}</span>
                        <span className="bento-timeline-node-wrap" aria-hidden="true">
                          <span
                            className={`bento-timeline-node ${isNow ? 'live' : isDone ? 'done' : ''}`}
                            style={{ borderColor: nodeColor, background: isDone ? 'var(--bg)' : nodeColor }}
                          />
                        </span>
                        <div className="bento-event-main">
                          <div className="bento-event-title truncate">{ev.title}</div>
                          <div className="bento-event-time tabular">{fmtTime(ev.startAt)} — {fmtTime(ev.endAt)}</div>
                        </div>
                        <span className={`bento-event-badge ${isNow ? 'live' : isDone ? 'done' : ''}`}>{badgeText}</span>
                        {canQuickFocus && (
                          <button
                            type="button"
                            className="icon-btn sm bento-event-play"
                            disabled={!!focus}
                            aria-label={`按日程开始专注：${ev.title}`}
                            title={focus ? '当前已有进行中的专注' : `开始专注 · ${eventMins} 分钟`}
                            onClick={async (e) => {
                              e.stopPropagation()
                              await startFocus({
                                mode: 'countdown',
                                plannedMin: eventMins,
                                taskId: ev.taskId,
                                projectId: ev.projectId,
                                customLabel: ev.taskId === undefined ? ev.title : undefined,
                              })
                              showToast(`已按日程开始 ${eventMins} 分钟专注`, { variant: 'success' })
                            }}
                          >
                            <Play size={11} fill="currentColor" />
                          </button>
                        )}
                        {canQuickBreak && (
                          <button
                            type="button"
                            className="icon-btn sm bento-event-play"
                            disabled={!!focus || !!breakTimer}
                            aria-label={`开始休息：${ev.title}`}
                            title={focus || breakTimer ? '当前已有进行中的计时' : `按日程休息 · ${eventMins} 分钟`}
                            onClick={(e) => {
                              e.stopPropagation()
                              startBreak('short', eventMins)
                              showToast(`已按日程开始 ${eventMins} 分钟休息`, { variant: 'info' })
                            }}
                          >
                            <Coffee size={11} />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <button className="bento-event-empty" onClick={() => navigate({ type: 'schedule' })}>
                  <span className="bento-empty-icon" aria-hidden="true">
                    <CalendarDays size={16} strokeWidth={1.6} />
                  </span>
                  <span className="bento-empty-title">今日暂无日程</span>
                  <span className="bento-empty-cta">前往规划</span>
                </button>
              )}
            </section>

            <div className="card bento-sound-card">
              <MediaControlCard embedded />
            </div>
          </div>
        </div>

        {/* 右副列：顶双 KPI + 宽幅队列 + 分类占比今日记录归档卡 */}
        <div className="bento-right-col">
          <div className="bento-kpi-pair">
            <button
              className="card bento-kpi-card"
              onClick={() => navigate({ type: 'analytics', tab: 'overview' })}
            >
              <div className="bento-kpi-top">
                <span className="bento-kpi-label">今日专注</span>
                <span className="bento-kpi-sub tabular">目标 {settings.dailyFocusGoalMin}m</span>
              </div>
              <div className="bento-kpi-body">
                <MiniRing
                  pct={goalPct}
                  size={48}
                  strokeWidth={4}
                  color={goalPct >= 100 ? 'var(--green)' : 'var(--accent)'}
                  label={`${goalPct}%`}
                />
                <div className="bento-kpi-val">
                  <SplitDuration sec={todayFocusSec} size={26} />
                  <span className="bento-kpi-foot tabular">完成 {todaySessions} 轮</span>
                </div>
              </div>
            </button>

            <button
              className="card bento-kpi-card"
              onClick={() => navigate({ type: 'todo' })}
            >
              <div className="bento-kpi-top">
                <span className="bento-kpi-label">专注节律</span>
                <span className="bento-kpi-sub gold tabular">最佳 {streak.best} 天</span>
              </div>
              <div className="bento-kpi-val streak">
                <span className="bento-streak-num tabular"><strong>{streak.current}</strong> 天</span>
                <div className="bento-streak-foot">
                  <StreakDots days={recentDays} />
                  <span className="bento-kpi-foot tabular">待办 {pendingCount} 项</span>
                </div>
              </div>
            </button>
          </div>

          <section className="card bento-queue-card" aria-label="接下来">
            <div className="bento-card-head">
              <div className="bento-card-title-row">
                <span className="card-title">接下来</span>
                <span className="bento-date-tag tabular">{pendingCount}</span>
              </div>
              <button className="text-link-btn" onClick={() => navigate({ type: 'todo' })}>全部</button>
            </div>

            {upNextTasks.length > 0 ? (
              <div className="bento-queue-list">
                {upNextTasks.map((t) => {
                  const p = t.projectId !== undefined ? projects.find((x) => x.id === t.projectId) : undefined
                  const spentMin = Math.round((taskSpentMap.get(t.id!) ?? 0) / 60)
                  const estMin = t.estimatedMin ?? 0
                  const ratio = estMin > 0 ? Math.min(100, Math.round((spentMin / estMin) * 100)) : 0
                  return (
                    <div className="queue-row bento-queue-row" key={t.id}>
                      <div
                        className="queue-item-main"
                        onClick={() => {
                          if (t.id === undefined) return
                          if (focus) {
                            toggleFocusTask(t.id)
                            showToast(`已将「${t.title}」加入本轮并行专注`, { variant: 'info' })
                          } else {
                            setSelectedTaskIds((prev) => {
                              if (prev.includes(t.id!)) return prev
                              const next = [...prev, t.id!]
                              if (next.length === 1 && t.estimatedMin && mode === 'countdown') {
                                setCustomMin(String(Math.min(240, t.estimatedMin)))
                              }
                              return next
                            })
                          }
                        }}
                      >
                        <div className="queue-item-title truncate">{t.title}</div>
                        <div className="queue-item-meta-row">
                          <span className="queue-item-meta">
                            {p && <span className="proj-dot" style={{ background: p.color, width: 5, height: 5 }} />}
                            <span>{p ? p.name : '未分类'}</span>
                          </span>
                          {estMin > 0 && (
                            <span className="queue-est-pill tabular">
                              <span className="queue-est-track">
                                <i style={{ width: `${ratio}%`, background: ratio > 100 ? 'var(--amber)' : p?.color || 'var(--accent)' }} />
                              </span>
                              <span>{spentMin > 0 ? `${spentMin}/` : ''}{estMin}m</span>
                            </span>
                          )}
                        </div>
                      </div>
                      {focus ? (
                        <button
                          className="icon-btn sm spatial-queue-play"
                          title="加入本轮并行专注"
                          aria-label={`加入本轮并行专注：${t.title}`}
                          onClick={() => {
                            if (t.id === undefined) return
                            toggleFocusTask(t.id)
                            showToast(`已将「${t.title}」加入本轮并行专注`, { variant: 'info' })
                          }}
                        >
                          <Plus size={12} />
                        </button>
                      ) : (
                        <button
                          className="icon-btn sm spatial-queue-play"
                          title="立即开始"
                          onClick={async () => {
                            await startFocus({
                              mode,
                              plannedMin: t.estimatedMin || effectivePlannedMin,
                              taskId: t.id,
                            })
                            showToast(`已开始专注「${t.title}」`, { variant: 'success' })
                          }}
                        >
                          <Play size={11} fill="currentColor" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="queue-empty-state">
                <span className="bento-empty-icon" aria-hidden="true">
                  <ListTodo size={16} strokeWidth={1.6} />
                </span>
                <span className="bento-empty-title">暂无待办任务</span>
                <button className="bento-empty-cta" onClick={() => navigate({ type: 'todo' })}>
                  添加待办
                </button>
              </div>
            )}
          </section>

          <section className="card bento-log-card" aria-label="今日记录">
            <div className="bento-card-head">
              <div className="bento-card-title-row">
                <Clock size={14} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
                <span className="card-title">今日记录</span>
              </div>
              <button className="text-link-btn" onClick={() => navigate({ type: 'analytics', tab: 'overview' })}>查看分析</button>
            </div>

            {todayLogEntries.length > 0 ? (
              <div className="bento-log-list">
                {todayLogEntries.map((entry) => {
                  const linkedIds = getLinkedTaskIds(entry)
                  const joinedTitle = formatParallelTasksJoined(tasks, linkedIds)
                  const title = joinedTitle || entry.note?.trim() || CATEGORY_LABEL[entry.category]
                  return (
                    <div className="bento-log-row" key={entry.id ?? `${entry.startAt}-${entry.endAt}`}>
                      <span className="bento-log-bar" style={{ background: CATEGORY_COLOR[entry.category] }} />
                      <div className="bento-log-main">
                        <div className="bento-log-title truncate" title={title}>{title}</div>
                        <div className="bento-log-time tabular">
                          {fmtTime(entry.startAt)} — {fmtTime(entry.endAt)} · {CATEGORY_LABEL[entry.category]}
                          {linkedIds.length > 1 ? ` · 并行 ${linkedIds.length} 项` : ''}
                        </div>
                        {entry.appBreakdown && entry.appBreakdown.length > 0 && (
                          <div
                            className="bento-log-apps truncate"
                            title={formatFocusAppSummary(entry.appBreakdown, 8)}
                          >
                            应用：{formatFocusAppSummary(entry.appBreakdown, 3)}
                          </div>
                        )}
                      </div>
                      <span className="bento-log-dur mono tabular">{fmtDurationShort(entry.durationSec)}</span>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="bento-log-empty">
                <span className="bento-empty-icon" aria-hidden="true">
                  <Clock size={16} strokeWidth={1.6} />
                </span>
                <span className="bento-empty-title">完成本轮专注后自动归档</span>
              </div>
            )}

            {/* 分类占比堆叠微条 */}
            <div className="bento-log-dist-bar" aria-label="今日时间构成">
              {todayCatBreakdown.length > 0 ? (
                todayCatBreakdown.map((item) => (
                  <span
                    key={item.cat}
                    title={`${CATEGORY_LABEL[item.cat]} · ${fmtDurationShort(item.sec)} (${Math.round(item.pct)}%)`}
                    style={{ width: `${Math.max(4, item.pct)}%`, background: item.color }}
                  />
                ))
              ) : (
                <span style={{ width: '100%', background: 'var(--surface-3)' }} />
              )}
            </div>

            <div className="bento-log-foot">
              <span>今日累计记录</span>
              <span className="bento-log-sum tabular">{fmtDurationShort(todayTotalRecordedSec)}</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
