import { contextBridge, ipcRenderer } from 'electron'

export interface TrayStatePayload {
  active: boolean
  paused: boolean
  mode: 'focus' | 'break' | 'idle'
  label: string
  timeText: string
  defaultMin: number
}

export type FloatingWidgetStyle = 'timer' | 'work-hours' | 'expanded' | 'minimal'

export interface FloatingUpcomingEvent {
  id: number
  title: string
  type: 'task' | 'meeting' | 'personal' | 'break'
  plannedMin: number
  startAt: number
  minsUntil: number
  isLive: boolean
  color: string
  taskId?: number
  projectId?: number
}

export interface FloatingStatePayload {
  active: boolean
  paused: boolean
  mode: 'focus' | 'break' | 'idle'
  label: string
  timeText: string
  progress: number
  theme: 'dark' | 'light'
  accent: 'indigo' | 'mist' | 'cyan' | 'emerald' | 'amber'
  defaultMin: number
  projectName?: string
  projectColor?: string
  todayFocusSec: number
  dailyFocusGoalMin: number
  todayGoalPct: number
  todaySessions: number
  overdueBreak: boolean
  upcomingEvent?: FloatingUpcomingEvent | null
  presets: number[]
  widgetStyle: FloatingWidgetStyle
  autoHideOnHover: boolean
  ambientOn: boolean
  ambientSceneLabel: string
}

export type FloatingCommand =
  | { type: 'start'; plannedMin?: number; taskId?: number; projectId?: number; label?: string }
  | { type: 'start-break'; kind?: 'short' | 'long' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'extend'; minutes: number }
  | { type: 'finish' }
  | { type: 'skip-break' }
  | { type: 'show-main' }
  | { type: 'close-floating' }
  | { type: 'set-style'; style: FloatingWidgetStyle }
  | { type: 'set-auto-hide'; enabled: boolean }
  | { type: 'toggle-ambient' }

export type SystemPowerEvent = 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen'

const api = {
  platform: process.platform,
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url) as Promise<void>,
  notify: (title: string, body: string) => ipcRenderer.invoke('notify', { title, body }) as Promise<void>,
  getVersion: () => ipcRenderer.invoke('app-version') as Promise<string>,
  isDev: () => ipcRenderer.invoke('is-dev') as Promise<boolean>,
  activeWindowTitle: () => ipcRenderer.invoke('active-window-title') as Promise<string>,
  activeWindowInfo: () => ipcRenderer.invoke('active-window-info') as Promise<string>,
  setMiniMode: (enabled: boolean) => ipcRenderer.invoke('set-mini-mode', enabled) as Promise<boolean>,
  toggleFloatingWindow: (show?: boolean, opts?: { inactive?: boolean }) =>
    ipcRenderer.invoke('toggle-floating-window', show, opts) as Promise<boolean>,
  syncFloatingState: (payload: FloatingStatePayload) => ipcRenderer.send('floating-state-sync', payload),
  getFloatingState: () => ipcRenderer.invoke('get-floating-state') as Promise<FloatingStatePayload | null>,
  sendFloatingCommand: (cmd: FloatingCommand) => ipcRenderer.send('floating-command', cmd),
  onFloatingState: (handler: (payload: FloatingStatePayload) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: FloatingStatePayload) => handler(payload)
    ipcRenderer.on('floating-state', listener)
    return () => ipcRenderer.removeListener('floating-state', listener)
  },
  setFloatingIgnoreMouse: (ignore: boolean) => ipcRenderer.send('floating-set-ignore-mouse', ignore),
  resizeFloatingWindow: (width: number, height: number) =>
    ipcRenderer.invoke('floating-resize', { width, height }) as Promise<'left' | 'right'>,
  onFloatingHover: (handler: (hovered: boolean) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, hovered: boolean) => handler(hovered === true)
    ipcRenderer.on('floating-hover', listener)
    return () => ipcRenderer.removeListener('floating-hover', listener)
  },
  onFloatingAlign: (handler: (align: 'left' | 'right') => void) => {
    const listener = (_e: Electron.IpcRendererEvent, align: 'left' | 'right') =>
      handler(align === 'left' ? 'left' : 'right')
    ipcRenderer.on('floating-align', listener)
    return () => ipcRenderer.removeListener('floating-align', listener)
  },
  onFloatingToggleMenu: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('floating-toggle-menu', listener)
    return () => ipcRenderer.removeListener('floating-toggle-menu', listener)
  },
  startFloatingDrag: () => ipcRenderer.send('floating-drag-start'),
  moveFloatingDrag: (dx: number, dy: number) => ipcRenderer.send('floating-drag-move', { dx, dy }),
  endFloatingDrag: () => ipcRenderer.send('floating-drag-end'),
  onFloatingAction: (handler: (cmd: FloatingCommand) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, cmd: FloatingCommand) => handler(cmd)
    ipcRenderer.on('floating-action', listener)
    return () => ipcRenderer.removeListener('floating-action', listener)
  },
  syncWindowTheme: (theme: 'dark' | 'light') => ipcRenderer.send('sync-window-theme', theme),
  syncTrayState: (payload: TrayStatePayload) => ipcRenderer.send('sync-tray-state', payload),
  pickFolder: () => ipcRenderer.invoke('pick-folder') as Promise<string | null>,
  writeDailyNote: (baseDir: string, fileName: string, content: string) =>
    ipcRenderer.invoke('write-daily-note', { baseDir, fileName, content }) as Promise<string>,
  checkFolder: (folder: string) =>
    ipcRenderer.invoke('check-folder', folder) as Promise<{ ok: boolean; reason: string }>,
  onAppAction: (handler: (action: string) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, action: string) => handler(action)
    ipcRenderer.on('app-action', listener)
    return () => ipcRenderer.removeListener('app-action', listener)
  },
  onPowerEvent: (handler: (event: SystemPowerEvent) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, event: SystemPowerEvent) => handler(event)
    ipcRenderer.on('system-power', listener)
    return () => ipcRenderer.removeListener('system-power', listener)
  },
  onWindowVisibility: (handler: (visible: boolean) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, visible: boolean) => handler(visible === true)
    ipcRenderer.on('window-visibility', listener)
    return () => ipcRenderer.removeListener('window-visibility', listener)
  },
  onFloatingOpenChange: (handler: (open: boolean) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, open: boolean) => handler(open === true)
    ipcRenderer.on('floating-open-change', listener)
    return () => ipcRenderer.removeListener('floating-open-change', listener)
  },
  isFloatingOpen: () => ipcRenderer.invoke('is-floating-open') as Promise<boolean>,
  quitReady: () => ipcRenderer.send('quit-ready'),
}

contextBridge.exposeInMainWorld('electronAPI', api)

export type ElectronAPI = typeof api
