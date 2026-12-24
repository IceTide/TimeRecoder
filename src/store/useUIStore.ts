import { create } from 'zustand'
import { APP_FALLBACK_VERSION } from '../domain/changelog'
import type { AnalyticsTab, EventType, LegacyMigrationReport, SettingsSection, ViewRoute } from '../types'
import { SIDEBAR_COLLAPSED_KEY_SAFE } from './uiPrefs'

export interface DueEventPrompt {
  key: string
  eventId?: number
  title: string
  type: EventType
  plannedMin: number
  startAt: number
  endAt: number
  taskId?: number
  projectId?: number
  color: string
}

interface UIState {
  route: ViewRoute
  commandPaletteOpen: boolean
  shortcutsOpen: boolean
  miniMode: boolean
  floatingPreviewOpen: boolean
  sidebarCollapsed: boolean
  editingProjectId: number | 'new' | null
  dueEventPrompt: DueEventPrompt | null
  focusGuardLastHit: string | null
  whatsNewOpen: boolean
  whatsNewVersion: string
  whatsNewMigration: LegacyMigrationReport | null
  navigate: (route: ViewRoute) => void
  setAnalyticsTab: (tab: AnalyticsTab, clientProjectId?: number | 'all') => void
  setSettingsSection: (section: SettingsSection) => void
  setCommandPaletteOpen: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setMiniMode: (enabled: boolean) => void
  setFloatingPreviewOpen: (open: boolean) => void
  setDueEventPrompt: (prompt: DueEventPrompt | null) => void
  setFocusGuardLastHit: (keyword: string | null) => void
  toggleFloating: () => Promise<void>
  toggleMiniMode: () => Promise<void>
  toggleSidebar: () => void
  openProjectModal: (target: number | 'new') => void
  closeProjectModal: () => void
  openWhatsNew: (version?: string, migration?: LegacyMigrationReport | null) => void
  closeWhatsNew: () => void
}

function readInitialCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY_SAFE) === '1'
  } catch {
    return false
  }
}

export const useUIStore = create<UIState>((set, get) => ({
  route: { type: 'focus' },
  commandPaletteOpen: false,
  shortcutsOpen: false,
  miniMode: false,
  floatingPreviewOpen: false,
  sidebarCollapsed: readInitialCollapsed(),
  editingProjectId: null,
  dueEventPrompt: null,
  focusGuardLastHit: null,
  whatsNewOpen: false,
  whatsNewVersion: APP_FALLBACK_VERSION,
  whatsNewMigration: null,

  navigate: (route) => set({ route }),

  setAnalyticsTab: (tab, clientProjectId) =>
    set({
      route: {
        type: 'analytics',
        tab,
        clientProjectId: clientProjectId ?? (get().route.type === 'analytics' ? (get().route as Extract<ViewRoute, { type: 'analytics' }>).clientProjectId : 'all'),
      },
    }),

  setSettingsSection: (section) => set({ route: { type: 'settings', section } }),

  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  setMiniMode: (enabled) => set({ miniMode: enabled }),
  setFloatingPreviewOpen: (open) => set({ floatingPreviewOpen: open }),
  setDueEventPrompt: (prompt) => set({ dueEventPrompt: prompt }),
  setFocusGuardLastHit: (keyword) => set({ focusGuardLastHit: keyword }),
  toggleFloating: async () => {
    const api = window.electronAPI
    if (api?.toggleFloatingWindow) {
      await api.toggleFloatingWindow()
      return
    }
    set((s) => ({ floatingPreviewOpen: !s.floatingPreviewOpen }))
  },

  toggleMiniMode: async () => {
    const next = !get().miniMode
    try {
      const actual = await window.electronAPI?.setMiniMode?.(next)
      set({ miniMode: typeof actual === 'boolean' ? actual : next })
    } catch {
      set({ miniMode: next })
    }
  },

  toggleSidebar: () => {
    const next = !get().sidebarCollapsed
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY_SAFE, next ? '1' : '0')
    } catch {
      // ignore
    }
    set({ sidebarCollapsed: next })
  },

  openProjectModal: (target) => set({ editingProjectId: target }),
  closeProjectModal: () => set({ editingProjectId: null }),
  openWhatsNew: (version, migration = null) =>
    set({
      whatsNewOpen: true,
      whatsNewVersion: version || APP_FALLBACK_VERSION,
      whatsNewMigration: migration,
    }),
  closeWhatsNew: () => set({ whatsNewOpen: false }),
}))
