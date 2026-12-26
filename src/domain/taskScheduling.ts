import { startOfDay } from 'date-fns'
import type { CalendarEvent, Priority, Task } from '../types'

const DAY_MS = 86_400_000
const MIN_MS = 60_000

const PRIORITY_RANK: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2,
}

export function clampTaskDurationMin(estimatedMin?: number, fallbackMin = 60): number {
  const raw = typeof estimatedMin === 'number' && Number.isFinite(estimatedMin) && estimatedMin > 0
    ? estimatedMin
    : fallbackMin
  return Math.max(15, Math.min(240, Math.round(raw)))
}

/** 将 YYYY-MM-DD 按本地时区解析为时间戳，避免 new Date('YYYY-MM-DD') 按 UTC 解析导致偏移 */
export function parseLocalDateInput(yyyyMmDd: string, keepTimeFromMs?: number): number | undefined {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(yyyyMmDd.trim())
  if (!m) return undefined
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const d = Number(m[3])
  let hh = 0
  let mm = 0
  if (keepTimeFromMs !== undefined && hasExplicitTime(keepTimeFromMs)) {
    const prev = new Date(keepTimeFromMs)
    hh = prev.getHours()
    mm = prev.getMinutes()
  }
  const dt = new Date(y, mo, d, hh, mm, 0, 0)
  return Number.isNaN(dt.getTime()) ? undefined : dt.getTime()
}

