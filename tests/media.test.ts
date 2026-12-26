import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calcInterpolatedPosition,
  EMPTY_MEDIA_STATE,
  fmtMediaTime,
  formatMediaSubtitle,
} from '../src/domain/media'
import { buildEngineContextPayload, DEFAULT_SETTINGS } from '../src/store/useStore'

test('calcInterpolatedPosition interpolates timeline only when playing', () => {
  const playing = {
    ...EMPTY_MEDIA_STATE,
    supported: true,
    hasSession: true,
    playing: true,
    status: 'playing' as const,
    positionSec: 40,
    durationSec: 200,
    sampledAtMs: 10_000,
  }
  assert.ok(Math.abs(calcInterpolatedPosition(playing, 15_500) - 45.5) < 0.001)
  assert.equal(calcInterpolatedPosition(playing, 500_000), 200)
  assert.equal(calcInterpolatedPosition(playing, 8_000), 40)

  const paused = { ...playing, playing: false, status: 'paused' as const }
  assert.equal(calcInterpolatedPosition(paused, 25_000), 40)

  const noDuration = { ...playing, durationSec: 0 }
  assert.equal(calcInterpolatedPosition(noDuration, 15_000), 0)
})

test('fmtMediaTime formats timestamps cleanly', () => {
  assert.equal(fmtMediaTime(0), '0:00')
  assert.equal(fmtMediaTime(-5), '0:00')
  assert.equal(fmtMediaTime(65), '1:05')
  assert.equal(fmtMediaTime(3661), '1:01:01')
})

test('formatMediaSubtitle handles graceful fallbacks', () => {
  assert.equal(formatMediaSubtitle('周杰伦', '叶惠美', '网易云音乐'), '周杰伦 · 叶惠美')
  assert.equal(formatMediaSubtitle('Artist', 'artist', 'Spotify'), 'Artist')
  assert.equal(formatMediaSubtitle('', 'Album Only', 'QQ音乐'), 'Album Only')
  assert.equal(formatMediaSubtitle('', '', 'Edge'), 'Edge')
  assert.equal(formatMediaSubtitle('', '', ''), '系统媒体')
})

test('autoPauseMediaOnFocus defaults to false and syncs into engine context', () => {
  assert.equal(DEFAULT_SETTINGS.autoPauseMediaOnFocus, false)

  const baseState = {
    settings: DEFAULT_SETTINGS,
    tasks: [],
    projects: [],
    events: [],
    entries: [],
    sessions: [],
  }
  assert.equal(buildEngineContextPayload(baseState).settings.autoPauseMediaOnFocus, false)

  const enabledPayload = buildEngineContextPayload({
    ...baseState,
    settings: { ...DEFAULT_SETTINGS, autoPauseMediaOnFocus: true },
  })
  assert.equal(enabledPayload.settings.autoPauseMediaOnFocus, true)
})
