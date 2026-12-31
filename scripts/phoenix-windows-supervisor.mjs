#!/usr/bin/env node
/**
 * Windows process supervisor for the PHOENIX Web Host and stable updater.
 *
 * The supervisor is deliberately outside the Host process. A model, plugin,
 * update, or crash may terminate the Host, but it cannot terminate the owner
 * responsible for validating configuration, relaunching PHOENIX, and rolling
 * back a configuration that prevents a healthy boot.
 */

import { createHash } from 'node:crypto'
import { installAcademyCache } from './phoenix-academy-cache.mjs'
import { startDesktopHearth, stopDesktopHearth } from './phoenix-desktop-hearth.mjs'
import { retireIntegratedWorkspaces } from './phoenix-retire-integrated-workspaces.mjs'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { createServer } from 'node:net'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { gitSafeDirectoryEnvironment, persistGitSafeDirectory } from './phoenix-git-safe-directory.mjs'
import { isManagedReleaseBranch } from './phoenix-update-policy.mjs'
import { hasDetachedRuntimeReserve } from './phoenix-runtime-capacity.mjs'
import { assertPromotedStableTarget } from './phoenix-stable-freshness.mjs'
import { hydratePhoenixEnvironment } from './phoenix-windows-environment.mjs'
import { recordPhoenixUpdateStep, writePhoenixUpdateState } from './phoenix-update-state.mjs'
import { pinPhoenixUpdateLiveHelper, validPinnedPhoenixUpdateLiveHelper } from './phoenix-update-live-pin.mjs'

const root = resolve(process.cwd())
const supervisorSourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
Object.assign(process.env, gitSafeDirectoryEnvironment(process.env, [root]))
let runtimeRoot = root
const hostArgs = process.argv.slice(2)
const desktopConsoleVisible = ['1', 'true', 'yes']
  .includes((process.env.PHOENIX_DESKTOP_CONSOLE ?? '').trim().toLowerCase())
const hideRuntimeWindows = !desktopConsoleVisible
let missingLiveHelperReported = false
let pinnedLiveHelper
// The supervisor itself may be loaded from a newer isolated runtime while cwd
// remains the durable checkout. Keep compatibility helpers on the same code
// generation as the supervisor so a stale source checkout cannot reintroduce
// a handoff bug during activation.
const liveActivator = join(supervisorSourceRoot, 'scripts', 'phoenix-activate-prepared.mjs')
const STABLE_SOURCE_BRANCH = process.env.PHOENIX_UPDATE_STABLE_BRANCH?.trim() || 'stable'
const RESTART_REQUEST_FILE = 'phoenix-update-restart-request.json'
const PREPARED_FILE = 'phoenix-update-prepared.json'
const UPDATE_STATE_FILE = 'phoenix-update-state.json'
const ACTIVE_RUNTIME_FILE = 'phoenix-active-runtime.json'
const HOST_RESTART_REQUEST_FILE = 'phoenix-host-restart-request.json'
const SUPERVISOR_HEARTBEAT_FILE = 'phoenix-update-supervisor-heartbeat.json'
const SUPERVISOR_HEARTBEAT_MS = 5_000
const WATCHER_RESTART_DELAY_MS = 1000
const WATCHER_MAX_RESTART_DELAY_MS = 60_000
const WATCHER_STABLE_MS = 60_000
const HOST_RESTART_DELAY_MS = 1000
// Windows can report a child exit before the old TCP listener is reusable.
// Wait for an actual bind (not just a successful/failed HTTP connection).
const HOST_PORT_RELEASE_WAIT_MS = 20_000
const CONTROL_POLL_MS = 500
const DEFAULT_CRASH_UPDATE_RECOVERY_WAIT_MS = 5 * 60 * 1000
const configuredCrashUpdateRecoveryWaitMs = Number.parseInt(
  process.env.PHOENIX_CRASH_UPDATE_RECOVERY_WAIT_MS ?? '',
  10,
)
const CRASH_UPDATE_RECOVERY_WAIT_MS = Math.max(
  5_000,
  Number.isFinite(configuredCrashUpdateRecoveryWaitMs) && configuredCrashUpdateRecoveryWaitMs > 0
    ? configuredCrashUpdateRecoveryWaitMs
    : DEFAULT_CRASH_UPDATE_RECOVERY_WAIT_MS,
)
const DEFAULT_UPDATE_STORAGE_RETENTION_MS = 6 * 60 * 60 * 1000
const MIN_UPDATE_STORAGE_RETENTION_MS = 60 * 60 * 1000
const configuredUpdateStorageRetentionMs = Number.parseInt(
  process.env.PHOENIX_UPDATE_STORAGE_RETENTION_MS ?? '',
  10,
)
const UPDATE_STORAGE_RETENTION_MS = Math.max(
  MIN_UPDATE_STORAGE_RETENTION_MS,
  Number.isFinite(configuredUpdateStorageRetentionMs) && configuredUpdateStorageRetentionMs > 0
    ? configuredUpdateStorageRetentionMs
    : DEFAULT_UPDATE_STORAGE_RETENTION_MS,
)
// Runtimes are full dependency/build copies and can exceed a gigabyte each.
// Time-based retention allowed a burst of stable updates to fill ~/p before
// the grace period elapsed. Keep one inactive recovery runtime by default;
// active runtimes, the currently executing runtime, and owning-checkout leases
// are protected separately below.
const configuredInactiveRuntimeBackups = Number.parseInt(
  process.env.PHOENIX_UPDATE_RUNTIME_BACKUPS ?? '',
  10,
)
const MAX_INACTIVE_RUNTIME_BACKUPS = Number.isFinite(configuredInactiveRuntimeBackups)
  ? Math.max(0, Math.min(1, configuredInactiveRuntimeBackups))
  : 1
// Absolute circuit breaker: even if Windows temporarily locks stale worktrees,
// PHOENIX must never keep allocating full runtime copies until the drive fills.
// Default capacity is active + recovery + candidate + one transient locked slot.
const configuredRuntimeDirectoryLimit = Number.parseInt(
  process.env.PHOENIX_UPDATE_RUNTIME_LIMIT ?? '',
  10,
)
const MAX_RUNTIME_DIRECTORIES = Number.isFinite(configuredRuntimeDirectoryLimit)
  ? Math.max(3, Math.min(6, configuredRuntimeDirectoryLimit))
  : 4
// A folder-count limit cannot prevent 5+ GiB of additional growth when
// each isolated runtime embeds hundreds of packages. Reserve real volume
// headroom BEFORE any new full-copy installation; fail closed on Windows.
const configuredMinimumFreeGiB = Number.parseInt(process.env.PHOENIX_UPDATE_MIN_FREE_GIB ?? '', 10)
const MIN_RUNTIME_DISK_FREE_GIB = Number.isFinite(configuredMinimumFreeGiB)
  ? Math.max(2, Math.min(64, configuredMinimumFreeGiB))
  : 8

// A checkout identity can change after migration. Without a global ceiling,
// each identity could retain its own active/backup pool under the same ~/p.
const GLOBAL_RUNTIME_DIRECTORY_LIMIT = Math.max(6, MAX_RUNTIME_DIRECTORIES)

const DEFAULT_STORAGE_SWEEP_MS = 5 * 60 * 1000
const configuredStorageSweepMs = Number.parseInt(
  process.env.PHOENIX_UPDATE_STORAGE_SWEEP_MS ?? '',
  10,
)
const STORAGE_SWEEP_MS = Math.max(
  60_000,
  Number.isFinite(configuredStorageSweepMs) && configuredStorageSweepMs > 0
    ? configuredStorageSweepMs
    : DEFAULT_STORAGE_SWEEP_MS,
)
const STAGE_STORAGE_RETENTION_MS = Math.max(
  60 * 60 * 1000,
  Math.min(UPDATE_STORAGE_RETENTION_MS, 6 * 60 * 60 * 1000),
)
const HOST_STABLE_MS = Math.max(5_000, Number.parseInt(process.env.PHOENIX_HOST_STABLE_MS ?? '15000', 10) || 15_000)
const CONFIG_SNAPSHOT_SCHEMA = 1
const CONFIG_SNAPSHOT_FILE = 'phoenix-config-last-known-good.json'
const CONFIG_RECOVERY_REPORT_FILE = 'phoenix-config-recovery-report.json'
const startupStartedAt = Date.now()
let lastSuccessfulBootPreflight

function startupDuration(label, startedAt) {
  console.error(`[PHOENIX STARTUP] ${label}: ${String(Date.now() - startedAt)}ms`)
}
const CRITICAL_CONFIG_PATHS = [
  'profiles/web/package.json',
  'profiles/web/cordis.patch.yml',
  'codex/enabled.patch.yml',
]

const PROFILE_REQUIRED_RUNTIME_PACKAGES = [
  '@phoenix-ai/dsh-authorization',
  '@phoenix-ai/dsh-mcp-client',
  '@phoenix-ai/dsh-mcp-connector-registry',
  '@phoenix-ai/dsh-tool-google-workspace',
  '@phoenix-ai/dsh-host-plugin-inventory',
]

function prepareKokoroFallback() {
  if (process.platform !== 'win32' || process.env.PHOENIX_KOKORO_AUTO_INSTALL === '0') return
  const installer = join(supervisorSourceRoot, 'install-kokoro.ps1')
  if (!existsSync(installer)) return
  // Never block PHOENIX startup with Python installation or model downloads.
  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', installer, '-Quiet',
  ], { windowsHide: true, detached: true, stdio: 'ignore' })
  child.once('error', error => {
    console.error(`[PHOENIX VOICE] Kokoro installer could not start: ${error.message}`)
  })
  child.unref()
}

