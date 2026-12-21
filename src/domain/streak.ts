import { addDays, differenceInCalendarDays, startOfDay } from 'date-fns'
import { fmtDate } from './time'

export interface FocusStreaks {
  current: number
  best: number
}

export function computeFocusStreaks(days: Iterable<string>, now = Date.now()): FocusStreaks {
  const daySet = new Set(days)
  let current = 0
  let cursor = startOfDay(now)
  if (!daySet.has(fmtDate(cursor.getTime(), 'yyyy-MM-dd'))) cursor = addDays(cursor, -1)
  while (daySet.has(fmtDate(cursor.getTime(), 'yyyy-MM-dd'))) {
    current++
    cursor = addDays(cursor, -1)
  }

  let best = 0
  let run = 0
  let previous: Date | null = null
  for (const key of [...daySet].sort()) {
    const day = new Date(`${key}T00:00:00`)
    run = previous && differenceInCalendarDays(day, previous) === 1 ? run + 1 : 1
    best = Math.max(best, run)
    previous = day
  }
  return { current, best }
}

export function recentActiveDays(days: Iterable<string>, count = 7, now = Date.now()): boolean[] {
  const daySet = new Set(days)
  const today = startOfDay(now)
  const result: boolean[] = []
  for (let i = count - 1; i >= 0; i--) {
    result.push(daySet.has(fmtDate(addDays(today, -i).getTime(), 'yyyy-MM-dd')))
  }
  return result
}
