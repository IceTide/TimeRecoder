import { calcEventFocusMinutes } from './scheduleTrigger'
import type { CalendarEvent, EventType, FloatingScheduleItem } from '../types'

export const FLOATING_SCHEDULE_LIMIT = 8

const EVENT_COLOR_FALLBACK: Record<EventType, string> = {
  meeting: '#4A8796',
  task: '#3F6FA2',
  personal: '#4C8A68',
  break: '#B5894F',
}

export function selectFloatingSchedule(
  events: readonly CalendarEvent[],
  now = Date.now(),
  defaultMin = 25,
  limit = FLOATING_SCHEDULE_LIMIT,
): { items: FloatingScheduleItem[]; totalCount: number } {
  const dayStart = new Date(now)
  dayStart.setHours(0, 0, 0, 0)
  const dayStartMs = dayStart.getTime()
  const dayEndMs = dayStartMs + 86_400_000

  const todays = events
    .filter((ev) => Number.isFinite(ev.startAt) && Number.isFinite(ev.endAt) && ev.endAt > dayStartMs && ev.startAt < dayEndMs)
    .slice()
    .sort((a, b) => a.startAt - b.startAt || a.endAt - b.endAt || (a.id ?? 0) - (b.id ?? 0))

  const totalCount = todays.length
  const safeLimit = Math.max(0, Math.floor(limit))

  let chosen = todays
  if (todays.length > safeLimit) {
    const activeOrUpcoming = todays.filter((ev) => ev.endAt > now)
    const past = todays.filter((ev) => ev.endAt <= now)
    if (activeOrUpcoming.length >= safeLimit) {
      chosen = activeOrUpcoming.slice(0, safeLimit)
    } else {
      const needPast = safeLimit - activeOrUpcoming.length
      chosen = [...past.slice(-needPast), ...activeOrUpcoming]
    }
  }

  const items: FloatingScheduleItem[] = chosen.map((ev, idx) => {
    const isLive = ev.startAt <= now && ev.endAt > now
    const isPast = ev.endAt <= now
    return {
      id: ev.id ?? ev.startAt + idx,
      title: ev.title,
      type: ev.type,
      startAt: ev.startAt,
      endAt: ev.endAt,
      plannedMin: calcEventFocusMinutes(ev, now, defaultMin),
      color: ev.color || EVENT_COLOR_FALLBACK[ev.type] || '#3F6FA2',
      taskId: ev.taskId,
      projectId: ev.projectId,
      isLive,
      isPast,
    }
  })

  return { items, totalCount }
}
