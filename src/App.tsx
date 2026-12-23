import { useEffect } from 'react'
import ErrorBoundary from './components/ErrorBoundary'
import AmbientCanvas from './components/AmbientCanvas'
import SpatialBar from './components/SpatialBar'
import MiniFocusBar from './components/MiniFocusBar'
import FloatingWidget, { StandaloneFloatingWidget } from './components/FloatingWidget'
import ProjectModal from './components/ProjectModal'
import CommandPalette from './components/CommandPalette'
import ShortcutsModal from './components/ShortcutsModal'
import ToastContainer from './components/ToastContainer'
import FocusPage from './pages/FocusPage'
import SchedulePage from './pages/SchedulePage'
import TodoPage from './pages/TodoPage'
import AnalyticsPage from './pages/AnalyticsPage'
import ProjectDetailPage from './pages/ProjectDetailPage'
import SettingsPage from './pages/SettingsPage'
import { useGlobalTimers } from './hooks/useGlobalTimers'
import { useFocusGuard } from './hooks/useFocusGuard'
import { useObsidianAutoWrite } from './hooks/useObsidianLog'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useStore } from './store/useStore'
import { useUIStore } from './store/useUIStore'

const isFloatingWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'floating'

function AppContent() {
  const loadAll = useStore((s) => s.loadAll)
  const loaded = useStore((s) => s.loaded)
  const route = useUIStore((s) => s.route)
  const miniMode = useUIStore((s) => s.miniMode)

  useEffect(() => {
    const plat = window.electronAPI?.platform
    if (plat === 'win32') document.documentElement.dataset.electronWin = '1'
    else if (plat === 'darwin') document.documentElement.dataset.electronMac = '1'
    void loadAll()
  }, [loadAll])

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
        <MiniFocusBar />
        <ToastContainer />
      </>
    )
  }

  const isSpatialFocus = route.type === 'focus'

  return (
    <>
      <AmbientCanvas />
      <div className="app-shell">
        <div className="win-titlebar-drag" aria-hidden="true" />
        <SpatialBar />
        <main className={`page-scroll ${isSpatialFocus ? 'focus-scroll' : ''}`}>
          <div key={route.type} className="page-transition">
            {route.type === 'focus' && <FocusPage />}
            {route.type === 'schedule' && <SchedulePage />}
            {route.type === 'todo' && <TodoPage />}
            {route.type === 'analytics' && <AnalyticsPage />}
            {route.type === 'project' && <ProjectDetailPage projectId={route.id} />}
            {route.type === 'settings' && <SettingsPage />}
          </div>
        </main>
        <FloatingWidget />
        <ProjectModal />
        <CommandPalette />
        <ShortcutsModal />
        <ToastContainer />
      </div>
    </>
  )
}

export default function App() {
  if (isFloatingWindow) {
    return <StandaloneFloatingWidget />
  }
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  )
}
