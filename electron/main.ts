import {
  app, BrowserWindow, ipcMain, Notification, shell, Tray, Menu,
  globalShortcut, nativeImage, dialog, screen, powerMonitor, type Rectangle,
} from 'electron'
import * as path from 'path'
import * as fs from 'fs/promises'
import { existsSync, readFileSync, writeFileSync, mkdirSync, constants as fsConstants } from 'fs'
import { makeTrayIconDataURL } from './tray-icon'
import { WindowMonitor } from './window-monitor'

type FloatingWidgetStyle = 'timer' | 'work-hours' | 'expanded' | 'minimal'

interface FloatingUpcomingEvent {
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

interface FloatingStatePayload {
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

type FloatingCommand =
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

const isDev = !app.isPackaged
let mainWindow: BrowserWindow | null = null
let floatingWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let miniMode = false
let savedNormalBounds: Rectangle | null = null
let savedNormalMaximized = false
interface FloatingDragSession {
  originX: number
  originY: number
  width: number
  height: number
  cursorX: number
  cursorY: number
  active: boolean
}

let floatingAlign: 'right' | 'left' = 'right'
let floatingExpanded = false
let floatingPreExpandY: number | null = null
let ignoreFloatingMovedUntil = 0
let floatingMoveSaveTimer: ReturnType<typeof setTimeout> | null = null
let floatingDragSession: FloatingDragSession | null = null
let floatingDragTimer: ReturnType<typeof setInterval> | null = null
let floatingHoverTimer: ReturnType<typeof setInterval> | null = null
let floatingHoverState = false
let floatingHoverLeaveAt = 0

function computeFloatingAlign(b: Rectangle): 'left' | 'right' {
  const area = screen.getDisplayMatching(b).workArea
  return (b.x - area.x) < ((area.x + area.width) - (b.x + b.width)) ? 'left' : 'right'
}

function pushFloatingAlign(next: 'left' | 'right'): void {
  if (floatingAlign === next) return
  floatingAlign = next
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    floatingWindow.webContents.send('floating-align', next)
  }
}

function isCursorInsideFloating(b: Rectangle, expandedHalo: boolean): boolean {
  const cur = screen.getCursorScreenPoint()
  if (expandedHalo) {
    return (
      cur.x >= b.x - 10 &&
      cur.x <= b.x + b.width + 10 &&
      cur.y >= b.y - 10 &&
      cur.y <= b.y + b.height + 10
    )
  }
  const padX = b.width > 12 ? 4 : 0
  const padTop = b.height > 16 ? 4 : 0
  const padBottom = b.height > 20 ? 8 : 0
  return (
    cur.x >= b.x + padX &&
    cur.x <= b.x + b.width - padX &&
    cur.y >= b.y + padTop &&
    cur.y <= b.y + b.height - padBottom
  )
}

function stopFloatingHoverWatcher(resetState = true): void {
  if (floatingHoverTimer) {
    clearInterval(floatingHoverTimer)
    floatingHoverTimer = null
  }
  floatingHoverLeaveAt = 0
  if (resetState && floatingHoverState) {
    floatingHoverState = false
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      floatingWindow.webContents.send('floating-hover', false)
    }
  } else if (!resetState) {
    floatingHoverState = false
  }
}

function syncFloatingHoverWatcher(seedFromHalo = false): void {
  if (
    !floatingWindow ||
    floatingWindow.isDestroyed() ||
    !floatingWindow.isVisible() ||
    !lastFloatingState.autoHideOnHover
  ) {
    stopFloatingHoverWatcher(true)
    return
  }
  if (seedFromHalo) {
    const inside = isCursorInsideFloating(floatingWindow.getBounds(), true)
    floatingHoverState = inside
    floatingHoverLeaveAt = 0
    floatingWindow.webContents.send('floating-hover', inside)
  }
  if (floatingHoverTimer) return
  floatingHoverTimer = setInterval(() => {
    if (!floatingWindow || floatingWindow.isDestroyed() || !floatingWindow.isVisible()) {
      stopFloatingHoverWatcher(false)
      return
    }
    if (floatingDragSession?.active) {
      floatingHoverLeaveAt = 0
      return
    }
    const inside = isCursorInsideFloating(floatingWindow.getBounds(), floatingHoverState)
    if (inside) {
      floatingHoverLeaveAt = 0
      if (!floatingHoverState) {
        floatingHoverState = true
        floatingWindow.webContents.send('floating-hover', true)
      }
    } else if (floatingHoverState) {
      if (!floatingHoverLeaveAt) {
        floatingHoverLeaveAt = Date.now()
      } else if (Date.now() - floatingHoverLeaveAt >= 280) {
        floatingHoverState = false
        floatingHoverLeaveAt = 0
        floatingWindow.webContents.send('floating-hover', false)
      }
    }
  }, 95)
}

