import test from 'node:test'
import assert from 'node:assert/strict'
import { extractPreviewTokens, nextOccurrence, parseTaskInput } from '../src/domain/taskInput'

const FIXED_NOW = new Date(2026, 11, 16, 10, 0, 0).getTime() // 周三 2026-12-16 10:00

test('parseTaskInput parses Chinese priority, project, tags, duration, date/time, recurrence', () => {
  const res = parseTaskInput('明天 15:00 完成架构评审 !高 @产品研发 #核心 #评审 预计60分 每周', FIXED_NOW)
  assert.equal(res.title, '完成架构评审')
  assert.equal(res.priority, 'high')
  assert.equal(res.projectName, '产品研发')
  assert.deepEqual(res.tags, ['核心', '评审'])
  assert.equal(res.estimatedMin, 60)
  assert.equal(res.recurrence, 'weekly')
  assert.ok(res.dueDate)
  const d = new Date(res.dueDate!)
  assert.equal(d.getDate(), 17)
  assert.equal(d.getHours(), 15)
  assert.equal(d.getMinutes(), 0)
})

test('parseTaskInput supports English priority p1/p2/p3 and hour durations', () => {
  const res = parseTaskInput('Write tests p2 预计1.5h @QA', FIXED_NOW)
  assert.equal(res.title, 'Write tests')
  assert.equal(res.priority, 'medium')
  assert.equal(res.estimatedMin, 90)
  assert.equal(res.projectName, 'QA')
})

test('extractPreviewTokens reflects matched and unmatched projects', () => {
  const projects = [{ id: 1, name: '产品研发', color: '#8B8AF0', createdAt: FIXED_NOW }]
  const tokens = extractPreviewTokens('明天 !高 @产品 #前端 预计25分', projects, FIXED_NOW)
  assert.ok(tokens.some((t) => t.kind === 'priority' && t.label === '高优先'))
  assert.ok(tokens.some((t) => t.kind === 'project' && t.label === '@产品研发'))
  assert.ok(tokens.some((t) => t.kind === 'tag' && t.label === '#前端'))
  assert.ok(tokens.some((t) => t.kind === 'duration' && t.label === '25 分钟'))
})

test('nextOccurrence skips weekends for weekdays recurrence', () => {
  const friday = new Date(2026, 11, 18, 9, 0, 0).getTime() // 周五
  const next = new Date(nextOccurrence(friday, 'weekdays'))
  assert.equal(next.getDay(), 1) // 下周一
  assert.equal(next.getDate(), 21)
})
