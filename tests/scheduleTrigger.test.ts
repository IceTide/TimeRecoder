import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calcCenteredSlotStartMin,
  calcEventFocusMinutes,
  eventTriggerKey,
  findDueScheduleEvent,
  formatScheduleQuickDuration,
  isScheduleEventAlreadyActive,
  shouldAutoStartSchedule,
} from '../src/domain/scheduleTrigger'
import type { CalendarEvent } from '../src/types'

const MIN = 60_000

function mkEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 1,
    title: '深度开发',
    startAt: 100 * MIN,
    endAt: 145 * MIN,
    type: 'task',
    ...overrides,
  }
}

test('calcEventFocusMinutes uses planned duration for upcoming and remaining for live events', () => {
  const ev = mkEvent({ startAt: 100 * MIN, endAt: 145 * MIN })
  assert.equal(calcEventFocusMinutes(ev, 90 * MIN, 25), 45)
  assert.equal(calcEventFocusMinutes(ev, 115 * MIN, 25), 30)
  // Full [1, 1440] range preserves exact schedule durations
  assert.equal(calcEventFocusMinutes(mkEvent({ startAt: 100 * MIN, endAt: 102 * MIN }), 90 * MIN, 25), 2)
  assert.equal(calcEventFocusMinutes(mkEvent({ startAt: 100 * MIN, endAt: 500 * MIN }), 90 * MIN, 25), 400)
  assert.equal(calcEventFocusMinutes(mkEvent({ startAt: 100 * MIN, endAt: 2100 * MIN }), 90 * MIN, 25), 1440)
  // Invalid bounds fall back safely
  assert.equal(calcEventFocusMinutes(mkEvent({ startAt: 100 * MIN, endAt: 100 * MIN }), 90 * MIN, 30), 30)
  assert.equal(calcEventFocusMinutes(mkEvent({ startAt: 100 * MIN, endAt: 80 * MIN }), 90 * MIN, 0), 25)
})

test('formatScheduleQuickDuration keeps labels compact for floating pill CTA', () => {
  assert.equal(formatScheduleQuickDuration(3), '3m')
  assert.equal(formatScheduleQuickDuration(60), '60m')
  assert.equal(formatScheduleQuickDuration(90), '90m')
  assert.equal(formatScheduleQuickDuration(105), '1h45m')
  assert.equal(formatScheduleQuickDuration(120), '2h')
  assert.equal(formatScheduleQuickDuration(150), '2h30m')
  assert.equal(formatScheduleQuickDuration(0), '1m')
})

test('findDueScheduleEvent matches due events, respects window, handled, snooze, and startAt changes', () => {
  const ev = mkEvent({ id: 7, startAt: 100 * MIN, endAt: 150 * MIN })
  const key = eventTriggerKey(ev)
  const handled = new Set<string>()
  const snoozed = new Map<string, number>()

  // Before start -> null
  assert.equal(findDueScheduleEvent([ev], 99 * MIN, handled, snoozed), null)
  // On time -> match
  assert.equal(findDueScheduleEvent([ev], 100 * MIN, handled, snoozed)?.id, 7)
  // Past 3m trigger window -> null
  assert.equal(findDueScheduleEvent([ev], 104 * MIN, handled, snoozed), null)
  // Ends within 60s -> skipped
  const endingSoon = mkEvent({ id: 8, startAt: 100 * MIN, endAt: 100.5 * MIN })
  assert.equal(findDueScheduleEvent([endingSoon], 100 * MIN, handled, snoozed), null)

  // Handled -> skipped
  handled.add(key)
  assert.equal(findDueScheduleEvent([ev], 100 * MIN, handled, snoozed), null)

  // Moving startAt generates a new key and re-triggers
  const moved = mkEvent({ id: 7, startAt: 110 * MIN, endAt: 160 * MIN })
  assert.notEqual(eventTriggerKey(moved), key)
  assert.equal(findDueScheduleEvent([moved], 110 * MIN, handled, snoozed)?.id, 7)

  // Snooze overrides triggerAt
  handled.delete(key)
  snoozed.set(key, 112 * MIN)
  assert.equal(findDueScheduleEvent([ev], 101 * MIN, handled, snoozed), null)
  assert.equal(findDueScheduleEvent([ev], 112 * MIN, handled, snoozed)?.id, 7)
})

