import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

if (process.platform !== 'win32') {
  console.log('[win-monitor] skip: non-Windows platform')
  process.exit(0)
}

const root = resolve(process.cwd())
const src = join(root, 'electron', 'win-monitor.cs')
const outDir = join(root, 'dist-electron')
const outExe = join(outDir, 'win-monitor.exe')

if (!existsSync(src)) {
  console.log('[win-monitor] skip: source file missing')
  process.exit(0)
}

const windir = process.env.WINDIR || 'C:\\Windows'
const candidates = [
  join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  'csc.exe',
]

const csc = candidates.find((p) => (p === 'csc.exe' ? true : existsSync(p)))
if (!csc) {
  console.log('[win-monitor] skip: csc.exe not found (will fall back to PowerShell)')
  process.exit(0)
}

mkdirSync(outDir, { recursive: true })
const result = spawnSync(
  csc,
  ['/nologo', '/optimize+', '/target:exe', `/out:${outExe}`, src],
  { encoding: 'utf8' },
)

if (result.error || result.status !== 0) {
  console.warn('[win-monitor] csc build skipped (will fall back to PowerShell):', result.error?.message || result.stdout || result.stderr)
  process.exit(0)
}

console.log(`[win-monitor] compiled ${outExe}`)