function clearFloatingMoveSaveTimer(): void {
  if (floatingMoveSaveTimer) {
    clearTimeout(floatingMoveSaveTimer)
    floatingMoveSaveTimer = null
  }
}

function stopFloatingDragTimer(): void {
  if (floatingDragTimer) {
    clearInterval(floatingDragTimer)
    floatingDragTimer = null
  }
}

function applyFloatingDragStep(): void {
  if (!floatingWindow || floatingWindow.isDestroyed() || !floatingDragSession || !floatingDragSession.active) return
  const cur = screen.getCursorScreenPoint()
  const nextX = Math.round(floatingDragSession.originX + (cur.x - floatingDragSession.cursorX))
  const nextY = Math.round(floatingDragSession.originY + (cur.y - floatingDragSession.cursorY))
  const b = floatingWindow.getBounds()
  if (b.x !== nextX || b.y !== nextY || b.width !== floatingDragSession.width || b.height !== floatingDragSession.height) {
    ignoreFloatingMovedUntil = Date.now() + 80
    floatingWindow.setBounds({
      x: nextX,
      y: nextY,
      width: floatingDragSession.width,
      height: floatingDragSession.height,
    })
  }
}
const windowMonitor = new WindowMonitor()

let lastFloatingState: FloatingStatePayload = {
  active: false,
  paused: false,
  mode: 'idle',
  label: '准备专注',
  timeText: '25:00',
  progress: 0,
  theme: 'dark',
  accent: 'indigo',
  defaultMin: 25,
  todayFocusSec: 0,
  dailyFocusGoalMin: 120,
  todayGoalPct: 0,
  todaySessions: 0,
  overdueBreak: false,
  upcomingEvent: null,
  presets: [25, 50, 90],
  widgetStyle: 'timer',
  autoHideOnHover: false,
  ambientOn: false,
  ambientSceneLabel: '雨声',
}

interface TraySyncPayload {
  active: boolean
  paused: boolean
  mode: 'focus' | 'break' | 'idle'
  label: string
  timeText: string
  defaultMin: number
}

let lastTrayState: TraySyncPayload = {
  active: false,
  paused: false,
  mode: 'idle',
  label: '',
  timeText: '',
  defaultMin: 25,
}

interface PersistedWindowState {
  x?: number
  y?: number
  width: number
  height: number
  isMaximized?: boolean
  floatingX?: number
  floatingY?: number
  floatingRight?: number
  floatingAlign?: 'left' | 'right'
}

const DEFAULT_WINDOW_STATE: PersistedWindowState = { width: 1280, height: 820 }

function windowStatePath(): string {
  return path.join(app.getPath('userData'), 'window-state.json')
}

function loadWindowState(): PersistedWindowState {
  try {
    const file = windowStatePath()
    if (!existsSync(file)) return { ...DEFAULT_WINDOW_STATE }
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedWindowState>
    const width = typeof raw.width === 'number' && raw.width >= 920 ? Math.round(raw.width) : DEFAULT_WINDOW_STATE.width
    const height = typeof raw.height === 'number' && raw.height >= 620 ? Math.round(raw.height) : DEFAULT_WINDOW_STATE.height
    const floatingMeta = {
      ...(typeof raw.floatingX === 'number' ? { floatingX: Math.round(raw.floatingX) } : {}),
      ...(typeof raw.floatingY === 'number' ? { floatingY: Math.round(raw.floatingY) } : {}),
      ...(typeof raw.floatingRight === 'number' ? { floatingRight: Math.round(raw.floatingRight) } : {}),
      ...(raw.floatingAlign === 'left' || raw.floatingAlign === 'right'
        ? { floatingAlign: raw.floatingAlign }
        : {}),
    }
    if (typeof raw.x === 'number' && typeof raw.y === 'number') {
      const candidate: Rectangle = { x: Math.round(raw.x), y: Math.round(raw.y), width, height }
      const display = screen.getDisplayMatching(candidate)
      const area = display.workArea
      const visible =
        candidate.x + candidate.width > area.x + 80 &&
        candidate.x < area.x + area.width - 80 &&
        candidate.y + candidate.height > area.y + 80 &&
        candidate.y < area.y + area.height - 80
      if (visible) {
        return { ...candidate, isMaximized: raw.isMaximized === true, ...floatingMeta }
      }
    }
    return { width, height, isMaximized: raw.isMaximized === true, ...floatingMeta }
  } catch {
    return { ...DEFAULT_WINDOW_STATE }
  }
}

function persistWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    const file = windowStatePath()
    mkdirSync(path.dirname(file), { recursive: true })
    if (miniMode && savedNormalBounds) {
      writeFileSync(file, JSON.stringify({ ...savedNormalBounds, isMaximized: savedNormalMaximized }), 'utf8')
      return
    }
    const isMaximized = mainWindow.isMaximized()
    const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds()
    const floatingBounds = floatingWindow && !floatingWindow.isDestroyed() ? floatingWindow.getBounds() : null
    const state: PersistedWindowState = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(920, bounds.width),
      height: Math.max(620, bounds.height),
      isMaximized,
      ...(floatingBounds
        ? {
            floatingX: floatingBounds.x,
            floatingY: floatingBounds.y,
            floatingRight: floatingBounds.x + floatingBounds.width,
            floatingAlign,
          }
        : savedFloatingPos ?? {}),
    }
    writeFileSync(file, JSON.stringify(state), 'utf8')
  } catch {
    // 忽略写入失败，不影响应用关闭
  }
}

let savedFloatingPos: {
  floatingX?: number
  floatingY?: number
  floatingRight?: number
  floatingAlign?: 'left' | 'right'
} | null = null

function createFloatingWindow(opts?: { inactive?: boolean }) {
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    if (opts?.inactive) floatingWindow.showInactive()
    else {
      floatingWindow.show()
      floatingWindow.focus()
    }
    syncFloatingHoverWatcher()
    return floatingWindow
  }

  const state = loadWindowState()
  savedFloatingPos = {
    floatingX: state.floatingX,
    floatingY: state.floatingY,
    floatingRight: state.floatingRight,
    floatingAlign: state.floatingAlign,
  }
  const primary = screen.getPrimaryDisplay().workArea
  const w = lastFloatingState.autoHideOnHover || lastFloatingState.widgetStyle === 'minimal' ? 72 : 220
  const h = 74
  let x = primary.x + primary.width - w - 12
  let y = primary.y + 12

  if (typeof state.floatingY === 'number' && (typeof state.floatingRight === 'number' || typeof state.floatingX === 'number')) {
    const candX = state.floatingAlign === 'left' && typeof state.floatingX === 'number'
      ? Math.round(state.floatingX)
      : typeof state.floatingRight === 'number'
        ? Math.round(state.floatingRight - w)
        : Math.round(state.floatingX!)
    const candY = Math.round(state.floatingY)
    const candidate: Rectangle = { x: candX, y: candY, width: w, height: h }
    const d = screen.getDisplayMatching(candidate).workArea
    if (
      candidate.x + w > d.x + 40 &&
      candidate.x < d.x + d.width - 40 &&
      candidate.y + 40 > d.y &&
      candidate.y < d.y + d.height - 40
    ) {
      x = candidate.x
      y = candidate.y
    }
  }

  const isMac = process.platform === 'darwin'
  floatingAlign = computeFloatingAlign({ x, y, width: w, height: h })
  floatingExpanded = false
  floatingPreExpandY = null
  ignoreFloatingMovedUntil = 0
  clearFloatingMoveSaveTimer()
  stopFloatingDragTimer()
  stopFloatingHoverWatcher(false)
  floatingDragSession = null
  floatingWindow = new BrowserWindow({
    x,
    y,
    width: w,
    height: h,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: '#00000000',
    ...(isMac ? { vibrancy: 'hud' as const } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
    },
  })

  floatingWindow.setAlwaysOnTop(true, 'floating')
  try {
    floatingWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  } catch {
    // ignore on platforms without workspace support
  }

  if (process.platform === 'win32') {
    floatingWindow.hookWindowMessage(0x00A5, () => {
      if (!floatingWindow || floatingWindow.isDestroyed()) return
      floatingWindow.setEnabled(false)
      setTimeout(() => {
        if (floatingWindow && !floatingWindow.isDestroyed()) {
          floatingWindow.setEnabled(true)
          floatingWindow.webContents.send('floating-toggle-menu')
        }
      }, 0)
    })
  }

  if (isDev) {
    void floatingWindow.loadURL('http://localhost:5173/floating.html')
  } else {
    const floatPath = path.join(process.resourcesPath, 'dist', 'floating.html')
    floatingWindow.loadFile(floatPath).catch(() => {
      const fallback = path.join(__dirname, '..', 'dist', 'floating.html')
      floatingWindow?.loadFile(fallback)
    })
  }

  let revealed = false
  const reveal = () => {
    if (revealed || !floatingWindow || floatingWindow.isDestroyed()) return
    revealed = true
    if (opts?.inactive) floatingWindow.showInactive()
    else {
      floatingWindow.show()
      floatingWindow.focus()
    }
    mainWindow?.webContents.send('floating-open-change', true)
    syncFloatingHoverWatcher()
  }
  floatingWindow.once('ready-to-show', reveal)

  floatingWindow.webContents.on('did-finish-load', () => {
    if (floatingWindow && !floatingWindow.isDestroyed()) {
      floatingWindow.webContents.send('floating-state', lastFloatingState)
      floatingWindow.webContents.send('floating-align', floatingAlign)
      if (lastFloatingState.autoHideOnHover) {
        floatingWindow.webContents.send('floating-hover', floatingHoverState)
      }
      setTimeout(reveal, 120)
    }
  })

  floatingWindow.on('moved', () => {
    if (!floatingWindow || floatingWindow.isDestroyed()) return
    if (Date.now() < ignoreFloatingMovedUntil || floatingDragSession) return
    floatingPreExpandY = null
    const b = floatingWindow.getBounds()
    if (!floatingExpanded) {
      pushFloatingAlign(computeFloatingAlign(b))
    }
    savedFloatingPos = {
      floatingX: b.x,
      floatingY: b.y,
      floatingRight: b.x + b.width,
      floatingAlign,
    }
    clearFloatingMoveSaveTimer()
    floatingMoveSaveTimer = setTimeout(() => {
      floatingMoveSaveTimer = null
      persistWindowState()
    }, 250)
  })

  floatingWindow.on('closed', () => {
    clearFloatingMoveSaveTimer()
    stopFloatingDragTimer()
    stopFloatingHoverWatcher(false)
    floatingWindow = null
    floatingDragSession = null
    floatingAlign = 'right'
    floatingExpanded = false
    floatingPreExpandY = null
    ignoreFloatingMovedUntil = 0
    mainWindow?.webContents.send('floating-open-change', false)
    rebuildTrayMenu()
  })

  rebuildTrayMenu()
  return floatingWindow
}