test('shouldAutoStartSchedule enforces all guardrails strictly', () => {
  const base = { autoStartEnabled: true, hasActiveFocus: false, hasActiveBreak: false, isIdleAfk: false }
  assert.equal(shouldAutoStartSchedule({ type: 'task' }, base), true)
  assert.equal(shouldAutoStartSchedule({ type: 'meeting' }, base), false)
  assert.equal(shouldAutoStartSchedule({ type: 'break' }, base), false)
  assert.equal(shouldAutoStartSchedule({ type: 'personal' }, base), false)
  assert.equal(shouldAutoStartSchedule({ type: 'task' }, { ...base, autoStartEnabled: false }), false)
  assert.equal(shouldAutoStartSchedule({ type: 'task' }, { ...base, hasActiveFocus: true }), false)
  assert.equal(shouldAutoStartSchedule({ type: 'task' }, { ...base, hasActiveBreak: true }), false)
  assert.equal(shouldAutoStartSchedule({ type: 'task' }, { ...base, isIdleAfk: true }), false)
})

test('calcCenteredSlotStartMin centers default slot vertically on cursor and clamps bounds', () => {
  const pxPerMin = 52 / 60
  // Cursor at 19:45 -> 60m slot centered is 19:15–20:15
  assert.equal(calcCenteredSlotStartMin((19 * 60 + 45) * pxPerMin, pxPerMin, 60, 15), 19 * 60 + 15)
  // Cursor at 19:30 -> 60m slot centered is 19:00–20:00
  assert.equal(calcCenteredSlotStartMin((19 * 60 + 30) * pxPerMin, pxPerMin, 60, 15), 19 * 60)
  // Rounding symmetry near 15m boundary: 19:38 -> 19:15, 19:37 -> 19:00
  assert.equal(calcCenteredSlotStartMin((19 * 60 + 38) * pxPerMin, pxPerMin, 60, 15), 19 * 60 + 15)
  assert.equal(calcCenteredSlotStartMin((19 * 60 + 37) * pxPerMin, pxPerMin, 60, 15), 19 * 60)
  // Clamp top and bottom
  assert.equal(calcCenteredSlotStartMin(5 * pxPerMin, pxPerMin, 60, 15), 0)
  assert.equal(calcCenteredSlotStartMin(-20, pxPerMin, 60, 15), 0)
  assert.equal(calcCenteredSlotStartMin((23 * 60 + 55) * pxPerMin, pxPerMin, 60, 15), 23 * 60)
  assert.equal(calcCenteredSlotStartMin(9999, pxPerMin, 60, 15), 23 * 60)
  // Invalid inputs return 0 safely
  assert.equal(calcCenteredSlotStartMin(100, 0, 60, 15), 0)
  assert.equal(calcCenteredSlotStartMin(NaN, pxPerMin, 60, 15), 0)
  assert.equal(calcCenteredSlotStartMin(100, -1, 60, 15), 0)
})

test('isScheduleEventAlreadyActive suppresses redundant prompts for active focus tasks, titles, and breaks', () => {
  const focus = { taskId: 7, taskIds: [7, 8], customLabel: 'TR调整外观' }
  const tasks = [{ id: 7, title: '主任务' }, { id: 8, title: '并行任务' }]

  assert.equal(isScheduleEventAlreadyActive(mkEvent({ taskId: 8, title: '任意' }), focus, false, tasks), true)
  assert.equal(isScheduleEventAlreadyActive(mkEvent({ taskId: undefined, title: 'TR调整外观' }), focus, false, tasks), true)
  assert.equal(isScheduleEventAlreadyActive(mkEvent({ taskId: undefined, title: '并行任务' }), focus, false, tasks), true)
  assert.equal(isScheduleEventAlreadyActive(mkEvent({ taskId: 99, title: '另一件事' }), focus, false, tasks), false)
  assert.equal(isScheduleEventAlreadyActive(mkEvent({ type: 'break', title: '午休' }), null, true, tasks), true)
  assert.equal(isScheduleEventAlreadyActive(mkEvent({ type: 'break', title: '午休' }), focus, false, tasks), false)
})
