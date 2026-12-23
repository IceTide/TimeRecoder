import type { MediaStatePayload } from '../types'

export const EMPTY_MEDIA_STATE: MediaStatePayload = {
  supported: false,
  hasSession: false,
  playing: false,
  status: 'idle',
  title: '',
  artist: '',
  album: '',
  sourceAppId: '',
  sourceAppName: '',
  thumbnail: null,
  positionSec: 0,
  durationSec: 0,
  sampledAtMs: 0,
  canPlayPause: false,
  canNext: false,
  canPrevious: false,
  sessions: [],
}

export function calcInterpolatedPosition(state: MediaStatePayload, nowMs: number): number {
  if (!state.hasSession || !Number.isFinite(state.durationSec) || state.durationSec <= 0) {
    return 0
  }
  const base = Number.isFinite(state.positionSec) ? Math.max(0, state.positionSec) : 0
  if (!state.playing || !Number.isFinite(state.sampledAtMs) || state.sampledAtMs <= 0) {
    return Math.min(state.durationSec, base)
  }
  const deltaSec = Math.max(0, (nowMs - state.sampledAtMs) / 1000)
  return Math.min(state.durationSec, base + deltaSec)
}

export function fmtMediaTime(sec: number): string {
  const safe = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatMediaSubtitle(artist: string, album: string, sourceAppName: string): string {
  const a = artist.trim()
  const al = album.trim()
  const src = sourceAppName.trim()
  if (a && al && al.toLowerCase() !== a.toLowerCase()) {
    return `${a} · ${al}`
  }
  if (a) return a
  if (al) return al
  return src || '系统媒体'
}
