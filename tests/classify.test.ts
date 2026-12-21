import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyWindow, DEFAULT_AUTO_RULES, isSelfWindow } from '../src/domain/classify'
import { extractKeyword, learnRules, sanitizeCorrections } from '../src/domain/smartClassify'

test('classifyWindow respects scope priority and fallback', () => {
  assert.equal(classifyWindow('Code', 'app.tsx - TimeRecoder', DEFAULT_AUTO_RULES), 'focus')
  assert.equal(classifyWindow('chrome', 'GitHub - Pull Requests', DEFAULT_AUTO_RULES), 'focus')
  assert.equal(classifyWindow('chrome', 'Random Documentation', DEFAULT_AUTO_RULES), 'learning')
  assert.equal(classifyWindow('Feishu', '项目周会', DEFAULT_AUTO_RULES), 'meeting')
  assert.equal(classifyWindow('UnknownApp', 'Untitled', DEFAULT_AUTO_RULES), 'other')
})

test('isSelfWindow matches TimeRecoder without blocking other Electron apps', () => {
  assert.equal(isSelfWindow('TimeRecoder', 'Focus'), true)
  assert.equal(isSelfWindow('electron', 'TimeRecoder'), true)
  assert.equal(isSelfWindow('electron', 'Slack - Workspace'), false)
})

test('smartClassify learns rule after threshold corrections and filters stopwords', () => {
  const base = [
    { app: 'chrome', title: 'Excalidraw - Architecture Diagram', fromCategory: 'learning' as const, toCategory: 'focus' as const, at: 100 },
    { app: 'chrome', title: 'Excalidraw - Flow Chart', fromCategory: 'learning' as const, toCategory: 'focus' as const, at: 200 },
    { app: 'chrome', title: 'New Tab', fromCategory: 'learning' as const, toCategory: 'other' as const, at: 300 },
  ]
  const clean = sanitizeCorrections(base)
  assert.equal(clean.length, 3)

  const kw = extractKeyword('chrome', 'Excalidraw - Architecture Diagram')
  assert.equal(kw?.scope, 'title')
  assert.equal(kw?.keyword, 'architecture')

  const learned = learnRules([
    { app: 'chrome', title: 'Figma - Home', fromCategory: 'learning', toCategory: 'focus', at: 10 },
    { app: 'chrome', title: 'Figma - UI', fromCategory: 'learning', toCategory: 'focus', at: 20 },
  ])
  assert.ok(learned.length >= 1)
  assert.equal(learned[0].keyword, 'figma')
  assert.equal(learned[0].category, 'focus')
  assert.equal(learned[0].hits, 2)
})
