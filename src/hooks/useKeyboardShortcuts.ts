import { useEffect } from 'react'
import { useStore } from '../store/useStore'
import { useUIStore } from '../store/useUIStore'
import { showToast } from '../store/useToastStore'

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  const tag = el.tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable
}

export function useKeyboardShortcuts() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ui = useUIStore.getState()
      const mod = e.ctrlKey || e.metaKey

      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        ui.setCommandPaletteOpen(!ui.commandPaletteOpen)
        return
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        void ui.toggleFloating()
        return
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'l' && !window.electronAPI?.isTauri) {
        e.preventDefault()
        const s = useStore.getState()
        const next = !s.settings.floatingLocked
        void s.updateSettings({ floatingLocked: next })
        showToast(
          next
            ? '悬浮窗已锁定（鼠标穿透），按 Ctrl+Shift+L 可随时解锁'
            : '悬浮窗已解锁',
          { variant: 'info' },
        )
        return
      }
      if (mod && e.key === ',') {
        e.preventDefault()
        ui.navigate({ type: 'settings' })
        return
      }
      if (mod && e.key === '\\') {
        e.preventDefault()
        ui.toggleSidebar()
        return
      }
      if (mod && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault()
        if (e.key === '1') ui.navigate({ type: 'focus' })
        else if (e.key === '2') ui.navigate({ type: 'schedule' })
        else if (e.key === '3') ui.navigate({ type: 'todo' })
        else ui.navigate({ type: 'analytics', tab: 'overview' })
        return
      }
      if (e.key === '?' && !mod && !isTypingTarget(e.target)) {
        e.preventDefault()
        ui.setShortcutsOpen(!ui.shortcutsOpen)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
