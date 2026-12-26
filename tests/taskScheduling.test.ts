import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  clampTaskDurationMin,
  combineLocalDateAndTime,
  findConflictingEvents,
  findFreeSlotCandidates,
  findRecommendedSlot,
  getTaskScheduleInfo,
  hasExplicitTime,
  parseLocalDateInput,
  selectUnscheduledTasks,
} from '../src/domain/taskScheduling'
import type { CalendarEvent, Task } from '../src/types'

function dayAt(y: number, mo: number, d: number, h = 0, m = 0): number {
  return new Date(y, mo - 1, d, h, m, 0, 0).getTime()
}

function makeTask(overrides: Partial<Task> & { id: number; title: string }): Task {
  return {
    priority: 'medium',
    status: 'todo',
    tags: [],
    createdAt: 1000,
    ...overrides,
  }
}

describe('taskScheduling helpers', () => {
  it('parses local date input without UTC drift and preserves explicit time', () => {
    const ts = parseLocalDateInput('2026-12-25')
    assert.ok(ts !== undefined)
    const d = new Date(ts)
    assert.equal(d.getFullYear(), 2026)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 25)
    assert.equal(d.getHours(), 0)
    assert.equal(d.getMinutes(), 0)
    assert.equal(hasExplicitTime(ts), false)

    const withPrev = parseLocalDateInput('2026-12-26', dayAt(2026, 12, 25, 15, 30))
    assert.ok(withPrev !== undefined)
    const d2 = new Date(withPrev)
    assert.equal(d2.getDate(), 26)
    assert.equal(d2.getHours(), 15)
    assert.equal(d2.getMinutes(), 30)
    assert.equal(hasExplicitTime(withPrev), true)

    const combined = combineLocalDateAndTime('2026-12-25', '14:15')
    assert.equal(combined, dayAt(2026, 12, 25, 14, 15))
  })

  it('resurfaces unfinished tasks whose previous event expired and sorts by doing/priority/due', () => {
    const now = dayAt(2026, 12, 25, 12, 0)
    const tasks: Task[] = [
      makeTask({ id: 1, title: '已完成', status: 'done', priority: 'high' }),
      makeTask({ id: 2, title: '今天下午已排程', status: 'todo', priority: 'high' }),
      makeTask({ id: 3, title: '三天前排过但没做完', status: 'todo', priority: 'medium' }),
      makeTask({ id: 4, title: '高优未排', status: 'todo', priority: 'high', dueDate: dayAt(2026, 12, 26) }),
      makeTask({ id: 5, title: '进行中低优', status: 'doing', priority: 'low' }),
    ]
    const events: CalendarEvent[] = [
      { id: 10, title: '未来日程', type: 'task', taskId: 2, startAt: dayAt(2026, 12, 25, 14, 0), endAt: dayAt(2026, 12, 25, 15, 0) },
      { id: 11, title: '已过期旧日程', type: 'task', taskId: 3, startAt: dayAt(2026, 12, 22, 10, 0), endAt: dayAt(2026, 12, 22, 11, 0) },
    ]

    const list = selectUnscheduledTasks(tasks, events, now)
    assert.deepEqual(list.map((i) => i.task.id), [5, 4, 3])
    assert.equal(list[2].hadPastEvent, true)
    assert.equal(list[1].hadPastEvent, false)

    const infoScheduled = getTaskScheduleInfo(2, events, now)
    assert.equal(infoScheduled.nextEvent?.id, 10)
    const infoExpired = getTaskScheduleInfo(3, events, now)
    assert.equal(infoExpired.nextEvent, null)
    assert.equal(infoExpired.lastPastEvent?.id, 11)
  })

  it('recommends conflict-free slot with 15-min snap and respects preferred time', () => {
    const now = dayAt(2026, 12, 25, 12, 13)
    const today = dayAt(2026, 12, 25, 0, 0)
    const events: CalendarEvent[] = [
      { id: 1, title: '午会', type: 'meeting', startAt: dayAt(2026, 12, 25, 12, 0), endAt: dayAt(2026, 12, 25, 13, 0) },
      { id: 2, title: '评审', type: 'meeting', startAt: dayAt(2026, 12, 25, 13, 0), endAt: dayAt(2026, 12, 25, 14, 0) },
    ]

    const slot = findRecommendedSlot(events, today, 60, { now })
    assert.equal(slot.hasConflict, false)
    assert.equal(slot.startAt, dayAt(2026, 12, 25, 14, 0))
    assert.equal(slot.endAt, dayAt(2026, 12, 25, 15, 0))

    // Preferred time without conflict is picked directly
    const pref = findRecommendedSlot(events, today, 45, {
      now,
      preferredStartAt: dayAt(2026, 12, 25, 16, 30),
    })
    assert.equal(pref.reason, 'preferred')
    assert.equal(pref.startAt, dayAt(2026, 12, 25, 16, 30))
    assert.equal(pref.endAt, dayAt(2026, 12, 25, 17, 15))

    // Preferred time with conflict shifts to next free slot
    const shifted = findRecommendedSlot(events, today, 60, {
      now,
      preferredStartAt: dayAt(2026, 12, 25, 12, 30),
    })
    assert.equal(shifted.hasConflict, false)
    assert.equal(shifted.startAt, dayAt(2026, 12, 25, 14, 0))
  })

  it('detects conflicts excluding self and flags packed day fallback', () => {
    const today = dayAt(2026, 12, 25, 0, 0)
    const now = dayAt(2026, 12, 25, 22, 0)
    const fullEvent: CalendarEvent = {
      id: 99,
      title: '全天占用',
      type: 'meeting',
      startAt: dayAt(2026, 12, 25, 8, 0),
      endAt: dayAt(2026, 12, 26, 0, 0),
    }

    const fallback = findRecommendedSlot([fullEvent], today, 60, { now })
    assert.equal(fallback.hasConflict, true)
    assert.equal(fallback.conflicts.length, 1)

    const selfExcluded = findConflictingEvents([fullEvent], dayAt(2026, 12, 25, 10, 0), dayAt(2026, 12, 25, 11, 0), 99)
    assert.equal(selfExcluded.length, 0)
  })

  it('generates distinct free slot candidates skipping busy windows', () => {
    const tomorrow = dayAt(2026, 12, 26, 0, 0)
    const now = dayAt(2026, 12, 25, 12, 0)
    const events: CalendarEvent[] = [
      { id: 1, title: '早会', type: 'meeting', startAt: dayAt(2026, 12, 26, 9, 0), endAt: dayAt(2026, 12, 26, 10, 30) },
    ]
    const candidates = findFreeSlotCandidates(events, tomorrow, 60, { now, maxCount: 3 })
    assert.equal(candidates.length, 3)
    assert.equal(candidates[0].startAt, dayAt(2026, 12, 26, 10, 30))
    assert.equal(candidates[1].startAt, dayAt(2026, 12, 26, 11, 30))
    assert.equal(candidates[2].startAt, dayAt(2026, 12, 26, 12, 30))
    assert.equal(clampTaskDurationMin(10), 15)
    assert.equal(clampTaskDurationMin(300), 240)
  })
})
