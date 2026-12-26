import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampFloatingOpacity,
  clampFloatingScale,
  clampGlassOpacity,
  computeFloatingAlphaTokens,
  computeGlassAlphaTokens,
  DEFAULT_FLOATING_OPACITY,
  DEFAULT_FLOATING_SCALE,
  DEFAULT_GLASS_OPACITY,
  MAX_FLOATING_OPACITY,
  MAX_FLOATING_SCALE,
  MAX_GLASS_OPACITY,
  MIN_FLOATING_OPACITY,
  MIN_FLOATING_SCALE,
  MIN_GLASS_OPACITY,
} from '../src/domain/glass'

test('clampGlassOpacity clamps bounds, rounds, and falls back safely', () => {
  assert.equal(clampGlassOpacity(undefined), DEFAULT_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(null), DEFAULT_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(''), DEFAULT_GLASS_OPACITY)
  assert.equal(clampGlassOpacity(false), DEFAULT_GLASS_OPACITY)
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

test('clampFloatingOpacity, clampFloatingScale and computeFloatingAlphaTokens stay bounded', () => {
  assert.equal(clampFloatingOpacity(undefined), DEFAULT_FLOATING_OPACITY)
  assert.equal(clampFloatingOpacity(null), DEFAULT_FLOATING_OPACITY)
  assert.equal(clampFloatingOpacity(''), DEFAULT_FLOATING_OPACITY)
  assert.equal(clampFloatingOpacity(5), MIN_FLOATING_OPACITY)
  assert.equal(clampFloatingOpacity(150), MAX_FLOATING_OPACITY)
  assert.equal(clampFloatingOpacity(62.4), 62)

  assert.equal(clampFloatingScale(undefined), DEFAULT_FLOATING_SCALE)
  assert.equal(clampFloatingScale(null), DEFAULT_FLOATING_SCALE)
  assert.equal(clampFloatingScale('   '), DEFAULT_FLOATING_SCALE)
  assert.equal(clampFloatingScale(50), MIN_FLOATING_SCALE)
  assert.equal(clampFloatingScale(180), MAX_FLOATING_SCALE)
  assert.equal(clampFloatingScale(114.6), 115)

  assert.deepEqual(computeFloatingAlphaTokens(20), { floatDark: '0.18', floatLight: '0.16' })
  assert.deepEqual(computeFloatingAlphaTokens(100), { floatDark: '0.98', floatLight: '0.98' })
})