function toggleFloatingWindow(forceShow?: boolean, opts?: { inactive?: boolean }): boolean {
  const isOpen = !!floatingWindow && !floatingWindow.isDestroyed() && floatingWindow.isVisible()
  const target = forceShow !== undefined ? forceShow : !isOpen
  if (target) {
    createFloatingWindow(opts)
    return true
  }
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    const b = floatingWindow.getBounds()
    savedFloatingPos = {
      floatingX: b.x,
      floatingY: b.y,
      floatingRight: b.x + b.width,
      floatingAlign,
    }
    persistWindowState()
    floatingWindow.close()
    floatingWindow = null
  }
  rebuildTrayMenu()
  return false
}

function titleBarOverlayFor(theme: 'dark' | 'light') {
  return theme === 'light'
    ? { color: '#00000000', symbolColor: '#1D1D1F', height: 32 }
    : { color: '#00000000', symbolColor: '#F5F5F7', height: 32 }
}

function createWindow() {
  const initial = loadWindowState()
  const isMac = process.platform === 'darwin'
  const isWin = process.platform === 'win32'
  const iconCandidates = [
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'build', 'icon.png'),
  ]
  const iconPath = iconCandidates.find((p) => existsSync(p))
  mainWindow = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    minWidth: 920,
    minHeight: 620,
    title: 'TimeRecoder',
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor: '#141416',
    darkTheme: true,
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 }, vibrancy: 'under-window' as const }
      : isWin
        ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlayFor('dark') }
        : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
    },
  })

  if (initial.isMaximized) {
    mainWindow.maximize()
  }

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  } else {
    const indexPath = path.join(process.resourcesPath, 'dist', 'index.html')
    mainWindow.loadFile(indexPath).catch(() => {
      const fallback = path.join(__dirname, '..', 'dist', 'index.html')
      mainWindow?.loadFile(fallback)
    })
  }

  let saveTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleSave = () => {
    if (miniMode) return
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => persistWindowState(), 400)
  }
  mainWindow.on('resize', scheduleSave)
  mainWindow.on('move', scheduleSave)
  mainWindow.on('maximize', scheduleSave)
  mainWindow.on('unmaximize', scheduleSave)
  mainWindow.on('hide', () => mainWindow?.webContents.send('window-visibility', false))
  mainWindow.on('minimize', () => mainWindow?.webContents.send('window-visibility', false))
  mainWindow.on('show', () => mainWindow?.webContents.send('window-visibility', true))
  mainWindow.on('restore', () => mainWindow?.webContents.send('window-visibility', true))

  mainWindow.on('close', (event) => {
    persistWindowState()
    if (!isQuitting) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })
  mainWindow.on('closed', () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    mainWindow = null
  })
}

