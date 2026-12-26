import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  formatParallelTasksJoined,
  formatParallelTasksLabel,
  getLinkedTaskIds,
  normalizeTaskIds,
  recordIncludesTask,
  removeTaskIdFromRecord,
  resolveFocusProjectId,
  toggleTaskIdInList,
} from '../src/domain/focusTasks.ts'
import { aggregateByTask, entriesToCsv, sumDurationSec } from '../src/domain/analytics.ts'
import { selectFloatingTodos } from '../src/domain/floatingTodos.ts'
import type { Project, Task, TimeEntry } from '../src/types/index.ts'

const projects: Project[] = [
  { id: 1, name: '后端', color: '#4C7BAE', createdAt: 1 },
  { id: 2, name: '前端', color: '#508F6B', createdAt: 2 },
]

const tasks: Task[] = [
  { id: 10, title: '接口联调', projectId: 1, priority: 'high', status: 'doing', tags: [], createdAt: 1 },
  { id: 20, title: '编写单测', projectId: 2, priority: 'medium', status: 'todo', tags: [], createdAt: 2 },
  { id: 30, title: '整理文档', priority: 'low', status: 'todo', tags: [], createdAt: 3 },
]

describe('parallel focusTasks helpers', () => {
  it('normalizes, deduplicates, toggles, and preserves legacy taskId fallback', () => {
    assert.deepEqual(normalizeTaskIds([10, 20, 10, -1, 0], 30), [10, 20])
    assert.deepEqual(normalizeTaskIds([], 30), [30])
    assert.deepEqual(normalizeTaskIds(undefined, 10), [10])
    assert.deepEqual(getLinkedTaskIds({ taskId: 10, taskIds: [10, 20] }), [10, 20])
    assert.equal(recordIncludesTask({ taskId: 10, taskIds: [10, 20] }, 20), true)
    assert.deepEqual(toggleTaskIdInList([10, 20], 20), [10])
    assert.deepEqual(toggleTaskIdInList([10], 30), [10, 30])
  })

  it('removes deleted task id cleanly and promotes next taskId', () => {
    const updated = removeTaskIdFromRecord({ taskId: 10, taskIds: [10, 20] }, 10)
    assert.equal(updated.taskId, 20)
    assert.deepEqual(updated.taskIds, [20])

    const emptied = removeTaskIdFromRecord({ taskId: 10, taskIds: [10] }, 10)
    assert.equal(emptied.taskId, undefined)
    assert.equal(emptied.taskIds, undefined)
  })

  it('formats parallel labels, joined titles, and resolves projectId', () => {
    assert.equal(formatParallelTasksLabel(tasks, []), '自由专注')
    assert.equal(formatParallelTasksLabel(tasks, [10]), '接口联调')
    assert.equal(formatParallelTasksLabel(tasks, [10, 20]), '接口联调 等 2 项')
    assert.equal(formatParallelTasksJoined(tasks, [10, 20]), '接口联调 + 编写单测')
    assert.equal(resolveFocusProjectId(tasks, [30, 20]), 2)
    assert.equal(resolveFocusProjectId(tasks, [10, 20], 2), 2)
  })

  it('attributes full participation duration to each parallel task without doubling total duration', () => {
    const entries: TimeEntry[] = [
      {
        id: 1,
        taskId: 10,
        taskIds: [10, 20],
        projectId: 1,
        category: 'focus',
        startAt: 1000,
        endAt: 1000 + 3600_000,
        durationSec: 3600,
        source: 'focus',
        createdAt: 1000,
      },
    ]

    assert.equal(sumDurationSec(entries), 3600)
    const slices = aggregateByTask(entries, tasks, projects)
    assert.equal(slices.length, 2)
    assert.equal(slices.find((s) => s.taskId === 10)?.sec, 3600)
    assert.equal(slices.find((s) => s.taskId === 20)?.sec, 3600)
    assert.equal(slices.find((s) => s.taskId === 10)?.pct, 100)
    assert.equal(slices.find((s) => s.taskId === 20)?.pct, 100)

    const csv = entriesToCsv(entries, projects, tasks)
    assert.ok(csv.includes('接口联调 + 编写单测'))
  })

  it('pins and marks all parallel focus tasks in selectFloatingTodos', () => {
    const { items } = selectFloatingTodos(tasks, projects, [20, 30])
    assert.equal(items[0].isFocusing, true)
    assert.equal(items[1].isFocusing, true)
    assert.equal(items[2].isFocusing, false)
    assert.deepEqual(items.slice(0, 2).map((i) => i.id), [20, 30])
  })
})
