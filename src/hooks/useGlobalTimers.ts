import { useEffect, useRef } from 'react'
import { flushDiskDbSync } from '../db/database'
import { buildEngineContextPayload, useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { fmtClock } from '../domain/time'
import { playCompletionChime } from '../domain/chime'
import { computeAutoPollIntervalSec } from '../domain/focusApps'
import { selectFloatingTodos } from '../domain/floatingTodos'
import { selectFloatingSchedule } from '../domain/floatingSchedule'
import { formatParallelTasksLabel, getLinkedTaskIds, resolveFocusProjectId } from '../domain/focusTasks'
import {
  calcEventFocusMinutes, eventTriggerKey, findDueScheduleEvent,
  isScheduleEventAlreadyActive, shouldAutoStartSchedule,
} from '../domain/scheduleTrigger'
import type {
  EngineEvent, EventType, FloatingCommand, FloatingCompletedPrompt, FloatingStatePayload, FloatingUpcomingEvent,
} from '../types'

const handledScheduleKeys = new Set<string>()
const snoozedScheduleMap = new Map<string, number>()

export function snoozeScheduleEvent(key: string, minutes = 10): void {
  handledScheduleKeys.delete(key)
  snoozedScheduleMap.set(key, Date.now() + Math.max(1, minutes) * 60_000)
  const ui = useUIStore.getState()
  if (ui.dueEventPrompt?.key === key) ui.setDueEventPrompt(null)
  if (window.electronAPI?.isTauri) {
    void window.electronAPI.engineSnoozeSchedule?.(key, minutes)
  }
}

export function clearDueSchedulePrompt(key?: string): void {
  const ui = useUIStore.getState()
  if (!key || ui.dueEventPrompt?.key === key) ui.setDueEventPrompt(null)
}

export function __resetScheduleTriggersForTest(): void {
  handledScheduleKeys.clear()
  snoozedScheduleMap.clear()
}

const EVENT_DOT_COLOR: Record<EventType, string> = {
  meeting: '#4A8796',
  task: '#3F6FA2',
  personal: '#3A7D54',
  break: '#A67534',
}

export function buildFloatingPayload(
  cur: ReturnType<typeof useStore.getState>,
  lastBreakReminderAt: number,
): FloatingStatePayload {
  const now = Date.now()
  const dayStart = new Date(now)
  dayStart.setHours(0, 0, 0, 0)
  const dayStartMs = dayStart.getTime()

  const defaultMin = cur.settings.focusPresets[0] || 25
  const presets = cur.settings.focusPresets.slice(0, 3)
  const dailyFocusGoalMin = Math.max(1, cur.settings.dailyFocusGoalMin)

  const todayFocusSec = cur.entries
    .filter((e) => e.category === 'focus' && e.startAt >= dayStartMs && e.durationSec > 0)
    .reduce((sum, e) => sum + e.durationSec, 0)
  const todayGoalPct = Math.min(100, Math.round((todayFocusSec / (dailyFocusGoalMin * 60)) * 100))
  const todaySessions = cur.sessions.filter(
    (s) => s.startAt >= dayStartMs && s.status === 'completed',
  ).length

  const reminderMin = cur.settings.breakReminderMin
  const overdueBreak = Boolean(
    reminderMin >= 10 && (
      (cur.focus && cur.focus.segmentStartAt !== null && cur.focus.elapsedSec >= reminderMin * 60) ||
      (!cur.focus && !cur.breakTimer && cur.autoCurrent && now - lastBreakReminderAt >= reminderMin * 60_000)
    ),
  )

  const upcomingRaw = cur.events
    .filter((ev) => (
      ev.endAt > now
      && ev.startAt >= now - 3 * 60_000
      && ev.startAt <= now + 10 * 60_000
      && !isScheduleEventAlreadyActive(ev, cur.focus, Boolean(cur.breakTimer), cur.tasks)
    ))
    .sort((a, b) => a.startAt - b.startAt)[0]

  const upcomingEvent: FloatingUpcomingEvent | null = upcomingRaw
    ? {
        id: upcomingRaw.id ?? upcomingRaw.startAt,
        title: upcomingRaw.title,
        type: upcomingRaw.type,
        plannedMin: calcEventFocusMinutes(upcomingRaw, now, defaultMin),
        startAt: upcomingRaw.startAt,
        endAt: upcomingRaw.endAt,
        minsUntil: Math.max(0, Math.ceil((upcomingRaw.startAt - now) / 60_000)),
        isLive: upcomingRaw.startAt <= now && upcomingRaw.endAt > now,
        color: upcomingRaw.color || EVENT_DOT_COLOR[upcomingRaw.type] || '#3F6FA2',
        taskId: upcomingRaw.taskId,
        projectId: upcomingRaw.projectId,
      }
    : null

  const activeFocusTaskIds = getLinkedTaskIds(cur.focus)
  const { items: todos, totalCount: totalTodoCount } = selectFloatingTodos(
    cur.tasks,
    cur.projects,
    activeFocusTaskIds,
  )
  const { items: scheduleEvents, totalCount: totalScheduleCount } = selectFloatingSchedule(
    cur.events,
    now,
    defaultMin,
  )

  const shortBreakMin = Math.max(1, Math.min(60, Math.round(cur.settings.shortBreakMin || 5)))
  const longBreakMin = Math.max(5, Math.min(90, Math.round(cur.settings.longBreakMin || 15)))
  const longBreakEvery = Math.max(2, Math.round(cur.settings.longBreakEvery || 4))
  const completedPrompt: FloatingCompletedPrompt | null = !cur.focus && !cur.breakTimer && cur.completedBanner
    ? {
        sessionId: cur.completedBanner.sessionId,
        durationSec: cur.completedBanner.durationSec,
        status: cur.completedBanner.status,
        taskTitle: cur.completedBanner.taskTitle,
        taskCount: getLinkedTaskIds(cur.completedBanner).length,
        shortBreakMin,
        longBreakMin,
        recommendedBreak: todaySessions > 0 && todaySessions % longBreakEvery === 0 ? 'long' : 'short',
        completedAt: cur.completedBanner.completedAt,
      }
    : null

  const base = {
    theme: cur.settings.theme,
    accent: cur.settings.accent,
    glassOpacity: cur.settings.glassOpacity,
    floatingOpacity: cur.settings.floatingOpacity,
    floatingScale: cur.settings.floatingScale,
    defaultMin,
    todayFocusSec,
    dailyFocusGoalMin,
    todayGoalPct,
    todaySessions,
    overdueBreak,
    upcomingEvent,
    completedPrompt,
    endingSoonPrompt: cur.endingSoonPrompt,
    breakCompletedPrompt: !cur.focus && !cur.breakTimer && cur.settings.continuousMode ? cur.breakCompletedPrompt : null,
    continuousMode: cur.settings.continuousMode,
    presets: presets.length ? presets : [25, 50, 90],
    widgetStyle: cur.settings.floatingWidgetStyle,
    autoHideOnHover: cur.settings.floatingAutoHide,
    locked: cur.settings.floatingLocked,
    showTodos: cur.settings.floatingShowTodos,
    todos,
    totalTodoCount,
    focusTaskId: activeFocusTaskIds[0] ?? null,
    focusTaskIds: activeFocusTaskIds,
    showSchedule: cur.settings.floatingShowSchedule,
    scheduleEvents,
    totalScheduleCount,
  }

  if (cur.focus) {
    const projId = resolveFocusProjectId(cur.tasks, activeFocusTaskIds, cur.focus.projectId)
    const project = projId !== undefined ? cur.projects.find((p) => p.id === projId) : undefined
    const timeText = cur.focus.mode === 'stopwatch'
      ? fmtClock(cur.focus.elapsedSec)
      : fmtClock(Math.max(0, cur.focus.plannedMin * 60 - cur.focus.elapsedSec))
    const progress = cur.focus.mode === 'stopwatch'
      ? Math.min(100, (cur.focus.elapsedSec / 3600) * 100)
      : Math.min(100, (cur.focus.elapsedSec / Math.max(1, cur.focus.plannedMin * 60)) * 100)
    const fallbackLabel = cur.focus.customLabel || (cur.focus.mode === 'stopwatch' ? '自由正计时' : '自由专注')
    return {
      ...base,
      active: true,
      paused: cur.focus.segmentStartAt === null,
      mode: 'focus',
      label: formatParallelTasksLabel(cur.tasks, activeFocusTaskIds, fallbackLabel),
      projectName: project?.name,
      projectColor: project?.color,
      timeText,
      progress,
    }
  }

  if (cur.breakTimer) {
    return {
      ...base,
      active: true,
      paused: false,
      mode: 'break',
      label: cur.breakTimer.kind === 'long' ? '长休息' : '短休息',
      timeText: fmtClock(Math.max(0, cur.breakTimer.plannedMin * 60 - cur.breakTimer.elapsedSec)),
      progress: Math.min(100, (cur.breakTimer.elapsedSec / Math.max(1, cur.breakTimer.plannedMin * 60)) * 100),
    }
  }

  return {
    ...base,
    active: false,
    paused: false,
    mode: 'idle',
    label: '准备专注',
    timeText: fmtClock(defaultMin * 60),
    progress: 0,
  }
}

/**
 * 全局运行时调度器：
 * 1. 每秒推进专注 / 休息计时，到点通知与落库
 * 2. 久坐休息提醒（breakReminderMin 真正生效）
 * 3. 自动活动追踪轮询与退出结算
 * 4. Electron 系统托盘与桌面悬浮窗实时同步、锁屏/休眠结算与全局快捷键动作
 */
export function useGlobalTimers() {
  const isTauri = Boolean(typeof window !== 'undefined' && window.electronAPI?.isTauri)
  const autoEnabled = useStore((s) => s.settings.autoEnabled)
  const autoIntervalSec = useStore((s) => s.settings.autoIntervalSec)
  const loaded = useStore((s) => s.loaded)
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const completedBanner = useStore((s) => s.completedBanner)
  const endingSoonPrompt = useStore((s) => s.endingSoonPrompt)
  const breakCompletedPrompt = useStore((s) => s.breakCompletedPrompt)
  const settings = useStore((s) => s.settings)
  const events = useStore((s) => s.events)
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const projects = useStore((s) => s.projects)
  const sessions = useStore((s) => s.sessions)
  const lastBreakReminderRef = useRef<number>(Date.now())
  const lastTrayKeyRef = useRef<string>('')
  const lastFloatKeyRef = useRef<string>('')
  const lastEngineCtxKeyRef = useRef<string>('')
  const checkingScheduleRef = useRef<boolean>(false)
  const prevFocusSessionIdRef = useRef<number | null | undefined>(undefined)
  const notifiedEndingSoonKeyRef = useRef<string | null>(null)
  const floatingOpenRef = useRef<boolean>(false)

  const buildTraySnapshot = () => {
    const cur = useStore.getState()
    const defaultMin = cur.settings.focusPresets[0] || 25
    if (cur.focus) {
      const focusTaskIds = getLinkedTaskIds(cur.focus)
      const timeText = cur.focus.mode === 'stopwatch'
        ? fmtClock(cur.focus.elapsedSec)
        : fmtClock(Math.max(0, cur.focus.plannedMin * 60 - cur.focus.elapsedSec))
      const fallbackLabel = cur.focus.customLabel || (cur.focus.mode === 'stopwatch' ? '自由正计时' : '自由专注')
      return {
        active: true,
        paused: cur.focus.segmentStartAt === null,
        mode: 'focus' as const,
        label: formatParallelTasksLabel(cur.tasks, focusTaskIds, fallbackLabel),
        timeText,
        defaultMin,
      }
    }
    if (cur.breakTimer) {
      return {
        active: true,
        paused: false,
        mode: 'break' as const,
        label: cur.breakTimer.kind === 'long' ? '长休息' : '短休息',
        timeText: fmtClock(Math.max(0, cur.breakTimer.plannedMin * 60 - cur.breakTimer.elapsedSec)),
        defaultMin,
      }
    }
    return {
      active: false,
      paused: false,
      mode: 'idle' as const,
      label: '准备专注',
      timeText: fmtClock(defaultMin * 60),
      defaultMin,
    }
  }

  const pushSyncNow = () => {
    const api = window.electronAPI
    if (!api?.syncTrayState && !api?.syncFloatingState) return
    const needFloating = floatingOpenRef.current
    const trayPayload = needFloating
      ? buildFloatingPayload(useStore.getState(), lastBreakReminderRef.current)
      : buildTraySnapshot()
    const trayKey = `${trayPayload.active}|${trayPayload.paused}|${trayPayload.mode}|${trayPayload.timeText}|${trayPayload.label}|${trayPayload.defaultMin}`
    if (trayKey !== lastTrayKeyRef.current) {
      lastTrayKeyRef.current = trayKey
      api.syncTrayState?.(trayPayload)
    }
    if (!needFloating) return
    const payload = trayPayload as FloatingStatePayload
    const todoSig = (payload.todos ?? [])
      .map((t) => `${t.id}:${t.status}:${t.priority}:${t.title}:${t.projectColor ?? ''}:${t.estimatedMin ?? ''}:${t.dueDate ?? ''}:${t.isFocusing ? 1 : 0}`)
      .join(',')
    const schedSig = (payload.scheduleEvents ?? [])
      .map((e) => `${e.id}:${e.title}:${e.startAt}:${e.endAt}:${e.plannedMin}:${e.isLive ? 1 : 0}:${e.isPast ? 1 : 0}:${e.color}`)
      .join(',')
    const floatKey = `${trayKey}|${payload.theme}|${payload.accent}|${payload.glassOpacity ?? 60}|${payload.floatingOpacity ?? 76}|${payload.floatingScale ?? 100}|${payload.todayFocusSec}|${payload.todayGoalPct}|${payload.overdueBreak}|${payload.upcomingEvent?.id ?? ''}:${payload.upcomingEvent?.type ?? ''}:${payload.upcomingEvent?.plannedMin ?? ''}:${payload.upcomingEvent?.minsUntil ?? ''}:${payload.upcomingEvent?.isLive ?? ''}|${payload.completedPrompt?.sessionId ?? ''}:${payload.completedPrompt?.recommendedBreak ?? ''}:${payload.completedPrompt?.shortBreakMin ?? ''}:${payload.completedPrompt?.longBreakMin ?? ''}|${payload.endingSoonPrompt?.promptKey ?? ''}:${payload.endingSoonPrompt?.remainingSec ?? ''}|${payload.breakCompletedPrompt?.completedAt ?? ''}:${payload.breakCompletedPrompt?.nextFocusMin ?? ''}|${payload.continuousMode ? 1 : 0}|${payload.widgetStyle}|${payload.autoHideOnHover}|${payload.locked ? 1 : 0}|${payload.presets.join(',')}|${payload.showTodos ? 1 : 0}|${payload.totalTodoCount ?? 0}|${(payload.focusTaskIds ?? []).join(',')}|${todoSig}|${payload.showSchedule ? 1 : 0}|${payload.totalScheduleCount ?? 0}|${schedSig}`
    if (floatKey !== lastFloatKeyRef.current) {
      lastFloatKeyRef.current = floatKey
      api.syncFloatingState?.(payload)
    }
  }

  // Tauri 2 模式：订阅 Rust 无头后台引擎事件并同步 Dexie 上下文与声景状态
  useEffect(() => {
    if (!isTauri || !loaded) return
    const api = window.electronAPI
    if (!api) return
    const unsubs: (() => void)[] = []

    if (api.onEngineState) {
      unsubs.push(api.onEngineState((snap) => useStore.getState().applyEngineSnapshot(snap)))
    }
    if (api.onEngineCommit) {
      unsubs.push(api.onEngineCommit((commits) => {
        void useStore.getState().ingestEngineCommits(commits)
      }))
    }
    if (api.onEngineEvent) {
      unsubs.push(api.onEngineEvent((evt: EngineEvent) => {
        if (evt.type === 'focus-completed') {
          showToast(`已完成 ${evt.plannedMin} 分钟专注！`, { variant: 'success' })
        } else if (evt.type === 'break-completed') {
          if (evt.playChime) playCompletionChime('break')
          showToast('休息结束，随时可以继续专注', { variant: 'info' })
        } else if (evt.type === 'break-reminder') {
          showToast(`已经连续使用 ${evt.minutes} 分钟，起身活动一下吧`, {
            variant: 'info',
            action: { label: '开始短休', onClick: () => useStore.getState().startBreak('short') },
          })
        } else if (evt.type === 'focus-guard-hit') {
          showToast(`专注守护：检测到「${evt.keyword}」，回到当前任务`, { variant: 'warning' })
        } else if (evt.type === 'schedule-auto-started') {
          showToast(`已自动开始「${evt.title}」(${evt.plannedMin}m)`, {
            variant: 'success',
            durationMs: 10_000,
            action: {
              label: '撤销',
              onClick: async () => {
                await useStore.getState().cancelFocus()
                showToast('已撤销自动开始的专注')
              },
            },
          })
        } else if (evt.type === 'schedule-due') {
          const { prompt, canAct } = evt
          if (prompt.type === 'task') {
            showToast(`日程到点：「${prompt.title}」`, {
              variant: 'info',
              durationMs: 8000,
              action: canAct
                ? {
                    label: `专注 ${prompt.plannedMin}m`,
                    onClick: async () => {
                      await useStore.getState().startFocus({
                        mode: 'countdown',
                        plannedMin: prompt.plannedMin,
                        taskId: prompt.taskId,
                        projectId: prompt.projectId,
                        customLabel: prompt.taskId === undefined ? prompt.title : undefined,
                      })
                      useUIStore.getState().setDueEventPrompt(null)
                      useUIStore.getState().navigate({ type: 'focus' })
                    },
                  }
                : undefined,
            })
          } else if (prompt.type === 'break') {
            showToast(`休息时间：「${prompt.title}」`, {
              variant: 'info',
              durationMs: 8000,
              action: canAct
                ? {
                    label: '开始休息',
                    onClick: () => {
                      useStore.getState().startBreak('short')
                      useUIStore.getState().setDueEventPrompt(null)
                    },
                  }
                : undefined,
            })
          } else {
            showToast(`日程提醒：「${prompt.title}」`, { variant: 'info', durationMs: 8000 })
          }
        } else if (evt.type === 'floating-lock-changed') {
          showToast(
            evt.locked
              ? '悬浮窗已锁定（鼠标穿透），按 Ctrl+Shift+L 可随时解锁'
              : '悬浮窗已解锁，恢复拖拽与点击交互',
            { variant: 'info' },
          )
        } else if (evt.type === 'focus-ending-soon') {
          showToast(`「${evt.label}」即将结束（剩余约 1 分钟），需要延长专注吗？`, {
            variant: 'info',
            durationMs: 8000,
            action: {
              label: '+5m',
              onClick: () => {
                useStore.getState().extendFocus(5)
                showToast('已延长 5 分钟', { variant: 'success' })
              },
            },
          })
        }
      }))
    }

    if (api.onAppAction) {
      unsubs.push(api.onAppAction(async (action) => {
        const ui = useUIStore.getState()
        if (action === 'prepare-quit') {
          try {
            await flushDiskDbSync()
          } finally {
            api.quitReady?.()
          }
          return
        }
        if (action === 'goto-settings') {
          ui.navigate({ type: 'settings' })
          return
        }
        if (action === 'goto-todo') {
          ui.navigate({ type: 'todo' })
          return
        }
        if (action === 'goto-schedule') {
          ui.navigate({ type: 'schedule' })
          return
        }
        if (action === 'toggle-mini') {
          await ui.toggleFloating()
        }
      }))
    }

    if (api.onWindowVisibility) {
      unsubs.push(api.onWindowVisibility((vis) => {
        if (!vis) void flushDiskDbSync()
      }))
    }

    return () => unsubs.forEach((fn) => fn())
  }, [isTauri, loaded])

  // Tauri 2 模式：将 Dexie 上下文与设置防抖同步给 Rust 后台引擎
  useEffect(() => {
    if (!isTauri || !loaded) return
    const api = window.electronAPI
    if (!api?.syncEngineContext) return
    const timer = window.setTimeout(() => {
      const payload = buildEngineContextPayload(useStore.getState())
      const key = JSON.stringify(payload)
      if (key === lastEngineCtxKeyRef.current) return
      lastEngineCtxKeyRef.current = key
      void api.syncEngineContext?.(payload)
    }, 80)
    return () => window.clearTimeout(timer)
  }, [isTauri, loaded, settings, tasks, projects, events, entries, sessions])

  useEffect(() => {
    if (isTauri) return
    const api = window.electronAPI
    if (!api) return
    api.isFloatingOpen?.().then((open) => {
      floatingOpenRef.current = open === true
      if (open) pushSyncNow()
    }).catch(() => { /* ignore */ })
    return api.onFloatingOpenChange?.((open) => {
      floatingOpenRef.current = open
      if (open) {
        lastFloatKeyRef.current = ''
        pushSyncNow()
      }
    })
  }, [isTauri])

  const isFocusingRunning = Boolean(focus && focus.segmentStartAt !== null)
  const isBreaking = Boolean(breakTimer)

  // 自动追踪定时轮询：休息期间暂停；专注运行期间收紧至最高 15 秒采样以记录应用组成
  useEffect(() => {
    if (isTauri || !loaded || !autoEnabled || isBreaking) return
    const poll = () => { void useStore.getState().pollAuto() }
    poll()
    const intervalMs = computeAutoPollIntervalSec(autoIntervalSec, isFocusingRunning) * 1000
    const timer = window.setInterval(poll, intervalMs)
    return () => window.clearInterval(timer)
  }, [isTauri, loaded, autoEnabled, autoIntervalSec, isFocusingRunning, isBreaking])

  // 窗口卸载前结算当前自动追踪段与专注应用片段
  useEffect(() => {
    if (isTauri) return
    const onLeave = () => {
      void useStore.getState().flushAuto()
      useStore.getState().flushFocusAppSegment()
    }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [isTauri])

  // 状态变化时立即推送至系统托盘与独立悬浮窗（<50ms 响应）
  useEffect(() => {
    if (isTauri || !loaded) return
    pushSyncNow()
  }, [isTauri, loaded, focus?.sessionId, focus?.segmentStartAt, focus?.taskId, breakTimer?.startedAt, completedBanner?.sessionId, endingSoonPrompt?.promptKey, breakCompletedPrompt?.completedAt, settings, events, entries, tasks])

  // 开始新专注时自动浮出桌面悬浮窗（不抢占焦点）；忽略初始恢复的旧会话
  useEffect(() => {
    if (isTauri || !loaded) return
    const curId = focus?.sessionId ?? null
    if (prevFocusSessionIdRef.current === undefined) {
      prevFocusSessionIdRef.current = curId
      return
    }
    const startedNewSession = curId !== null && curId !== prevFocusSessionIdRef.current
    prevFocusSessionIdRef.current = curId
    if (!startedNewSession) return
    if (!useStore.getState().settings.autoShowFloatingOnFocus) return
    pushSyncNow()
    if (window.electronAPI?.toggleFloatingWindow) {
      void window.electronAPI.toggleFloatingWindow(true, { inactive: true })
    } else {
      useUIStore.getState().setFloatingPreviewOpen(true)
    }
  }, [isTauri, loaded, focus?.sessionId])

  // 开始专注或休息时自动收起到点日程提醒条
  useEffect(() => {
    if (!focus && !breakTimer) return
    const ui = useUIStore.getState()
    if (ui.dueEventPrompt) ui.setDueEventPrompt(null)
  }, [focus?.sessionId, breakTimer?.startedAt])

  const hasActiveTimer = isFocusingRunning || isBreaking

  // 计时/日程/久坐调度：有计时任务时 1s 精确推进；待机时降频至 15s 减少后台唤醒
  useEffect(() => {
    if (isTauri || !loaded) return
    const checkDueSchedule = async () => {
      if (checkingScheduleRef.current) return
      const state = useStore.getState()
      if (!state.settings.scheduleReminderEnabled && !state.settings.autoStartScheduleFocus) return
      const now = Date.now()
      const due = findDueScheduleEvent(state.events, now, handledScheduleKeys, snoozedScheduleMap)
      if (!due) return

      const key = eventTriggerKey(due)
      handledScheduleKeys.add(key)
      snoozedScheduleMap.delete(key)
      if (isScheduleEventAlreadyActive(due, state.focus, Boolean(state.breakTimer), state.tasks)) {
        return
      }
      const mins = calcEventFocusMinutes(due, now, state.settings.focusPresets[0] || 25)
      const customLabel = due.taskId === undefined ? due.title : undefined

      if (state.settings.autoStartScheduleFocus && due.type === 'task' && !state.focus && !state.breakTimer) {
        checkingScheduleRef.current = true
        try {
          let isIdleAfk = false
          if (window.electronAPI?.activeWindowInfo) {
            try {
              const info = await Promise.race([
                window.electronAPI.activeWindowInfo(),
                new Promise<string>((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 1500)),
              ])
              const parsed = JSON.parse(info) as { idleSec?: number }
              isIdleAfk = typeof parsed.idleSec === 'number' && parsed.idleSec >= 120
            } catch {
              isIdleAfk = false
            }
          }
          const latest = useStore.getState()
          if (shouldAutoStartSchedule(due, {
            autoStartEnabled: latest.settings.autoStartScheduleFocus,
            hasActiveFocus: Boolean(latest.focus),
            hasActiveBreak: Boolean(latest.breakTimer),
            isIdleAfk,
          })) {
            await latest.startFocus({
              mode: 'countdown',
              plannedMin: mins,
              taskId: due.taskId,
              projectId: due.projectId,
              customLabel,
            })
            void window.electronAPI?.notify?.('已按日程自动开始专注', `「${due.title}」 · ${mins} 分钟`)
            showToast(`已自动开始「${due.title}」(${mins}m)`, {
              variant: 'success',
              durationMs: 10_000,
              action: {
                label: '撤销',
                onClick: async () => {
                  await useStore.getState().cancelFocus()
                  showToast('已撤销自动开始的专注')
                },
              },
            })
            return
          }
        } finally {
          checkingScheduleRef.current = false
        }
      }

      const latest = useStore.getState()
      if (!latest.settings.scheduleReminderEnabled) return

      useUIStore.getState().setDueEventPrompt({
        key,
        eventId: due.id,
        title: due.title,
        type: due.type,
        plannedMin: mins,
        startAt: due.startAt,
        endAt: due.endAt,
        taskId: due.taskId,
        projectId: due.projectId,
        color: due.color || EVENT_DOT_COLOR[due.type] || '#3F6FA2',
      })

      if (due.type === 'task') {
        void window.electronAPI?.notify?.(`日程到点：${due.title}`, `计划 ${mins} 分钟，点击可进入专注`)
        showToast(`日程到点：「${due.title}」`, {
          variant: 'info',
          durationMs: 8000,
          action: !latest.focus
            ? {
                label: `专注 ${mins}m`,
                onClick: async () => {
                  await useStore.getState().startFocus({
                    mode: 'countdown',
                    plannedMin: mins,
                    taskId: due.taskId,
                    projectId: due.projectId,
                    customLabel,
                  })
                  useUIStore.getState().setDueEventPrompt(null)
                  useUIStore.getState().navigate({ type: 'focus' })
                },
              }
            : undefined,
        })
      } else if (due.type === 'break') {
        void window.electronAPI?.notify?.(`休息时间：${due.title}`, '起身活动一下，放松眼睛')
        showToast(`休息时间：「${due.title}」`, {
          variant: 'info',
          durationMs: 8000,
          action: !latest.focus && !latest.breakTimer
            ? {
                label: '开始休息',
                onClick: () => {
                  useStore.getState().startBreak('short')
                  useUIStore.getState().setDueEventPrompt(null)
                },
              }
            : undefined,
        })
      } else {
        void window.electronAPI?.notify?.(`日程提醒：${due.title}`, `${due.type === 'meeting' ? '会议' : '日程'}已到开始时间`)
        showToast(`日程提醒：「${due.title}」`, { variant: 'info', durationMs: 8000 })
      }
    }

    const runTick = () => {
      const state = useStore.getState()

      // 1) 专注计时推进
      if (state.focus) {
        if (state.focus.segmentStartAt !== null) {
          state.tickFocus()
          const latest = useStore.getState().focus
          const ending = useStore.getState().endingSoonPrompt
          if (ending && notifiedEndingSoonKeyRef.current !== ending.promptKey) {
            notifiedEndingSoonKeyRef.current = ending.promptKey
            void window.electronAPI?.notify?.('专注即将结束（剩余 1 分钟）', `正在「${ending.label}」，需要延长 5 / 10 / 15 分钟吗？`)
            showToast(`「${ending.label}」即将结束（剩余约 1 分钟），是否延时？`, {
              variant: 'info',
              durationMs: 8000,
              action: {
                label: '+5m',
                onClick: () => {
                  useStore.getState().extendFocus(5)
                  showToast('已延长 5 分钟', { variant: 'success' })
                },
              },
            })
          }
          if (latest && latest.mode === 'countdown' && latest.elapsedSec >= latest.plannedMin * 60) {
            void state.finishFocus('completed').then((booked) => {
              if (booked !== undefined) {
                void window.electronAPI?.notify?.('专注完成', `已完成 ${latest.plannedMin} 分钟专注，休息一下吧`)
                showToast(`已完成 ${latest.plannedMin} 分钟专注！`, { variant: 'success' })
                lastBreakReminderRef.current = Date.now()
              }
            })
          }
        }
      }

      // 2) 休息计时推进
      if (state.breakTimer) {
        state.tickBreak()
        const latestBreak = useStore.getState().breakTimer
        if (latestBreak && latestBreak.elapsedSec >= latestBreak.plannedMin * 60) {
          state.completeBreak()
          if (state.settings.playCompletionSound) playCompletionChime('break')
          void window.electronAPI?.notify?.(
            '休息结束',
            state.settings.continuousMode ? '点击悬浮窗或主窗口确认进入下一轮专注' : '准备好继续下一段专注了吗？',
          )
          showToast(
            state.settings.continuousMode ? '休息结束，请确认进入下一轮专注' : '休息结束，随时可以继续专注',
            { variant: 'info' },
          )
          lastBreakReminderRef.current = Date.now()
        }
      }

      // 3) 日程到点提醒 / 可选自动进入专注
      void checkDueSchedule()

      // 4) 久坐提醒（仅在非专注非休息且有活动追踪或打开应用时轻提醒）
      const reminderMin = state.settings.breakReminderMin
      if (
        !state.focus &&
        !state.breakTimer &&
        state.autoCurrent &&
        reminderMin >= 10 &&
        Date.now() - lastBreakReminderRef.current >= reminderMin * 60_000
      ) {
        lastBreakReminderRef.current = Date.now()
        showToast(`已经连续使用 ${reminderMin} 分钟，起身活动一下吧`, {
          variant: 'info',
          action: { label: '开始短休', onClick: () => useStore.getState().startBreak('short') },
        })
        void window.electronAPI?.notify?.('久坐提醒', `已连续工作 ${reminderMin} 分钟，起来喝口水活动一下`)
      }

      // 5) 同步系统托盘与独立桌面悬浮窗状态
      pushSyncNow()
    }

    if (!hasActiveTimer) {
      void checkDueSchedule()
    }
    const timer = window.setInterval(runTick, hasActiveTimer ? 1000 : 15_000)

    return () => window.clearInterval(timer)
  }, [isTauri, loaded, hasActiveTimer])

  // 独立悬浮窗结构化指令监听
  useEffect(() => {
    if (isTauri) return
    const api = window.electronAPI
    if (!api?.onFloatingAction) return
    return api.onFloatingAction((cmd: FloatingCommand) => {
      const s = useStore.getState()
      const ui = useUIStore.getState()
      if (cmd.type === 'start') {
        const min = cmd.plannedMin ?? (s.settings.focusPresets[0] || 25)
        if (!s.focus || cmd.replaceActive) {
          void s.startFocus({
            mode: 'countdown',
            plannedMin: min,
            taskId: cmd.taskId,
            taskIds: cmd.taskIds,
            projectId: cmd.projectId,
            customLabel: cmd.label,
            replaceActive: cmd.replaceActive,
          })
          showToast(cmd.replaceActive ? `已切换为 ${min} 分钟日程专注` : `已开始 ${min} 分钟专注`, { variant: 'success' })
        } else {
          ui.navigate({ type: 'focus' })
        }
        return
      }
      if (cmd.type === 'toggle-focus-task') {
        if (s.focus) {
          s.toggleFocusTask(cmd.taskId)
        }
        return
      }
      if (cmd.type === 'start-break') {
        const breakMin = cmd.plannedMin
        const runBreak = () => {
          useStore.getState().startBreak(cmd.kind ?? 'short', breakMin)
          showToast(breakMin ? `已开始 ${breakMin} 分钟休息` : '已开始休息', { variant: 'info' })
        }
        if (cmd.replaceActive && s.focus) {
          void s.finishFocus('aborted').then(runBreak)
        } else if (!s.focus && !s.breakTimer) {
          runBreak()
        } else if (s.focus) {
          ui.navigate({ type: 'focus' })
        }
        return
      }
      if (cmd.type === 'pause') { s.pauseFocus(); return }
      if (cmd.type === 'resume') { s.resumeFocus(); return }
      if (cmd.type === 'extend') { s.extendFocus(cmd.minutes); showToast(`已延长 ${cmd.minutes} 分钟`); return }
      if (cmd.type === 'extend-break') { s.extendBreak(cmd.minutes); showToast(`休息已延长 ${cmd.minutes} 分钟`, { variant: 'info' }); return }
      if (cmd.type === 'finish') {
        if (s.focus) void s.finishFocus('aborted').then(() => showToast('专注已结束并记录'))
        return
      }
      if (cmd.type === 'skip-break') { s.skipBreak(); return }
      if (cmd.type === 'dismiss-completed') { s.dismissCompletedBanner(); return }
      if (cmd.type === 'dismiss-ending-soon') { s.dismissEndingSoon(cmd.promptKey); return }
      if (cmd.type === 'dismiss-break-completed') { s.dismissBreakCompleted(); return }
      if (cmd.type === 'confirm-next-focus') { void s.confirmNextFocus(); return }
      if (cmd.type === 'set-continuous-mode') { void s.updateSettings({ continuousMode: cmd.enabled }); return }
      if (cmd.type === 'set-style') { void s.updateSettings({ floatingWidgetStyle: cmd.style }); return }
      if (cmd.type === 'set-auto-hide') { void s.updateSettings({ floatingAutoHide: cmd.enabled }); return }
      if (cmd.type === 'set-locked') {
        void s.updateSettings({ floatingLocked: cmd.enabled })
        showToast(
          cmd.enabled
            ? '悬浮窗已锁定（鼠标穿透），按 Ctrl+Shift+L 可随时解锁'
            : '悬浮窗已解锁',
          { variant: 'info' },
        )
        return
      }
      if (cmd.type === 'set-show-todos') { void s.updateSettings({ floatingShowTodos: cmd.enabled }); return }
      if (cmd.type === 'set-show-schedule') { void s.updateSettings({ floatingShowSchedule: cmd.enabled }); return }
      if (cmd.type === 'set-floating-opacity') { void s.updateSettings({ floatingOpacity: cmd.opacity }); return }
      if (cmd.type === 'set-floating-scale') { void s.updateSettings({ floatingScale: cmd.scale }); return }
      if (cmd.type === 'complete-task') {
        void s.completeTask(cmd.taskId).then(() => showToast('已完成待办任务', { variant: 'success' }))
        return
      }
      if (cmd.type === 'open-todos') { ui.navigate({ type: 'todo' }); return }
      if (cmd.type === 'open-schedule') { ui.navigate({ type: 'schedule' }); return }
      if (cmd.type === 'media-toggle') { void api.mediaControl?.('toggle'); return }
      if (cmd.type === 'media-prev') { void api.mediaControl?.('previous'); return }
      if (cmd.type === 'media-next') { void api.mediaControl?.('next') }
    })
  }, [isTauri])

  // Electron 系统托盘 / 全局快捷键动作监听
  useEffect(() => {
    if (isTauri) return
    const api = window.electronAPI
    if (!api?.onAppAction) return
    return api.onAppAction(async (action) => {
      const s = useStore.getState()
      const ui = useUIStore.getState()

      if (action === 'prepare-quit') {
        try {
          await s.prepareShutdown()
        } finally {
          api.quitReady?.()
        }
        return
      }
      if (action === 'goto-settings') {
        ui.navigate({ type: 'settings' })
        return
      }
      if (action === 'toggle-mini') {
        await ui.toggleFloating()
        return
      }
      if (action === 'skip-break') {
        s.skipBreak()
        return
      }
      if (action === 'pause-resume-focus') {
        if (!s.focus) return
        if (s.focus.segmentStartAt === null) s.resumeFocus()
        else s.pauseFocus()
        return
      }
      if (action === 'start-focus') {
        if (s.focus) {
          ui.navigate({ type: 'focus' })
          showToast('已有进行中的专注')
          return
        }
        await s.startFocus({ mode: 'countdown', plannedMin: s.settings.focusPresets[0] || 25 })
        ui.navigate({ type: 'focus' })
        showToast('已开始专注', { variant: 'success' })
        return
      }
      if (action === 'finish-focus' || action === 'toggle-focus') {
        if (s.focus) {
          const sec = await s.finishFocus('aborted')
          if (sec !== undefined) showToast('专注已结束并记录')
        } else if (action === 'toggle-focus') {
          await s.startFocus({ mode: 'countdown', plannedMin: s.settings.focusPresets[0] || 25 })
          ui.navigate({ type: 'focus' })
          showToast('已从快捷键开始专注', { variant: 'success' })
        } else {
          showToast('当前没有进行中的专注')
        }
      }
    })
  }, [isTauri])

  // Electron 系统休眠 / 锁屏感知：自动结算正在进行的自动追踪段
  useEffect(() => {
    if (isTauri) return
    const api = window.electronAPI
    if (!api?.onPowerEvent) return
    return api.onPowerEvent((evt) => {
      if (evt === 'suspend' || evt === 'lock-screen') {
        void useStore.getState().flushAuto()
        useStore.getState().flushFocusAppSegment()
      }
    })
  }, [isTauri])
}
