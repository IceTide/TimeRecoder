export const MIN_GLASS_OPACITY = 25
export const MAX_GLASS_OPACITY = 92
export const DEFAULT_GLASS_OPACITY = 60

export const MIN_FLOATING_OPACITY = 20
export const MAX_FLOATING_OPACITY = 100
export const DEFAULT_FLOATING_OPACITY = 76

export const MIN_FLOATING_SCALE = 80
export const MAX_FLOATING_SCALE = 135
export const DEFAULT_FLOATING_SCALE = 100

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }
  return null
}

export function clampGlassOpacity(value: unknown, fallback = DEFAULT_GLASS_OPACITY): number {
  const n = parseFiniteNumber(value)
  if (n === null) return fallback
  return Math.max(MIN_GLASS_OPACITY, Math.min(MAX_GLASS_OPACITY, Math.round(n)))
}

export function clampFloatingOpacity(value: unknown, fallback = DEFAULT_FLOATING_OPACITY): number {
  const n = parseFiniteNumber(value)
  if (n === null) return fallback
  return Math.max(MIN_FLOATING_OPACITY, Math.min(MAX_FLOATING_OPACITY, Math.round(n)))
}

export function clampFloatingScale(value: unknown, fallback = DEFAULT_FLOATING_SCALE): number {
  const n = parseFiniteNumber(value)
  if (n === null) return fallback
  return Math.max(MIN_FLOATING_SCALE, Math.min(MAX_FLOATING_SCALE, Math.round(n)))
}

export interface GlassAlphaTokens {
  base: string
  hero: string
  strong: string
  topbar: string
  resize: string
  floatDark: string
  floatLight: string
}

export function computeGlassAlphaTokens(opacityPct: number): GlassAlphaTokens {
  const pct = clampGlassOpacity(opacityPct)
  const a = pct / 100
  const fmt = (v: number) => Math.min(0.96, Math.max(0.15, v)).toFixed(2)
  return {
    base: fmt(a),
    hero: fmt(a + 0.04),
    strong: fmt(a + 0.22),
    topbar: fmt(a + 0.12),
    resize: fmt(Math.min(0.95, a + 0.18)),
    floatDark: fmt(a + 0.16),
    floatLight: fmt(a + 0.12),
  }
}

export function computeFloatingAlphaTokens(opacityPct: number): { floatDark: string; floatLight: string } {
  const pct = clampFloatingOpacity(opacityPct)
  const ratio = (pct - MIN_FLOATING_OPACITY) / (MAX_FLOATING_OPACITY - MIN_FLOATING_OPACITY)
  const fmt = (v: number) => Math.min(0.98, Math.max(0.14, v)).toFixed(2)
  return {
    floatDark: fmt(0.18 + ratio * 0.80),
    floatLight: fmt(0.16 + ratio * 0.82),
  }
}

export function applyGlassOpacityToDom(opacityPct: number): number {
  const clamped = clampGlassOpacity(opacityPct)
  if (typeof document !== 'undefined') {
    const t = computeGlassAlphaTokens(clamped)
    const style = document.documentElement.style
    style.setProperty('--glass-alpha', t.base)
    style.setProperty('--glass-alpha-hero', t.hero)
    style.setProperty('--glass-alpha-strong', t.strong)
    style.setProperty('--glass-alpha-topbar', t.topbar)
    style.setProperty('--glass-alpha-resize', t.resize)
    style.setProperty('--glass-alpha-float-dark', t.floatDark)
    style.setProperty('--glass-alpha-float-light', t.floatLight)
  }
  return clamped
}

export function applyFloatingOpacityToDom(opacityPct: number): number {
  const clamped = clampFloatingOpacity(opacityPct)
  if (typeof document !== 'undefined') {
    const t = computeFloatingAlphaTokens(clamped)
    const style = document.documentElement.style
    style.setProperty('--glass-alpha-float-dark', t.floatDark)
    style.setProperty('--glass-alpha-float-light', t.floatLight)
  }
  return clamped
}
