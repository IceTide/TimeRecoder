import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const isWin = process.platform === 'win32'
const env = { ...process.env }

function hasCommand(cmd) {
  const probe = spawnSync(isWin ? 'where.exe' : 'which', [cmd], {
    env,
    stdio: 'ignore',
    windowsHide: true,
  })
  return probe.status === 0
}

function loadMsvcEnv(vcvarsBat) {
  const res = spawnSync(
    'cmd.exe',
    ['/d', '/s', '/c', `call "${vcvarsBat}" >nul && set`],
    { encoding: 'utf8', env, windowsHide: true },
  )
  if (res.status !== 0 || !res.stdout) return false
  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf('=')
    if (idx <= 0) continue
    const key = line.slice(0, idx)
    const val = line.slice(idx + 1)
    env[key] = val
  }
  return true
}

if (isWin) {
  const rustRoot = 'E:\\environment\\rust'
  const cargoBin = join(rustRoot, 'cargo', 'bin')
  if (!hasCommand('cargo') && existsSync(join(cargoBin, 'cargo.exe'))) {
    env.CARGO_HOME = join(rustRoot, 'cargo')
    env.RUSTUP_HOME = join(rustRoot, 'rustup')
    env.PATH = `${cargoBin};${env.PATH || ''}`
  }

  if (!hasCommand('link.exe')) {
    const vcvarsCandidates = [
      'E:\\environment\\VSBuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
      'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat',
      'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\VC\\Auxiliary\\Build\\vcvars64.bat',
    ]
    const vcvars = vcvarsCandidates.find((p) => existsSync(p))
    if (vcvars) {
      loadMsvcEnv(vcvars)
    }
  }
}

const args = process.argv.slice(2)
const tauriBin = join(
  process.cwd(),
  'node_modules',
  '.bin',
  isWin ? 'tauri.cmd' : 'tauri',
)

const cmd = existsSync(tauriBin) ? tauriBin : isWin ? 'npx.cmd' : 'npx'
const finalArgs = existsSync(tauriBin) ? args : ['tauri', ...args]

const child = spawnSync(cmd, finalArgs, {
  env,
  stdio: 'inherit',
  shell: isWin,
})

process.exit(child.status ?? 1)
