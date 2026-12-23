import { isTimeCategory } from './smartClassify'
import { fmtDurationShort } from './time'
import type { FocusAppUsage, TimeCategory } from '../types'

export interface FocusAppSegment {
  app: string
  title: string
  category: TimeCategory
  startAt: number
}

export const MAX_FOCUS_APP_SEGMENT_MS = 15 * 60 * 1000
export const FOCUS_APP_POLL_CAP_SEC = 15
const MAX_BREAKDOWN_ITEMS = 20

function cleanAppName(app: unknown): string {
  return typeof app === 'string' ? app.trim().slice(0, 200) : ''
}

function cleanTitle(title: unknown): string {
  return typeof title === 'string' ? title.trim().slice(0, 200) : ''
}

export function mergeFocusAppSegment(
  list: FocusAppUsage[],
  seg: { app: string; title?: string; category: TimeCategory; durationSec: number },
): FocusAppUsage[] {
  const app = cleanAppName(seg.app)
  const durationSec = Math.round(Number(seg.durationSec))
  if (!app || !Number.isFinite(durationSec) || durationSec <= 0) {
    return list.slice()
  }
  const title = cleanTitle(seg.title)
  const key = app.toLowerCase()
  const idx = list.findIndex((item) => item.app.toLowerCase() === key)

  const next = list.map((item) => ({ ...item }))
  if (idx >= 0) {
    const prev = next[idx]
    next[idx] = {
      app: prev.app,
      category: durationSec >= prev.durationSec ? seg.category : prev.category,
      durationSec: prev.durationSec + durationSec,
      lastTitle: title || prev.lastTitle,
    }
  } else {
    next.push({
      app,
      category: seg.category,
      durationSec,
      ...(title ? { lastTitle: title } : {}),
    })
  }

  return next
    .filter((item) => item.durationSec > 0)
    .sort((a, b) => b.durationSec - a.durationSec)
    .slice(0, MAX_BREAKDOWN_ITEMS)
}

export function closeActiveAppSegment(
  list: FocusAppUsage[],
  active: FocusAppSegment | null,
  now: number,
  maxSegmentMs = MAX_FOCUS_APP_SEGMENT_MS,
): FocusAppUsage[] {
  if (!active) return list.slice()
  const elapsedMs = Math.min(maxSegmentMs, Math.max(0, now - active.startAt))
  const elapsedSec = Math.round(elapsedMs / 1000)
  if (elapsedSec < 1) return list.slice()
  return mergeFocusAppSegment(list, {
    app: active.app,
    title: active.title,
    category: active.category,
    durationSec: elapsedSec,
  })
}

export function finalizeFocusAppBreakdown(
  list: FocusAppUsage[],
  active: FocusAppSegment | null,
  now: number,
  maxTotalSec?: number,
): FocusAppUsage[] {
  const closed = closeActiveAppSegment(list, active, now)
    .filter((item) => item.app.trim() && Number.isFinite(item.durationSec) && item.durationSec >= 1)
    .sort((a, b) => b.durationSec - a.durationSec)

  if (!closed.length) return []
  if (typeof maxTotalSec !== 'number' || !Number.isFinite(maxTotalSec) || maxTotalSec <= 0) {
    return closed
  }

  const cap = Math.floor(maxTotalSec)
  if (cap <= 0) return []
  const total = closed.reduce((sum, item) => sum + item.durationSec, 0)
  if (total <= cap) return closed

  const scaled = closed.map((item) => ({
    ...item,
    durationSec: Math.max(1, Math.round((item.durationSec / total) * cap)),
  }))

  let scaledTotal = scaled.reduce((sum, item) => sum + item.durationSec, 0)
  while (scaledTotal > cap) {
    let trimIdx = -1
    for (let i = scaled.length - 1; i >= 0; i--) {
      if (scaled[i].durationSec > 1) {
        trimIdx = i
        break
      }
    }
    if (trimIdx >= 0) {
      scaled[trimIdx].durationSec -= 1
      scaledTotal -= 1
    } else {
      scaled.pop()
      scaledTotal -= 1
    }
  }

  return scaled.filter((item) => item.durationSec >= 1).sort((a, b) => b.durationSec - a.durationSec)
}

export function formatFocusAppSummary(
  breakdown: FocusAppUsage[] | undefined,
  limit = 3,
): string {
  if (!breakdown?.length) return ''
  const valid = breakdown.filter((item) => item.app.trim() && item.durationSec >= 1)
  if (!valid.length) return ''
  const shown = valid.slice(0, Math.max(1, limit))
  const parts = shown.map((item) => `${item.app} ${fmtDurationShort(item.durationSec)}`)
  const rest = valid.length - shown.length
  return rest > 0 ? `${parts.join(' · ')} +${rest}` : parts.join(' · ')
}

export function sanitizeFocusAppUsage(raw: unknown): FocusAppUsage[] {
  if (!Array.isArray(raw)) return []
  let result: FocusAppUsage[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const item = row as Partial<FocusAppUsage>
    const app = cleanAppName(item.app)
    const durationSec = Math.round(Number(item.durationSec))
    if (!app || !Number.isFinite(durationSec) || durationSec < 1) continue
    const category: TimeCategory = isTimeCategory(item.category) ? item.category : 'other'
    result = mergeFocusAppSegment(result, {
      app,
      title: cleanTitle(item.lastTitle),
      category,
      durationSec,
    })
  }
  return result
}

export function sanitizeFocusAppSegment(raw: unknown, now = Date.now()): FocusAppSegment | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Partial<FocusAppSegment>
  const app = cleanAppName(item.app)
  const startAt = Number(item.startAt)
  if (!app || !Number.isFinite(startAt) || startAt <= 0) return null
  if (now - startAt > MAX_FOCUS_APP_SEGMENT_MS || startAt > now + 60_000) return null
  const category: TimeCategory = isTimeCategory(item.category) ? item.category : 'other'
  return {
    app,
    title: cleanTitle(item.title),
    category,
    startAt,
  }
}

export function computeAutoPollIntervalSec(
  baseIntervalSec: number,
  isFocusingRunning: boolean,
): number {
  const safeBase = Number.isFinite(baseIntervalSec) ? Math.max(10, Math.round(baseIntervalSec)) : 60
  return isFocusingRunning ? Math.min(safeBase, FOCUS_APP_POLL_CAP_SEC) : safeBase
}