let desktopShortcutWorker
function repairDesktopShortcut() {
  if (process.platform !== 'win32' || desktopShortcutWorker !== undefined) return
  try {
    // Explorer/COM can hang. No shortcut work may hold the Host lifecycle.
    const worker = join(supervisorSourceRoot, 'scripts', 'phoenix-windows-shortcut.mjs')
    const child = spawn(process.execPath, [worker, '--repair-runtime', runtimeRoot], {
      cwd: root, windowsHide: true, stdio: 'ignore',
    })
    desktopShortcutWorker = child
    const timeout = setTimeout(() => { child.kill() }, 30_000)
    timeout.unref()
    const finish = () => {
      clearTimeout(timeout)
      if (desktopShortcutWorker === child) desktopShortcutWorker = undefined
    }
    child.once('error', (error) => {
      finish()
      console.error(`[PHOENIX] warning: desktop shortcut repair could not start: ${error.message}`)
    })
    child.once('exit', (code) => {
      finish()
      if (code !== 0) console.error('[PHOENIX] warning: desktop shortcut repair did not complete.')
    })
    child.unref()
  } catch (error) {
    console.error(`[PHOENIX] warning: desktop shortcut repair failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function officialPhoenixRemote() {
  const value = gitValue(root, ['remote', 'get-url', 'origin'])
  if (value === undefined) return false
  const normalized = value.replaceAll('\\', '/').replace(/\.git$/iu, '').toLowerCase()
  return normalized === 'https://github.com/arisnachy/phoenix-harnes'
    || normalized === 'git@github.com:arisnachy/phoenix-harnes'
}

function repairUserGitSafeDirectory() {
  if (process.platform !== 'win32' || !officialPhoenixRemote()) return
  if (!persistGitSafeDirectory(root)) {
    console.error('[PHOENIX] warning: could not persist the exact Git safe.directory for this checkout; Phoenix internal Git remains process-scoped.')
  }
}

function gitValue(cwd, args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (result.status !== 0 || typeof result.stdout !== 'string') return undefined
  const value = result.stdout.trim()
  return value.length === 0 ? undefined : value
}

function gitSucceeds(cwd, args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  return result.status === 0
}

// Persisting safe.directory is only for the user's separate Git commands.
// PHOENIX itself already has process-scoped Git trust and can boot without it.

function preparedTargetIsDivergent(target) {
  const current = gitValue(root, ['rev-parse', 'HEAD'])
  if (current === undefined || current === target) return false
  if (gitSucceeds(root, ['merge-base', '--is-ancestor', current, target])) return false
  return !gitSucceeds(root, ['merge-base', '--is-ancestor', target, current])
}

function gitStatus(cwd) {
  const result = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    return { ok: false, entries: [] }
  }
  const output = result.stdout.trim()
  return {
    ok: true,
    entries: output.length === 0 ? [] : output.split(/\r?\n/u).filter(Boolean),
  }
}

function gitClean(cwd) {
  const status = gitStatus(cwd)
  return status.ok && status.entries.length === 0
}

function reportDirtyActivationBlock(status) {
  if (!status.ok) {
    console.error('[PHOENIX UPDATE] activation paused: unable to verify that the live checkout is clean.')
    console.error('[PHOENIX UPDATE] PHOENIX was not modified; fix the Git checkout and retry the restart.')
    return
  }
  console.error('[PHOENIX UPDATE] activation paused: the live checkout has local changes that appeared after preparation.')
  for (const entry of status.entries.slice(0, 25)) {
    console.error(`[PHOENIX UPDATE]   ${entry}`)
  }
  if (status.entries.length > 25) {
    console.error(`[PHOENIX UPDATE]   ...and ${String(status.entries.length - 25)} more change(s).`)
  }
  console.error('[PHOENIX UPDATE] Commit, stash, or intentionally discard those changes, then request the restart again. The prepared update remains cached.')
}

function absoluteGitPath(cwd, value) {
  return value === undefined ? undefined : (isAbsolute(value) ? resolve(value) : resolve(cwd, value))
}

function stageIdentity() {
  const common = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir'])) ?? root
  return createHash('sha256').update(common.toLowerCase()).digest('hex').slice(0, 10)
}

function persistentStage() {
  const configured = process.env.PHOENIX_UPDATE_TEMP?.trim()
  const base = configured !== undefined && configured.length > 0
    ? resolve(configured)
    : join(homedir(), 'p')
  return join(base, `phoenix-stage-${stageIdentity()}`)
}

function sameRepository(stage) {
  if (!existsSync(stage)) return false
  const rootCommon = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir']))
  const stageCommon = absoluteGitPath(stage, gitValue(stage, ['rev-parse', '--git-common-dir']))
  if (rootCommon === undefined || stageCommon === undefined) return false
  return rootCommon.toLowerCase() === stageCommon.toLowerCase()
}

function recoverStaleStagingIndexLock() {
  const stage = persistentStage()
  if (!sameRepository(stage)) return
  const gitDir = absoluteGitPath(stage, gitValue(stage, ['rev-parse', '--git-dir']))
  if (gitDir === undefined) return
  const lock = join(gitDir, 'index.lock')
  if (!existsSync(lock)) return
  try {
    unlinkSync(lock)
    console.error(`[PHOENIX UPDATE] recovered stale persistent staging lock: ${lock}`)
  } catch (error) {
    console.error(`[PHOENIX UPDATE] warning: could not recover stale staging lock: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function gitControlPath(filename) {
  const commonDir = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir']))
  const gitDir = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-dir']))
  const controlDir = commonDir ?? gitDir
  return controlDir === undefined ? undefined : join(controlDir, filename)
}

function preparedPath() {
  return gitControlPath(PREPARED_FILE)
}

function updateStatePath() {
  return gitControlPath(UPDATE_STATE_FILE)
}

function readUpdateState() {
  const path = updateStatePath()
  if (path === undefined || !existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

// Durable event codes are fixed; captured command errors are redacted by the
// journal writer before the Host reads them.
function reportSupervisorStep(step, result, exitCode, diagnostic) {
  const statePath = updateStatePath()
  if (statePath === undefined) return
  const target = restartRequestTarget() ?? readUpdateState()?.target
  if (typeof target !== 'string' || !/^[a-f0-9]{40}$/iu.test(target)) return
  recordPhoenixUpdateStep(statePath, step, result, target, exitCode, diagnostic)
}

/**
 * This lightweight marker distinguishes a live supervised Host from an update
 * that no supervisor has consumed. No secrets, command lines or environment
 * data are persisted. A stale marker is never treated as proof of liveness.
 */
let lastSupervisorHeartbeatAt = 0
function reportSupervisorHeartbeat(host, hostRuntimeRoot) {
  const now = Date.now()
  if (now - lastSupervisorHeartbeatAt < SUPERVISOR_HEARTBEAT_MS) return
  const path = gitControlPath(SUPERVISOR_HEARTBEAT_FILE)
  if (path === undefined) return
  const temp = path + '.' + String(process.pid) + '.tmp'
  // Throttle failed writes too: disk locks should not flood the console.
  lastSupervisorHeartbeatAt = now
  try {
    writeFileSync(temp, JSON.stringify({
      schema: 1, at: new Date(now).toISOString(),
      supervisorPid: process.pid,
      hostPid: host?.pid ?? null,
      runtimeRoot: hostRuntimeRoot,
      // A healthy Host alone does not prove automatic updates are alive.
      updater: watcherSupervisor?.status() ?? { state: 'not-started', pid: null },
    }) + '\n', { mode: 0o600 })
    renameSync(temp, path)
  } catch (error) {
    try { unlinkSync(temp) } catch { /* best-effort telemetry only */ }
    console.error('[PHOENIX UPDATE] supervisor heartbeat write failed: '
      + (error instanceof Error ? error.message : String(error)))
  }
}

function clearPreparedRecord() {
  const path = preparedPath()
  if (path === undefined) return
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear consumed prepared marker: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function reanchorPreparedForLiveActivation(target) {
  const path = preparedPath()
  const prepared = readPreparedRecord()
  const liveHead = gitValue(root, ['rev-parse', 'HEAD'])
  if (path === undefined || prepared === undefined || liveHead === undefined) return false
  if (prepared.target !== target) return false
  if (preparedStageForTarget(target, { diagnose: true }) === undefined) return false
  if (prepared.base === liveHead) return true

  writeFileSync(path, JSON.stringify({
    ...prepared,
    base: liveHead,
    mode: 'full',
    reanchoredFromBase: typeof prepared.base === 'string' ? prepared.base : null,
    reanchoredAt: new Date().toISOString(),
  }, undefined, 2) + '\n', 'utf8')
  console.error(
    `[PHOENIX UPDATE] prepared candidate was built from runtime base ${String(prepared.base ?? 'unknown').slice(0, 12)}; `
    + `reanchored to live HEAD ${liveHead.slice(0, 12)} and forcing a full live build before activation.`,
  )
  return true
}

function activeRuntimePath() {
  return gitControlPath(ACTIVE_RUNTIME_FILE)
}

function readActiveRuntimeRecord() {
  const path = activeRuntimePath()
  if (path === undefined || !existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value?.schema !== 1 || typeof value.target !== 'string' || !/^[0-9a-f]{40}$/iu.test(value.target)) return undefined
    if (typeof value.path !== 'string' || value.path.trim().length === 0) return undefined
    return value
  } catch {
    return undefined
  }
}

function readPreparedRecord() {
  const path = preparedPath()
  if (path === undefined || !existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value?.schema !== 1 || typeof value.target !== 'string' || !/^[0-9a-f]{40}$/iu.test(value.target)) return undefined
    return value
  } catch {
    return undefined
  }
}

async function waitForPreparedUpdateAfterHostCrash() {
  let state = readUpdateState()
  const target = typeof state?.target === 'string' && /^[0-9a-f]{40}$/iu.test(state.target)
    ? state.target
    : undefined
  if (target === undefined || (state?.status !== 'preparing' && state?.status !== 'ready')) return undefined

  const immediate = readPreparedRecord()
  if (
    immediate?.target === target
    && preparedStageForTarget(immediate.target) !== undefined
  ) return immediate
  if (state.status === 'ready') return undefined

  console.error(
    '[PHOENIX UPDATE] Host exited while a stable update is still preparing; '
    + 'keeping Phoenix down briefly so the verified replacement can finish instead of restarting the broken Host.',
  )

  const deadline = Date.now() + CRASH_UPDATE_RECOVERY_WAIT_MS
  while (!shutdownRequested && Date.now() < deadline) {
    const prepared = readPreparedRecord()
    if (
      prepared?.target === target
      && preparedStageForTarget(prepared.target) !== undefined
    ) return prepared

    state = readUpdateState()
    if (state?.status === 'error' || state?.status === 'paused' || state?.status === 'off') {
      console.error(
        '[PHOENIX UPDATE] crash recovery stopped waiting because updater state became ' + String(state.status) + '.',
      )
      return undefined
    }
    if (state?.status !== 'preparing' && state?.status !== 'ready') return undefined
    await sleep(CONTROL_POLL_MS)
  }

  if (!shutdownRequested) {
    console.error(
      '[PHOENIX UPDATE] crash recovery timed out after ' + String(CRASH_UPDATE_RECOVERY_WAIT_MS)
      + 'ms; falling back to ordinary Host recovery.',
    )
  }
  return undefined
}

function runtimeBaseDirectory() {
  const configured = process.env.PHOENIX_UPDATE_TEMP?.trim()
  const base = configured !== undefined && configured.length > 0
    ? resolve(configured)
    : join(homedir(), 'p')
  mkdirSync(base, { recursive: true })
  return base
}

function persistentRuntime(target) {
  return join(runtimeBaseDirectory(), `phoenix-runtime-${stageIdentity()}-${target.slice(0, 12)}`)
}

function runtimePathKey(path) {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function runtimeDirectoriesForCleanup() {
  const base = runtimeBaseDirectory()
  // The hard cap belongs to this checkout, not every Phoenix installation
  // sharing ~/p. Counting other owners' runtimes can permanently block a
  // healthy checkout at 3/3 even when it has ample free capacity itself.
  // Never delete or count a different checkout's active/rollback worktrees.
  const ownedPrefix = `phoenix-runtime-${stageIdentity()}-`
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory()
      && /^phoenix-runtime-[0-9a-f]{10}-[0-9a-f]{12}$/iu.test(entry.name)
      && entry.name.toLowerCase().startsWith(ownedPrefix.toLowerCase()))
    .map(entry => join(base, entry.name))
}

function globalRuntimeDirectoriesForCleanup() {
  const base = runtimeBaseDirectory()
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory()
      && /^phoenix-runtime-[0-9a-f]{10}-[0-9a-f]{12}$/iu.test(entry.name))
    .map(entry => join(base, entry.name))
}

function stageDirectoriesForCleanup() {
  const base = runtimeBaseDirectory()
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory()
      && /^phoenix-stage-[0-9a-f]{10}(?:-conflict-\d+-\d+)?$/iu.test(entry.name))
    .map(entry => join(base, entry.name))
}

function stageProtectedByOwningCheckout(path) {
  const common = absoluteGitPath(path, gitValue(path, ['rev-parse', '--git-common-dir']))
  const head = gitValue(path, ['rev-parse', 'HEAD'])
  if (common === undefined || !existsSync(common) || head === undefined) return false

  // Another live checkout owns this stage, even between updater marker writes.
  const ourCommon = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir']))
  if (ourCommon === undefined || runtimePathKey(common) !== runtimePathKey(ourCommon)) return true

  const marker = join(common, PREPARED_FILE)
  if (existsSync(marker)) {
    try {
      const value = JSON.parse(readFileSync(marker, 'utf8'))
      if (
        value?.schema === 1
        && typeof value.target === 'string'
        && /^[0-9a-f]{40}$/iu.test(value.target)
        && value.target === head
      ) return true
    } catch {
      // Fall through to the active-preparation lease below.
    }
  }

  // A candidate is vulnerable before PREPARED_FILE exists: the updater writes
  // status=preparing before creating/reusing the staging worktree, then builds
  // there and only writes PREPARED_FILE after a successful smoke test. Storage
  // cleanup must therefore treat that state as a live lease for the matching
  // staging HEAD, otherwise it can remove files underneath tsc/tsdown.
  const statePath = join(common, UPDATE_STATE_FILE)
  if (!existsSync(statePath)) return false
  try {
    const state = JSON.parse(readFileSync(statePath, 'utf8'))
    return state?.status === 'preparing'
      && typeof state.target === 'string'
      && /^[0-9a-f]{40}$/iu.test(state.target)
  } catch {
    return false
  }
}

function managedDirectoryMtimeMs(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return Number.NEGATIVE_INFINITY
  }
}

function managedDirectoryAgeMs(path) {
  const mtimeMs = managedDirectoryMtimeMs(path)
  return Number.isFinite(mtimeMs)
    ? Math.max(0, Date.now() - mtimeMs)
    : Number.POSITIVE_INFINITY
}

function runtimeProtectedByOwningCheckout(path) {
  const common = absoluteGitPath(path, gitValue(path, ['rev-parse', '--git-common-dir']))
  if (common === undefined || !existsSync(common)) return false

  const marker = join(common, ACTIVE_RUNTIME_FILE)
  if (!existsSync(marker)) return false

  try {
    const value = JSON.parse(readFileSync(marker, 'utf8'))
    return value?.schema === 1
      && typeof value.path === 'string'
      && runtimePathKey(value.path) === runtimePathKey(path)
  } catch {
    return false
  }
}

function registeredWorktreePaths() {
  const result = spawnSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0 || typeof result.stdout !== 'string') return undefined

  const paths = new Set()
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line.startsWith('worktree ')) continue
    const worktreePath = line.slice('worktree '.length).trim()
    if (worktreePath.length > 0) paths.add(runtimePathKey(worktreePath))
  }
  return paths
}

// Busy Windows runtime trees may remain locked after Git already pruned their
// worktree entries. Throttle failures per path; periodic sweeps will retry
// without printing EBUSY in every supervisor loop.
const busyManagedRuntimeRetryAt = new Map()
const BUSY_MANAGED_RUNTIME_RETRY_MS = 5 * 60 * 1000

function removeOrphanedManagedDirectory(path, reportBusy = false) {
  const key = runtimePathKey(path)
  if ((busyManagedRuntimeRetryAt.get(key) ?? 0) > Date.now()) return false
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 250 })
    if (!existsSync(path)) busyManagedRuntimeRetryAt.delete(key)
    return !existsSync(path)
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'unknown'
    busyManagedRuntimeRetryAt.set(key, Date.now() + BUSY_MANAGED_RUNTIME_RETRY_MS)
    // Routine sweeps during compilation should quietly defer Windows-locked
    // files. Warn only when storage is actually being reclaimed to make room
    // for an update, or when the user explicitly requests offline repair.
    if (reportBusy) {
      console.error(
        `[PHOENIX UPDATE] orphaned managed runtime is no longer a Git worktree but Windows still has it open; cleanup deferred for 5 minutes: ${path} (${code})`,
      )
    }
    return false
  }
}

function removeManagedWorktree(path, registeredWorktrees = registeredWorktreePaths(), reportBusy = false) {
  // Some old runtime directories can survive after their Git worktree metadata
  // has already been pruned. Calling `git worktree remove` on those paths emits
  // the misleading fatal "is not a working tree" message forever. They are safe
  // to treat as orphaned managed storage only after the caller has already
  // applied active-runtime protection and retention-age checks.
  const key = runtimePathKey(path)
  if (registeredWorktrees === undefined || existsSync(join(path, '.phoenix-keep'))) return false
  if (!registeredWorktrees.has(key)) {
    return detachedWorktreeMetadata(path) && removeOrphanedManagedDirectory(path, reportBusy)
  }
  if (!sameRepository(path)) return false

  // Runtime worktrees contain very deep pnpm/node_modules paths. On Windows,
  // Git must opt into Win32 long-path handling or cleanup can fail with
  // "Filename too long" even though the worktree is otherwise removable.
  const result = spawnSync('git', ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', path], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  if (!existsSync(path)) return true

  const detail = typeof result.stderr === 'string' ? result.stderr.trim() : ''

  // Git's worktree registry can change between the initial snapshot and this
  // removal attempt (for example after prune or a completed handoff). Re-check
  // it before declaring the directory "in use". If Git itself says the path is
  // not a worktree, treat it as orphaned managed storage and remove it directly.
  const refreshedWorktrees = registeredWorktreePaths()
  const becameOrphaned = refreshedWorktrees !== undefined && !refreshedWorktrees.has(key)
    && detachedWorktreeMetadata(path)
  if (becameOrphaned) {
    return removeOrphanedManagedDirectory(path, reportBusy)
  }

  // For an actually registered worktree, a failed remove usually means Windows
  // still owns cwd, DLL, node_modules, or compiler handles. Never recursively
  // delete a registered tree after Git refuses removal.
  console.error(
    `[PHOENIX UPDATE] registered managed worktree cleanup deferred because it is still in use: ${path}`
    + (detail.length > 0 ? ` (${detail})` : ''),
  )
  return false
}

// When a checkout identity changes, old updater worktrees can stay under ~/p.
// Reclaim strict generated names when (1) owned by this checkout and unleased,
// (2) orphan metadata proves the original owner is gone, or (3) an independent
// OFFICIAL PHOENIX checkout has been dormant for a full week. Case (3) must
// also prove linked-worktree Git ownership and absence of running processes
// or a fresh supervisor heartbeat. Preserve project/evidence folders,
// user keep markers, and all unverifiable or active checkouts.
const DETACHED_STORAGE_MIN_AGE_MS = 24 * 60 * 60 * 1000
// Older PHOENIX checkouts may leave registered worktrees and durable markers
// behind even after their supervisor has stopped. Give those installations a
// full week before retiring their updater-generated directories.
const RETIRED_CHECKOUT_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000
const DETACHED_STORAGE_SWEEP_INTERVAL_MS = 60 * 60 * 1000
let nextDetachedStorageSweepAt = 0

function detachedWorktreeMetadata(path) {
  const dotGit = join(path, '.git')
  if (!existsSync(dotGit)) return true
  try {
    if (!statSync(dotGit).isFile()) return false
    const match = /^gitdir:\s*(.+)\s*$/imu.exec(readFileSync(dotGit, 'utf8'))
    if (!match) return false
    const gitDir = resolve(path, match[1].trim())
    if (!existsSync(gitDir)) return true
    const commonFile = join(gitDir, 'commondir')
    if (!existsSync(commonFile)) return false
    const common = readFileSync(commonFile, 'utf8').trim()
    return common.length > 0 && !existsSync(resolve(gitDir, common))
  } catch {
    return false // Unreadable metadata is not proof of abandonment.
  }
}

function retiredPhoenixCheckoutOwner(path) {
  // Only on Windows, for the official PHOENIX repository, and NEVER when a
  // previous checkout's supervisor has emitted a recent heartbeat.
  if (process.platform !== 'win32' || !officialPhoenixRemote()
    || managedDirectoryAgeMs(path) < RETIRED_CHECKOUT_MIN_AGE_MS) return undefined
  // Require a genuine linked Git worktree, not an unrelated repository that
  // happens to have a generated-looking folder name. A user keep marker
  // always wins over automatic cleanup.
  const dotGit = join(path, '.git')
  if (existsSync(join(path, '.phoenix-keep'))) return undefined
  try {
    if (!statSync(dotGit).isFile()) return undefined
  } catch { return undefined }
  const common = absoluteGitPath(path, gitValue(path, ['rev-parse', '--git-common-dir']))
  const currentCommon = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir']))
  if (common === undefined || currentCommon === undefined
    || runtimePathKey(common) === runtimePathKey(currentCommon)
    || !existsSync(common) || !/[/\\]\.git$/iu.test(common)) return undefined
  const owner = dirname(common)
  // This is not a generic directory deletion rule: the other checkout must
  // still be an official PHOENIX checkout with an updater and launcher.
  if (!existsSync(join(owner, 'phoenix-windows.cmd'))
    || !existsSync(join(owner, 'scripts', 'phoenix-auto-update.mjs'))) return undefined
  const remote = gitValue(owner, ['remote', 'get-url', 'origin'])
  const normalized = remote?.replaceAll('\\', '/').replace(/\.git$/iu, '').toLowerCase()
  if (normalized !== 'https://github.com/arisnachy/phoenix-harnes'
    && normalized !== 'git@github.com:arisnachy/phoenix-harnes') return undefined

  const heartbeatPath = join(common, SUPERVISOR_HEARTBEAT_FILE)
  try {
    if (existsSync(heartbeatPath)) {
      const heartbeat = JSON.parse(readFileSync(heartbeatPath, 'utf8'))
      const last = Date.parse(heartbeat?.at ?? '')
      // A recent valid heartbeat is enough to protect the entire other
      // checkout, even when its command line does not reveal the cwd.
      if (heartbeat?.schema !== 1 || !Number.isFinite(last)
        || Date.now() - last < RETIRED_CHECKOUT_MIN_AGE_MS) return undefined
    }
  } catch {
    return undefined // An unreadable heartbeat is not proof of inactivity.
  }
  const known = gitValue(owner, ['worktree', 'list', '--porcelain'])
  if (known === undefined || !known.split(/\r?\n/u).some(line =>
    line.startsWith('worktree ')
      && runtimePathKey(line.slice('worktree '.length).trim()) === runtimePathKey(path))) return undefined
  return owner
}

/**
 * Retire old, official updater worktrees through THEIR owning Git checkout.
 * Never rmSync a registered worktree. The caller must prove the owner and
 * candidate are not referenced by a Windows process before calling.
 */
function removeRetiredPhoenixWorktree(path, owner) {
  if (retiredPhoenixCheckoutOwner(path) !== owner) return false
  const head = gitValue(path, ['rev-parse', 'HEAD'])
  const result = spawnSync('git', ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', path], {
    cwd: owner, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0 || existsSync(path)) return false
  // Retire only exact, stale pointers from the dormant owner checkout.
  // Its next boot may safely prepare a fresh staging/runtime when required.
  const common = join(owner, '.git')
  const marker = join(common, ACTIVE_RUNTIME_FILE)
  try {
    if (existsSync(marker)) {
      const value = JSON.parse(readFileSync(marker, 'utf8'))
      if (value?.schema === 1 && typeof value.path === 'string'
        && runtimePathKey(value.path) === runtimePathKey(path)) unlinkSync(marker)
    }
  } catch { /* Best-effort stale marker repair; never remove other data. */ }
  const prepared = join(common, PREPARED_FILE)
  try {
    if (existsSync(prepared) && typeof head === 'string') {
      const value = JSON.parse(readFileSync(prepared, 'utf8'))
      if (value?.schema === 1 && value.target === head
        && path.toLowerCase().includes('phoenix-stage-')) unlinkSync(prepared)
    }
  } catch { /* A later boot can revalidate the record. */ }
  return true
}

function detachedStorageCandidateKind(path, registeredWorktrees) {
  const key = runtimePathKey(path)
  if (registeredWorktrees.has(key)) {
    // Previous identities can still be registered against this very Git
    // checkout. They were previously excluded from ALL legacy cleanup.
    // Only strict updater-generated paths from the same Git owner are eligible.
    // Generated build files may make a retired worktree dirty; check live leases instead.
    if (!sameRepository(path)
      || runtimeProtectedByOwningCheckout(path)
      || stageProtectedByOwningCheckout(path)) return undefined
    return 'owned'
  }
  if (detachedWorktreeMetadata(path)) return 'orphan'
  return retiredPhoenixCheckoutOwner(path) === undefined ? undefined : 'retired'
}

function detachedStorageCandidates(keep, registeredWorktrees) {
  const base = runtimeBaseDirectory()
  const ownedRuntimePrefix = ('phoenix-runtime-' + stageIdentity() + '-').toLowerCase()
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory()
      && /^(?:phoenix-runtime-[0-9a-f]{10}-[0-9a-f]{12}|phoenix-stage-[0-9a-f]{10}(?:-conflict-\d+-\d+)?)$/iu.test(entry.name)
      && !entry.name.toLowerCase().startsWith(ownedRuntimePrefix))
    .map(entry => join(base, entry.name))
    .filter(candidate => !keep.has(runtimePathKey(candidate))
      && runtimePathKey(candidate) !== runtimePathKey(persistentStage())
      && !existsSync(join(candidate, '.phoenix-keep'))
      && managedDirectoryAgeMs(candidate) >= DETACHED_STORAGE_MIN_AGE_MS)
    .map(path => ({ path, kind: detachedStorageCandidateKind(path, registeredWorktrees) }))
    .filter(candidate => candidate.kind !== undefined)
    .sort((a, b) => managedDirectoryMtimeMs(a.path) - managedDirectoryMtimeMs(b.path))
    .slice(0, 32)
}

