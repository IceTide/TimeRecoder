import { readdirSync, rmSync, mkdirSync } from 'node:fs'
import { join, resolve, relative, extname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'

const root = resolve(process.cwd())
const testsDir = join(root, 'tests')
const outDir = join(root, '.tmp-test')

function collectTests(dir) {
  const files = []
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectTests(full))
    } else if (entry.isFile() && /\.test\.ts$/.test(entry.name)) {
      files.push(full)
    }
  }
  return files.sort()
}

async function main() {
  const testFiles = collectTests(testsDir)
  if (!testFiles.length) {
    console.log('No test files found in tests/')
    return
  }

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  const outFiles = []
  try {
    for (const file of testFiles) {
      const rel = relative(testsDir, file)
      const outName = rel.slice(0, -extname(rel).length) + '.mjs'
      const outfile = join(outDir, outName)
      await build({
        entryPoints: [file],
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node20',
        outfile,
        logLevel: 'silent',
        external: ['node:*'],
      })
      outFiles.push(outfile)
    }

    const result = spawnSync(process.execPath, ['--test', ...outFiles], {
      stdio: 'inherit',
      env: process.env,
    })

    if (result.error) {
      console.error(result.error)
      process.exitCode = 1
      return
    }
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
