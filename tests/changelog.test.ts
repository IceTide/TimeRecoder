import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  APP_FALLBACK_VERSION,
  compareSemver,
  getReleaseNoteForVersion,
  normalizeVersion,
  shouldShowWhatsNew,
} from '../src/domain/changelog'

describe('changelog helpers', () => {
  it('normalizes version strings', () => {
    assert.equal(normalizeVersion('v1.0.4'), '1.0.4')
    assert.equal(normalizeVersion(' V1.0.3 '), '1.0.3')
    assert.equal(normalizeVersion(null), '')
    assert.equal(normalizeVersion(undefined), '')
  })

  it('compares semantic versions numerically', () => {
    assert.equal(compareSemver('1.0.4', '1.0.3'), 1)
    assert.equal(compareSemver('1.0.10', '1.0.4'), 1)
    assert.equal(compareSemver('v1.0.4', '1.0.4'), 0)
    assert.equal(compareSemver('1.0.3', '1.0.4'), -1)
    assert.equal(compareSemver('2.0.0', '1.9.9'), 1)
    assert.equal(compareSemver('1.1', '1.0.9'), 1)
  })

  it('determines when to show the What\'s New modal', () => {
    assert.equal(shouldShowWhatsNew('1.0.4', undefined), true)
    assert.equal(shouldShowWhatsNew('1.0.4', null), true)
    assert.equal(shouldShowWhatsNew('1.0.4', ''), true)
    assert.equal(shouldShowWhatsNew('1.0.4', '1.0.3'), true)
    assert.equal(shouldShowWhatsNew('1.0.4', 'v1.0.3'), true)
    assert.equal(shouldShowWhatsNew('1.0.4', '1.0.4'), false)
    assert.equal(shouldShowWhatsNew('1.0.4', '1.0.5'), false)
    assert.equal(shouldShowWhatsNew('invalid', '1.0.3'), false)
  })

  it('returns release notes for the current version with safe fallback', () => {
    const note = getReleaseNoteForVersion('v1.0.5')
    assert.equal(note.version, APP_FALLBACK_VERSION)
    assert.equal(note.highlights.length, 4)
    assert.ok(note.improvements.length >= 3)
    const prev = getReleaseNoteForVersion('1.0.4')
    assert.equal(prev.version, '1.0.4')
    const fallback = getReleaseNoteForVersion('9.9.9')
    assert.equal(fallback.version, APP_FALLBACK_VERSION)
  })
})