function windowsProcessReferences(paths) {
  if (process.platform !== 'win32' || paths.length === 0) return undefined
  const quoted = paths.map(path => "'" + path.replaceAll("'", "''") + "'").join(', ')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$paths = @(' + quoted + ')',
    '$processes = @(Get-CimInstance Win32_Process)',
    'foreach ($path in $paths) { foreach ($p in $processes) {',
    'if ($p.ProcessId -eq $PID) { continue }',
    '$command = [string]$p.CommandLine',
    '$executable = [string]$p.ExecutablePath',
    'if ($command.IndexOf($path, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or $executable.IndexOf($path, [StringComparison]::OrdinalIgnoreCase) -ge 0) { Write-Output $path; break }',
    '} }',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.error !== undefined || result.status !== 0 || typeof result.stdout !== 'string') return undefined
  return new Set(result.stdout.split(/\r?\n/u).filter(Boolean).map(runtimePathKey))
}

function cleanupDetachedLegacyStorage(keep, reportBusy = false, liveMigration = false) {
  if (!reportBusy && Date.now() < nextDetachedStorageSweepAt) return
  nextDetachedStorageSweepAt = Date.now() + DETACHED_STORAGE_SWEEP_INTERVAL_MS
  const registered = registeredWorktreePaths()
  if (registered === undefined) return // Git ownership cannot be verified.
  const candidates = detachedStorageCandidates(keep, registered)
  if (candidates.length === 0) return
  // Fail closed when the Windows process census is unavailable.
  const retiredOwners = new Map(candidates.filter(candidate => candidate.kind === 'retired')
    .map(candidate => [runtimePathKey(candidate.path), retiredPhoenixCheckoutOwner(candidate.path)]))
  const inspected = [...candidates.map(candidate => candidate.path),
    ...[...retiredOwners.values()].filter(Boolean)]
  const busyPaths = windowsProcessReferences(inspected)
  if (busyPaths === undefined) {
    if (reportBusy) console.error('[PHOENIX STORAGE] legacy cleanup skipped: process inspection unavailable.')
    return
  }
  for (const { path: candidate, kind } of candidates) {
    if (liveMigration && !liveStorageMigrationAllowed()) return
    const key = runtimePathKey(candidate)
    const retiredOwner = retiredOwners.get(key)
    if (busyPaths.has(key) || keep.has(key)
      || (kind === 'retired' && (retiredOwner === undefined
        || busyPaths.has(runtimePathKey(retiredOwner))))
      || managedDirectoryAgeMs(candidate) < DETACHED_STORAGE_MIN_AGE_MS) continue
    // Revalidate after the process census. A supervisor may have activated an
    // old runtime or a separate updater may have changed its Git ownership.
    const refreshed = registeredWorktreePaths()
    if (refreshed === undefined || detachedStorageCandidateKind(candidate, refreshed) !== kind) continue
    const removed = kind === 'owned'
      ? removeManagedWorktree(candidate, refreshed, reportBusy)
      : kind === 'retired'
        ? removeRetiredPhoenixWorktree(candidate, retiredOwner)
        : removeOrphanedManagedDirectory(candidate, reportBusy)
    if (removed) console.error('[PHOENIX STORAGE] reclaimed retired updater directory: ' + candidate)
  }
}

// Called by the updater loaded from the NEW runtime, even when the long-lived
// supervisor is still executing an older release. Require a healthy current
// Host and an idle update transaction before touching any disposable storage.
function liveStorageMigrationAllowed() {
  if (process.platform !== 'win32' || process.env.PHOENIX_UPDATE_SUPERVISED !== '1'
    || !officialPhoenixRemote()) return false
  const expected = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  if (!expected || runtimePathKey(expected) !== runtimePathKey(supervisorSourceRoot)) return false
  try {
    const heartbeatPath = gitControlPath(SUPERVISOR_HEARTBEAT_FILE)
    const heartbeat = JSON.parse(readFileSync(heartbeatPath, 'utf8'))
    const age = Date.now() - Date.parse(heartbeat.at)
    if (heartbeat.schema !== 1 || !Number.isFinite(age) || age < 0 || age > 30_000
      || !Number.isInteger(heartbeat.hostPid) || heartbeat.hostPid <= 0
      || !Number.isInteger(heartbeat.supervisorPid) || heartbeat.supervisorPid <= 0
      || runtimePathKey(heartbeat.runtimeRoot) !== runtimePathKey(expected)) return false
    process.kill(heartbeat.hostPid, 0)
    process.kill(heartbeat.supervisorPid, 0)
    const state = readUpdateState()
    if (!state || !['current', 'updated', 'checking', 'paused', 'available'].includes(state.status)) return false
    for (const marker of [PREPARED_FILE, RESTART_REQUEST_FILE, HOST_RESTART_REQUEST_FILE]) {
      const path = gitControlPath(marker)
      if (!path || existsSync(path)) return false
    }
    const activePath = activeRuntimePath()
    if (!activePath) return false
    const active = readActiveRuntimeRecord()
    if (active) {
      if (runtimePathKey(active.path) !== runtimePathKey(expected)
        || !Number.isFinite(Date.parse(active.healthyAt ?? ''))
        || gitValue(expected, ['rev-parse', 'HEAD']) !== active.target) return false
    } else if (existsSync(activePath) || runtimePathKey(expected) !== runtimePathKey(root)) return false
    return sameRepository(expected)
  } catch {
    return false
  }
}

// A quarantine is not automatically disposable just because of its name.
// Accelerate only an unregistered linked worktree with an explicit pointer to
// this checkout's missing Git metadata. Unknown directories retain normal
// retention/protection policy; never delete an active or foreign checkout.
function ownedOrphanedStageQuarantine(path, registered) {
  if (registered === undefined || registered.has(runtimePathKey(path))
    || existsSync(join(path, '.phoenix-keep'))) return false
  try {
    const dotGit = join(path, '.git')
    if (!lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink() || !lstatSync(dotGit).isFile()) return false
    const match = /^gitdir:\s*(.+)\s*$/imu.exec(readFileSync(dotGit, 'utf8'))
    const common = absoluteGitPath(root, gitValue(root, ['rev-parse', '--git-common-dir']))
    if (!match || !common) return false
    const linked = resolve(path, match[1].trim())
    const worktrees = runtimePathKey(join(common, 'worktrees'))
    if (runtimePathKey(dirname(linked)) !== worktrees || existsSync(linked)) return false
    return detachedWorktreeMetadata(path)
  } catch {
    return false
  }
}

function cleanupBlockingStageQuarantines() {
  if (!liveStorageMigrationAllowed()) return
  const keep = new Set([root, supervisorSourceRoot, runtimeRoot,
    readActiveRuntimeRecord()?.path, process.env.PHOENIX_RUNTIME_ROOT].filter(Boolean).map(runtimePathKey))
  const canonical = runtimePathKey(persistentStage())
  const prefix = canonical.toLowerCase() + '-conflict-'
  const registered = registeredWorktreePaths()
  if (registered === undefined) return
  const stages = stageDirectoriesForCleanup()
  const hasQuarantine = stages.some(candidate => runtimePathKey(candidate).toLowerCase().startsWith(prefix))
  for (const candidate of stages) {
    const key = runtimePathKey(candidate)
    // A broken canonical linked worktree can itself block recovery. Reclaim
    // it only with the same ownership evidence as an orphaned quarantine.
    if ((!key.toLowerCase().startsWith(prefix) && !(key === canonical && hasQuarantine))
      || keep.has(key) || !ownedOrphanedStageQuarantine(candidate, registered)) continue
    const busy = windowsProcessReferences([candidate])
    if (busy === undefined || busy.has(key) || !liveStorageMigrationAllowed()) continue
    const refreshed = registeredWorktreePaths()
    if (!ownedOrphanedStageQuarantine(candidate, refreshed)
      || runtimeProtectedByOwningCheckout(candidate) || stageProtectedByOwningCheckout(candidate)) continue
    if (removeOrphanedManagedDirectory(candidate, true)) {
      console.error('[PHOENIX STORAGE] reclaimed verified orphan staging directory: ' + candidate)
    }
  }
}