function showWindow() {
  if (!mainWindow) createWindow()
  else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
}

function toggleWindow() {
  if (!mainWindow) { createWindow(); return }
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) mainWindow.hide()
  else showWindow()
}

function sendToRenderer(action: string) {
  mainWindow?.webContents.send('app-action', action)
}

function applyMiniMode(enabled: boolean): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return miniMode
  if (enabled === miniMode) return miniMode

  if (enabled) {
    savedNormalMaximized = mainWindow.isMaximized()
    savedNormalBounds = savedNormalMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds()
    if (savedNormalMaximized) mainWindow.unmaximize()

    const display = screen.getDisplayMatching(savedNormalBounds)
    const area = display.workArea
    const miniW = 368
    const miniH = 152
    const x = Math.round(area.x + area.width - miniW - 24)
    const y = Math.round(area.y + area.height - miniH - 24)

    mainWindow.setMinimumSize(320, 140)
    mainWindow.setResizable(false)
    mainWindow.setAlwaysOnTop(true, 'floating')
    mainWindow.setBounds({ x, y, width: miniW, height: miniH })
    mainWindow.show()
    miniMode = true
  } else {
    mainWindow.setAlwaysOnTop(false)
    mainWindow.setResizable(true)
    mainWindow.setMinimumSize(920, 620)
    if (savedNormalBounds) {
      mainWindow.setBounds(savedNormalBounds)
      if (savedNormalMaximized) mainWindow.maximize()
    } else {
      mainWindow.setSize(DEFAULT_WINDOW_STATE.width, DEFAULT_WINDOW_STATE.height)
      mainWindow.center()
    }
    miniMode = false
  }
  rebuildTrayMenu()
  return miniMode
}

function makeTrayIcon(active: boolean) {
  return nativeImage.createFromDataURL(makeTrayIconDataURL(32, active))
}

let lastTrayTooltip = ''

function updateTrayTooltip() {
  if (!tray) return
  const s = lastTrayState
  const statusLine = !s.active
    ? 'TimeRecoder · 待机中'
    : s.mode === 'break'
      ? `TimeRecoder · 休息中 ${s.timeText}`
      : `TimeRecoder · ${s.paused ? '已暂停' : '专注中'} ${s.timeText}${s.label ? ` · ${s.label}` : ''}`
  if (statusLine !== lastTrayTooltip) {
    lastTrayTooltip = statusLine
    tray.setToolTip(statusLine)
  }
}

function rebuildTrayMenu() {
  if (!tray) return
  const s = lastTrayState
  const isFocusing = s.active && s.mode === 'focus'
  updateTrayTooltip()

  const template: Electron.MenuItemConstructorOptions[] = [
    { label: '显示 / 隐藏窗口', click: toggleWindow },
    {
      label: floatingWindow && !floatingWindow.isDestroyed() ? '关闭桌面悬浮窗' : '打开桌面悬浮窗',
      click: () => toggleFloatingWindow(),
    },
    { type: 'separator' },
  ]

  if (isFocusing) {
    template.push(
      { label: s.paused ? '继续专注' : '暂停专注', click: () => sendToRenderer('pause-resume-focus') },
      { label: '结束当前专注', click: () => sendToRenderer('finish-focus') },
    )
  } else {
    const mins = Number.isFinite(s.defaultMin) && s.defaultMin > 0 ? Math.round(s.defaultMin) : 25
    template.push({ label: `开始专注（${mins} 分钟）`, click: () => sendToRenderer('start-focus') })
  }

  template.push(
    { type: 'separator' },
    { label: '打开设置', click: () => { showWindow(); sendToRenderer('goto-settings') } },
    { type: 'separator' },
    { label: '退出 TimeRecoder', click: () => { isQuitting = true; app.quit() } },
  )

  tray.setContextMenu(Menu.buildFromTemplate(template))
}

