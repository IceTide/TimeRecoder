import { lazy, Suspense, useEffect } from 'react'
import { Minus, Square, X } from 'lucide-react'
import ErrorBoundary from './components/ErrorBoundary'
import AmbientCanvas from './components/AmbientCanvas'
import SpatialBar from './components/SpatialBar'
import ToastContainer from './components/ToastContainer'
import FocusPage from './pages/FocusPage'
import { useGlobalTimers } from './hooks/useGlobalTimers'
import { useFocusGuard } from './hooks/useFocusGuard'
import { useObsidianAutoWrite } from './hooks/useObsidianLog'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useStore } from './store/useStore'
import { useUIStore } from './store/useUIStore'
import { resolveMainWindowDragAction } from './domain/windowDrag'

const SchedulePage = lazy(() => import('./pages/SchedulePage'))
const TodoPage = lazy(() => import('./pages/TodoPage'))
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'))
const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const MiniFocusBar = lazy(() => import('./components/MiniFocusBar'))
const FloatingWidget = lazy(() => import('./components/FloatingWidget'))
const StandaloneFloatingWidget = lazy(() =>
  import('./components/FloatingShell').then((m) => ({ default: m.StandaloneFloatingWidget })),
)
const ProjectModal = lazy(() => import('./components/ProjectModal'))
const CommandPalette = lazy(() => import('./components/CommandPalette'))
const ShortcutsModal = lazy(() => import('./components/ShortcutsModal'))
const WhatsNewModal = lazy(() => import('./components/WhatsNewModal'))

const isFloatingWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'floating'

function AppContent() {
  const loadAll = useStore((s) => s.loadAll)
  const loaded = useStore((s) => s.loaded)
  const route = useUIStore((s) => s.route)
  const miniMode = useUIStore((s) => s.miniMode)
  const floatingPreviewOpen = useUIStore((s) => s.floatingPreviewOpen)
  const editingProjectId = useUIStore((s) => s.editingProjectId)
  const commandPaletteOpen = useUIStore((s) => s.commandPaletteOpen)
  const shortcutsOpen = useUIStore((s) => s.shortcutsOpen)
  const whatsNewOpen = useUIStore((s) => s.whatsNewOpen)

  useEffect(() => {
    const plat = window.electronAPI?.platform
    if (plat === 'win32') {
      document.documentElement.dataset.electronWin = '1'
      if (window.electronAPI?.isTauri) document.documentElement.dataset.tauriWin = '1'
    } else if (plat === 'darwin') {
      document.documentElement.dataset.electronMac = '1'
    }
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    const isTauriWin = Boolean(
      window.electronAPI?.isTauri && window.electronAPI?.platform === 'win32',
    )
    if (!isTauriWin) return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null
      const action = resolveMainWindowDragAction(target, {
        button: e.button,
        detail: e.detail,
        defaultPrevented: e.defaultPrevented,
        isTauriWin: true,
      })
      if (action === 'drag') {
        window.electronAPI?.startNativeDrag?.()
      } else if (action === 'toggle-maximize') {
        e.preventDefault()
        window.electronAPI?.windowToggleMaximize?.()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [])

  useGlobalTimers()
  useFocusGuard()
  useObsidianAutoWrite()
  useKeyboardShortcuts()

  if (!loaded) {
    return (
      <>
        <AmbientCanvas />
        <div className="app-shell" style={{ display: 'grid', placeItems: 'center', color: 'var(--text-faint)' }}>
          <span style={{ fontSize: 13 }}>正在载入本地数据…</span>
        </div>
      </>
    )
  }

  if (miniMode) {
    return (
      <>
        <AmbientCanvas />
        <Suspense fallback={null}>
          <MiniFocusBar />
        </Suspense>
        <ToastContainer />
      </>
    )
  }

  const isSpatialFocus = route.type === 'focus'
  const isSettingsPage = route.type === 'settings'
  const showTauriWinControls = Boolean(
    window.electronAPI?.isTauri && window.electronAPI?.platform === 'win32',
  )

  return (
    <>
      <AmbientCanvas />
      <div className="app-shell">
        <div
          className="win-titlebar-drag"
          aria-hidden="true"
        />
        {showTauriWinControls && (
          <div className="tauri-win-controls" aria-label="窗口控制">
            <button
              type="button"
              className="tauri-win-btn"
              aria-label="最小化"
              onClick={() => window.electronAPI?.windowMinimize?.()}
            >
              <Minus size={14} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              className="tauri-win-btn"
              aria-label="最大化或还原"
              onClick={() => window.electronAPI?.windowToggleMaximize?.()}
            >
              <Square size={10} strokeWidth={1.6} />
            </button>
            <button
              type="button"
              className="tauri-win-btn close"
              aria-label="隐藏到托盘"
              title="隐藏到系统托盘（右键托盘图标可退出）"
              onClick={() => window.electronAPI?.windowClose?.()}
            >
              <X size={14} strokeWidth={1.6} />
            </button>
          </div>
        )}
        <SpatialBar />
        <main className={`page-scroll ${isSpatialFocus ? 'focus-scroll' : ''} ${isSettingsPage ? 'settings-scroll' : ''}`}>
          <div key={route.type} className="page-transition">
            <Suspense fallback={null}>
              {route.type === 'focus' && <FocusPage />}
              {route.type === 'schedule' && <SchedulePage />}
              {route.type === 'todo' && <TodoPage />}
              {route.type === 'analytics' && <AnalyticsPage />}
              {route.type === 'project' && <ProjectDetailPage projectId={route.id} />}
              {route.type === 'settings' && <SettingsPage />}
            </Suspense>
          </div>
        </main>
        <Suspense fallback={null}>
          {floatingPreviewOpen && <FloatingWidget />}
          {editingProjectId !== null && <ProjectModal />}
          {commandPaletteOpen && <CommandPalette />}
          {shortcutsOpen && <ShortcutsModal />}
          {whatsNewOpen && <WhatsNewModal />}
        </Suspense>
        <ToastContainer />
      </div>
    </>
  )
}

export default function App() {
  if (isFloatingWindow) {
    return (
      <Suspense fallback={null}>
        <StandaloneFloatingWidget />
      </Suspense>
    )
  }
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  )
}