export function combineLocalDateAndTime(yyyyMmDd: string, hhMm: string): number | undefined {
  const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(yyyyMmDd.trim())
  const tm = /^(\d{1,2}):(\d{2})$/.exec(hhMm.trim())
  if (!dm || !tm) return undefined
  const hh = Number(tm[1])
  const mm = Number(tm[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return undefined
  const dt = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hh, mm, 0, 0)
  return Number.isNaN(dt.getTime()) ? undefined : dt.getTime()
}

export function hasExplicitTime(ts?: number): boolean {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return false
  const d = new Date(ts)
  return d.getHours() !== 0 || d.getMinutes() !== 0
}

export function formatTimeInput(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export interface TaskScheduleInfo {
  nextEvent: CalendarEvent | null
  upcomingEvents: CalendarEvent[]
  lastPastEvent: CalendarEvent | null
}

export function getTaskScheduleInfo(
  taskId: number | undefined,
  events: CalendarEvent[],
  now = Date.now(),
): TaskScheduleInfo {
  if (taskId === undefined) {
    return { nextEvent: null, upcomingEvents: [], lastPastEvent: null }
  }
  const linked = events.filter((ev) => ev.taskId === taskId)
  const upcomingEvents = linked
    .filter((ev) => ev.endAt > now)
    .sort((a, b) => a.startAt - b.startAt)
  const pastEvents = linked
    .filter((ev) => ev.endAt <= now)
    .sort((a, b) => b.endAt - a.endAt)
  return {
    nextEvent: upcomingEvents[0] ?? null,
    upcomingEvents,
    lastPastEvent: pastEvents[0] ?? null,
  }
}

export interface UnscheduledTaskItem {
  task: Task
  hadPastEvent: boolean
}

/**
 * 选出需要排程的未完成任务：
 * 只要没有“尚未结束的关联日程”，即使过去曾排程过也重新回到待排程列表，按 进行中 → 优先级 → 截止日 排序。
 */
export function selectUnscheduledTasks(
  tasks: Task[],
  events: CalendarEvent[],
  now = Date.now(),
  limit = 24,
): UnscheduledTaskItem[] {
  const upcomingTaskIds = new Set<number>()
  const pastTaskIds = new Set<number>()
  for (const ev of events) {
    if (ev.taskId === undefined) continue
    if (ev.endAt > now) upcomingTaskIds.add(ev.taskId)
    else pastTaskIds.add(ev.taskId)
  }

  const pending = tasks.filter(
    (t): t is Task & { id: number } =>
      typeof t.id === 'number' && t.status !== 'done' && !upcomingTaskIds.has(t.id),
  )

  pending.sort((a, b) => {
    const aDoing = a.status === 'doing' ? 0 : 1
    const bDoing = b.status === 'doing' ? 0 : 1
    if (aDoing !== bDoing) return aDoing - bDoing

    const aPrio = PRIORITY_RANK[a.priority] ?? 1
    const bPrio = PRIORITY_RANK[b.priority] ?? 1
    if (aPrio !== bPrio) return aPrio - bPrio

    const aDue = typeof a.dueDate === 'number' && Number.isFinite(a.dueDate) ? a.dueDate : Infinity
    const bDue = typeof b.dueDate === 'number' && Number.isFinite(b.dueDate) ? b.dueDate : Infinity
    if (aDue !== bDue) return aDue - bDue

    return a.id - b.id
  })

  return pending.slice(0, Math.max(0, limit)).map((task) => ({
    task,
    hadPastEvent: pastTaskIds.has(task.id),
  }))
}

export function findConflictingEvents(
  events: CalendarEvent[],
  startAt: number,
  endAt: number,
  excludeEventId?: number,
): CalendarEvent[] {
  if (endAt <= startAt) return []
  return events
    .filter((ev) => (excludeEventId === undefined || ev.id !== excludeEventId) && ev.startAt < endAt && ev.endAt > startAt)
    .sort((a, b) => a.startAt - b.startAt)
}

function ceilToStep(ts: number, stepMin: number): number {
  const stepMs = stepMin * MIN_MS
  return Math.ceil(ts / stepMs) * stepMs
}

export interface RecommendedSlot {
  startAt: number
  endAt: number
  hasConflict: boolean
  conflicts: CalendarEvent[]
  reason: 'preferred' | 'free' | 'fallback'
}

export function findRecommendedSlot(
  events: CalendarEvent[],
  targetDayStart: number,
  durationMin: number,
  opts?: {
    now?: number
    preferredStartAt?: number
    excludeEventId?: number
  },
): RecommendedSlot {
  const now = opts?.now ?? Date.now()
  const dayStart = startOfDay(targetDayStart).getTime()
  const dayEnd = dayStart + DAY_MS
  const durMin = clampTaskDurationMin(durationMin, 60)
  const durMs = durMin * MIN_MS
  const isTodayTarget = dayStart === startOfDay(now).getTime()

  const dayEvents = events.filter(
    (ev) =>
      (opts?.excludeEventId === undefined || ev.id !== opts.excludeEventId) &&
      ev.startAt < dayEnd &&
      ev.endAt > dayStart,
  )

  const checkConflicts = (s: number, e: number) =>
    dayEvents.filter((ev) => ev.startAt < e && ev.endAt > s).sort((a, b) => a.startAt - b.startAt)

  if (
    opts?.preferredStartAt !== undefined &&
    Number.isFinite(opts.preferredStartAt) &&
    opts.preferredStartAt >= dayStart &&
    opts.preferredStartAt + durMs <= dayEnd
  ) {
    const prefStart = opts.preferredStartAt
    const prefEnd = prefStart + durMs
    const prefConflicts = checkConflicts(prefStart, prefEnd)
    if (prefConflicts.length === 0) {
      return {
        startAt: prefStart,
        endAt: prefEnd,
        hasConflict: false,
        conflicts: [],
        reason: 'preferred',
      }
    }
  }

  const defaultMorning = dayStart + 9 * 3600_000
  const searchStart = isTodayTarget
    ? Math.max(ceilToStep(now, 15), defaultMorning)
    : defaultMorning

  for (let probe = searchStart; probe + durMs <= dayEnd; probe += 15 * MIN_MS) {
    if (checkConflicts(probe, probe + durMs).length === 0) {
      return {
        startAt: probe,
        endAt: probe + durMs,
        hasConflict: false,
        conflicts: [],
        reason: 'free',
      }
    }
  }

  const earlyStart = isTodayTarget
    ? Math.max(ceilToStep(now, 15), dayStart + 8 * 3600_000)
    : dayStart + 8 * 3600_000
  for (let probe = earlyStart; probe < searchStart && probe + durMs <= dayEnd; probe += 15 * MIN_MS) {
    if (checkConflicts(probe, probe + durMs).length === 0) {
      return {
        startAt: probe,
        endAt: probe + durMs,
        hasConflict: false,
        conflicts: [],
        reason: 'free',
      }
    }
  }

  const fallbackStart = Math.min(searchStart, dayEnd - durMs)
  const fallbackEnd = fallbackStart + durMs
  const conflicts = checkConflicts(fallbackStart, fallbackEnd)
  return {
    startAt: fallbackStart,
    endAt: fallbackEnd,
    hasConflict: conflicts.length > 0,
    conflicts,
    reason: 'fallback',
  }
}

/** 返回目标日内最多 maxCount 个不冲突且间隔合理的推荐起始时刻 */
export function findFreeSlotCandidates(
  events: CalendarEvent[],
  targetDayStart: number,
  durationMin: number,
  opts?: {
    now?: number
    excludeEventId?: number
    maxCount?: number
  },
): { startAt: number; endAt: number }[] {
  const now = opts?.now ?? Date.now()
  const maxCount = opts?.maxCount ?? 4
  const dayStart = startOfDay(targetDayStart).getTime()
  const dayEnd = dayStart + DAY_MS
  const durMs = clampTaskDurationMin(durationMin, 60) * MIN_MS
  const isTodayTarget = dayStart === startOfDay(now).getTime()

  const dayEvents = events.filter(
    (ev) =>
      (opts?.excludeEventId === undefined || ev.id !== opts.excludeEventId) &&
      ev.startAt < dayEnd &&
      ev.endAt > dayStart,
  )

  const earliest = isTodayTarget
    ? Math.max(ceilToStep(now, 15), dayStart + 8 * 3600_000)
    : dayStart + 9 * 3600_000
  const latestEnd = Math.min(dayEnd, dayStart + 22 * 3600_000)

  const results: { startAt: number; endAt: number }[] = []
  let probe = earliest
  while (probe + durMs <= latestEnd && results.length < maxCount) {
    const clash = dayEvents.find((ev) => ev.startAt < probe + durMs && ev.endAt > probe)
    if (!clash) {
      results.push({ startAt: probe, endAt: probe + durMs })
      // 下一个候选跳至本段结束后或至少 60 分钟后，避免出现 09:00, 09:15, 09:30 的密集重复
      probe = ceilToStep(Math.max(probe + durMs, probe + 60 * MIN_MS), 15)
    } else {
      probe = Math.max(probe + 15 * MIN_MS, ceilToStep(clash.endAt, 15))
    }
  }
  return results
}