function createTray() {
  if (tray) return
  tray = new Tray(makeTrayIcon(false))
  rebuildTrayMenu()
  tray.on('click', toggleWindow)
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Shift+F', () => sendToRenderer('toggle-focus'))
  globalShortcut.register('CommandOrControl+Shift+D', () => toggleWindow())
}

function registerPowerEvents() {
  const sendPower = (evt: 'suspend' | 'resume' | 'lock-screen' | 'unlock-screen') => {
    mainWindow?.webContents.send('system-power', evt)
  }
  powerMonitor.on('suspend', () => sendPower('suspend'))
  powerMonitor.on('resume', () => sendPower('resume'))
  powerMonitor.on('lock-screen', () => sendPower('lock-screen'))
  powerMonitor.on('unlock-screen', () => sendPower('unlock-screen'))
}

// 纯本地应用禁用磁盘 HTTP 缓存，减少闲置内存与 IO 开销
app.commandLine.appendSwitch('disable-http-cache')

// 单实例锁：重复启动时唤醒已有窗口
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    showWindow()
  })

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    createWindow()
    createTray()
    registerShortcuts()
    registerPowerEvents()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) showWindow()
    })
  })
}

// 退出握手：先让渲染进程结算自动追踪当前段并落库，再真正退出（2 秒兜底）
let quitConfirmed = false
let quitFallback: ReturnType<typeof setTimeout> | null = null

app.on('before-quit', (event) => {
  isQuitting = true
  persistWindowState()
  if (quitConfirmed) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    quitConfirmed = true
    return
  }
  event.preventDefault()
  sendToRenderer('prepare-quit')
  quitFallback = setTimeout(() => {
    quitConfirmed = true
    app.quit()
  }, 2000)
})

ipcMain.on('quit-ready', () => {
  if (quitFallback) { clearTimeout(quitFallback); quitFallback = null }
  quitConfirmed = true
  app.quit()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  windowMonitor.dispose()
  clearFloatingMoveSaveTimer()
  stopFloatingDragTimer()
  stopFloatingHoverWatcher(false)
  floatingDragSession = null
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    floatingWindow.destroy()
    floatingWindow = null
  }
})

app.on('window-all-closed', () => {
  if (!tray && process.platform !== 'darwin') app.quit()
})

ipcMain.on('sync-tray-state', (_e, payload: Partial<TraySyncPayload>) => {
  const prevActive = lastTrayState.active && !lastTrayState.paused
  const prevIsFocusing = lastTrayState.active && lastTrayState.mode === 'focus'
  const prevPaused = lastTrayState.paused
  const prevDefaultMin = Number.isFinite(lastTrayState.defaultMin) && lastTrayState.defaultMin > 0
    ? Math.round(lastTrayState.defaultMin)
    : 25
  lastTrayState = {
    active: payload.active === true,
    paused: payload.paused === true,
    mode: payload.mode === 'focus' || payload.mode === 'break' ? payload.mode : 'idle',
    label: typeof payload.label === 'string' ? payload.label.slice(0, 60) : '',
    timeText: typeof payload.timeText === 'string' ? payload.timeText.slice(0, 20) : '',
    defaultMin: typeof payload.defaultMin === 'number' && payload.defaultMin > 0 ? payload.defaultMin : 25,
  }
  const nextActive = lastTrayState.active && !lastTrayState.paused
  const nextIsFocusing = lastTrayState.active && lastTrayState.mode === 'focus'
  const nextDefaultMin = Number.isFinite(lastTrayState.defaultMin) && lastTrayState.defaultMin > 0
    ? Math.round(lastTrayState.defaultMin)
    : 25
  if (tray && prevActive !== nextActive) {
    tray.setImage(makeTrayIcon(nextActive))
  }
  updateTrayTooltip()
  if (prevIsFocusing !== nextIsFocusing || prevPaused !== lastTrayState.paused || prevDefaultMin !== nextDefaultMin) {
    rebuildTrayMenu()
  }
})

