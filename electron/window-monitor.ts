import { spawn, type ChildProcessByStdio } from 'child_process'
import { existsSync } from 'fs'
import * as path from 'path'
import type { Readable, Writable } from 'stream'
import * as readline from 'readline'

export interface ActiveWindowInfo {
  app: string
  title: string
  idleSec: number
}

const EMPTY_INFO: ActiveWindowInfo = { app: '', title: '', idleSec: 0 }
const IDLE_TEARDOWN_MS = 3 * 60 * 1000

/**
 * 常驻 PowerShell 脚本：只编译一次 Win32 P/Invoke，后续每次收到 QUERY 即返回一行
 * Base64 编码的 UTF-8 JSON { app, title, idleSec }，避免每次轮询重启 PowerShell 进程。
 */
const MONITOR_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TimeRecoderWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO {
    public uint cbSize;
    public uint dwTime;
  }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
}
"@

$sb = New-Object System.Text.StringBuilder 512
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq 'EXIT') { break }
  if ($line -ne 'QUERY') { continue }

  $w = [TimeRecoderWin32]::GetForegroundWindow()
  $appName = ''
  $title = ''
  if ($w -ne [IntPtr]::Zero) {
    $procId = [uint32]0
    [TimeRecoderWin32]::GetWindowThreadProcessId($w, [ref]$procId) | Out-Null
    if ($procId -gt 0) {
      try { $appName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
    }
    $sb.Length = 0
    [TimeRecoderWin32]::GetWindowText($w, $sb, 512) | Out-Null
    $title = $sb.ToString()
  }

  $idleSec = 0
  $lii = New-Object TimeRecoderWin32+LASTINPUTINFO
  $lii.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($lii)
  if ([TimeRecoderWin32]::GetLastInputInfo([ref]$lii)) {
    $tick = [TimeRecoderWin32]::GetTickCount()
    $elapsedMs = [uint32]($tick - $lii.dwTime)
    $idleSec = [int][Math]::Floor($elapsedMs / 1000)
  }

  $payload = @{ app = $appName; title = $title; idleSec = $idleSec } | ConvertTo-Json -Compress -Depth 2
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
  [Console]::Out.WriteLine([System.Convert]::ToBase64String($bytes))
  [Console]::Out.Flush()
}
`

interface PendingRequest {
  resolve: (info: ActiveWindowInfo) => void
  timer: ReturnType<typeof setTimeout>
}

export class WindowMonitor {
  private proc: ChildProcessByStdio<Writable, Readable, null> | null = null
  private rl: readline.Interface | null = null
  private queue: PendingRequest[] = []
  private disposed = false
  private restartAttempts = 0
  private nextRestartAt = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null

  /** 串行查询当前前台窗口及系统空闲秒数 */
  public query(): Promise<ActiveWindowInfo> {
    if (this.disposed || process.platform !== 'win32') {
      return Promise.resolve({ ...EMPTY_INFO })
    }
    this.resetIdleTimer()
    if (!this.ensureProcess()) {
      return Promise.resolve({ ...EMPTY_INFO })
    }
    // 防止积压
    if (this.queue.length >= 3) {
      return Promise.resolve({ ...EMPTY_INFO })
    }

    return new Promise<ActiveWindowInfo>((resolve) => {
      const entry: PendingRequest = {
        resolve,
        timer: setTimeout(() => {
          this.removePending(entry)
          resolve({ ...EMPTY_INFO })
        }, 2500),
      }
      this.queue.push(entry)
      try {
        this.proc?.stdin.write('QUERY\n')
      } catch {
        this.removePending(entry)
        resolve({ ...EMPTY_INFO })
        this.teardownProcess()
      }
    })
  }

  public dispose(): void {
    this.disposed = true
    this.clearIdleTimer()
    this.flushQueue()
    try {
      this.proc?.stdin.write('EXIT\n')
    } catch {
      // 忽略已关闭管道
    }
    this.teardownProcess()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.queue.length > 0 || !this.proc) return
      try {
        this.proc.stdin.write('EXIT\n')
      } catch {
        // 忽略已关闭管道
      }
      this.teardownProcess()
    }, IDLE_TEARDOWN_MS)
  }

  private findNativeHelper(): string | null {
    const candidates = [
      process.resourcesPath ? path.join(process.resourcesPath, 'win-monitor.exe') : '',
      path.join(__dirname, 'win-monitor.exe'),
    ].filter(Boolean)
    return candidates.find((p) => existsSync(p)) ?? null
  }

  private ensureProcess(): boolean {
    if (this.proc && !this.proc.killed) return true
    if (Date.now() < this.nextRestartAt) return false

    try {
      const helperExe = this.findNativeHelper()
      const child = helperExe
        ? spawn(helperExe, [], {
            stdio: ['pipe', 'pipe', 'ignore'],
            windowsHide: true,
          })
        : spawn(
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-NoLogo',
              '-ExecutionPolicy',
              'Bypass',
              '-EncodedCommand',
              Buffer.from(MONITOR_SCRIPT, 'utf16le').toString('base64'),
            ],
            {
              stdio: ['pipe', 'pipe', 'ignore'],
              windowsHide: true,
            },
          )

      const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
      rl.on('line', (raw) => {
        const line = raw.trim()
        if (!line) return
        const pending = this.queue.shift()
        if (!pending) return
        clearTimeout(pending.timer)
        pending.resolve(this.parseLine(line))
        this.restartAttempts = 0
      })

      child.on('error', () => {
        this.handleExit()
      })
      child.on('exit', () => {
        this.handleExit()
      })
      child.stdin.on('error', () => {
        // 避免 EPIPE 未捕获异常
      })

      this.proc = child
      this.rl = rl
      return true
    } catch {
      this.scheduleBackoff()
      return false
    }
  }

  private parseLine(b64: string): ActiveWindowInfo {
    try {
      const json = Buffer.from(b64, 'base64').toString('utf8')
      const parsed = JSON.parse(json) as Partial<ActiveWindowInfo>
      const idle = Number(parsed.idleSec)
      return {
        app: String(parsed.app ?? ''),
        title: String(parsed.title ?? ''),
        idleSec: Number.isFinite(idle) && idle >= 0 ? Math.floor(idle) : 0,
      }
    } catch {
      return { ...EMPTY_INFO }
    }
  }

  private handleExit(): void {
    this.flushQueue()
    this.teardownProcess()
    if (!this.disposed) this.scheduleBackoff()
  }

  private scheduleBackoff(): void {
    this.restartAttempts = Math.min(this.restartAttempts + 1, 6)
    const delayMs = Math.min(30_000, 1000 * Math.pow(2, this.restartAttempts - 1))
    this.nextRestartAt = Date.now() + delayMs
  }

  private removePending(target: PendingRequest): void {
    clearTimeout(target.timer)
    const idx = this.queue.indexOf(target)
    if (idx >= 0) this.queue.splice(idx, 1)
  }

  private flushQueue(): void {
    while (this.queue.length > 0) {
      const item = this.queue.shift()!
      clearTimeout(item.timer)
      item.resolve({ ...EMPTY_INFO })
    }
  }

  private teardownProcess(): void {
    this.clearIdleTimer()
    if (this.rl) {
      try { this.rl.close() } catch { /* ignore */ }
      this.rl = null
    }
    if (this.proc) {
      const old = this.proc
      this.proc = null
      try {
        if (!old.killed) old.kill()
      } catch { /* ignore */ }
    }
  }
}
