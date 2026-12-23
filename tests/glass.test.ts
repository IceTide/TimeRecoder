import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampGlassOpacity,
  computeGlassAlphaTokens,
  DEFAULT_GLASS_OPACITY,
  MAX_GLASS_OPACITY,
  MIN_GLASS_OPACITY,
} from '../src/domain/glass'

test('clampGlassOpacity clamps bounds, rounds, and falls back safely', () => {
  assert.equal(clampGlassOpacity(undefined), DEFAULT_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(NaN), DEFAULT_GLASS_OPACITY)
  assert.equal(clampGlassOpacity('abc', 70), 70)
  assert.equal(clampGlassOpacity(10), MIN_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(99), MAX_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(47.6), 48)
  assert.equal(clampGlassOpacity('55'), 55)
})

test('computeGlassAlphaTokens preserves defaults at 60% and stays bounded at extremes', () => {
  assert.deepEqual(computeGlassAlphaTokens(60), {
    base: '0.60',
    hero: '0.64',
    strong: '0.82',
    topbar: '0.72',
    resize: '0.78',
    floatDark: '0.76',
    floatLight: '0.72',
  })

  const low = computeGlassAlphaTokens(25)
  assert.equal(low.base, '0.25')
  assert.equal(low.hero, '0.29')
  assert.equal(low.strong, '0.47')
  assert.equal(low.topbar, '0.37')
  assert.equal(low.resize, '0.43')
  assert.equal(low.floatDark, '0.41')
  assert.equal(low.floatLight, '0.37')

  const high = computeGlassAlphaTokens(92)
  for (const val of Object.values(high)) {
    assert.ok(Number(val) <= 0.96, `expected ${val} <= 0.96`)
    assert.ok(Number(val) >= 0.15, `expected ${val} >= 0.15`)
  }
})
