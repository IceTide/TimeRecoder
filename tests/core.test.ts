import test from 'node:test'
import assert from 'node:assert/strict'
import { dailyNoteFileName, hasAnyData, isValidWriteTime, renderDailyLog } from '../src/domain/obsidianLog'
import { blockRuleKey, matchBlocked, sanitizeBlockRules } from '../src/domain/focusGuard'
import { computeFocusStreaks } from '../src/domain/streak'
import { validateBackup } from '../src/db/database'

test('obsidianLog validates write time, filenames, and data detection', () => {
  assert.equal(isValidWriteTime('21:00'), true)
  assert.equal(isValidWriteTime('25:99'), false)
  const ts = new Date(2026, 11, 19, 12, 0, 0).getTime()
  assert.equal(dailyNoteFileName(ts), '2026-12-19.md')
  assert.equal(hasAnyData([{ category: 'focus', startAt: ts, endAt: ts, durationSec: 0, source: 'focus', createdAt: ts }], 0, [], ts), false)
  const md = renderDailyLog({
    dayEntries: [{ category: 'focus', startAt: ts, endAt: ts + 1800_000, durationSec: 1800, source: 'focus', note: '写测试', createdAt: ts }],
    sessions: 1,
    tasks: [],
    template: '# {{date}} 专注 {{focus}}',
    at: ts,
  })
  assert.equal(md.trim(), '# 2026-12-19 专注 30分')
})

test('focusGuard sanitizes and matches blocked rules', () => {
  const rules = sanitizeBlockRules([
    { keyword: ' YouTube ', scope: 'title', enabled: true },
    { keyword: 'youtube', scope: 'title', enabled: true }, // duplicate
    { keyword: '', scope: 'both', enabled: true },
  ])
  assert.equal(rules.length, 1)
  assert.equal(blockRuleKey(rules[0]), 'title:youtube')
  assert.ok(matchBlocked('chrome', 'Watch YouTube Live', rules))
  assert.equal(matchBlocked('chrome', 'MDN Web Docs', rules), null)
})

test('computeFocusStreaks handles active streak starting yesterday', () => {
  const now = new Date(2026, 11, 19, 9, 0, 0).getTime()
  const res = computeFocusStreaks(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-17', '2026-12-18'], now)
  assert.equal(res.current, 2)
  assert.equal(res.best, 3)
})

test('validateBackup accepts v1 and v2 and rejects invalid time entries', () => {
  const base = { projects: [], tasks: [], timeEntries: [], focusSessions: [], events: [], settings: [] }
  assert.equal(validateBackup({ version: 1, exportedAt: 1, ...base }), true)
  assert.equal(validateBackup({ version: 2, exportedAt: 1, ...base }), true)
  assert.equal(validateBackup({ version: 3, exportedAt: 1, ...base }), false)
  assert.equal(validateBackup({
    version: 2,
    exportedAt: 1,
    ...base,
    timeEntries: [{ startAt: 1, endAt: 2, durationSec: Number.NaN }],
  }), false)
  assert.equal(validateBackup({
    version: 2,
    exportedAt: 1,
    ...base,
    timeEntries: [{ startAt: 1, endAt: 2, durationSec: -5 }],
  }), false)
})
