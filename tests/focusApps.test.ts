import test from 'node:test'
import assert from 'node:assert/strict'
import {
  closeActiveAppSegment,
  computeAutoPollIntervalSec,
  finalizeFocusAppBreakdown,
  formatFocusAppSummary,
  MAX_FOCUS_APP_SEGMENT_MS,
  mergeFocusAppSegment,
  sanitizeFocusAppSegment,
  sanitizeFocusAppUsage,
} from '../src/domain/focusApps'
import { entriesToCsv } from '../src/domain/analytics'
import { renderDailyLog } from '../src/domain/obsidianLog'
import type { TimeEntry } from '../src/types'

test('mergeFocusAppSegment merges case-insensitively, sorts desc, ignores empty/zero and caps at 20', () => {
  let list = mergeFocusAppSegment([], { app: 'Code', title: 'main.ts', category: 'focus', durationSec: 120 })
  list = mergeFocusAppSegment(list, { app: 'code', title: 'app.ts', category: 'focus', durationSec: 60 })
  list = mergeFocusAppSegment(list, { app: 'Chrome', title: 'Docs', category: 'learning', durationSec: 240 })
  list = mergeFocusAppSegment(list, { app: '   ', title: 'skip', category: 'other', durationSec: 500 })
  list = mergeFocusAppSegment(list, { app: 'Slack', title: 'skip', category: 'meeting', durationSec: 0 })

  assert.equal(list.length, 2)
  assert.equal(list[0].app, 'Chrome')
  assert.equal(list[0].durationSec, 240)
  assert.equal(list[1].app, 'Code')
  assert.equal(list[1].durationSec, 180)
  assert.equal(list[1].lastTitle, 'app.ts')

  for (let i = 0; i < 25; i++) {
    list = mergeFocusAppSegment(list, { app: `App${i}`, category: 'other', durationSec: i + 1 })
  }
  assert.equal(list.length, 20)
  assert.ok(list[0].durationSec >= list[19].durationSec)
})

test('closeActiveAppSegment closes active segment with max segment cap', () => {
  const start = 1_000_000
  const unchanged = closeActiveAppSegment(
    [{ app: 'Code', category: 'focus', durationSec: 60 }],
    null,
    start + 30_000,
  )
  assert.deepEqual(unchanged, [{ app: 'Code', category: 'focus', durationSec: 60 }])

  const closed = closeActiveAppSegment(
    [],
    { app: 'Code', title: 'index.ts', category: 'focus', startAt: start },
    start + MAX_FOCUS_APP_SEGMENT_MS + 600_000,
  )
  assert.equal(closed.length, 1)
  assert.equal(closed[0].durationSec, MAX_FOCUS_APP_SEGMENT_MS / 1000)
})

test('finalizeFocusAppBreakdown filters <1s and caps total sum at bookedSec', () => {
  const now = 2_000_000
  const breakdown = finalizeFocusAppBreakdown(
    [
      { app: 'Code', category: 'focus', durationSec: 600 },
      { app: 'Chrome', category: 'learning', durationSec: 300 },
      { app: 'Tiny', category: 'other', durationSec: 0 },
    ],
    { app: 'Terminal', title: 'zsh', category: 'focus', startAt: now - 300_000 },
    now,
    600,
  )
  const total = breakdown.reduce((sum, item) => sum + item.durationSec, 0)
  assert.ok(total <= 600)
  assert.ok(total >= 598)
  assert.ok(breakdown.every((item) => item.app !== 'Tiny' && item.durationSec >= 1))
})

test('formatFocusAppSummary formats top items and appends overflow count', () => {
  assert.equal(formatFocusAppSummary(undefined), '')
  assert.equal(formatFocusAppSummary([]), '')
  assert.equal(
    formatFocusAppSummary([
      { app: 'Code', category: 'focus', durationSec: 1260 },
      { app: 'Chrome', category: 'learning', durationSec: 240 },
      { app: 'Terminal', category: 'focus', durationSec: 120 },
      { app: 'Slack', category: 'meeting', durationSec: 60 },
    ], 3),
    'Code 21m · Chrome 4m · Terminal 2m +1',
  )
})

test('sanitizeFocusAppUsage and sanitizeFocusAppSegment guard persisted payloads', () => {
  const now = 10_000_000
  const list = sanitizeFocusAppUsage([
    { app: 'Code', category: 'focus', durationSec: 90, lastTitle: 'a.ts' },
    { app: 'code', category: 'invalid' as 'focus', durationSec: 30 },
    { app: '', category: 'focus', durationSec: 100 },
    null,
    { app: 'Noise', category: 'other', durationSec: 0 },
  ])
  assert.equal(list.length, 1)
  assert.equal(list[0].durationSec, 120)
  assert.equal(list[0].category, 'focus')

  assert.equal(sanitizeFocusAppSegment(null, now), null)
  assert.equal(
    sanitizeFocusAppSegment({ app: 'Code', title: 'old', category: 'focus', startAt: now - MAX_FOCUS_APP_SEGMENT_MS - 1 }, now),
    null,
  )
  assert.equal(
    sanitizeFocusAppSegment({ app: 'Code', title: 'future', category: 'focus', startAt: now + 120_000 }, now),
    null,
  )
  const valid = sanitizeFocusAppSegment({ app: 'Code', title: 'ok', category: 'invalid', startAt: now - 5000 }, now)
  assert.ok(valid)
  assert.equal(valid.category, 'other')
})

test('computeAutoPollIntervalSec caps polling to 15s during active focus and keeps >=10s when idle', () => {
  assert.equal(computeAutoPollIntervalSec(60, true), 15)
  assert.equal(computeAutoPollIntervalSec(12, true), 12)
  assert.equal(computeAutoPollIntervalSec(5, true), 10)
  assert.equal(computeAutoPollIntervalSec(60, false), 60)
  assert.equal(computeAutoPollIntervalSec(3, false), 10)
})

test('entriesToCsv and renderDailyLog include appBreakdown only when present', () => {
  const dayStart = new Date(2026, 11, 23, 9, 0, 0).getTime()
  const withApps: TimeEntry = {
    id: 1,
    category: 'focus',
    startAt: dayStart,
    endAt: dayStart + 1500_000,
    durationSec: 1500,
    source: 'focus',
    note: '核心开发',
    createdAt: dayStart,
    appBreakdown: [
      { app: 'Code', category: 'focus', durationSec: 1200 },
      { app: 'Chrome', category: 'learning', durationSec: 300 },
    ],
  }
  const withoutApps: TimeEntry = {
    id: 2,
    category: 'meeting',
    startAt: dayStart + 3600_000,
    endAt: dayStart + 5400_000,
    durationSec: 1800,
    source: 'manual',
    note: '站会',
    createdAt: dayStart,
  }

  const csv = entriesToCsv([withApps, withoutApps], [], [])
  assert.ok(csv.includes('应用明细'))
  assert.ok(csv.includes('Code 20m · Chrome 5m'))

  const md = renderDailyLog({
    dayEntries: [withApps, withoutApps],
    sessions: 1,
    tasks: [],
    at: dayStart,
  })
  assert.ok(md.includes('· 应用：Code 20m · Chrome 5m'))
  assert.ok(md.includes('站会（30 分钟）\n') || md.endsWith('站会（30 分钟）\n') || !md.includes('站会（30 分钟） · 应用'))
})