ipcMain.handle('set-mini-mode', (_e, enabled: boolean) => applyMiniMode(enabled === true))

ipcMain.handle('is-floating-open', () => Boolean(floatingWindow && !floatingWindow.isDestroyed()))

ipcMain.handle('toggle-floating-window', (_e, show?: boolean, opts?: { inactive?: boolean }) => toggleFloatingWindow(show, opts))

ipcMain.on('floating-state-sync', (_e, payload: FloatingStatePayload) => {
  const prevAutoHide = lastFloatingState.autoHideOnHover
  lastFloatingState = payload
  if (floatingWindow && !floatingWindow.isDestroyed()) {
    floatingWindow.webContents.send('floating-state', payload)
  }
  syncFloatingHoverWatcher(!prevAutoHide && payload.autoHideOnHover)
})

ipcMain.handle('get-floating-state', () => lastFloatingState)

ipcMain.on('floating-set-ignore-mouse', () => {
  if (!floatingWindow || floatingWindow.isDestroyed()) return
  floatingWindow.setIgnoreMouseEvents(false)
})

ipcMain.handle('floating-resize', (_e, payload: { width: number; height: number }) => {
  if (!floatingWindow || floatingWindow.isDestroyed()) return floatingAlign
  const nextW = Math.max(72, Math.min(420, Math.round(Number(payload?.width) || 200)))
  const nextH = Math.max(64, Math.min(540, Math.round(Number(payload?.height) || 74)))
  const b = floatingWindow.getBounds()
  const area = screen.getDisplayMatching(b).workArea
  const nextExpanded = nextH > 110

  let alignUsed: 'left' | 'right' = floatingAlign
  if (nextW > b.width) {
    if (alignUsed === 'right' && b.x + b.width - nextW < area.x + 6 && b.x + nextW <= area.x + area.width - 6) {
      alignUsed = 'left'
    } else if (alignUsed === 'left' && b.x + nextW > area.x + area.width - 6 && b.x + b.width - nextW >= area.x + 6) {
      alignUsed = 'right'
    }
  }
  if (!floatingExpanded && nextExpanded && b.y + nextH > area.y + area.height - 6) {
    floatingPreExpandY = b.y
  }

  let nextX = alignUsed === 'left' ? b.x : Math.round(b.x + b.width - nextW)
  if (nextW > b.width || nextExpanded) {
    nextX = Math.max(area.x, Math.min(area.x + area.width - nextW, nextX))
  }

  let nextY = b.y
  if (nextExpanded) {
    if (nextY + nextH > area.y + area.height - 6) {
      nextY = Math.max(area.y, area.y + area.height - nextH - 6)
    }
  } else if (floatingExpanded && !nextExpanded) {
    if (floatingPreExpandY !== null) {
      nextY = floatingPreExpandY
      floatingPreExpandY = null
    }
  }

  if (b.x !== nextX || b.y !== nextY || b.width !== nextW || b.height !== nextH) {
    ignoreFloatingMovedUntil = Date.now() + 140
    floatingWindow.setBounds({ x: nextX, y: nextY, width: nextW, height: nextH })
  }

  if (floatingDragSession) {
    floatingDragSession.width = nextW
    floatingDragSession.height = nextH
    floatingDragSession.originX += (nextX - b.x)
    floatingDragSession.originY += (nextY - b.y)
  }

  floatingAlign = alignUsed
  floatingExpanded = nextExpanded
  return alignUsed
})

ipcMain.on('floating-drag-start', () => {
  if (!floatingWindow || floatingWindow.isDestroyed()) return
  const b = floatingWindow.getBounds()
  const cur = screen.getCursorScreenPoint()
  stopFloatingDragTimer()
  floatingDragSession = {
    originX: b.x,
    originY: b.y,
    width: b.width,
    height: b.height,
    cursorX: cur.x,
    cursorY: cur.y,
    active: false,
  }
})

ipcMain.on('floating-drag-move', () => {
  if (!floatingWindow || floatingWindow.isDestroyed()) return
  if (!floatingDragSession) {
    const b = floatingWindow.getBounds()
    const cur = screen.getCursorScreenPoint()
    floatingDragSession = {
      originX: b.x,
      originY: b.y,
      width: b.width,
      height: b.height,
      cursorX: cur.x,
      cursorY: cur.y,
      active: true,
    }
  } else {
    floatingDragSession.active = true
  }
  applyFloatingDragStep()
  if (!floatingDragTimer) {
    floatingDragTimer = setInterval(applyFloatingDragStep, 12)
  }
})

