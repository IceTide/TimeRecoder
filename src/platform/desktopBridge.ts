import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type {
  EngineCommit,
  EngineContextPayload,
  EngineEvent,
  EngineFinishResult,
  EngineSnapshot,
  EngineStartFocusOptions,
  FloatingCommand,
  FloatingHitRect,
  FloatingStatePayload,
  LegacyMigrationReport,
  MediaControlAction,
  MediaStatePayload,
  StorageInfo,
  StorageMigrateResult,
  SystemPowerEvent,
  TrayStatePayload,
} from '../types'

function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  let cancelled = false
  let unlisten: (() => void) | undefined
  void listen<T>(event, (e) => {
    if (!cancelled) handler(e.payload)
  })
    .then((fn) => {
      if (cancelled) fn()
      else unlisten = fn
    })
    .catch(() => {
      // ignore if window is closing
    })
  return () => {
    cancelled = true
    unlisten?.()
  }
}

function detectPlatform(): string {
  if (typeof navigator === 'undefined') return 'win32'
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('win')) return 'win32'
  if (ua.includes('mac')) return 'darwin'
  return 'linux'
}

/**
 * Installs a unified window.electronAPI adapter when running inside Tauri 2.
 * Leaves Electron's preload API and plain browser environments untouched.
 */
export function initDesktopBridge(): void {
  if (typeof window === 'undefined') return
  if (window.electronAPI) return
  if (!('__TAURI_INTERNALS__' in window)) return

  const platform = detectPlatform()
  if (typeof document !== 'undefined') {
    if (platform === 'win32') {
      document.documentElement.dataset.electronWin = '1'
      document.documentElement.dataset.tauriWin = '1'
    } else if (platform === 'darwin') {
      document.documentElement.dataset.electronMac = '1'
    }
  }

  window.electronAPI = {
    isTauri: true,
    platform,
    openExternal: (url: string) => invoke<void>('open_external', { url }),
    notify: (title: string, body: string) => invoke<void>('notify', { title, body }),
    getVersion: () => invoke<string>('app_version'),
    isDev: () => invoke<boolean>('is_dev'),
    activeWindowTitle: () => invoke<string>('active_window_title'),
    activeWindowInfo: () => invoke<string>('active_window_info'),
    setMiniMode: (enabled: boolean) => invoke<boolean>('set_mini_mode', { enabled }),
    toggleFloatingWindow: (show?: boolean, opts?: { inactive?: boolean }) =>
      invoke<boolean>('toggle_floating_window', {
        show: show ?? null,
        inactive: opts?.inactive ?? false,
      }),
    syncFloatingState: (payload: FloatingStatePayload) => {
      void invoke('sync_floating_state', { payload })
    },
    getFloatingState: () => invoke<FloatingStatePayload | null>('get_floating_state'),
    sendFloatingCommand: (cmd: FloatingCommand) => {
      void invoke('send_floating_command', { cmd })
    },
    onFloatingState: (handler) => subscribe<FloatingStatePayload>('floating-state', handler),
    setFloatingIgnoreMouse: () => {
      // Handled natively via per-element hit rects in floating.rs
    },
    setFloatingHitRects: (rects: FloatingHitRect[]) => {
      void invoke('set_floating_hit_rects', { rects }).catch(() => { /* ignore */ })
    },
    resizeFloatingWindow: (width: number, height: number) =>
      invoke<'left' | 'right'>('resize_floating_window', { width, height }),
    onFloatingHover: (handler) => subscribe<boolean>('floating-hover', (v) => handler(v === true)),
    onFloatingAlign: (handler) =>
      subscribe<'left' | 'right'>('floating-align', (a) => handler(a === 'left' ? 'left' : 'right')),
    onFloatingToggleMenu: (handler) => subscribe<unknown>('floating-toggle-menu', () => handler()),
    startFloatingDrag: () => {
      void invoke('start_floating_drag')
    },
    moveFloatingDrag: () => {
      void invoke('move_floating_drag')
    },
    endFloatingDrag: () => {
      void invoke('end_floating_drag')
    },
    onFloatingAction: (handler) => subscribe<FloatingCommand>('floating-action', handler),
    syncWindowTheme: (theme: 'dark' | 'light') => {
      void invoke('sync_window_theme', { theme })
    },
    syncTrayState: (payload: TrayStatePayload) => {
      void invoke('sync_tray_state', { payload })
    },
    pickFolder: (title?: string) => invoke<string | null>('pick_folder', { title: title ?? null }),
    writeDailyNote: (baseDir: string, fileName: string, content: string) =>
      invoke<string>('write_daily_note', { baseDir, fileName, content }),
    checkFolder: (folder: string) =>
      invoke<{ ok: boolean; reason: string }>('check_folder', { folder }),
    onAppAction: (handler) => subscribe<string>('app-action', handler),
    onPowerEvent: (handler) => subscribe<SystemPowerEvent>('system-power', handler),
    onWindowVisibility: (handler) =>
      subscribe<boolean>('window-visibility', (v) => handler(v === true)),
    onWindowSizeMove: (handler) =>
      subscribe<boolean>('window-sizemove', (v) => handler(v === true)),
    onFloatingOpenChange: (handler) =>
      subscribe<boolean>('floating-open-change', (v) => handler(v === true)),
    isFloatingOpen: () => invoke<boolean>('is_floating_open'),
    quitReady: () => {
      void invoke('quit_ready')
    },
    startNativeDrag: () => {
      void getCurrentWindow().startDragging()
    },
    windowMinimize: () => {
      void invoke('main_minimize')
    },
    windowToggleMaximize: () => {
      void invoke('main_toggle_maximize')
    },
    windowClose: () => {
      void invoke('main_close')
    },
    syncEngineContext: (ctx: EngineContextPayload) => invoke<void>('sync_engine_context', { ctx }),
    getEngineSnapshot: () => invoke<EngineSnapshot>('get_engine_snapshot'),
    drainEngineCommits: () => invoke<EngineCommit[]>('drain_engine_commits'),
    ackEngineCommits: (upToSeq: number) => invoke<void>('ack_engine_commits', { upToSeq }),
    engineStartFocus: (opts: EngineStartFocusOptions) =>
      invoke<EngineSnapshot>('engine_start_focus', { opts }),
    enginePauseFocus: () => invoke<EngineSnapshot>('engine_pause_focus'),
    engineResumeFocus: () => invoke<EngineSnapshot>('engine_resume_focus'),
    engineExtendFocus: (extraMin: number) => invoke<EngineSnapshot>('engine_extend_focus', { extraMin }),
    engineSetFocusNote: (note: string) => invoke<EngineSnapshot>('engine_set_focus_note', { note }),
    engineSetFocusTasks: (taskIds: number[]) => invoke<EngineSnapshot>('engine_set_focus_tasks', { taskIds }),
    engineFinishFocus: (status: 'completed' | 'aborted') =>
      invoke<EngineFinishResult>('engine_finish_focus', { status }),
    engineCancelFocus: () => invoke<EngineSnapshot>('engine_cancel_focus'),
    engineStartBreak: (kind: 'short' | 'long', plannedMin?: number) =>
      invoke<EngineSnapshot>('engine_start_break', { kind, plannedMin: plannedMin ?? null }),
    engineExtendBreak: (extraMin: number) =>
      invoke<EngineSnapshot>('engine_extend_break', { extraMin }),
    engineSkipBreak: () => invoke<EngineSnapshot>('engine_skip_break'),
    engineDismissBanner: () => invoke<EngineSnapshot>('engine_dismiss_banner'),
    engineDismissEndingSoon: (promptKey?: string) =>
      invoke<EngineSnapshot>('engine_dismiss_ending_soon', { promptKey: promptKey ?? null }),
    engineDismissBreakCompleted: () => invoke<EngineSnapshot>('engine_dismiss_break_completed'),
    engineConfirmNextFocus: () => invoke<EngineSnapshot>('engine_confirm_next_focus'),
    engineSnoozeSchedule: (key: string, minutes: number) =>
      invoke<void>('engine_snooze_schedule', { key, minutes }),
    mediaGetState: () => invoke<MediaStatePayload>('media_get_state'),
    mediaControl: (action: MediaControlAction, appId?: string) =>
      invoke<boolean>('media_control_action', { action, appId: appId ?? null }),
    onMediaState: (handler) => subscribe<MediaStatePayload>('media-state', handler),
    engineResetRuntime: () => invoke<void>('engine_reset_runtime'),
    onEngineState: (handler) => subscribe<EngineSnapshot>('engine-state', handler),
    onEngineCommit: (handler) => subscribe<EngineCommit[]>('engine-commit', handler),
    onEngineEvent: (handler) => subscribe<EngineEvent>('engine-event', handler),
    storageGetInfo: () => invoke<StorageInfo>('storage_get_info'),
    storageReadDb: () => invoke<unknown | null>('storage_read_db'),
    storageWriteDb: (payload: unknown) => invoke<void>('storage_write_db', { payload }),
    storageMigrate: (targetDir: string) =>
      invoke<StorageMigrateResult>('storage_migrate', { targetDir }),
    storageFinalizeLegacyMigration: () =>
      invoke<LegacyMigrationReport>('storage_finalize_legacy_migration'),
    storageOpenDir: () => invoke<void>('storage_open_dir'),
  }
}
