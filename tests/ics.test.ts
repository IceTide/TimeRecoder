import test from 'node:test'
import assert from 'node:assert/strict'
import { eventIdentity, eventsToIcs, parseIcs } from '../src/domain/ics'

test('eventsToIcs and parseIcs round-trip basic events', () => {
  const startAt = new Date(2026, 11, 20, 10, 0, 0).getTime()
  const endAt = new Date(2026, 11, 20, 11, 30, 0).getTime()
  const original = [{ id: 1, title: '产品评审, 含备注', startAt, endAt, type: 'meeting' as const, note: '带原型稿' }]

  const ics = eventsToIcs(original)
  const parsed = parseIcs(ics)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].title, original[0].title)
  assert.equal(parsed[0].type, 'meeting')
  assert.equal(eventIdentity(parsed[0]), eventIdentity(original[0]))
})

test('parseIcs expands DAILY RRULE with COUNT', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'DTSTART:20261220T090000',
    'DTEND:20261220T093000',
    'SUMMARY:每日站会',
    'RRULE:FREQ=DAILY;COUNT=3',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const parsed = parseIcs(raw)
  assert.equal(parsed.length, 3)
  assert.equal(parsed[0].type, 'meeting')
})
