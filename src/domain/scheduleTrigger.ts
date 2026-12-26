import { getLinkedTaskIds } from './focusTasks'
import type { CalendarEvent, Task } from '../types'

/**
 * 计算按日程开始专注的推荐时长（分钟）。
 * - 日程已开始但未结束时，取剩余时间；
 * - 尚未开始时，取计划总时长；
 * - 无效值回退到 fallbackMin，并统一钳制在 [1, 1440] 分钟。
 */
export function calcEventFocusMinutes(
  ev: Pick<CalendarEvent, 'startAt' | 'endAt'>,
  nowMs: number,
  fallbackMin = 25,
): number {
  const safeFallback = Number.isFinite(fallbackMin) && fallbackMin > 0
    ? Math.max(1, Math.min(1440, Math.round(fallbackMin)))
    : 25
  if (!Number.isFinite(ev.startAt) || !Number.isFinite(ev.endAt) || ev.endAt <= ev.startAt) {
    return safeFallback
  }
  const isLive = ev.startAt <= nowMs && ev.endAt > nowMs
  const rawMin = isLive
    ? (ev.endAt - nowMs) / 60_000
    : (ev.endAt - ev.startAt) / 60_000
  if (!Number.isFinite(rawMin) || rawMin <= 0) return safeFallback
  return Math.max(1, Math.min(1440, Math.round(rawMin)))
}

/**
 * 格式化悬浮窗日程快捷按钮上的紧凑时长文案（如 3m / 60m / 1h45m / 2h）。
 */
export function formatScheduleQuickDuration(minutes: number): string {
  const m = Number.isFinite(minutes) && minutes > 0 ? Math.max(1, Math.round(minutes)) : 1
  if (m < 100) return `${m}m`
  const h = Math.floor(m / 60)
  const rem = m % 60
  return rem === 0 ? `${h}h` : `${h}h${rem}m`
}

/**
 * 生成日程触发唯一键：编辑开始时间后会自动生成新键以重新触发提醒。
 */
export function eventTriggerKey(ev: Pick<CalendarEvent, 'id' | 'startAt'>): string {
  return `${ev.id ?? 'ev'}:${ev.startAt}`
}

/**
 * 查找当前到点且尚未处理（或延后时间已到）的日程。
 */
export function findDueScheduleEvent(
  events: CalendarEvent[],
  nowMs: number,
  handledKeys: ReadonlySet<string>,
  snoozedUntil: ReadonlyMap<string, number>,
  windowMs = 3 * 60_000,
): CalendarEvent | null {
  let best: { ev: CalendarEvent; triggerAt: number } | null = null
  for (const ev of events) {
    if (ev.endAt <= nowMs + 60_000) continue
    const key = eventTriggerKey(ev)
    if (handledKeys.has(key)) continue
    const triggerAt = snoozedUntil.get(key) ?? ev.startAt
    if (nowMs < triggerAt || nowMs > triggerAt + windowMs) continue
    if (!best || triggerAt < best.triggerAt) {
      best = { ev, triggerAt }
    }
  }
  return best ? best.ev : null
}

/**
 * 判断某条到点日程是否满足自动开始专注的全部安全护栏。
 */
export function shouldAutoStartSchedule(
  ev: Pick<CalendarEvent, 'type'>,
  opts: {
    autoStartEnabled: boolean
    hasActiveFocus: boolean
    hasActiveBreak: boolean
    isIdleAfk: boolean
  },
): boolean {
  return Boolean(
    opts.autoStartEnabled &&
    ev.type === 'task' &&
    !opts.hasActiveFocus &&
    !opts.hasActiveBreak &&
    !opts.isIdleAfk,
  )
}

/**
 * 判断某条日程当前是否已经在执行中（正在专注其关联任务/同标题事项，或休息日程时已在休息中），
 * 避免重复弹出「切换专注 / 休息」建议。
 */
export function isScheduleEventAlreadyActive(
  ev: Pick<CalendarEvent, 'type' | 'title' | 'taskId'>,
  activeFocus: { taskId?: number; taskIds?: readonly number[]; customLabel?: string } | null | undefined,
  hasActiveBreak: boolean,
  tasks: readonly Pick<Task, 'id' | 'title'>[] = [],
): boolean {
  if (ev.type === 'break') return hasActiveBreak
  if (!activeFocus) return false
  const focusIds = getLinkedTaskIds(activeFocus)
  if (ev.taskId !== undefined && focusIds.includes(ev.taskId)) return true
  const evTitle = ev.title.trim().toLowerCase()
  if (!evTitle) return false
  if (activeFocus.customLabel && activeFocus.customLabel.trim().toLowerCase() === evTitle) {
    return true
  }
  if (focusIds.length > 0 && tasks.length > 0) {
    for (const id of focusIds) {
      const t = tasks.find((x) => x.id === id)
      if (t && t.title.trim().toLowerCase() === evTitle) return true
    }
  }
  return false
}

/**
 * 将时间轴上的鼠标 Y 偏移映射为“以指针为垂直中心”的默认时段起始分钟数，
 * 并按 snapMin 对齐、钳制在 [0, 24*60 - durationMin] 内。
 */
export function calcCenteredSlotStartMin(
  offsetY: number,
  pxPerMin: number,
  durationMin = 60,
  snapMin = 15,
): number {
  if (!Number.isFinite(offsetY) || !Number.isFinite(pxPerMin) || pxPerMin <= 0) return 0
  const safeDur = Math.max(15, Math.min(24 * 60, durationMin))
  const safeSnap = Math.max(1, snapMin)
  const cursorMin = offsetY / pxPerMin
  const centered = Math.round((cursorMin - safeDur / 2) / safeSnap) * safeSnap
  return Math.max(0, Math.min(centered, 24 * 60 - safeDur))
}
