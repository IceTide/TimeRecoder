export interface DragTargetLike {
  closest(selector: string): unknown | null
}

export interface DragEventLike {
  button: number
  detail: number
  defaultPrevented?: boolean
  isTauriWin: boolean
}

export type MainWindowDragAction = 'none' | 'drag' | 'toggle-maximize'

export const MAIN_WINDOW_DRAG_ZONE_SELECTOR = [
  '.win-titlebar-drag',
  '.spatial-bar',
  '.page-header',
  '.studio-context-bar',
  '.toolbar',
  '.analytics-top-bar',
  '.mini-bar-top',
].join(', ')

export const MAIN_WINDOW_NO_DRAG_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="menuitem"]',
  '.segmented',
  '.chip',
  '.spatial-nav-dock',
  '.spatial-popover',
  '[data-no-drag]',
].join(', ')

export const MAIN_WINDOW_DBLCLICK_MAXIMIZE_SELECTOR = [
  '.win-titlebar-drag',
  '.page-header',
  '.studio-context-bar',
  '.toolbar',
  '.analytics-top-bar',
].join(', ')

export function resolveMainWindowDragAction(
  target: DragTargetLike | null,
  evt: DragEventLike,
): MainWindowDragAction {
  if (!evt.isTauriWin || evt.button !== 0 || evt.defaultPrevented || !target) {
    return 'none'
  }
  if (!target.closest(MAIN_WINDOW_DRAG_ZONE_SELECTOR)) {
    return 'none'
  }
  if (target.closest(MAIN_WINDOW_NO_DRAG_SELECTOR)) {
    return 'none'
  }
  if (evt.detail === 2) {
    return target.closest(MAIN_WINDOW_DBLCLICK_MAXIMIZE_SELECTOR) ? 'toggle-maximize' : 'none'
  }
  return evt.detail === 1 ? 'drag' : 'none'
}
