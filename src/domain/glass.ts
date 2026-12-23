export const MIN_GLASS_OPACITY = 25
export const MAX_GLASS_OPACITY = 92
export const DEFAULT_GLASS_OPACITY = 60

export function clampGlassOpacity(value: unknown, fallback = DEFAULT_GLASS_OPACITY): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(MIN_GLASS_OPACITY, Math.min(MAX_GLASS_OPACITY, Math.round(n)))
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