function cleanupObsoleteRuntimes(extraKeep = [], {
  reportBusy = false,
  releaseRollback = false,
  reapDormantStage = false,
  liveMigration = false,
} = {}) {
  if (liveMigration && !liveStorageMigrationAllowed()) return
  const keep = new Set([root, supervisorSourceRoot, ...extraKeep.filter(Boolean)].map(runtimePathKey))
  const active = readActiveRuntimeRecord()
  if (active?.path !== undefined) keep.add(runtimePathKey(active.path))
  if (runtimeRoot !== root) keep.add(runtimePathKey(runtimeRoot))
  const inheritedRuntimeRoot = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  if (inheritedRuntimeRoot !== undefined && inheritedRuntimeRoot.length > 0
    && runtimePathKey(inheritedRuntimeRoot) === runtimePathKey(runtimeRoot)) {
    keep.add(runtimePathKey(inheritedRuntimeRoot))
  }

  const registeredWorktrees = registeredWorktreePaths()
  if (registeredWorktrees === undefined) return // Never delete without Git ownership evidence.
  let removedRuntimes = 0
  let removedStages = 0

  const inactiveRuntimes = runtimeDirectoriesForCleanup()
    .filter((candidate) => {
      const key = runtimePathKey(candidate)
      return !keep.has(key) && !existsSync(join(candidate, '.phoenix-keep'))
        && !runtimeProtectedByOwningCheckout(candidate)
    })
    .sort((left, right) => {
      const backup = typeof active?.previousHealthyPath === 'string' ? runtimePathKey(active.previousHealthyPath) : undefined
      return Number(runtimePathKey(right) === backup) - Number(runtimePathKey(left) === backup)
        || managedDirectoryMtimeMs(right) - managedDirectoryMtimeMs(left)
    })

  // Preserve one recovery runtime by default, including after verified health.
  // Explicit opt-out and pre-health protection retain their existing meaning.
  const inactiveBackupLimit = releaseRollback ? 0 : Math.max(MAX_INACTIVE_RUNTIME_BACKUPS,
    active !== undefined && !Number.isFinite(Date.parse(active.healthyAt ?? '')) ? 1 : 0)
  let retainedInactiveRuntimes = 0
  const cleanupOrder = [...inactiveRuntimes.slice(0, inactiveBackupLimit),
    ...inactiveRuntimes.slice(inactiveBackupLimit).reverse()]
  for (const candidate of cleanupOrder) {
    if (liveMigration && !liveStorageMigrationAllowed()) return
    if (retainedInactiveRuntimes < inactiveBackupLimit) {
      retainedInactiveRuntimes += 1
      continue
    }

    if (process.platform === 'win32') {
      const references = windowsProcessReferences([candidate])
      if (references === undefined || references.has(runtimePathKey(candidate))) continue
    }
    if (liveMigration && !liveStorageMigrationAllowed()) return
    if (runtimeProtectedByOwningCheckout(candidate)) continue
    if (!removeManagedWorktree(candidate, registeredWorktrees, reportBusy)) continue
    removedRuntimes += 1
    console.error(`[PHOENIX UPDATE] removed obsolete isolated runtime: ${candidate}`)
  }

  const currentStage = runtimePathKey(persistentStage())
  for (const candidate of stageDirectoriesForCleanup()) {
    if (liveMigration && !liveStorageMigrationAllowed()) return
    const key = runtimePathKey(candidate)
    // Never touch the current stage while the update watcher can reuse it.
    // Only the normal shutdown (after the watcher stopped) or an explicitly
    // validated offline repair can retire this expensive build cache.
    // A still-prepared target / in-progress build is protected in all modes.
    if (key === currentStage && !reapDormantStage) continue
    if (keep.has(key) || existsSync(join(candidate, '.phoenix-keep'))) continue
    // The ordinary janitor may remove only this checkout's registered stages.
    // Detached old identities go through the age/process-checked legacy path.
    if (!sameRepository(candidate)) continue
    if (stageProtectedByOwningCheckout(candidate)) continue
    if (key === currentStage) {
      if (readPreparedRecord()?.target || readUpdateState()?.status === 'preparing') continue
      // A different process may still hold a compiler or node_modules handle.
      // For the current stage require a successful Windows process census.
      if (process.platform === 'win32') {
        const references = windowsProcessReferences([candidate])
        if (references === undefined || references.has(key)) continue
      }
    } else if (managedDirectoryAgeMs(candidate) < STAGE_STORAGE_RETENTION_MS) continue
    if (liveMigration && !liveStorageMigrationAllowed()) return
    if (stageProtectedByOwningCheckout(candidate)) continue
    if (!removeManagedWorktree(candidate, registeredWorktrees, reportBusy)) continue
    removedStages += 1
    console.error(`[PHOENIX UPDATE] removed stale updater staging worktree: ${candidate}`)
  }

  const prune = spawnSync('git', ['worktree', 'prune', '--expire', 'now'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (prune.status !== 0) {
    const detail = typeof prune.stderr === 'string' ? prune.stderr.trim() : ''
    console.error(
      `[PHOENIX UPDATE] warning: git worktree prune failed${detail.length > 0 ? `: ${detail}` : ''}`,
    )
  } else if (removedRuntimes > 0 || removedStages > 0) {
    console.error(
      `[PHOENIX UPDATE] storage cleanup removed ${String(removedRuntimes)} obsolete runtime(s) `
      + `and ${String(removedStages)} stale staging worktree(s); `
      + `inactive runtime backups kept: ${String(retainedInactiveRuntimes)}.`,
    )
  }
  if (!liveMigration || liveStorageMigrationAllowed()) cleanupDetachedLegacyStorage(keep, reportBusy, liveMigration)
  // This additional migration is intentionally separate from disposable
  // runtimes: old development worktrees require proof of integration and
  // absence of user files. Run it only during the guarded idle transaction.
  if (liveMigration && liveStorageMigrationAllowed()) {
    retireIntegratedWorkspaces({
      root, base: runtimeBaseDirectory(), keep, pathKey: runtimePathKey,
      registered: registeredWorktreePaths(), processReferences: windowsProcessReferences,
      leaseValid: liveStorageMigrationAllowed,
    })
  }
}

// A busy orphan must not make the optional rollback cushion permanently block
// all future updates. Only when the hard cap is reached, sacrifice an inactive
// backup (oldest first). The running runtime, active marker, runtime held by
// a different checkout, and the intended candidate remain protected.
function reclaimInactiveBackupForCapacity(nextRuntime, { liveMigration = false } = {}) {
  if (liveMigration && !liveStorageMigrationAllowed()) return
  const keep = new Set([runtimeRoot, nextRuntime, root, supervisorSourceRoot].map(runtimePathKey))
  const active = readActiveRuntimeRecord()
  if (active?.path) keep.add(runtimePathKey(active.path))
  const inherited = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  if (inherited && runtimePathKey(inherited) === runtimePathKey(runtimeRoot)) keep.add(runtimePathKey(inherited))
  const registered = registeredWorktreePaths()
  const inactive = runtimeDirectoriesForCleanup()
    .filter(path => !keep.has(runtimePathKey(path)) && !existsSync(join(path, '.phoenix-keep'))
      && !runtimeProtectedByOwningCheckout(path))
    .sort((left, right) => {
      const backup = typeof active?.previousHealthyPath === 'string' ? runtimePathKey(active.previousHealthyPath) : undefined
      return Number(runtimePathKey(right) === backup) - Number(runtimePathKey(left) === backup)
        || managedDirectoryMtimeMs(right) - managedDirectoryMtimeMs(left)
    })
  const backupLimit = Math.max(MAX_INACTIVE_RUNTIME_BACKUPS,
    active !== undefined && !Number.isFinite(Date.parse(active.healthyAt ?? '')) ? 1 : 0)
  for (const candidate of inactive.slice(backupLimit).reverse()) {
    if (runtimeDirectoriesForCleanup().length < MAX_RUNTIME_DIRECTORIES) break
    if (registered === undefined) break
    if (process.platform === 'win32') {
      const references = windowsProcessReferences([candidate])
      if (references === undefined || references.has(runtimePathKey(candidate))) continue
    }
    // Recheck the live lease and ownership after the process census, just before deletion.
    if (liveMigration && !liveStorageMigrationAllowed()) return
    if (runtimeProtectedByOwningCheckout(candidate)) continue
    if (!removeManagedWorktree(candidate, registered, true)) continue
    console.error(`[PHOENIX UPDATE] reclaimed inactive rollback runtime to stay within storage limit: ${candidate}`)
  }
}

/**
 * An update candidate that failed compilation must not consume a rollback
 * slot until a future five-minute sweep. The supervised build process has
 * already exited when this is called. Remove ONLY the candidate for the
 * failed SHA, never the running Host or an active record from any checkout.
 * If Windows still has file handles open, leave it alone for offline repair.
 */
function cleanupFailedPreparedRuntime(target) {
  const candidate = persistentRuntime(target)
  const key = runtimePathKey(candidate)
  const active = readActiveRuntimeRecord()
  if (!existsSync(candidate)
    || key === runtimePathKey(runtimeRoot)
    || key === runtimePathKey(root)
    || key === runtimePathKey(supervisorSourceRoot)
    || existsSync(join(candidate, '.phoenix-keep'))
    || (active?.path !== undefined && key === runtimePathKey(active.path))
    || runtimeProtectedByOwningCheckout(candidate)) return
  const registered = registeredWorktreePaths()
  if (registered === undefined) return
  if (process.platform === 'win32') {
    const references = windowsProcessReferences([candidate])
    if (references === undefined || references.has(key)) return
  }
  if (removeManagedWorktree(candidate, registered, true)) {
    console.error(`[PHOENIX UPDATE] removed failed isolated runtime before it consumed another storage slot: ${candidate}`)
  }
}

/**
 * A hard disk-space budget, separate from the number of worktrees. Some
 * worktrees are giant because they contain pnpm dependencies. Never allocate
 * another runtime when the disk is already close to exhaustion.
 */
function assertRuntimeDiskHeadroom() {
  const reserveBytes = MIN_RUNTIME_DISK_FREE_GIB * 1024 ** 3
  let freeBytes
  try {
    const volume = statfsSync(runtimeBaseDirectory())
    freeBytes = volume.bavail * volume.bsize
  } catch (error) {
    if (process.platform !== 'win32') return
    throw new Error(
      'PHOENIX cannot verify Windows disk free space before creating a runtime. '
      + 'The existing Host stays online; inspect .dsh, p and pnpm with '
      + 'node scripts/phoenix-storage-audit.mjs --diagnose. '
      + (error instanceof Error ? error.message : String(error)),
    )
  }
  if (!Number.isFinite(freeBytes) || freeBytes < reserveBytes) {
    const available = Number.isFinite(freeBytes)
      ? (freeBytes / (1024 ** 3)).toFixed(2) + ' GiB'
      : 'unknown'
    throw new Error(
      'PHOENIX disk headroom safety: only ' + available
      + ' free; need at least ' + String(MIN_RUNTIME_DISK_FREE_GIB)
      + ' GiB before allocating another runtime. No files were removed. '
      + 'Run node scripts/phoenix-storage-audit.mjs --diagnose to locate the growth.',
    )
  }
}

function assertRuntimeStorageCapacity(nextRuntime) {
  if (existsSync(nextRuntime)) return

  // Reclaim everything safe before allocating another full dependency/build
  // tree. If stale Windows handles still prevent enough cleanup, fail closed:
  // keep the current healthy Host and retry later instead of consuming disk.
  // Only surface Windows EBUSY as a warning when the hard storage limit is
  // actually obstructing the next runtime. Ordinary locked orphans are safe
  // to defer silently; repeat warnings otherwise look like restart failures.
  const storageAtHardCap = runtimeDirectoriesForCleanup().length >= MAX_RUNTIME_DIRECTORIES
  cleanupObsoleteRuntimes([runtimeRoot], { reportBusy: storageAtHardCap })
  if (runtimeDirectoriesForCleanup().length >= MAX_RUNTIME_DIRECTORIES) {
    reclaimInactiveBackupForCapacity(nextRuntime)
  }
  // Cleanup may free space. Measure only AFTER it has been attempted.
  // The count cap remains independent and is checked below.
  assertRuntimeDiskHeadroom()
  const runtimeCount = runtimeDirectoriesForCleanup().length
  const globalCount = globalRuntimeDirectoriesForCleanup().length
  if (globalCount >= GLOBAL_RUNTIME_DIRECTORY_LIMIT) {
    throw new Error(
      `global PHOENIX runtime storage limit reached (${String(globalCount)}/${String(GLOBAL_RUNTIME_DIRECTORY_LIMIT)} directories across checkouts); `
      + 'no new multi-gigabyte runtime will be allocated. The current Host remains active; run the guarded offline storage repair.',
    )
  }
  if (runtimeCount < MAX_RUNTIME_DIRECTORIES) return
  if (process.platform === 'win32' && !Number.isFinite(configuredRuntimeDirectoryLimit)) {
    const active = readActiveRuntimeRecord()
    if (active?.healthyAt && Number.isFinite(Date.parse(active.healthyAt))
      && runtimePathKey(active.path) === runtimePathKey(runtimeRoot)
      && gitValue(runtimeRoot, ['rev-parse', 'HEAD']) === active.target
      && hasDetachedRuntimeReserve({
        directories: runtimeDirectoriesForCleanup(),
        registered: registeredWorktreePaths(),
        activePath: active.path,
        limit: MAX_RUNTIME_DIRECTORIES,
        pathKey: runtimePathKey,
      })) return
  }

  throw new Error(
    `runtime storage safety limit reached (${String(runtimeCount)}/${String(MAX_RUNTIME_DIRECTORIES)} managed runtime directories); `
    + `refusing to create another runtime at ${nextRuntime}. PHOENIX will keep the current Host alive and retry cleanup automatically. `
    + 'If Windows keeps a stale runtime locked, close PHOENIX and run scripts/phoenix-windows-storage-repair.ps1 -Apply from your checkout.',
  )
}

function runChecked(cwd, bin, args, label) {
  const step = {
    'create isolated runtime worktree': 'git-worktree',
    'reset isolated runtime': 'git-reset',
    'clean isolated runtime': 'git-clean',
    'install isolated runtime dependencies': 'dependencies',
    'build isolated runtime': 'build',
    'smoke-test isolated runtime': 'smoke',
  }[label]
  if (step) reportSupervisorStep(step, 'started')
  const currentTarget = restartRequestTarget() ?? readUpdateState()?.target
  const journalStatePath = updateStatePath()
  const liveEligible = step !== undefined && typeof currentTarget === 'string'
    && /^[a-f0-9]{40}$/iu.test(currentTarget) && journalStatePath !== undefined
  // A previous runtime can supervise a newer stable update. The optional
  // live-output helper may not exist in that older runtime. Never invoke Node
  // with a missing path: run the ORIGINAL command and stream it directly
  // instead. The same supervisor journals started/failed/ok in both modes.
  // First pin the matching helper modules outside all disposable worktrees.
  // A live supervisor can outlast the runtime that originally supplied them.
  const helperCandidate = liveEligible
    ? pinPhoenixUpdateLiveHelper(supervisorSourceRoot, journalStatePath)
      // A legacy supervisor can still be executing from an old isolated
      // runtime whose scripts were pruned. Rescue the matching helper/state
      // pair from the OFFICIAL durable checkout instead of asking Node to
      // execute an absent helper under phoenix-runtime-*/scripts.
      ?? (typeof root === 'string' && root !== supervisorSourceRoot && officialPhoenixRemote()
        ? pinPhoenixUpdateLiveHelper(root, journalStatePath)
        : undefined)
    : undefined
  if (helperCandidate !== undefined) pinnedLiveHelper = helperCandidate
  const liveHelper = pinnedLiveHelper
  const live = liveEligible && validPinnedPhoenixUpdateLiveHelper(liveHelper)
  const directStream = liveEligible && !live
  if (directStream && !missingLiveHelperReported) {
    missingLiveHelperReported = true
    console.error('[PHOENIX UPDATE] optional live output helper missing in the running supervisor; '
      + 'executing the updater step directly with visible console output while preserving the current Host.')
  }
  const liveArgs = live ? [
    liveHelper,
    JSON.stringify({ cwd, bin, args, step, target: currentTarget, statePath: journalStatePath }),
  ] : args
  const result = spawnSync(live ? process.execPath : bin, liveArgs, {
    cwd,
    env: process.env,
    encoding: 'utf8',
    stdio: live || directStream ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: hideRuntimeWindows,
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.error !== undefined || (result.status ?? 1) !== 0) {
    const diagnostic = [
      result.error?.stack ?? result.error?.message,
      result.stderr && `STDERR:\n${result.stderr}`,
      result.stdout && `STDOUT:\n${result.stdout}`,
    ].filter(Boolean).join('\n')
    if (step) reportSupervisorStep(step, 'failed', result.status ?? 1, diagnostic)
    if (result.error !== undefined) throw new Error(`${label}: ${result.error.message}`)
    throw new Error(`${label} exited with ${String(result.status ?? 1)}`)
  }
  if (step) reportSupervisorStep(step, 'ok', 0)
}

function runPnpm(cwd, args, label) {
  const commandProcessor = process.env.ComSpec ?? 'cmd.exe'
  const pnpmCommand = process.env.PHOENIX_PNPM?.trim() || 'corepack pnpm'
  const commandLine = `${pnpmCommand} ${args.join(' ')}`
  runChecked(cwd, commandProcessor, ['/d', '/s', '/c', commandLine], label)
}

function preparedStageForTarget(target, { diagnose = false } = {}) {
  const prepared = readPreparedRecord()
  if (prepared?.target !== target) {
    if (diagnose) console.error('[PHOENIX UPDATE] prepared candidate validation failed: prepared marker is missing or targets a different commit.')
    return undefined
  }
  const stage = persistentStage()
  if (!sameRepository(stage)) {
    if (diagnose) console.error(`[PHOENIX UPDATE] prepared candidate validation failed: staging worktree is missing or belongs to a different repository: ${stage}`)
    return undefined
  }
  if (!gitClean(stage)) {
    if (diagnose) console.error(`[PHOENIX UPDATE] prepared candidate validation failed: staging worktree is not clean: ${stage}`)
    return undefined
  }
  const stageHead = gitValue(stage, ['rev-parse', 'HEAD'])
  if (stageHead !== target) {
    if (diagnose) {
      console.error(
        `[PHOENIX UPDATE] prepared candidate validation failed: staging HEAD ${String(stageHead ?? 'unknown').slice(0, 12)} `
        + `does not match target ${target.slice(0, 12)}.`,
      )
    }
    return undefined
  }
  // A prepared candidate is a source checkout plus the verified preparation
  // marker. Do not require apps/cli/lib/bin.js here: documentation-only and
  // client-only plans are allowed to prepare without a fresh Host build, and
  // live/isolated activation performs its own build + smoke verification.
  const stagedActivator = join(stage, 'scripts', 'phoenix-activate-prepared.mjs')
  if (!existsSync(stagedActivator)) {
    if (diagnose) console.error(`[PHOENIX UPDATE] prepared candidate validation failed: staged activator is missing: ${stagedActivator}`)
    return undefined
  }
  return stage
}

function compiledRuntimeEntrypoint(path) {
  const deployed = join(path, 'runtime-app', 'lib', 'bin.js')
  if (existsSync(deployed)) return deployed
  const workspaceBuild = join(path, 'apps', 'cli', 'lib', 'bin.js')
  return existsSync(workspaceBuild) ? workspaceBuild : undefined
}

/** Bind the executable bytes and exact source commit at launch.
 * This attests the launcher, not every dynamically loaded dependency. */
function runtimeLaunchIdentity(path) {
  const head = gitValue(path, ['rev-parse', 'HEAD'])
  const compiled = compiledRuntimeEntrypoint(path)
  const entrypoint = compiled ?? join(path, 'apps', 'cli', 'src', 'bin.ts')
  if (typeof head !== 'string' || !/^[a-f0-9]{40}$/iu.test(head)) return undefined
  try {
    const entrypointSha256 = createHash('sha256').update(readFileSync(entrypoint)).digest('hex')
    return { sourceHead: head, entrypointPath: runtimePathKey(entrypoint), entrypointSha256, compiled: compiled !== undefined }
  } catch {
    return undefined
  }
}

function sameRuntimeLaunchIdentity(expected, observed) {
  return expected !== null && observed !== null
    && typeof expected === 'object' && typeof observed === 'object'
    && expected.sourceHead === observed.sourceHead
    && expected.entrypointPath === observed.entrypointPath
    && expected.entrypointSha256 === observed.entrypointSha256
    && expected.compiled === observed.compiled
}

function assertRuntimeLaunchIdentity(path, expected) {
  const observed = runtimeLaunchIdentity(path)
  if (!sameRuntimeLaunchIdentity(expected, observed)) {
    throw new Error('Host launch identity mismatch: expected ' + JSON.stringify(expected ?? null)
      + '; observed ' + JSON.stringify(observed ?? null))
  }
}

function runtimeNodeArgs(path, args) {
  const compiled = compiledRuntimeEntrypoint(path)
  if (compiled !== undefined) return [compiled, ...args]
  // Developer/source fallback only. Installed production runtimes are required
  // to carry a compiled entrypoint and never need tsx on their startup path.
  return ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', ...args]
}

function runtimeIsHealthy(path, target) {
  return existsSync(path)
    && sameRepository(path)
    && gitClean(path)
    && gitValue(path, ['rev-parse', 'HEAD']) === target
    && compiledRuntimeEntrypoint(path) !== undefined
}

function healthyRuntimeForTarget(target) {
  if (runtimeIsHealthy(runtimeRoot, target)) return { target, path: runtimeRoot }

  const active = readActiveRuntimeRecord()
  if (active?.target !== target) return undefined
  const candidate = resolve(active.path)
  if (!runtimeIsHealthy(candidate, target)) return undefined
  return { target, path: candidate }
}

function runtimeBootPreflight(path, { refresh = false } = {}) {
  // A restored isolated runtime and the first-boot recovery path can ask for
  // the same expensive --dump-config probe repeatedly. Reuse only success,
  // and invalidate it on code/config changes or after repairing build outputs.
  const fingerprint = configurationFingerprint(captureBootCriticalConfiguration())
  const launchIdentity = runtimeLaunchIdentity(path)
  const currentHead = launchIdentity?.sourceHead
  const key = `${runtimePathKey(path)}:${currentHead ?? 'unknown'}:${launchIdentity?.entrypointPath ?? 'unknown'}:${launchIdentity?.entrypointSha256 ?? 'unknown'}:${fingerprint}`
  if (!refresh && launchIdentity !== undefined && lastSuccessfulBootPreflight?.key === key) {
    console.error('[PHOENIX STARTUP] reused successful boot preflight for unchanged runtime/configuration.')
    return lastSuccessfulBootPreflight.result
  }
  const preflightStartedAt = Date.now()
  const result = spawnSync(process.execPath, runtimeNodeArgs(path, [
    'web', '--dump-config',
  ]), {
    cwd: path,
    env: {
      ...hydratePhoenixEnvironment(process.env),
      PHOENIX_RUNTIME_ROOT: path,
      PHOENIX_UPDATE_SUPERVISED: '1',
      PHOENIX_CONFIG_PREFLIGHT: '1',
      PHOENIX_AUTO_UPDATE: '0',
    },
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  })
  const detail = [result.error?.message, result.stderr, result.stdout]
    .filter(value => typeof value === 'string' && value.trim().length > 0)
    .join('\n')
    .trim()
  const identityUnchanged = sameRuntimeLaunchIdentity(launchIdentity, runtimeLaunchIdentity(path))
  const changedDuringPreflight = launchIdentity !== undefined && !identityUnchanged
  const preflight = {
    ok: result.error === undefined && result.status === 0 && !changedDuringPreflight,
    detail: changedDuringPreflight ? detail + '\nHost launch identity changed during boot preflight.' : detail,
  }
  startupDuration(`configuration preflight (${preflight.ok ? 'passed' : 'failed'})`, preflightStartedAt)
  lastSuccessfulBootPreflight = preflight.ok && identityUnchanged ? { key, result: preflight } : undefined
  return preflight
}


function profileFallbackHasMissingRuntimeArtifact() {
  const configuredHome = process.env.DSH_HOME?.trim()
  const dshHome = configuredHome !== undefined && configuredHome.length > 0
    ? configuredHome
    : join(homedir(), '.dsh')
  const modulesDir = join(dshHome, 'profiles', 'node_modules')
  const scopeDir = join(modulesDir, '@phoenix-ai')
  // A fresh/cleaned DSH_HOME must trigger one profile preflight. That preflight
  // calls prepareProfile(), which rebuilds the lightweight shared junction farm
  // from the installed runtime instead of copying packages into user storage.
  if (!existsSync(modulesDir) || !existsSync(scopeDir)) return true

  try {
    // Connector/OAuth essentials are required even when the rest of the shared
    // fallback looks healthy. Missing one entirely used to go unnoticed because
    // the scanner only inspected entries that already existed.
    for (const packageName of PROFILE_REQUIRED_RUNTIME_PACKAGES) {
      const packageDir = join(modulesDir, ...packageName.split('/'))
      const manifestPath = join(packageDir, 'package.json')
      if (!existsSync(manifestPath)) return true
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const main = typeof manifest?.main === 'string' ? manifest.main.trim() : ''
      if (main.length > 0 && !existsSync(join(packageDir, main))) return true
    }

    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const packageDir = join(scopeDir, entry.name)
      const manifestPath = join(packageDir, 'package.json')
      // The profile healer deliberately tolerates stale links for packages no
      // longer present in the current installation. Without a manifest they
      // cannot be loader-visible, so they are not a missing compiled artifact.
      if (!existsSync(manifestPath)) continue
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      const main = typeof manifest?.main === 'string' ? manifest.main.trim() : ''
      if (main.length > 0 && !existsSync(join(packageDir, main))) return true
    }
  } catch {
    return true
  }
  return false
}

function isMissingProfileRuntimeArtifact(detail) {
  const normalized = detail.replaceAll('\\', '/').toLowerCase()
  return (normalized.includes('err_module_not_found') || normalized.includes('cannot find module'))
    && normalized.includes('/profiles/node_modules/')
    && normalized.includes('/lib/')
}

function repairMissingProfileRuntimeArtifact(
  path,
  initialPreflight,
  fallbackMissing = profileFallbackHasMissingRuntimeArtifact(),
) {
  // dump-config runs prepareProfile() and can heal the shared junction farm.
  // A missing-link snapshot taken before that preflight is stale: rebuilding
  // the entire workspace after a successful self-heal wastes many seconds.
  const stillMissing = fallbackMissing && profileFallbackHasMissingRuntimeArtifact()
  if (!stillMissing
    && (initialPreflight.ok || !isMissingProfileRuntimeArtifact(initialPreflight.detail))) {
    if (fallbackMissing) {
      console.error('[PHOENIX STARTUP] profile links healed during preflight; full rebuild avoided.')
    }
    return initialPreflight
  }

  console.error('[PHOENIX RECOVERY] a compiled profile module is missing; rebuilding the full runtime once before relaunch.')
  try {
    runPnpm(path, ['exec', 'tsx', 'scripts/build.ts'], 'repair missing profile runtime artifacts')
  } catch (error) {
    return {
      ok: false,
      detail: [
        initialPreflight.detail,
        `profile artifact repair failed: ${error instanceof Error ? error.message : String(error)}`,
      ].filter(Boolean).join('\n'),
    }
  }

  // The preflight itself calls prepareProfile(), which re-heals the shared
  // ~/.dsh/profiles/node_modules junction farm to this exact runtime. Check the
  // fallback only AFTER that re-anchor; checking it first can mistake a healthy
  // newly-built isolated runtime for the old broken source checkout.
  const retried = runtimeBootPreflight(path, { refresh: true })
  const fallbackStillMissing = profileFallbackHasMissingRuntimeArtifact()
  if (!fallbackStillMissing && retried.ok) {
    console.error('[PHOENIX RECOVERY] missing profile runtime artifacts rebuilt successfully; boot preflight passed.')
    return retried
  }
  if (fallbackStillMissing) {
    return {
      ok: false,
      detail: [
        initialPreflight.detail,
        retried.detail,
        'profile artifact repair completed but a linked package still lacks its declared main artifact',
      ].filter(Boolean).join('\n'),
    }
  }
  return retried
}

function writeActiveRuntime(target, path) {
  const markerPath = activeRuntimePath()
  if (markerPath === undefined) throw new Error('could not resolve active runtime marker path')
  const previous = readActiveRuntimeRecord()
  const previousHealthyPath = previous?.healthyAt && Number.isFinite(Date.parse(previous.healthyAt))
    && runtimePathKey(previous.path) !== runtimePathKey(path)
    ? previous.path
    : previous?.previousHealthyPath
  writeFileSync(markerPath, JSON.stringify({
    schema: 1,
    target,
    path,
    ...(typeof previousHealthyPath === 'string' && runtimePathKey(previousHealthyPath) !== runtimePathKey(path)
      ? { previousHealthyPath } : {}),
    activatedAt: new Date().toISOString(),
  }, undefined, 2) + '\n', 'utf8')
}

function confirmActiveRuntimeHealth(launchIdentity, hostPid) {
  const active = readActiveRuntimeRecord()
  const path = activeRuntimePath()
  if (active === undefined || path === undefined
    || runtimePathKey(active.path) !== runtimePathKey(runtimeRoot)
    || active.target !== gitValue(runtimeRoot, ['rev-parse', 'HEAD'])) return

  // The active-runtime record is written before Host handoff; only the
  // supervisor's real healthy Host checkpoint may add this attestation.
  writeFileSync(path, JSON.stringify({
    ...active,
    healthyAt: new Date().toISOString(),
    launchIdentity,
    hostPid,
  }, undefined, 2) + '\n', 'utf8')
}

function clearActiveRuntime() {
  const path = activeRuntimePath()
  if (path === undefined) return
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear active runtime marker: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function activatePreparedRuntime(target) {
  // An already-compiled stable candidate may become obsolete while another
  // checkout advances. Never downgrade a newer durable source checkout even
  // when the crash-recovery watcher still holds an older prepared marker.
  if (activeRuntimeIsSupersededByLiveCheckout(target)) {
    const liveHead = gitValue(root, ['rev-parse', 'HEAD'])
    throw new Error(
      `prepared stable ${target.slice(0, 12)} is older than source ${liveHead?.slice(0, 12) ?? 'unknown'}; `
      + 'refusing an automatic downgrade during Host recovery',
    )
  }
  const alreadyActive = healthyRuntimeForTarget(target)
  if (alreadyActive !== undefined) {
    console.error(`[PHOENIX UPDATE] runtime ${target.slice(0, 12)} is already active and healthy; reusing it without rebuilding.`)
    return alreadyActive
  }

  const stage = preparedStageForTarget(target)
  if (stage === undefined) throw new Error(`prepared staging candidate ${target.slice(0, 12)} is missing or no longer valid`)

  // A fresh build is not proof that its SHA is STILL the promoted stable.
  // Refuse stale handoffs rather than showing an earlier UI after an update.
  assertPromotedStableTarget(root, target, STABLE_SOURCE_BRANCH)

  const runtime = persistentRuntime(target)
  if (existsSync(runtime) && !sameRepository(runtime)) {
    throw new Error(`PHOENIX runtime path exists but is not this repository: ${runtime}`)
  }

  if (!runtimeIsHealthy(runtime, target)) {
    if (!existsSync(runtime)) {
      assertRuntimeStorageCapacity(runtime)
      runChecked(root, 'git', ['worktree', 'add', '--detach', '--force', runtime, target], 'create isolated runtime worktree')
    }
    runChecked(runtime, 'git', ['reset', '--hard', target], 'reset isolated runtime')
    runChecked(runtime, 'git', ['clean', '-fd'], 'clean isolated runtime')
    runPnpm(runtime, ['install', '--frozen-lockfile'], 'install isolated runtime dependencies')
    runPnpm(runtime, ['run', 'build'], 'build isolated runtime')
    runChecked(runtime, process.execPath, [join(runtime, 'apps', 'cli', 'lib', 'bin.js'), '--version'], 'smoke-test isolated runtime')
  }

  if (!runtimeIsHealthy(runtime, target)) {
    throw new Error(`isolated runtime ${target.slice(0, 12)} failed post-build validation`)
  }
  reportSupervisorStep('boot-preflight', 'started')
  const bootPreflight = runtimeBootPreflight(runtime)
  if (!bootPreflight.ok) {
    reportSupervisorStep('boot-preflight', 'failed', 1, bootPreflight.detail)
    throw new Error(
      `isolated runtime ${target.slice(0, 12)} failed boot preflight: ${bootPreflight.detail || 'unknown error'}`,
    )
  }
  reportSupervisorStep('boot-preflight', 'ok', 0)
  writeActiveRuntime(target, runtime)
  return { target, path: runtime }
}

function activeRuntimeIsSupersededByLiveCheckout(target) {
  const liveHead = gitValue(root, ['rev-parse', 'HEAD'])
  if (liveHead === undefined || liveHead === target) return false

  // Runtime selection is a version-ordering decision, not a cleanliness
  // decision. If the saved isolated runtime is an ancestor of the durable
  // checkout HEAD, restoring it would intentionally boot older PHOENIX code.
  // Local changes and development branches must never make an older runtime
  // outrank a newer checkout.
  return gitSucceeds(root, ['merge-base', '--is-ancestor', target, liveHead])
}

function restoreActiveRuntime() {
  const markerPath = activeRuntimePath()
  if (markerPath === undefined || !existsSync(markerPath)) return
  try {
    const value = readActiveRuntimeRecord()
    if (value === undefined) {
      clearActiveRuntime()
      return
    }
    if (activeRuntimeIsSupersededByLiveCheckout(value.target)) {
      clearActiveRuntime()
      const liveHead = gitValue(root, ['rev-parse', 'HEAD'])
      console.error(
        `[PHOENIX UPDATE] retired stale isolated runtime ${value.target.slice(0, 12)}; `
        + `durable checkout is newer at ${liveHead?.slice(0, 12) ?? 'unknown'}.`,
      )
      return
    }
    const candidate = resolve(value.path)
    if (!runtimeIsHealthy(candidate, value.target)
      || (value.launchIdentity !== undefined && !sameRuntimeLaunchIdentity(value.launchIdentity, runtimeLaunchIdentity(candidate)))) {
      clearActiveRuntime()
      return
    }
    // The candidate was validated on its last healthy boot. Avoid running
    // another potentially minute-long dump-config probe before the Host is
    // even spawned if its code, Node and critical configuration are unchanged.
    const bootPreflight = verifiedHealthyStartupCheckpoint(candidate)
      ? { ok: true, detail: '' }
      : runtimeBootPreflight(candidate)
    if (!bootPreflight.ok) {
      clearActiveRuntime()
      console.error(
        `[PHOENIX RECOVERY] retired isolated runtime ${value.target.slice(0, 12)} because boot preflight failed: `
        + (bootPreflight.detail || 'unknown error'),
      )
      return
    }
    runtimeRoot = candidate
    console.error(`[PHOENIX UPDATE] restored verified isolated runtime ${value.target.slice(0, 12)}; source checkout remains untouched.`)
  } catch {
    clearActiveRuntime()
  }
}

function restartRequestPath() {
  return gitControlPath(RESTART_REQUEST_FILE)
}

function restartRequestTarget() {
  const path = restartRequestPath()
  if (path === undefined || !existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value?.schema !== 1 || typeof value.target !== 'string' || !/^[0-9a-f]{40}$/iu.test(value.target)) return undefined
    return value.target
  } catch {
    return undefined
  }
}

function restartRequested() {
  return restartRequestTarget() !== undefined
}

function clearRestartRequest() {
  const path = restartRequestPath()
  if (path === undefined) return
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear restart request: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function hostRestartRequestPath() {
  return gitControlPath(HOST_RESTART_REQUEST_FILE)
}

function readHostRestartRequest() {
  const path = hostRestartRequestPath()
  if (path === undefined || !existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value?.schema === 1 && value.kind === 'host-restart' ? value : undefined
  } catch {
    return undefined
  }
}

function hostRestartRequested() {
  return readHostRestartRequest() !== undefined
}

function activeRuntimeForUpdaterHostRestart(request, hostRuntimeRoot) {
  if (request?.source !== 'updater-ready-state' || typeof request.reason !== 'string') return undefined
  const active = readActiveRuntimeRecord()
  if (active === undefined || !request.reason.includes(active.target.slice(0, 12))
    || runtimePathKey(active.path) !== runtimePathKey(hostRuntimeRoot)) return undefined
  // The warmed candidate marker alone must not suppress the old Host's
  // pending restart: only the Host actually running that runtime may do so.
  return healthyRuntimeForTarget(active.target)
}

function clearHostRestartRequest() {
  const path = hostRestartRequestPath()
  if (path === undefined) return
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX RECOVERY] warning: could not clear host restart request: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function dshHome() {
  const configured = process.env.DSH_HOME?.trim()
  return configured !== undefined && configured.length > 0
    ? resolve(configured)
    : join(homedir(), '.dsh')
}

function recoveryDirectory() {
  return join(dshHome(), 'recovery')
}

function configSnapshotPath() {
  return join(recoveryDirectory(), CONFIG_SNAPSHOT_FILE)
}

function recoveryReportPath() {
  return join(recoveryDirectory(), CONFIG_RECOVERY_REPORT_FILE)
}

function captureBootCriticalConfiguration() {
  const home = dshHome()
  return {
    schema: CONFIG_SNAPSHOT_SCHEMA,
    files: CRITICAL_CONFIG_PATHS.map((relativePath) => {
      const path = join(home, relativePath)
      return existsSync(path)
        ? { path: relativePath, exists: true, content: readFileSync(path, 'utf8') }
        : { path: relativePath, exists: false, content: '' }
    }),
  }
}

function configurationFingerprint(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot.files)).digest('hex')
}

function readLastKnownGoodConfiguration() {
  const path = configSnapshotPath()
  if (!existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value?.schema !== CONFIG_SNAPSHOT_SCHEMA || !Array.isArray(value.files) || typeof value.fingerprint !== 'string') return undefined
    const expected = new Set(CRITICAL_CONFIG_PATHS)
    if (value.files.some(entry => typeof entry?.path !== 'string' || !expected.has(entry.path)
      || typeof entry.exists !== 'boolean' || typeof entry.content !== 'string')) return undefined
    return value
  } catch {
    return undefined
  }
}

