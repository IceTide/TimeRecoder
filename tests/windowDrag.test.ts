import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  MAIN_WINDOW_DBLCLICK_MAXIMIZE_SELECTOR,
  MAIN_WINDOW_DRAG_ZONE_SELECTOR,
  MAIN_WINDOW_NO_DRAG_SELECTOR,
  resolveMainWindowDragAction,
  type DragTargetLike,
} from '../src/domain/windowDrag'

function makeTarget(matchedSelectors: string[]): DragTargetLike {
  const set = new Set(matchedSelectors)
  return {
    closest(selector: string) {
      const parts = selector.split(',').map((s) => s.trim()).filter(Boolean)
      return parts.some((p) => set.has(p)) ? {} : null
    },
  }
}

test('resolveMainWindowDragAction only triggers on Tauri Windows primary button in drag zones', () => {
  const titlebar = makeTarget(['.win-titlebar-drag'])
  const rail = makeTarget(['.spatial-bar'])
  const header = makeTarget(['.studio-context-bar'])
  const toolbar = makeTarget(['.toolbar'])
  const pageHeader = makeTarget(['.page-header'])
  const analyticsTop = makeTarget(['.analytics-top-bar'])
  const miniTop = makeTarget(['.mini-bar-top'])
  const regularCard = makeTarget(['.card'])

  // Non-Tauri (Electron / web) delegates to CSS -webkit-app-region: drag
  assert.equal(
    resolveMainWindowDragAction(titlebar, { button: 0, detail: 1, isTauriWin: false }),
    'none',
  )
  // Non-primary button or defaultPrevented ignored
  assert.equal(
    resolveMainWindowDragAction(titlebar, { button: 2, detail: 1, isTauriWin: true }),
    'none',
  )
  assert.equal(
    resolveMainWindowDragAction(titlebar, { button: 0, detail: 1, defaultPrevented: true, isTauriWin: true }),
    'none',
  )
  // Outside drag zones ignored
  assert.equal(
    resolveMainWindowDragAction(regularCard, { button: 0, detail: 1, isTauriWin: true }),
    'none',
  )
  assert.equal(
    resolveMainWindowDragAction(null, { button: 0, detail: 1, isTauriWin: true }),
    'none',
  )

  // Single primary click in any drag zone starts native drag
  for (const el of [titlebar, rail, header, toolbar, pageHeader, analyticsTop, miniTop]) {
    assert.equal(
      resolveMainWindowDragAction(el, { button: 0, detail: 1, isTauriWin: true }),
      'drag',
    )
  }

  // Double-click toggles maximize only on top header/titlebar zones, not sidebar or mini bar
  for (const el of [titlebar, header, toolbar, pageHeader, analyticsTop]) {
    assert.equal(
      resolveMainWindowDragAction(el, { button: 0, detail: 2, isTauriWin: true }),
      'toggle-maximize',
    )
  }
  assert.equal(
    resolveMainWindowDragAction(rail, { button: 0, detail: 2, isTauriWin: true }),
    'none',
  )
  assert.equal(
    resolveMainWindowDragAction(miniTop, { button: 0, detail: 2, isTauriWin: true }),
    'none',
  )
})

test('resolveMainWindowDragAction skips interactive descendants inside drag zones', () => {
  const interactiveInsideDrag = [
    makeTarget(['.spatial-bar', 'button']),
    makeTarget(['.spatial-bar', '.spatial-nav-dock']),
    makeTarget(['.spatial-bar', '.spatial-popover']),
    makeTarget(['.studio-context-bar', 'button']),
    makeTarget(['.toolbar', 'input']),
    makeTarget(['.toolbar', '.segmented']),
    makeTarget(['.page-header', '.chip']),
    makeTarget(['.analytics-top-bar', 'a']),
    makeTarget(['.mini-bar-top', '[role="button"]']),
    makeTarget(['.win-titlebar-drag', '[data-no-drag]']),
  ]

  for (const el of interactiveInsideDrag) {
    assert.equal(
      resolveMainWindowDragAction(el, { button: 0, detail: 1, isTauriWin: true }),
      'none',
    )
    assert.equal(
      resolveMainWindowDragAction(el, { button: 0, detail: 2, isTauriWin: true }),
      'none',
    )
  }

  assert.ok(MAIN_WINDOW_DRAG_ZONE_SELECTOR.includes('.spatial-bar'))
  assert.ok(MAIN_WINDOW_NO_DRAG_SELECTOR.includes('.spatial-nav-dock'))
  assert.ok(MAIN_WINDOW_DBLCLICK_MAXIMIZE_SELECTOR.includes('.win-titlebar-drag'))
})

test('Tauri Windows CSS neutralizes -webkit-app-region: drag and pauses infinite animations when hidden', () => {
  const layoutCss = readFileSync(resolve(process.cwd(), 'src/styles/layout.css'), 'utf8')
  const pagesCss = readFileSync(resolve(process.cwd(), 'src/styles/pages.css'), 'utf8')
  const combined = `${layoutCss}\n${pagesCss}`

  // Every main-window drag container must be neutralized under [data-tauri-win='1']
  // so WebView2 never decomposes complex DOM trees into dozens of Chrome_WidgetWin_0 HWNDs.
  const requiredDisabledSelectors = [
    '.win-titlebar-drag',
    '.spatial-bar',
    '.page-header',
    '.mini-bar-top',
    '.studio-context-bar',
    '.toolbar',
    '.analytics-top-bar',
  ]
  for (const sel of requiredDisabledSelectors) {
    const escaped = sel.replace('.', '\\.')
    const pattern = new RegExp(`\\[data-tauri-win='1'\\]\\s+${escaped}[^{]*\\{[^}]*-webkit-app-region:\\s*no-drag`, 's')
    assert.match(
      combined,
      pattern,
      `expected [data-tauri-win='1'] ${sel} to neutralize -webkit-app-region: drag`,
    )
  }

  // Hidden/minimized main window must pause infinite CSS animations
  assert.match(
    combined,
    /html\[data-win-hidden='1'\]/,
    'expected html[data-win-hidden=\'1\'] rule to pause infinite CSS animations while minimized/hidden',
  )
})
