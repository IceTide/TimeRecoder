import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { selectFloatingSchedule } from '../src/domain/floatingSchedule.ts'
import type { CalendarEvent } from '../src/types/index.ts'

describe('floatingSchedule helpers', () => {
  it('filters to today, sorts chronologically, marks live/past, and prioritizes upcoming when truncated', () => {
    const base = new Date(2026, 11, 25, 0, 0, 0, 0).getTime()
    const at = (h: number, m = 0) => base + (h * 60 + m) * 60_000
    const now = at(14, 15)

    const events: CalendarEvent[] = [
      { id: 1, title: '昨天会议', type: 'meeting', startAt: at(-10), endAt: at(-9) },
      { id: 2, title: '早间晨会', type: 'meeting', startAt: at(9), endAt: at(9, 30) },
      { id: 3, title: '上午编码', type: 'task', startAt: at(10), endAt: at(11, 30), taskId: 11 },
      { id: 4, title: '午后评审', type: 'task', startAt: at(14), endAt: at(15), taskId: 12 },
      { id: 5, title: '下午茶歇', type: 'break', startAt: at(16), endAt: at(16, 15) },
      { id: 6, title: '晚间复盘', type: 'personal', startAt: at(20), endAt: at(21) },
      { id: 7, title: '明日规划', type: 'task', startAt: at(34), endAt: at(35) },
    ]

    const all = selectFloatingSchedule(events, now, 25, 8)
    assert.equal(all.totalCount, 5)
    assert.deepEqual(all.items.map((e) => e.id), [2, 3, 4, 5, 6])
    assert.equal(all.items[0].isPast, true)
    assert.equal(all.items[2].isLive, true)
    assert.equal(all.items[2].plannedMin, 45)
    assert.equal(all.items[3].isPast, false)
    assert.equal(all.items[3].plannedMin, 15)

    // When truncated to 4, drops oldest past event (id 2) and keeps latest past (id 3) + live/upcoming (4, 5, 6)
    const limited = selectFloatingSchedule(events, now, 25, 4)
    assert.equal(limited.totalCount, 5)
    assert.deepEqual(limited.items.map((e) => e.id), [3, 4, 5, 6])
  })
})
