import { useEffect, useRef } from 'react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'
import { fmtClock } from '../domain/time'
import { AMBIENT_SCENES, ambientEngine, playCompletionChime } from '../domain/ambientSound'
import type { EventType, FloatingCommand, FloatingStatePayload, FloatingUpcomingEvent } from '../types'

const EVENT_DOT_COLOR: Record<EventType, string> = {
  meeting: '#4A8796',
  task: '#3F6FA2',
  personal: '#3A7D54',
  break: '#A67534',
}

export function buildFloatingPayload(
  cur: ReturnType<typeof useStore.getState>,
  lastBreakReminderAt: number,
  ambientOn = ambientEngine.isPlaying(),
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
    .filter((ev) => ev.endAt > now && ev.startAt >= now - 3 * 60_000 && ev.startAt <= now + 10 * 60_000)
    .sort((a, b) => a.startAt - b.startAt)[0]

  const upcomingEvent: FloatingUpcomingEvent | null = upcomingRaw
    ? {
        id: upcomingRaw.id ?? upcomingRaw.startAt,
        title: upcomingRaw.title,
        startAt: upcomingRaw.startAt,
        minsUntil: Math.max(0, Math.ceil((upcomingRaw.startAt - now) / 60_000)),
        isLive: upcomingRaw.startAt <= now && upcomingRaw.endAt > now,
        color: upcomingRaw.color || EVENT_DOT_COLOR[upcomingRaw.type] || '#3F6FA2',
        taskId: upcomingRaw.taskId,
      }
    : null

  const sceneId = ambientEngine.getLastScene()
  const ambientSceneLabel = AMBIENT_SCENES.find((s) => s.id === sceneId)?.label ?? '雨声'

  const base = {
    theme: cur.settings.theme,
    accent: cur.settings.accent,
    defaultMin,
    todayFocusSec,
    dailyFocusGoalMin,
    todayGoalPct,
    todaySessions,
    overdueBreak,
    upcomingEvent,
    presets: presets.length ? presets : [25, 50, 90],
    widgetStyle: cur.settings.floatingWidgetStyle,
    autoHideOnHover: cur.settings.floatingAutoHide,
    ambientOn,
    ambientSceneLabel,
  }

  if (cur.focus) {
    const task = cur.focus.taskId !== undefined ? cur.tasks.find((t) => t.id === cur.focus!.taskId) : undefined
    const projId = cur.focus.projectId ?? task?.projectId
    const project = projId !== undefined ? cur.projects.find((p) => p.id === projId) : undefined
    const timeText = cur.focus.mode === 'stopwatch'
      ? fmtClock(cur.focus.elapsedSec)
      : fmtClock(Math.max(0, cur.focus.plannedMin * 60 - cur.focus.elapsedSec))
    const progress = cur.focus.mode === 'stopwatch'
      ? Math.min(100, (cur.focus.elapsedSec / 3600) * 100)
      : Math.min(100, (cur.focus.elapsedSec / Math.max(1, cur.focus.plannedMin * 60)) * 100)
    return {
      ...base,
      active: true,
      paused: cur.focus.segmentStartAt === null,
      mode: 'focus',
      label: task?.title || (cur.focus.mode === 'stopwatch' ? '自由正计时' : '自由专注'),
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
  const autoEnabled = useStore((s) => s.settings.autoEnabled)
  const autoIntervalSec = useStore((s) => s.settings.autoIntervalSec)
  const loaded = useStore((s) => s.loaded)
  const focus = useStore((s) => s.focus)
  const breakTimer = useStore((s) => s.breakTimer)
  const settings = useStore((s) => s.settings)
  const events = useStore((s) => s.events)
  const entries = useStore((s) => s.entries)
  const tasks = useStore((s) => s.tasks)
  const lastBreakReminderRef = useRef<number>(Date.now())
  const lastTrayKeyRef = useRef<string>('')
  const lastFloatKeyRef = useRef<string>('')

  const pushSyncNow = () => {
    const api = window.electronAPI
    if (!api?.syncTrayState && !api?.syncFloatingState) return
    const payload = buildFloatingPayload(useStore.getState(), lastBreakReminderRef.current)
    const trayKey = `${payload.active}|${payload.paused}|${payload.mode}|${payload.timeText}|${payload.label}|${payload.defaultMin}`
    if (trayKey !== lastTrayKeyRef.current) {
      lastTrayKeyRef.current = trayKey
      api.syncTrayState?.(payload)
    }
    const floatKey = `${trayKey}|${payload.theme}|${payload.accent}|${payload.todayFocusSec}|${payload.todayGoalPct}|${payload.overdueBreak}|${payload.upcomingEvent?.id ?? ''}:${payload.upcomingEvent?.minsUntil ?? ''}:${payload.upcomingEvent?.isLive ?? ''}|${payload.widgetStyle}|${payload.autoHideOnHover}|${payload.ambientOn}|${payload.ambientSceneLabel}|${payload.presets.join(',')}`
    if (floatKey !== lastFloatKeyRef.current) {
      lastFloatKeyRef.current = floatKey
      api.syncFloatingState?.(payload)
    }
  }

  // 自动追踪定时轮询
  useEffect(() => {
    if (!loaded || !autoEnabled) return
    const poll = () => { void useStore.getState().pollAuto() }
    poll()
    const timer = window.setInterval(poll, Math.max(10, autoIntervalSec) * 1000)
    return () => window.clearInterval(timer)
  }, [loaded, autoEnabled, autoIntervalSec])

  // 窗口卸载前结算当前自动追踪段
  useEffect(() => {
    const onLeave = () => { void useStore.getState().flushAuto() }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [])

  // 状态变化时立即推送至系统托盘与独立悬浮窗（<50ms 响应）
  useEffect(() => {
    if (!loaded) return
    pushSyncNow()
  }, [loaded, focus?.sessionId, focus?.segmentStartAt, focus?.taskId, breakTimer?.startedAt, settings, events, entries, tasks])

  useEffect(() => {
    if (!loaded) return
    return ambientEngine.subscribe(() => pushSyncNow())
  }, [loaded])

  // 每秒推进专注与休息计时 + 久坐提醒 + 托盘/悬浮窗同步
  useEffect(() => {
    if (!loaded) return
    const timer = window.setInterval(() => {
      const state = useStore.getState()

      // 1) 专注计时推进
      if (state.focus) {
        if (state.focus.segmentStartAt !== null) {
          state.tickFocus()
          const latest = useStore.getState().focus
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
          state.skipBreak()
          if (state.settings.playCompletionSound) playCompletionChime('break')
          void window.electronAPI?.notify?.('休息结束', '准备好继续下一段专注了吗？')
          showToast('休息结束，随时可以继续专注', { variant: 'info' })
          lastBreakReminderRef.current = Date.now()
        }
      }

      // 3) 久坐提醒（仅在非专注非休息且有活动追踪或打开应用时轻提醒）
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

      // 4) 同步系统托盘与独立桌面悬浮窗状态
      pushSyncNow()
    }, 1000)

    return () => window.clearInterval(timer)
  }, [loaded])

  // 独立悬浮窗结构化指令监听
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.onFloatingAction) return
    return api.onFloatingAction((cmd: FloatingCommand) => {
      const s = useStore.getState()
      const ui = useUIStore.getState()
      if (cmd.type === 'start') {
        const min = cmd.plannedMin ?? (s.settings.focusPresets[0] || 25)
        if (!s.focus) {
          void s.startFocus({ mode: 'countdown', plannedMin: min, taskId: cmd.taskId })
          showToast(`已开始 ${min} 分钟专注`, { variant: 'success' })
        } else {
          ui.navigate({ type: 'focus' })
        }
        return
      }
      if (cmd.type === 'pause') { s.pauseFocus(); return }
      if (cmd.type === 'resume') { s.resumeFocus(); return }
      if (cmd.type === 'extend') { s.extendFocus(cmd.minutes); showToast(`已延长 ${cmd.minutes} 分钟`); return }
      if (cmd.type === 'finish') {
        if (s.focus) void s.finishFocus('aborted').then(() => showToast('专注已结束并记录'))
        return
      }
      if (cmd.type === 'skip-break') { s.skipBreak(); return }
      if (cmd.type === 'set-style') { void s.updateSettings({ floatingWidgetStyle: cmd.style }); return }
      if (cmd.type === 'set-auto-hide') { void s.updateSettings({ floatingAutoHide: cmd.enabled }); return }
      if (cmd.type === 'toggle-ambient') {
        try {
          const on = ambientEngine.toggle()
          showToast(on ? '已开启声景' : '声景已暂停')
        } catch {
          showToast('当前环境不支持音频播放', { variant: 'warning' })
        }
      }
    })
  }, [])

  // Electron 系统托盘 / 全局快捷键动作监听
  useEffect(() => {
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
  }, [])

  // Electron 系统休眠 / 锁屏感知：自动结算正在进行的自动追踪段
  useEffect(() => {
    const api = window.electronAPI
    if (!api?.onPowerEvent) return
    return api.onPowerEvent((evt) => {
      if (evt === 'suspend' || evt === 'lock-screen') {
        void useStore.getState().flushAuto()
      }
    })
  }, [])
}