function persistLastKnownGoodConfiguration(snapshot = captureBootCriticalConfiguration(), launchIdentity) {
  const payload = {
    ...snapshot,
    fingerprint: configurationFingerprint(snapshot),
    healthyAt: new Date().toISOString(),
    // Only the same validated code generation may reuse this checkpoint on
    // its next startup. An update or runtime handoff requires a real preflight.
    runtimePath: runtimePathKey(runtimeRoot),
    runtimeHead: launchIdentity?.sourceHead,
    launchIdentity,
    nodeVersion: process.version,
  }
  mkdirSync(recoveryDirectory(), { recursive: true })
  writeFileSync(configSnapshotPath(), JSON.stringify(payload, undefined, 2) + '\n', 'utf8')
  return payload.fingerprint
}

function restoreLastKnownGoodConfiguration() {
  const snapshot = readLastKnownGoodConfiguration()
  if (snapshot === undefined) return false
  const home = dshHome()
  const entries = new Map(snapshot.files.map(entry => [entry.path, entry]))
  for (const relativePath of CRITICAL_CONFIG_PATHS) {
    const entry = entries.get(relativePath)
    if (entry === undefined) continue
    const path = join(home, relativePath)
    if (entry.exists) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, entry.content, 'utf8')
    } else {
      rmSync(path, { force: true })
    }
  }
  return true
}

