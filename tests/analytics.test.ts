import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aggregateByCategory, aggregateByProject, buildClientMarkdown, buildHeatmap,
  calcDeltaPct, computeFocusQuality, entriesToCsv, getRangeBounds,
} from '../src/domain/analytics'
import type { FocusSession, Project, Task, TimeEntry } from '../src/types'

const todayStart = new Date(2026, 11, 16, 0, 0, 0).getTime()

const projects: Project[] = [
  { id: 1, name: '研发', color: '#8B8AF0', hourlyRate: 300, createdAt: todayStart },
  { id: 2, name: '咨询', color: '#6E9BE8', hourlyRate: 500, createdAt: todayStart },
]

const tasks: Task[] = [
  { id: 10, title: '重构存储层', projectId: 1, priority: 'high', status: 'done', tags: [], createdAt: todayStart },
]

const entries: TimeEntry[] = [
  { id: 1, taskId: 10, projectId: 1, category: 'focus', startAt: todayStart + 9 * 3600_000, endAt: todayStart + 10 * 3600_000, durationSec: 3600, source: 'focus', note: '核心开发', createdAt: todayStart },
  { id: 2, projectId: 2, category: 'meeting', startAt: todayStart + 14 * 3600_000, endAt: todayStart + 14.5 * 3600_000, durationSec: 1800, source: 'manual', note: '客户, "对齐"', createdAt: todayStart },
]

const sessions: FocusSession[] = [
  { id: 1, plannedMin: 60, startAt: todayStart + 9 * 3600_000, endAt: todayStart + 10 * 3600_000, pauseCount: 0, status: 'completed' },
]

test('analytics computes range bounds, deltas, aggregations and heatmap', () => {
  const bounds = getRangeBounds('week', todayStart)
  assert.ok(bounds.prevFrom !== null && bounds.prevTo !== null && bounds.prevTo < bounds.from)
  assert.equal(calcDeltaPct(150, 100), 50)
  assert.equal(calcDeltaPct(100, 0), null)

  const cats = aggregateByCategory(entries)
  assert.equal(cats[0].key, 'focus')
  assert.equal(cats[0].pct, 67)

  const projs = aggregateByProject(entries, projects)
  assert.equal(projs[0].name, '研发')
  assert.equal(projs[0].sec, 3600)

  const heat = buildHeatmap(entries, 4, todayStart + 12 * 3600_000)
  assert.ok(heat.length >= 4)
  assert.equal(heat[0].length, 7)
})

test('computeFocusQuality produces bounded score 0-100', () => {
  const q = computeFocusQuality(entries, sessions)
  assert.equal(q.count, 1)
  assert.ok(q.score >= 0 && q.score <= 100)
  assert.equal(q.completionRate, 1)
})

test('entriesToCsv properly escapes commas and quotes', () => {
  const csv = entriesToCsv(entries, projects, tasks)
  assert.ok(csv.includes('"客户, ""对齐"""'))
  assert.ok(csv.includes('重构存储层'))
})

test('buildClientMarkdown includes billable estimate when hourlyRate is set', () => {
  const md = buildClientMarkdown({
    subject: '咨询',
    rangeLabel: '2026年12月',
    totalSec: 7200,
    focusSec: 7200,
    hourlyRate: 500,
    currencySymbol: '¥',
    byTask: [],
    byCategory: aggregateByCategory(entries),
    byDay: [],
    notes: [],
  })
  assert.ok(md.includes('¥1,000'))
})
