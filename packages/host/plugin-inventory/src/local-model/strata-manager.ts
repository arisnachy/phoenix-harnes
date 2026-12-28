import type { StrataOperation, StrataJob } from '../types.ts'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { freemem, homedir, tmpdir, totalmem } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'

const release = 'https://github.com/Niko1221/Strata/releases/download/v0.2.23'
const installers = {
  win32: { file: 'install.ps1', hash: '231b6323ecd99b42ac645056a9c5d162b2e1610ad6d4a8956b24de996c86dde9', bytes: 16236 },
  linux: { file: 'install.sh', hash: 'd67f9fb21904dad2f19909452e67b79ba7f0fc93454b9447c3a02b91fc0002e4', bytes: 12331 },
  darwin: { file: 'install.sh', hash: 'd67f9fb21904dad2f19909452e67b79ba7f0fc93454b9447c3a02b91fc0002e4', bytes: 12331 },
} as const

export interface StrataControl {
  root: string
  python: string
  installRoot: string
  packaged: boolean
}
function dataRoot(): string {
  return process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Strata')
    : join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'strata')
}
function privatePython(root: string): string {
  return process.platform === 'win32' ? join(root, 'python', 'python.exe') : join(root, 'python', 'bin', 'python3')
}
function validatedControl(parent: string, marker: unknown, previous = false): string | undefined {
  try {
    if (!marker || typeof marker !== 'object' || !('version' in marker) || !('folder' in marker)) return
    if (typeof marker.folder !== 'string' || !/^\d+\.\d+\.\d+$/u.test(marker.folder) || marker.folder !== marker.version) return
    if (previous && (!('sha256' in marker) || typeof marker.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(marker.sha256))) return
    const path = realpathSync(join(parent, marker.folder))
    if (relative(parent, path) !== marker.folder) return
    if (![privatePython(path), join(path, 'strata.py'), join(path, 'setup.py'),
      join(path, 'tools', 'strata_mcp.py'), join(path, 'serve', 'server.py')].every(existsSync)) return
    const manifest: unknown = JSON.parse(readFileSync(join(path, 'BUNDLE.json'), 'utf8'))
    if (!manifest || typeof manifest !== 'object' || !('version' in manifest) || !('component' in manifest)) return
    if (manifest.component === 'strata-control' && manifest.version === marker.version) return path
  } catch { /* A partial or missing bundle cannot be selected. */ }
}

function activeControl(): string | undefined {
  try {
    const parent = realpathSync(join(dataRoot(), 'components', 'control'))
    try {
      const active = validatedControl(parent, JSON.parse(readFileSync(join(parent, 'active.json'), 'utf8')))
      if (active) return active
    } catch { /* An interrupted update may leave an unreadable marker. */ }
    // The official updater records the previous verified component identity.
    // Resolve it without mutating the updater's marker or racing its update lock.
    // An incomplete new control must not send model discovery to a stale Terminal.
    const state: unknown = JSON.parse(readFileSync(join(parent, '..', '.updates', 'state.json'), 'utf8'))
    if (!state || typeof state !== 'object' || !('control' in state)) return
    const control = state.control
    if (!control || typeof control !== 'object' || !('previous' in control)) return
    return validatedControl(parent, control.previous, true)
  } catch { /* The original Terminal remains usable before the first managed update. */ }
}


/** Discover the official terminal bundle, including the Windows current.txt fallback. */
export function discoverStrata(): StrataControl {
  const explicit = process.env.PHOENIX_STRATA_SOURCE
  const py = process.env.PHOENIX_STRATA_PYTHON
  if ((explicit && !isAbsolute(explicit)) || (py && !isAbsolute(py))) throw new Error('Strata paths must be absolute')
  const terminal = join(dataRoot(), 'terminal')
  const current = join(terminal, 'current')
  const candidates = explicit ? [explicit, join(explicit, 'terminal')] : [current]
  const active = explicit ? undefined : activeControl()
  if (active) candidates.unshift(active)
  if (!explicit && existsSync(join(current, 'current.txt'))) {
    try {
      const target = readFileSync(join(current, 'current.txt'), 'utf8').trim()
      const rel = relative(realpathSync(terminal), realpathSync(target))
      if (rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) candidates.push(target)
    } catch { /* do not trust a broken pointer */ }
  }
  if (!explicit) candidates.push(join(homedir(), 'Strata', 'terminal'), join(homedir(), 'Strata'), join(homedir(), 'Documents', 'Strata', 'terminal'))
  for (const root of candidates) {
    if (!existsSync(join(root, 'setup.py')) || !existsSync(join(root, 'tools', 'strata_mcp.py')) || !existsSync(join(root, 'serve', 'server.py'))) continue
    const packaged = existsSync(privatePython(root)) && existsSync(join(root, 'strata.py'))
    return { root, packaged, python: py || (packaged ? privatePython(root) : process.platform === 'win32' ? 'python' : 'python3'),
      installRoot: packaged ? join(dataRoot(), 'install') : root }
  }
  throw new Error('Official Strata Terminal is not installed')
}