ipcMain.on('floating-drag-end', () => {
  stopFloatingDragTimer()
  const wasActive = Boolean(floatingDragSession?.active)
  floatingDragSession = null
  if (wasActive && floatingWindow && !floatingWindow.isDestroyed()) {
    const b = floatingWindow.getBounds()
    if (!floatingExpanded) {
      pushFloatingAlign(computeFloatingAlign(b))
    }
    savedFloatingPos = {
      floatingX: b.x,
      floatingY: b.y,
      floatingRight: b.x + b.width,
      floatingAlign,
    }
    persistWindowState()
  }
})

ipcMain.on('floating-command', (_e, rawCmd: FloatingCommand | string) => {
  const cmd: FloatingCommand | null =
    typeof rawCmd === 'string'
      ? rawCmd === 'start'
        ? { type: 'start' }
        : rawCmd === 'pause' || rawCmd === 'resume' || rawCmd === 'finish' || rawCmd === 'skip-break' || rawCmd === 'show-main' || rawCmd === 'close-floating'
          ? { type: rawCmd }
          : null
      : rawCmd && typeof rawCmd === 'object' && typeof rawCmd.type === 'string'
        ? rawCmd
        : null
  if (!cmd) return
  if (cmd.type === 'show-main') {
    showWindow()
    return
  }
  if (cmd.type === 'close-floating') {
    toggleFloatingWindow(false)
    return
  }
  if (cmd.type === 'set-auto-hide') {
    const prevAutoHide = lastFloatingState.autoHideOnHover
    lastFloatingState = { ...lastFloatingState, autoHideOnHover: cmd.enabled }
    syncFloatingHoverWatcher(!prevAutoHide && cmd.enabled)
  }
  mainWindow?.webContents.send('floating-action', cmd)
})

ipcMain.on('sync-window-theme', (_e, theme: string) => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const mode: 'dark' | 'light' = theme === 'light' ? 'light' : 'dark'
  mainWindow.setBackgroundColor(mode === 'light' ? '#F2F2F5' : '#141416')
  if (typeof mainWindow.setTitleBarOverlay === 'function') {
    try {
      mainWindow.setTitleBarOverlay(titleBarOverlayFor(mode))
    } catch {
      // ignore on unsupported platforms
    }
  }
})

ipcMain.handle('open-external', (_e, url: string) => {
  if (/^https?:\/\//.test(url)) return shell.openExternal(url)
  return
})

ipcMain.handle('notify', (_e, payload: { title: string; body: string }) => {
  if (Notification.isSupported()) {
    new Notification({ title: payload.title, body: payload.body }).show()
  }
})

ipcMain.handle('app-version', () => app.getVersion())

// ---------- Obsidian 每日日志：选择文件夹 / 写文件 / 检查路径 ----------
ipcMain.handle('pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择 Obsidian 日志文件夹',
  })
  if (result.canceled || !result.filePaths.length) return null
  return result.filePaths[0]
})

ipcMain.handle('write-daily-note', async (_e, payload: { baseDir: string; fileName: string; content: string }) => {
  const { baseDir, fileName, content } = payload
  if (!baseDir || !fileName || typeof content !== 'string') throw new Error('参数不完整')
  if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(fileName)) throw new Error('文件名必须是 YYYY-MM-DD.md')
  const target = path.resolve(baseDir, fileName)
  const root = path.resolve(baseDir)
  if (target !== path.join(root, fileName) || !target.startsWith(root + path.sep)) {
    throw new Error('非法路径')
  }
  await fs.mkdir(root, { recursive: true })
  await fs.writeFile(target, content, 'utf8')
  return target
})

ipcMain.handle('check-folder', async (_e, folder: string) => {
  if (!folder) return { ok: false, reason: '未设置' }
  try {
    await fs.access(folder, fsConstants.W_OK)
    return { ok: true, reason: '' }
  } catch {
    return { ok: false, reason: '文件夹不可写或不存在' }
  }
})

// 前台窗口与空闲监测（常驻 PowerShell 子进程）
ipcMain.handle('active-window-info', async () => JSON.stringify(await windowMonitor.query()))
ipcMain.handle('active-window-title', async () => (await windowMonitor.query()).title)

ipcMain.handle('is-dev', () => isDev)
ipcMain.handle('resources-path', () => process.resourcesPath)