function configurationChangedSinceLastKnownGood() {
  const lastGood = readLastKnownGoodConfiguration()
  if (lastGood === undefined) return false
  return configurationFingerprint(captureBootCriticalConfiguration()) !== lastGood.fingerprint
}

function writeConfigurationRecoveryReport(reason, detail = '') {
  try {
    mkdirSync(recoveryDirectory(), { recursive: true })
    const current = captureBootCriticalConfiguration()
    const lastGood = readLastKnownGoodConfiguration()
    writeFileSync(recoveryReportPath(), JSON.stringify({
      schema: 1,
      at: new Date().toISOString(),
      reason,
      detail: String(detail).slice(0, 4_000),
      currentFingerprint: configurationFingerprint(current),
      lastKnownGoodFingerprint: lastGood?.fingerprint ?? null,
      files: CRITICAL_CONFIG_PATHS,
    }, undefined, 2) + '\n', 'utf8')
  } catch (error) {
    console.error(`[PHOENIX RECOVERY] warning: could not persist recovery report: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function preflightBootConfiguration() {
  return runtimeBootPreflight(runtimeRoot)
}

function verifiedHealthyStartupCheckpoint(path = runtimeRoot) {
  const checkpoint = readLastKnownGoodConfiguration()
  if (checkpoint?.runtimePath !== runtimePathKey(path)
    || checkpoint?.nodeVersion !== process.version
    || typeof checkpoint.runtimeHead !== 'string'
    || checkpoint.runtimeHead !== gitValue(path, ['rev-parse', 'HEAD'])
    || !sameRuntimeLaunchIdentity(checkpoint.launchIdentity, runtimeLaunchIdentity(path))
    || checkpoint.fingerprint !== configurationFingerprint(captureBootCriticalConfiguration())
    || compiledRuntimeEntrypoint(path) === undefined
    || profileFallbackHasMissingRuntimeArtifact()) return false
  return true
}

function recoverConfigurationBeforeFirstBoot() {
  if (verifiedHealthyStartupCheckpoint()) {
    console.error('[PHOENIX STARTUP] unchanged healthy Host/configuration; skipped redundant cold-start preflight.')
    return
  }
  const preflight = preflightBootConfiguration()
  if (preflight.ok) {
    // A successful probe is not a healthy running Host; only the stable timer records it.
    return
  }
  if (!restoreLastKnownGoodConfiguration()) {
    writeConfigurationRecoveryReport('initial-preflight-failed-no-last-known-good', preflight.detail)
    console.error('[PHOENIX RECOVERY] configuration preflight failed and no last-known-good snapshot exists yet; attempting normal boot so diagnostics remain visible.')
    return
  }
  writeConfigurationRecoveryReport('initial-preflight-failed-restored-last-known-good', preflight.detail)
  console.error('[PHOENIX RECOVERY] startup configuration was invalid; restored last-known-good configuration before launching PHOENIX.')
}

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

async function stopWatcher(watcher) {
  if (watcher === undefined || watcher.exitCode !== null) return
  const exited = new Promise(resolveExit => watcher.once('exit', resolveExit))
  watcher.kill()
  await Promise.race([exited, sleep(1500)])
  if (watcher.exitCode === null && watcher.pid !== undefined) {
    spawnSync('taskkill', ['/PID', String(watcher.pid), '/T', '/F'], {
      cwd: root,
      windowsHide: true,
      stdio: 'ignore',
    })
    await Promise.race([exited, sleep(1500)])
  }
}

// Avoid another supervisor or a legacy Phoenix Host fighting for the same
// loopback port. Explicit --port/PHOENIX_PORT/PORT must be checked too: the
// previous guard skipped ALL checks when these were present, which let a
// duplicated Host fail repeatedly with EADDRINUSE on 127.0.0.1:3080.
// Never terminate the process currently owning a port.
// Custom host/address binds still belong to the Host configuration.
function defaultPhoenixPort() {
  // An explicit loopback host is still Phoenix's normal listener and must
  // never disable the duplicate-Host guard. Only unknown/wildcard hosts skip it.
  if (hostArgs.some(arg => /^--(?:hostname|address)(?:=|$)/u.test(arg))) return undefined
  const hostIndex = hostArgs.indexOf('--host')
  const host = hostArgs.find(arg => arg.startsWith('--host='))?.slice('--host='.length)
    ?? (hostIndex < 0 ? undefined : hostArgs[hostIndex + 1])
    ?? process.env.PHOENIX_HOST
  if (host !== undefined && host !== '127.0.0.1' && host !== 'localhost') return undefined
  const portIndex = hostArgs.indexOf('--port')
  const configured = hostArgs.find(arg => arg.startsWith('--port='))?.slice('--port='.length)
    ?? (portIndex < 0 ? undefined : hostArgs[portIndex + 1])
    ?? process.env.PHOENIX_PORT
    ?? process.env.PORT
    ?? '3080'
  const port = Number(configured)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined
}

function existingHostOnPort(port) {
  // Connection probes can return ECONNREFUSED while an old listener is still
  // closing. A temporary bind is the authoritative check for EADDRINUSE.
  // Never connect to, kill, or inspect another application's process.
  return new Promise(resolveOccupied => {
    const probe = createServer()
    let settled = false
    const finish = occupied => {
      if (settled) return
      settled = true
      resolveOccupied(occupied)
    }
    probe.once('error', () => { finish(true) })
    try {
      probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        // Wait for close completion, so this guard cannot block the next Host.
        probe.close(() => { finish(false) })
      })
    } catch {
      finish(true)
    }
  })
}

/** During a supervised handoff, allow Windows to release the old HTTP socket. */
async function waitForHostPortRelease(port, timeoutMs = HOST_PORT_RELEASE_WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  while (!shutdownRequested) {
    if (!await existingHostOnPort(port)) return true
    if (Date.now() >= deadline) return false
    await sleep(Math.min(250, Math.max(0, deadline - Date.now())))
  }
  return false
}

async function startHost() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    try {
      if (installAcademyCache(join(process.env.LOCALAPPDATA, 'Strata'))) {
        console.info('[PHOENIX] Academy prefix cache configured for the next Strata start')
      }
    } catch {
      console.warn('[PHOENIX] Academy cache migration skipped, continuing normal startup')
    }
  }
  // The installed stable runtime can outlive its update source checkout.
  // Start the optional Sports sources installer without blocking model startup.
  // Prepared runtime directories contain only the built app on some
  // installations. Fall back to the source checkout for managed scripts.
  const sportsRoots=[root,runtimeRoot]
  const sourceRoot=sportsRoots.find(path=>existsSync(join(
    path,'scripts','phoenix-sports-source-auto.mjs')))
  if(sourceRoot&&process.env.PHOENIX_SPORTS_SOURCES_AUTO_INSTALL!=='0'){
    const sourceInstaller=join(sourceRoot,'scripts','phoenix-sports-source-auto.mjs')
    const started=spawnSync(process.execPath,[sourceInstaller],{
      cwd:sourceRoot,
      env:{...process.env,PHOENIX_INSTALL_ROOT:root,PHOENIX_RUNTIME_ROOT:runtimeRoot},
      timeout:10_000,windowsHide:true,
      stdio:['ignore','ignore','pipe'],encoding:'utf8',
    })
    if(started.error||started.status!==0)
      console.error('[PHOENIX SPORTS] source bootstrap launcher: '+
        (started.error?.message??started.stderr?.trim()??'no details'))
  }
  return spawn(process.execPath, runtimeNodeArgs(runtimeRoot, [
    'web', '--',
    ...hostArgs,
  ]), {
    cwd: runtimeRoot,
    stdio: ['inherit', 'pipe', 'pipe'],
    windowsHide: hideRuntimeWindows,
    env: {
      ...hydratePhoenixEnvironment(process.env),
      ...await startDesktopHearth(runtimeRoot),
      PHOENIX_RUNTIME_ROOT: runtimeRoot,
      PHOENIX_INSTALL_ROOT: root,
      PHOENIX_UPDATE_SUPERVISED: '1',
    },
  })
}

function startWatcher() {
  const updateMode = (process.env.PHOENIX_UPDATE_MODE ?? 'auto').trim().toLowerCase()
  const activeUpdater = join(runtimeRoot, 'scripts', 'phoenix-auto-update.mjs')
  const activeShim = join(runtimeRoot, 'scripts', 'phoenix-windows-command-shim.mjs')
  if (process.env.PHOENIX_AUTO_UPDATE === '0' || updateMode === 'off') return undefined

  // An old isolated runtime can lack one of the watcher entrypoints. Use a
  // complete pair from the official, unchanged durable checkout instead of
  // silently disabling automatic updates for the lifetime of the Host.
  let updater = activeUpdater
  let shim = activeShim
  if (!existsSync(updater) || !existsSync(shim)) {
    const durableUpdater = join(root, 'scripts', 'phoenix-auto-update.mjs')
    const durableShim = join(root, 'scripts', 'phoenix-windows-command-shim.mjs')
    if (officialPhoenixRemote()
      && existsSync(durableUpdater) && existsSync(durableShim)
      && gitSucceeds(root, ['ls-files', '--error-unmatch', 'scripts/phoenix-auto-update.mjs', 'scripts/phoenix-windows-command-shim.mjs'])
      && gitSucceeds(root, ['diff', '--quiet', 'HEAD', '--', 'scripts'])) {
      updater = durableUpdater
      shim = durableShim
      console.error('[PHOENIX UPDATE] recovering watcher from durable checkout.')
    } else {
      throw new Error('No complete trusted updater entrypoint pair is available')
    }
  }

  const updateTemp = process.env.PHOENIX_UPDATE_TEMP?.trim()
  const watcherEnv = {
    ...process.env,
    PHOENIX_RUNTIME_ROOT: runtimeRoot,
    PHOENIX_INSTALL_ROOT: root,
    PHOENIX_UPDATE_SUPERVISED: '1',
    ...(updateTemp === undefined || updateTemp.length === 0
      ? {}
      : { TEMP: updateTemp, TMP: updateTemp }),
  }

  return spawn(process.execPath, [
    shim,
    updater,
    '--watch',
    '--parent-pid', String(process.pid),
  ], {
    // Load the updater implementation from the active runtime, but execute it
    // against the persistent install checkout. If an obsolete runtime is
    // reclaimed, the watcher must never lose its Git control directory.
    cwd: root,
    detached: false,
    stdio: 'inherit',
    windowsHide: true,
    env: watcherEnv,
  })
}

function superviseWatcher() {
  let watcher
  let restartTimer
  let stopping = false
  let restartDelay = WATCHER_RESTART_DELAY_MS

  const scheduleRestart = (reason, launchedAt) => {
    if (stopping || shutdownRequested || restartTimer !== undefined) return
    if (Date.now() - launchedAt >= WATCHER_STABLE_MS) restartDelay = WATCHER_RESTART_DELAY_MS
    const delay = restartDelay
    restartDelay = Math.min(WATCHER_MAX_RESTART_DELAY_MS, restartDelay * 2)
    console.error(`[PHOENIX UPDATE] watcher failed (${reason}); restarting in ${String(delay)}ms.`)
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      start()
    }, delay)
    restartTimer.unref?.()
  }

  const start = () => {
    if (stopping || shutdownRequested || watcher !== undefined || restartTimer !== undefined) return
    const launchedAt = Date.now()
    let child
    try {
      child = startWatcher()
    } catch (error) {
      scheduleRestart(error instanceof Error ? error.message : String(error), launchedAt)
      return
    }
    watcher = child
    if (child === undefined) return

    child.once('error', (error) => {
      if (watcher !== child) return
      watcher = undefined
      scheduleRestart(`launch error: ${error.message}`, launchedAt)
    })
    child.once('exit', (code, signal) => {
      if (watcher !== child) return
      watcher = undefined
      if (stopping || shutdownRequested) return
      const reason = code === 0
        ? 'unexpected clean exit'
        : code === null
          ? `signal ${signal ?? 'unknown'}`
          : `exit code ${String(code)}`
      scheduleRestart(reason, launchedAt)
    })
  }

  start()

  return {
    // Reconcile on the existing Host control loop, including a missed startup.
    // Never spawn a duplicate worker or interrupt an in-progress compilation.
    ensureRunning() {
      if (stopping || shutdownRequested || restartTimer !== undefined || watcher !== undefined) return
      if (process.env.PHOENIX_AUTO_UPDATE === '0' || (process.env.PHOENIX_UPDATE_MODE ?? 'auto').trim().toLowerCase() === 'off') return
      start()
    },
    status() {
      if (stopping || shutdownRequested) return { state: 'stopping', pid: null }
      if (process.env.PHOENIX_AUTO_UPDATE === '0' || (process.env.PHOENIX_UPDATE_MODE ?? 'auto').trim().toLowerCase() === 'off') return { state: 'disabled', pid: null }
      if (watcher !== undefined && watcher.exitCode === null) return { state: 'running', pid: watcher.pid ?? null }
      return { state: restartTimer === undefined ? 'missing' : 'retrying', pid: null }
    },
    // A stale 'preparing' marker must not suppress cleanup forever after
    // the updater exits or its supervisor is shutting down.
    isActive() {
      return !stopping && watcher !== undefined && watcher.exitCode === null
    },
    async stop() {
      stopping = true
      if (restartTimer !== undefined) {
        clearTimeout(restartTimer)
        restartTimer = undefined
      }
      const activeWatcher = watcher
      watcher = undefined
      await stopWatcher(activeWatcher)
    },
  }
}

// Only a verified fast-forward on the clean durable release checkout may
// fall back to a brief in-place activation when stale Windows file handles
// prevent a replacement runtime from being materialized.
function safeInPlacePreparedFallback(target) {
  if (runtimeRoot !== root || readActiveRuntimeRecord() !== undefined) return false
  const branch = gitValue(root, ['branch', '--show-current'])
  const current = gitValue(root, ['rev-parse', 'HEAD'])
  if (!isManagedReleaseBranch(branch, STABLE_SOURCE_BRANCH)
    || !current || current === target || !gitClean(root)) return false
  if (!gitSucceeds(root, ['merge-base', '--is-ancestor', current, target])) return false
  return preparedStageForTarget(target) !== undefined
}

function preparedActivator() {
  const target = restartRequestTarget()
  const stage = persistentStage()
  const stagedActivator = join(stage, 'scripts', 'phoenix-activate-prepared.mjs')
  // A staged checkout can contain an older activator that only accepts
  // fast-forward history. Divergent targets must use the live activator so it
  // can apply the current managed-installation policy.
  if (
    target !== undefined
    && !preparedTargetIsDivergent(target)
    && sameRepository(stage)
    && gitClean(stage)
    && gitValue(stage, ['rev-parse', 'HEAD']) === target
    && existsSync(stagedActivator)
  ) return stagedActivator
  return liveActivator
}

function activatePrepared() {
  const activator = preparedActivator()
  if (!existsSync(activator)) {
    console.error('[PHOENIX UPDATE] supervised activator is missing; refusing restart.')
    return 1
  }
  if (activator !== liveActivator) {
    console.error('[PHOENIX UPDATE] using the verified staged activator for prepared self-update compatibility...')
  }
  const result = spawnSync(process.execPath, [activator], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
    windowsHide: hideRuntimeWindows,
  })
  if (result.error !== undefined) {
    console.error(`[PHOENIX UPDATE] activator launch failed: ${result.error.message}`)
    return 1
  }
  return result.status ?? 1
}

async function waitForHostEvent(host, hostExitPromise, lastObservedFingerprint, hostRuntimeRoot) {
  let nextStorageSweepAt = Date.now() + STORAGE_SWEEP_MS
  while (true) {
    const event = await Promise.race([
      hostExitPromise.then(exit => ({ kind: 'exit', exit })),
      sleep(CONTROL_POLL_MS).then(() => ({ kind: 'poll' })),
    ])
    if (event.kind === 'exit') return { ...event, lastObservedFingerprint }
    if (shutdownRequested) continue
    if (watcherSupervisor === undefined) watcherSupervisor = superviseWatcher()
    watcherSupervisor.ensureRunning()
    reportSupervisorHeartbeat(host, hostRuntimeRoot)

    if (Date.now() >= nextStorageSweepAt) {
      // Full preflights spawn pnpm/tsc/tsdown processes that can hold Windows
      // runtime files open temporarily. Do not compete with a known active
      // compilation. A later idle sweep or capacity check reclaims them.
      if (readUpdateState()?.status !== 'preparing' || !watcherSupervisor?.isActive()) {
        cleanupObsoleteRuntimes()
      }
      nextStorageSweepAt = Date.now() + STORAGE_SWEEP_MS
    }

    const currentFingerprint = configurationFingerprint(captureBootCriticalConfiguration())
    if (currentFingerprint !== lastObservedFingerprint) {
      const preflight = preflightBootConfiguration()
      if (!preflight.ok) {
        writeConfigurationRecoveryReport('live-configuration-preflight-failed', preflight.detail)
        console.error('[PHOENIX RECOVERY] configuration preflight failed; keeping the current PHOENIX host alive while the model repairs the configuration.')
        if (preflight.detail.length > 0) console.error(`[PHOENIX RECOVERY] ${preflight.detail}`)
      } else {
        console.error('[PHOENIX RECOVERY] configuration change detected and preflight passed; current Host remains available until a supervised restart is requested.')
      }
      lastObservedFingerprint = currentFingerprint
    }

    const updateTarget = restartRequestTarget()
    if (updateTarget !== undefined) {
      const alreadyActive = healthyRuntimeForTarget(updateTarget)
      if (alreadyActive !== undefined
        && runtimePathKey(alreadyActive.path) === runtimePathKey(hostRuntimeRoot)) {
        runtimeRoot = alreadyActive.path
        clearPreparedRecord()
        clearRestartRequest()
        clearHostRestartRequest()
        console.error(
          `[PHOENIX UPDATE] ignored stale activation request for ${updateTarget.slice(0, 12)} because that runtime is already active and healthy.`,
        )
        continue
      }

      try {
        // A Windows-locked orphan can exhaust every isolated runtime slot.
        // The staged release has already passed its build and smoke checks:
        // use the existing rollback-aware live activator only when safe.
        if (runtimeDirectoriesForCleanup().length >= MAX_RUNTIME_DIRECTORIES
          && safeInPlacePreparedFallback(updateTarget)) {
          console.error(
            '[PHOENIX UPDATE] runtime storage full; using verified in-place fast-forward '
            + 'after a controlled Host stop, without creating another runtime.',
          )
          return { kind: 'safe-inplace-update-handoff', target: updateTarget, lastObservedFingerprint }
        }
        console.error(
          `[PHOENIX UPDATE] prepared ${updateTarget.slice(0, 12)} is ready; warming replacement runtime while current Host remains online...`,
        )
        reportSupervisorStep('runtime-activation', 'started')
        const runtime = activatePreparedRuntime(updateTarget)
        reportSupervisorStep('runtime-activation', 'ok', 0)
        runtimeRoot = runtime.path
        repairDesktopShortcut()
        clearPreparedRecord()
        clearRestartRequest()
        // Older prepared bridges also emitted a generic Host restart marker.
        // Consume it here so mixed-version upgrades cannot kill the healthy Host
        // before the replacement runtime has passed its boot preflight.
        clearHostRestartRequest()
        console.error(
          `[PHOENIX UPDATE] replacement runtime ${runtime.target.slice(0, 12)} passed build, smoke, and boot preflight; switching Hosts now.`,
        )
        reportSupervisorStep('handoff', 'started')
        return { kind: 'safe-update-handoff', target: updateTarget, lastObservedFingerprint }
      } catch (error) {
        reportSupervisorStep('runtime-activation', 'failed', 1, error instanceof Error ? error.stack ?? error.message : String(error))
        const stateFile = updateStatePath()
        if (stateFile !== undefined) {
          writePhoenixUpdateState(stateFile, {
            schema: 1, status: 'error', phase: 'runtime-activation',
            target: updateTarget, at: new Date().toISOString(),
            detail: 'Verified isolated runtime failed activation. The existing Host remains available; retry preparation.',
          })
        }
        clearRestartRequest()
        clearPreparedRecord()
        clearHostRestartRequest()
        // Reclaim an unactivated, failed SHA immediately. Otherwise every
        // failed TypeScript update can accumulate another ~GB worktree and
        // strand the next release at the runtime storage safety limit.
        cleanupFailedPreparedRuntime(updateTarget)
        console.error(
          `[PHOENIX UPDATE] replacement runtime prewarm failed safely; current Host remains online: ${error instanceof Error ? error.message : String(error)}`,
        )
        continue
      }
    }

    const hostRestart = readHostRestartRequest()
    if (hostRestart !== undefined) {
      const alreadyActive = activeRuntimeForUpdaterHostRestart(hostRestart, hostRuntimeRoot)
      if (alreadyActive !== undefined) {
        runtimeRoot = alreadyActive.path
        if (readPreparedRecord()?.target === alreadyActive.target) clearPreparedRecord()
        if (restartRequestTarget() === alreadyActive.target) clearRestartRequest()
        clearHostRestartRequest()
        console.error(
          `[PHOENIX UPDATE] ignored stale Host restart request for ${alreadyActive.target.slice(0, 12)} because that runtime is already active and healthy.`,
        )
        continue
      }

      const preflight = preflightBootConfiguration()
      if (!preflight.ok) {
        clearHostRestartRequest()
        writeConfigurationRecoveryReport('restart-preflight-failed', preflight.detail)
        console.error('[PHOENIX RECOVERY] configuration preflight failed; keeping the current PHOENIX host alive and refusing the restart.')
        if (preflight.detail.length > 0) console.error(`[PHOENIX RECOVERY] ${preflight.detail}`)
        continue
      }
      clearHostRestartRequest()
      return { kind: 'safe-restart', lastObservedFingerprint }
    }
  }
}

if (process.argv.includes('--live-storage-migration')) {
  if (!liveStorageMigrationAllowed()) {
    console.error('[PHOENIX STORAGE] live repair deferred: current Host ownership, health or idle transaction could not be verified.')
    process.exit(3)
  }
  const capacityIndex = process.argv.indexOf('--capacity-target')
  if (capacityIndex !== -1) {
    const target = process.argv[capacityIndex + 1]
    if (typeof target !== 'string' || !/^[a-f0-9]{40}$/iu.test(target)) process.exit(2)
    // Only the owning checkout's obsolete runtime slots; no stage, user
    // workspace or other checkout is removed by this capacity repair.
    reclaimInactiveBackupForCapacity(persistentRuntime(target), { liveMigration: true })
    process.exit(0)
  }
  if (readUpdateState()?.phase === 'staging-storage') cleanupBlockingStageQuarantines()
  cleanupObsoleteRuntimes([supervisorSourceRoot], {
    reportBusy: readUpdateState()?.phase === 'staging-storage',
    liveMigration: true,
  })
  process.exit(0)
}

if (process.argv.includes('--cleanup-storage')) {
  recoverStaleStagingIndexLock()
  // An explicit offline repair verifies there is no Phoenix/Host/watch process.
  // Never remove the current stage in a live manual diagnostic.
  const offlineRepair = process.env.PHOENIX_OFFLINE_STORAGE_REPAIR === '1'
  cleanupObsoleteRuntimes([], {
    reportBusy: true,
    releaseRollback: false,
    reapDormantStage: offlineRepair,
  })
  process.exit(0)
}

let shutdownRequested = false
let activeHost
function requestShutdown() {
  shutdownRequested = true
  if (activeHost !== undefined && activeHost.exitCode === null) activeHost.kill()
}
process.once('SIGINT', requestShutdown)
process.once('SIGTERM', requestShutdown)

// On Windows, named-pipe listeners are exclusive and disappear with their
// owning process. Unlike a PID file, this remains safe after a hard crash and
// prevents two launchers from passing the TCP port probe concurrently.
/**
 * Transfer an occupied port only when Windows proves that the owner is a
 * strictly older official Phoenix Host from the same Git history.
 * No application is ever terminated based on its TCP port alone.
 */
function retireVerifiedOlderPhoenixHost(port) {
  if (process.platform !== 'win32' || !officialPhoenixRemote()) return false
  const script = join(supervisorSourceRoot, 'scripts', 'phoenix-windows-stale-host-takeover.ps1')
  if (!existsSync(script)) return false
  const args = [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Root', root, '-Port', String(port),
  ]
  const invoke = (extraArgs = []) => spawnSync('powershell.exe', [...args, ...extraArgs], {
    cwd: root, windowsHide: true, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000,
  })
  // Inspect the actual process owner before any slow preflight. Duplicate
  // launches of an already-current Phoenix must remain cheap and harmless.
  const inspected = invoke(['-InspectOnly'])
  if (inspected.error !== undefined || inspected.status !== 0
    || !inspected.stdout?.includes('PHOENIX_STALE_HOST_ELIGIBLE')) return false
  // Never retire a working older installation for an unbootable candidate.
  const preflight = runtimeBootPreflight(runtimeRoot)
  if (!preflight.ok) {
    console.error('[PHOENIX] La nueva versión no superó el preflight; se conserva el Host anterior.')
    return false
  }
  // The migration revalidates process identity and Git ancestry to close
  // the inspect-to-kill race. It may decline even after a successful inspect.
  const result = invoke()
  if (result.error !== undefined || result.status !== 0
    || !result.stdout?.includes('PHOENIX_STALE_HOST_RETIRED')) return false
  console.error('[PHOENIX STARTUP] verified previous Phoenix Host retired; starting the selected runtime.')
  return true
}

/**
 * pnpm phoenix used to start an unmanaged Node Host directly. An upgraded
 * supervisor can safely take over its loopback port only when the dedicated
 * repair tool verifies a same-user legacy PHOENIX process, not another app,
 * a managed supervisor or an arbitrary TCP listener.
 */
function retireVerifiedUnsupervisedPhoenixHost(port) {
  if (process.platform !== 'win32' || !officialPhoenixRemote()) return false
  const repair = join(supervisorSourceRoot, 'scripts', 'phoenix-windows-port-repair.ps1')
  if (!existsSync(repair)) return false
  const preflight = runtimeBootPreflight(runtimeRoot)
  if (!preflight.ok) {
    console.error('[PHOENIX STARTUP] La versión nueva no pasó el preflight; el Host anterior se conserva.')
    return false
  }
  const result = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', repair, '-Port', String(port), '-LegacyOnly', '-Apply',
  ], {
    cwd: root, encoding: 'utf8', windowsHide: hideRuntimeWindows,
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000,
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.error !== undefined || result.status !== 0) {
    console.error('[PHOENIX STARTUP] No se cerró ningún proceso no verificado: '
      + (result.stderr?.trim() || result.error?.message || 'no se encontró un Host heredado verificable.'))
    return false
  }
  console.error('[PHOENIX STARTUP] Host antiguo iniciado con pnpm phoenix retirado de forma verificada.')
  return true
}

function supervisorPipeName() {
  // A staging checkout and the durable checkout can have different roots but
  // still contend for the same Web Host port. Use the port as the lock identity.
  const portArgIndex = hostArgs.indexOf('--port')
  const portValue = hostArgs.find(argument => argument.startsWith('--port='))?.slice('--port='.length)
    ?? (portArgIndex < 0 ? undefined : hostArgs[portArgIndex + 1])
    ?? process.env.PHOENIX_PORT
    ?? process.env.PORT
    ?? '3080'
  const numericPort = Number(portValue)
  const lockScope = Number.isInteger(numericPort) && numericPort > 0 && numericPort <= 65535
    ? `web-port:${numericPort}`
    : `checkout:${root.toLowerCase()}`
  const instanceId = createHash('sha256').update(lockScope).digest('hex').slice(0, 24)
  return `\\\\.\\pipe\\phoenix-supervisor-${instanceId}`
}

async function acquireSupervisorInstance({ quiet = false } = {}) {
  if (process.platform !== 'win32') return undefined
  return new Promise((resolveLock, rejectLock) => {
    const server = createServer(socket => socket.end())
    const handleInitialError = (error) => {
      if (error?.code === 'EADDRINUSE') {
        if (!quiet) console.error('[PHOENIX] Ya existe un supervisor en este puerto; comprobando si pertenece a una versión antigua.')
        resolveLock(null)
      } else {
        rejectLock(error)
      }
    }
    server.once('error', handleInitialError)
    server.listen(supervisorPipeName(), () => {
      server.off('error', handleInitialError)
      server.on('error', (error) => {
        console.error(`[PHOENIX] supervisor instance pipe error: ${error instanceof Error ? error.message : String(error)}`)
        requestShutdown()
      })
      resolveLock(server)
    })
  })
}

let supervisorInstanceLock = await acquireSupervisorInstance()
if (supervisorInstanceLock === null) {
  const port = defaultPhoenixPort()
  if (port === undefined || !await existingHostOnPort(port)
    || !retireVerifiedOlderPhoenixHost(port) || !await waitForHostPortRelease(port)) {
    console.error('[PHOENIX] La instancia existente se conserva: no es un Phoenix antiguo verificable.')
    console.error('[PHOENIX] Diagnóstico seguro: powershell -NoProfile -File .\\scripts\\phoenix-windows-port-repair.ps1')
    process.exit(0)
  }
  // The old TCP socket may release before its named-pipe lock on Windows.
  for (let attempt = 0; attempt < 15 && supervisorInstanceLock === null; attempt++) {
    await sleep(200)
    supervisorInstanceLock = await acquireSupervisorInstance({ quiet: true })
  }
  if (supervisorInstanceLock === null) {
    console.error('[PHOENIX] El Host antiguo terminó pero el bloqueo del supervisor persiste; arranque seguro cancelado.')
    process.exit(1)
  }
}

const initialBootChecksStartedAt = Date.now()
recoverStaleStagingIndexLock()
restoreActiveRuntime()
prepareKokoroFallback()
// Old runtimes can be gigabytes on Windows/OneDrive. Pruning them (and
// git worktree metadata) before the first Host spawn used to turn optional
// housekeeping into visible startup latency. Capacity enforcement still runs
// synchronously before any candidate allocation; periodic sweeps remain active.
recoverConfigurationBeforeFirstBoot()
startupDuration('runtime recovery and configuration checks', initialBootChecksStartedAt)

const startupFallbackMissing = profileFallbackHasMissingRuntimeArtifact()
if (startupFallbackMissing) {
  const startupPreflight = runtimeBootPreflight(runtimeRoot)
  const repaired = repairMissingProfileRuntimeArtifact(runtimeRoot, startupPreflight, startupFallbackMissing)
  if (!repaired.ok) {
    writeConfigurationRecoveryReport('startup-profile-artifact-repair-failed', repaired.detail)
    console.error('[PHOENIX RECOVERY] startup profile artifact repair failed; refusing an automatic relaunch loop.')
    if (repaired.detail.length > 0) console.error(`[PHOENIX RECOVERY] ${repaired.detail}`)
    process.exit(1)
  }
}

let watcherSupervisor

async function stopWatcherSupervisor() {
  const supervisor = watcherSupervisor
  watcherSupervisor = undefined
  if (supervisor !== undefined) await supervisor.stop()
}

let finalCode = 0
let firstHostSpawnLogged = false
while (true) {
  const launchConfiguration = captureBootCriticalConfiguration()
  let lastObservedFingerprint = configurationFingerprint(launchConfiguration)
  const port = defaultPhoenixPort()
  if (port !== undefined && await existingHostOnPort(port)) {
    const migrated = (retireVerifiedOlderPhoenixHost(port)
      || retireVerifiedUnsupervisedPhoenixHost(port))
      && await waitForHostPortRelease(port)
    if (!migrated) {
      console.error(`[PHOENIX] 127.0.0.1:${String(port)} está ocupado; no se cerrará un proceso no verificado.`)
      console.error(`[PHOENIX] Diagnóstico seguro: powershell -NoProfile -File .\\scripts\\phoenix-windows-port-repair.ps1 -Port ${String(port)}`)
      finalCode = 1
      break
    }
  }
  if (watcherSupervisor === undefined) watcherSupervisor = superviseWatcher()
  const startedAt = Date.now()
  const hostRuntimeRoot = runtimeRoot
  const launchIdentity = runtimeLaunchIdentity(hostRuntimeRoot)
  const host = await startHost()
  reportSupervisorHeartbeat(host, hostRuntimeRoot)
  // Forward the real Host console as usual, but retain a bounded stderr tail
  // so an early crash can display the actual exception/stack in the updater.
  let hostErrorTail = ''
  host.stdout?.on('data', chunk => { process.stdout.write(chunk) })
  host.stderr?.on('data', chunk => {
    process.stderr.write(chunk)
    hostErrorTail = (hostErrorTail + String(chunk)).slice(-96 * 1024)
  })
  // The supervisor survives planned Host replacements. Measuring every spawn
  // from its original startup reports hours of uptime as launch latency.
  startupDuration(firstHostSpawnLogged ? 'replacement Host process spawned' : 'first Host process spawned',
    firstHostSpawnLogged ? startedAt : startupStartedAt)
  firstHostSpawnLogged = true
  activeHost = host
  host.once('error', (error) => {
    console.error(`[PHOENIX] host launch failed: ${error.message}`)
  })
  const hostExitPromise = new Promise(resolveExit => {
    host.once('exit', (code, signal) => resolveExit({ code, signal }))
  })
  let healthyCheckpointWritten = false
  let intentionalHandoffRequested = false
  const stableTimer = setTimeout(() => {
    // Do not mark a Host healthy while its supervisor-initiated shutdown is
    // pending (especially when Windows holds the port after termination).
    if (host.exitCode !== null || shutdownRequested || intentionalHandoffRequested) return
    try {
      if (runtimePathKey(runtimeRoot) !== runtimePathKey(hostRuntimeRoot)) throw new Error('Host runtime path changed after spawn')
      assertRuntimeLaunchIdentity(hostRuntimeRoot, launchIdentity)
      if (host.pid === undefined) throw new Error('Host launch identity lacks a process ID')
      persistLastKnownGoodConfiguration(launchConfiguration, launchIdentity)
      confirmActiveRuntimeHealth(launchIdentity, host.pid)
      healthyCheckpointWritten = true
      console.error('[PHOENIX RECOVERY] healthy Host checkpoint recorded as last-known-good configuration.')
      // Only the actual target checkout running beyond the health checkpoint
      // completes an update. A request marker or successful build alone does not.
      const updateState = readUpdateState()
      const target = updateState?.target
      // A watchdog may have reported a stalled request while this supervisor
      // was busy building the runtime. Verified Host health is stronger evidence
      // and must resolve that timeout to a real successful installation.
      const recoverableTimeout = updateState?.status === 'error'
        && updateState.phase === 'supervisor-timeout'
      if ((updateState?.status === 'restarting' || updateState?.status === 'applying' || recoverableTimeout)
        && typeof target === 'string' && /^[a-f0-9]{40}$/iu.test(target)
        && launchIdentity?.sourceHead === target && launchIdentity.compiled
        && gitClean(hostRuntimeRoot)) {
        const stateFile = updateStatePath()
        if (stateFile !== undefined) {
          recordPhoenixUpdateStep(stateFile, 'health-check', 'ok', target, 0)
          writePhoenixUpdateState(stateFile, {
            ...updateState, status: 'updated', phase: 'complete',
            current: target, at: new Date().toISOString(),
            detail: 'Stable runtime activated; the new Host passed its health checkpoint.',
          })
        }
      }
      // These best-effort Windows/PowerShell tasks must never delay the first
      // Host. Keep their diagnostics isolated from the critical launch path.
      repairUserGitSafeDirectory()
      repairDesktopShortcut()
      // Defer first storage sweep until after the Host has had time to start;
      // run it only when a background update isn't compiling a new runtime.
      if (readUpdateState()?.status !== 'preparing' || !watcherSupervisor?.isActive()) {
        cleanupObsoleteRuntimes()
      }
    } catch (error) {
      console.error(`[PHOENIX RECOVERY] warning: could not record healthy configuration checkpoint: ${error instanceof Error ? error.message : String(error)}`)
    }
  }, HOST_STABLE_MS)
  stableTimer.unref?.()

  const hostEvent = await waitForHostEvent(host, hostExitPromise, lastObservedFingerprint, hostRuntimeRoot)
  lastObservedFingerprint = hostEvent.lastObservedFingerprint
  let plannedHostRestart = false
  let hostExit
  let crashPreparedUpdate

  if (hostEvent.kind === 'safe-restart' || hostEvent.kind === 'safe-update-handoff'
    || hostEvent.kind === 'safe-inplace-update-handoff') {
    plannedHostRestart = true
    intentionalHandoffRequested = true
    await stopWatcherSupervisor()
    if (hostEvent.kind === 'safe-update-handoff') {
      console.error('[PHOENIX UPDATE] replacement runtime is fully ready; handing off from the current Host.')
    } else if (hostEvent.kind === 'safe-inplace-update-handoff') {
      console.error('[PHOENIX UPDATE] preparing a verified in-place release after the current Host exits.')
    } else {
      console.error('[PHOENIX RECOVERY] configuration preflight passed; restarting under the external supervisor.')
    }
    if (hostEvent.kind === 'safe-update-handoff') reportSupervisorStep('host-restart', 'started')
    if (host.exitCode === null) host.kill()
    hostExit = await hostExitPromise
  } else {
    hostExit = hostEvent.exit
    if (!shutdownRequested) {
      // The updater intentionally survives Host crashes. If it is already
      // preparing a newer stable version, do not hammer the same broken Host
      // every second while that repair is building. Wait for its verified
      // prepared marker and take over from the external supervisor.
      crashPreparedUpdate = await waitForPreparedUpdateAfterHostCrash()
    }
  }

  clearTimeout(stableTimer)
  activeHost = undefined

  if (hostEvent.kind === 'safe-update-handoff') cleanupObsoleteRuntimes()

  // A crashed Host can leave its HTTP socket (or another Phoenix child) alive
  // just as an intentional handoff can. Both paths MUST wait for a real bind
  // before activating a recovered stable runtime. The old crash-only path
  // immediately continued and then refused port 3080 on the next iteration.
  // Never terminate an unknown listener or enter an endless restart loop.
  if (!shutdownRequested) {
    const handoffPort = defaultPhoenixPort()
    if (handoffPort !== undefined && await existingHostOnPort(handoffPort)) {
      const released = await waitForHostPortRelease(handoffPort)
      if (!released && !shutdownRequested) {
        const reason = plannedHostRestart ? 'planned handoff' : 'unexpected Host exit'
        const detail = `127.0.0.1:${String(handoffPort)} remains occupied after ${reason}`
        writeConfigurationRecoveryReport('post-exit-port-remains-occupied', detail)
        console.error(
          `[PHOENIX RECOVERY] ${detail}; refusing to launch a second Host or `
          + 're-enter a crash/update activation loop. Inspect the existing Windows '
          + 'port owner before restarting PHOENIX.',
        )
        finalCode = 1
        break
      }
    }
  }

  if (shutdownRequested) {
    finalCode = hostExit.code ?? (hostExit.signal === null ? 0 : 0)
    break
  }

  if (crashPreparedUpdate !== undefined) {
    try {
      await stopWatcherSupervisor()
      console.error(
        '[PHOENIX UPDATE] prepared stable ' + crashPreparedUpdate.target.slice(0, 12)
        + ' completed while the Host was unavailable; activating its verified isolated runtime '
        + 'without waiting for a Host-side restart bridge.',
      )
      const runtime = activatePreparedRuntime(crashPreparedUpdate.target)
      runtimeRoot = runtime.path
      repairDesktopShortcut()
      clearPreparedRecord()
      clearRestartRequest()
      clearHostRestartRequest()
      cleanupObsoleteRuntimes()
      console.error(
        '[PHOENIX UPDATE] recovered onto stable ' + runtime.target.slice(0, 12)
        + '; relaunching PHOENIX from the verified runtime.',
      )
      continue
    } catch (error) {
      if (watcherSupervisor !== undefined) {
        await stopWatcherSupervisor()
      }
      clearPreparedRecord()
      clearRestartRequest()
      clearHostRestartRequest()
      writeConfigurationRecoveryReport(
        'crashed-host-prepared-update-activation-failed',
        error instanceof Error ? error.message : String(error),
      )
      console.error(
        '[PHOENIX UPDATE] prepared crash-recovery runtime failed validation: '
        + (error instanceof Error ? error.message : String(error)),
      )
    }
  }

  const requestedTarget = restartRequestTarget()
  if (requestedTarget !== undefined) {
    await stopWatcherSupervisor()
    const alreadyActive = healthyRuntimeForTarget(requestedTarget)
    if (alreadyActive !== undefined) {
      runtimeRoot = alreadyActive.path
      clearPreparedRecord()
      clearRestartRequest()
      clearHostRestartRequest()
      console.error(
        `[PHOENIX UPDATE] consumed duplicate post-exit activation request for already-active runtime ${requestedTarget.slice(0, 12)}.`,
      )
      cleanupObsoleteRuntimes()
      continue
    }

    const liveStatus = gitStatus(root)
    if (!liveStatus.ok) {
      clearRestartRequest()
      reportDirtyActivationBlock(liveStatus)
      continue
    }

    const liveBranch = gitValue(root, ['branch', '--show-current'])
    const isolationReason = liveStatus.entries.length > 0
      ? 'local changes'
      : liveBranch === undefined
        ? 'detached HEAD'
        : !isManagedReleaseBranch(liveBranch, STABLE_SOURCE_BRANCH)
          ? `development branch ${liveBranch}`
          : undefined

    if (isolationReason !== undefined) {
      console.error(`[PHOENIX UPDATE] ${isolationReason} detected; activating the verified update in an isolated runtime; the live checkout will not be modified.`)
      try {
        const runtime = activatePreparedRuntime(requestedTarget)
        runtimeRoot = runtime.path
        repairDesktopShortcut()
        clearPreparedRecord()
        clearRestartRequest()
        cleanupObsoleteRuntimes()
        console.error(`[PHOENIX UPDATE] isolated runtime ${runtime.target.slice(0, 12)} activated; relaunching PHOENIX without touching the source checkout.`)
      } catch (error) {
        clearRestartRequest()
        console.error(`[PHOENIX UPDATE] isolated runtime activation failed safely: ${error instanceof Error ? error.message : String(error)}`)
      }
      continue
    }

    if (!reanchorPreparedForLiveActivation(requestedTarget)) {
      // Never leave a rejected prepared marker armed. The Host-side bridge
      // watches that marker and would otherwise recreate the same restart
      // request after every relaunch, producing an infinite restart loop while
      // the updater keeps saying "already prepared". Invalidate only the
      // disposable preparation record; the source checkout and user data stay
      // untouched, and the stable watcher will build a fresh candidate.
      clearPreparedRecord()
      clearRestartRequest()
      console.error('[PHOENIX UPDATE] prepared update failed staging verification; invalidated the cached candidate and relaunching PHOENIX so the updater can prepare it again.')
      continue
    }

    console.error('[PHOENIX UPDATE] restart request received; activating prepared update under supervisor control...')
    const activationCode = activatePrepared()
    if (activationCode !== 0) {
      clearRestartRequest()
      if (activationCode === 12) {
        console.error('[PHOENIX UPDATE] rollback failed critically; refusing automatic relaunch from an unknown checkout state.')
        finalCode = activationCode
        break
      }
      // A failed activator may have discovered stale staging or may have rolled
      // the live checkout back after a failed build/smoke. Never keep the same
      // prepared marker armed: the bridge would immediately request another
      // restart and loop forever. Retire only the disposable marker so the
      // watcher can verify/rebuild a fresh candidate on the last-known-good Host.
      clearPreparedRecord()
      console.error(`[PHOENIX UPDATE] activation failed safely with exit code ${String(activationCode)}; invalidated the prepared candidate and relaunching the last-known-good PHOENIX so it can be prepared again.`)
      continue
    }

    runtimeRoot = root
    clearActiveRuntime()
    cleanupObsoleteRuntimes()
    repairDesktopShortcut()
    console.error('[PHOENIX UPDATE] activation succeeded; relaunching PHOENIX now...')
    continue
  }

  if (plannedHostRestart) continue

  const earlyCrash = !healthyCheckpointWritten && (Date.now() - startedAt) < HOST_STABLE_MS
  if (earlyCrash && configurationChangedSinceLastKnownGood()) {
    console.error('[PHOENIX RECOVERY] configuration changed since the last healthy boot and the new Host exited before its health checkpoint.')
    if (restoreLastKnownGoodConfiguration()) {
      writeConfigurationRecoveryReport('early-boot-crash-restored-last-known-good', `exit=${String(hostExit.code)} signal=${String(hostExit.signal)}`)
      console.error('[PHOENIX RECOVERY] restored last-known-good configuration; relaunching PHOENIX under the same supervisor.')
    } else {
      writeConfigurationRecoveryReport('early-boot-crash-no-last-known-good', `exit=${String(hostExit.code)} signal=${String(hostExit.signal)}`)
    }
  }

  // Check the actual Host generation, not the supervisor's selected next
  // runtime. This also catches an in-place activation on the source checkout.
  const exitedTarget = gitValue(hostRuntimeRoot, ['rev-parse', 'HEAD'])
  const failedUpdateState = readUpdateState()
  if (!healthyCheckpointWritten && exitedTarget !== undefined
    && failedUpdateState?.target === exitedTarget
    && (failedUpdateState.status === 'restarting' || failedUpdateState.status === 'applying')) {
    const stateFile = updateStatePath()
    if (stateFile !== undefined) {
      const exitCode = Number.isInteger(hostExit.code) && hostExit.code >= 0 ? hostExit.code : 1
      recordPhoenixUpdateStep(stateFile, 'health-check', 'failed', exitedTarget, exitCode,
        hostErrorTail.trim() || `Host exit ${String(exitCode)} before health checkpoint; runtime ${exitedTarget}`)
      writePhoenixUpdateState(stateFile, {
        ...failedUpdateState,
        status: 'error',
        phase: 'health-check',
        at: new Date().toISOString(),
        detail: `The new Host exited before its healthy startup checkpoint (exit code ${String(exitCode)}). Activation is not confirmed; the supervisor will recover the Host.`,
      })
    }
  }

  if (runtimeRoot !== root) {
    const failedRuntime = runtimeRoot
    runtimeRoot = root
    clearActiveRuntime()
    cleanupObsoleteRuntimes()
    console.error(
      `[PHOENIX RECOVERY] isolated runtime ${failedRuntime} exited unexpectedly; `
      + 'retired its active marker and falling back to the source checkout instead of relaunching a broken update.',
    )
    continue
  }

  const crashPreflight = runtimeBootPreflight(runtimeRoot)
  const crashFallbackMissing = profileFallbackHasMissingRuntimeArtifact()
  if (crashFallbackMissing || (!crashPreflight.ok && isMissingProfileRuntimeArtifact(crashPreflight.detail))) {
    const repaired = repairMissingProfileRuntimeArtifact(runtimeRoot, crashPreflight, crashFallbackMissing)
    if (repaired.ok) {
      console.error('[PHOENIX RECOVERY] repaired missing profile artifacts after Host exit; relaunching PHOENIX.')
      continue
    }
    writeConfigurationRecoveryReport('profile-artifact-repair-failed', repaired.detail)
    console.error('[PHOENIX RECOVERY] profile artifact repair failed; refusing an automatic relaunch loop.')
    if (repaired.detail.length > 0) console.error(`[PHOENIX RECOVERY] ${repaired.detail}`)
    finalCode = hostExit.code ?? 1
    break
  }

  const reason = hostExit.code === null ? `signal ${hostExit.signal ?? 'unknown'}` : `exit code ${String(hostExit.code)}`
  console.error(`[PHOENIX] host exited unexpectedly (${reason}); supervisor remains alive and will relaunch it in ${String(HOST_RESTART_DELAY_MS)}ms.`)
  await sleep(HOST_RESTART_DELAY_MS)
  continue
}

await stopWatcherSupervisor()
try { await stopDesktopHearth() }
catch (error) { console.error('[PHOENIX Hearth] Worker retirement failed: ' + String(error)) }
// After the Host and watcher have exited, Windows finally releases many
// runtime DLL/cwd handles that caused EBUSY during live sweeps. Re-run the
// ownership-aware janitor here to release storage for the next boot/update.
// It still preserves the active runtime and every other checkout's files.
try {
  // On a normal shutdown the watcher and Host are gone, so release inactive
  // copies and idle staging. On unexpected crashes preserve rollback evidence.
  cleanupObsoleteRuntimes([], {
    releaseRollback: false,
    reapDormantStage: shutdownRequested,
  })
} catch (error) {
  console.error(`[PHOENIX UPDATE] final storage cleanup deferred: ${error instanceof Error ? error.message : String(error)}`)
}
supervisorInstanceLock?.close()
process.exitCode = finalCode