export function controlEnv(control: StrataControl): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1' }
  delete env.PYTHONHOME; delete env.PYTHONPATH
  if (control.packaged) {
    if (!env.STRATA_UPDATE_FEED && !process.env.PHOENIX_STRATA_SOURCE) {
      const arm = process.platform === 'linux' && process.arch === 'arm64'
      const file = arm ? 'strata-feed-linux-aarch64.json' : 'strata-feed.json'
      env.STRATA_UPDATE_FEED = 'https://github.com/Niko1221/Strata/releases/latest/download/' + file
    }
    // Leave working space for the browser and OS on smaller Windows hosts. Explicit settings win.
    if (process.platform === 'win32' && !env.STRATA_Q4S_PCIE_TIER_MIB && totalmem() <= 40 * 1024 ** 3) {
      const budgetMiB = Math.floor(Math.min(totalmem() / 16, freemem() / 10) / 1024 ** 2)
      env.STRATA_Q4S_PCIE_TIER_MIB = String(Math.max(1, budgetMiB))
    }
    Object.assign(env, { STRATA_CONTROL_INSTALL: '1', STRATA_INSTALL_DIR: control.installRoot })
  }
  return env
}
function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { env, cwd, timeout, windowsHide: true, maxBuffer: 4_000_000, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(new Error('Strata operation failed or was deferred; consult official Strata diagnostics'))
      else resolve(stdout)
    })
  })
}
async function cli(args: string[], timeout = 120_000): Promise<string> {
  const control = discoverStrata()
  if (!control.packaged) throw new Error('Official Terminal bundle required for managed operations')
  return run(control.python, [join(control.root, 'strata.py'), ...args], controlEnv(control), timeout, control.root)
}
/** Bootstrap a pinned official installer, using its own signed component checks. */
async function bootstrap(): Promise<void> {
  try { if (discoverStrata().packaged) return } catch { /* not installed */ }
  const platform = process.platform
  if ((platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') ||
      (platform === 'win32' && process.arch !== 'x64') ||
      (platform === 'darwin' && process.arch !== 'arm64') ||
      (platform === 'linux' && process.arch !== 'x64' && process.arch !== 'arm64')) throw new Error('Unsupported Strata Terminal platform')
  if (process.env.PHOENIX_STRATA_SOURCE) throw new Error('Remove the explicit source override before installing Terminal')
  const asset = installers[platform]
  const response = await fetch(release + '/' + asset.file, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok || !response.body) throw new Error('Official installer unavailable')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []; let length = 0
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break
      length += part.value.byteLength
      if (length > asset.bytes) throw new Error('Installer size mismatch')
      chunks.push(part.value)
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  const bytes = Buffer.concat(chunks)
  if (length !== asset.bytes || createHash('sha256').update(bytes).digest('hex') !== asset.hash) throw new Error('Installer integrity check failed')
  const dir = await mkdtemp(join(tmpdir(), 'phoenix-strata-'))
  try {
    const file = join(dir, asset.file); await writeFile(file, bytes, { mode: 0o700 })
    const env: NodeJS.ProcessEnv = { ...process.env, STRATA_NO_PATH: '1', STRATA_FEED: release, STRATA_DATA_DIR: dataRoot() }
    delete env.STRATA_INSTALL_TEST_TRUST; delete env.STRATA_UPDATE_TRUSTED_KEYS
    if (platform === 'win32') await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', file], env, 20 * 60_000)
    else await run('/bin/sh', [file], env, 20 * 60_000)
    await cli(['--version'])
  } finally { await rm(dir, { recursive: true, force: true }) }
}
export type { StrataOperation, StrataJob } from '../types.ts'
let job: StrataJob = { phase: 'idle' }
let lastCheck = 0
let lifecycleHolds = 0
/** Prevent an updater from replacing components during managed installation/inference. */
export function holdStrataLifecycle(): () => void {
  lifecycleHolds++
  let released = false
  return () => { if (!released) { released = true; lifecycleHolds-- } }
}
export async function waitForStrataMaintenance(timeoutMs = 20 * 60_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (job.phase === 'running') {
    if (Date.now() >= end) throw new Error('Strata maintenance is still running')
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
}
/** Opening the Strata library is an explicit request for the verified Terminal. */
export async function ensureStrataControl(): Promise<StrataControl> {
  try { return discoverStrata() } catch { /* bootstrap the official Terminal */ }
  await waitForStrataMaintenance()
  try { return discoverStrata() } catch { /* still absent */ }
  startStrataOperation('bootstrap')
  await waitForStrataMaintenance()
  return discoverStrata()
}
export function strataJobState(): StrataJob { return job }
export function startStrataOperation(action: StrataOperation): StrataJob {
  if (!['bootstrap', 'check', 'update'].includes(action)) throw new Error('Invalid Strata operation')
  if (job.phase === 'running') return job
  if (lifecycleHolds > 0 && action !== 'check') return { phase:'error',action,message:'Strata is preparing or serving a model; maintenance was deferred.' }
  job = { phase: 'running', action }
  void (async () => {
    try {
      if (action === 'bootstrap') await bootstrap()
      else if (action === 'check') await cli(['update', '--check', '--output', 'json'])
      else await cli(['update', '--yes', '--output', 'json'], 30 * 60_000)
      lastCheck = Date.now()
      job = { phase: 'success', action }
    } catch {
      job = { phase: 'error', action, message: 'Strata operation failed or was deferred. Existing models were not forcibly stopped.' }
    }
  })()
  return job
}
/** Refresh the official signed feed on demand, at most once per six hours. Never interrupt an active Strata model. */
export function refreshStrataFeedIfDue(): void {
  if (lifecycleHolds > 0 || job.phase === 'running' || Date.now() - lastCheck < 6 * 60 * 60_000) return
  try { if (!discoverStrata().packaged) return } catch { return }
  lastCheck = Date.now()
  startStrataOperation(process.env.PHOENIX_STRATA_AUTO_UPDATE !== '0' ? 'update' : 'check')
}
