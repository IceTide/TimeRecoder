import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  FLOATING_TODO_LIMIT,
  formatFloatingDueBadge,
  selectFloatingTodos,
} from '../src/domain/floatingTodos'
import type { Project, Task } from '../src/types'

function makeTask(overrides: Partial<Task> & { id: number; title: string }): Task {
  return {
    priority: 'medium',
    status: 'todo',
    tags: [],
    createdAt: 1000,
    ...overrides,
  }
}

describe('floatingTodos helpers', () => {
  it('filters done tasks, enriches projects, and orders deterministically', () => {
    const projects: Project[] = [
      { id: 10, name: '核心产品', color: '#4C7BAE', createdAt: 0 },
    ]
    const tasks: Task[] = [
      makeTask({ id: 1, title: '已完成任务', status: 'done', priority: 'high' }),
      makeTask({ id: 2, title: '低优无期限', priority: 'low' }),
      makeTask({ id: 3, title: '高优较晚', priority: 'high', dueDate: 5000 }),
      makeTask({ id: 4, title: '高优较早', priority: 'high', dueDate: 2000, projectId: 10, estimatedMin: 45 }),
      makeTask({ id: 5, title: '进行中低优', status: 'doing', priority: 'low' }),
      makeTask({ id: 6, title: '当前专注任务', priority: 'low' }),
      makeTask({ id: 7, title: '高优无期限', priority: 'high' }),
    ]

    const { items, totalCount } = selectFloatingTodos(tasks, projects, 6)
    assert.equal(totalCount, 6)
    assert.deepEqual(items.map((i) => i.id), [6, 5, 4, 3, 7, 2])
    assert.equal(items[0].isFocusing, true)
    assert.equal(items[1].isFocusing, false)
    assert.equal(items[2].projectName, '核心产品')
    assert.equal(items[2].projectColor, '#4C7BAE')
    assert.equal(items[2].estimatedMin, 45)
  })

  it('truncates list to limit while preserving totalCount', () => {
    const tasks: Task[] = Array.from({ length: 15 }, (_, idx) =>
      makeTask({ id: idx + 1, title: `Task ${idx + 1}` }),
    )
    const { items, totalCount } = selectFloatingTodos(tasks, [], null)
    assert.equal(items.length, FLOATING_TODO_LIMIT)
    assert.equal(totalCount, 15)
  })

  it('formats floating due date badges across local day boundaries', () => {
    const base = new Date(2026, 11, 25, 12, 0, 0, 0).getTime()
    const todayStart = new Date(2026, 11, 25, 0, 0, 0, 0).getTime()
    const dayMs = 86_400_000

    assert.equal(formatFloatingDueBadge(undefined, base), null)
    assert.deepEqual(formatFloatingDueBadge(todayStart - 1, base), { label: '已逾期', tone: 'overdue' })
    assert.deepEqual(formatFloatingDueBadge(todayStart, base), { label: '今天', tone: 'today' })
    assert.deepEqual(formatFloatingDueBadge(todayStart + dayMs - 1, base), { label: '今天', tone: 'today' })
    assert.deepEqual(formatFloatingDueBadge(todayStart + dayMs, base), { label: '明天', tone: 'soon' })
    assert.deepEqual(formatFloatingDueBadge(todayStart + 2 * dayMs - 1, base), { label: '明天', tone: 'soon' })
    assert.equal(formatFloatingDueBadge(todayStart + 2 * dayMs, base), null)
  })
})
