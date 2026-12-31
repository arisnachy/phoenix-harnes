#!/usr/bin/env node
/**
 * PHOENIX stable-channel updater for source checkouts.
 *
 * Invariants:
 * - only the official stable channel can nominate a commit;
 * - only a clean `main` or promoted `stable` worktree can be activated in-place;
 * - supervised development checkouts may update through a verified isolated runtime;
 * - the nominated commit must be reachable from the configured main remote;
 * - candidates are validated in a persistent short-path staging worktree;
 * - local changes never prevent an isolated candidate from being prepared;
 * - client-only changes use an incremental client build; critical changes stay full;
 * - the live checkout is not mutated while PHOENIX is serving a session;
 * - updater control markers are shared through the common Git directory across worktrees;
 * - the current commit is recorded as a recovery ref before in-place activation;
 * - a failed live install/build rolls back to that commit automatically;
 * - $DSH_HOME, credentials, sessions and project data are never touched.
 */

import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { gitSafeDirectoryEnvironment } from './phoenix-git-safe-directory.mjs'
import { classifyStableUpdate } from './phoenix-update-policy.mjs'
import { hasDetachedRuntimeReserve } from './phoenix-runtime-capacity.mjs'
import { diagnoseStalledPhoenixActivation, recordPhoenixUpdateStep, writePhoenixUpdateState } from './phoenix-update-state.mjs'
import { pinPhoenixUpdateLiveHelper, validPinnedPhoenixUpdateLiveHelper } from './phoenix-update-live-pin.mjs'

const EXPECTED_REPOSITORY = process.env.PHOENIX_UPDATE_REPOSITORY ?? 'arisnachy/phoenix-harnes'
const REMOTE = process.env.PHOENIX_UPDATE_REMOTE ?? 'origin'
const CHANNEL_BRANCH = process.env.PHOENIX_UPDATE_CHANNEL ?? 'phoenix/update-channel'
// The promoted PHOENIX artifact lives on `stable`. Keep this override for
// installations that publish the stable artifact from a different branch.
const STABLE_SOURCE_BRANCH = process.env.PHOENIX_UPDATE_STABLE_BRANCH?.trim() || 'stable'
const CHANNEL_PATH = '.phoenix/channel/stable.json'
const DEFAULT_POLL_MS = 60 * 1000
const MIN_POLL_MS = 15 * 1000
const FETCH_ATTEMPTS = 3
const FETCH_RETRY_MS = 750
const MAX_NETWORK_BACKOFF_MS = 15 * 60 * 1000
// The background watcher must not monopolize the launcher's Git/network stack
// while github.com is unreachable. Normal staging/build commands are unaffected.
const WATCH_FETCH_TIMEOUT_MS = 25_000
const NETWORK_WARNING_INTERVAL_MS = 30 * 60 * 1000
// GitHub timeouts are not a failed build or an invalidated prepared runtime.
function isProtectedUpdateStateDuringNetworkRetry(state) {
  return ['preparing', 'ready', 'restarting', 'applying'].includes(state?.status)
    || (state?.status === 'error'
      && ['health-check', 'supervisor-timeout'].includes(state.phase))
    || (state?.status === 'paused' && state.phase === 'staging-storage')
}
// A locked Windows orphan can survive indefinitely. Do not re-run the same
// expensive cleanup and print the same capacity warning on every network poll.
const STORAGE_RETRY_MS = 5 * 60 * 1000
const STORAGE_WARNING_INTERVAL_MS = 15 * 60 * 1000
let lastStorageWarningAt = Number.NEGATIVE_INFINITY
const STATE_FILE = 'phoenix-update-state.json'
const PREPARED_FILE = 'phoenix-update-prepared.json'
const ACTIVE_RUNTIME_FILE = 'phoenix-active-runtime.json'
const RESTART_REQUEST_FILE = 'phoenix-update-restart-request.json'
const REFRESH_REQUEST_FILE = 'phoenix-update-refresh-request.json'
const MANAGED_MARKER = '.phoenix-managed-install'
const UPDATE_MODE = normalizeMode(process.env.PHOENIX_UPDATE_MODE ?? 'auto')
const configuredInactiveRuntimeBackups = Number.parseInt(
  process.env.PHOENIX_UPDATE_RUNTIME_BACKUPS ?? '',
  10,
)
const MAX_INACTIVE_RUNTIME_BACKUPS = Number.isFinite(configuredInactiveRuntimeBackups)
  ? Math.max(0, Math.min(1, configuredInactiveRuntimeBackups))
  : 1
const configuredRuntimeDirectoryLimit = Number.parseInt(
  process.env.PHOENIX_UPDATE_RUNTIME_LIMIT ?? '',
  10,
)
const MAX_RUNTIME_DIRECTORIES = Number.isFinite(configuredRuntimeDirectoryLimit)
  ? Math.max(3, Math.min(6, configuredRuntimeDirectoryLimit))
  : 4
// Mirror the supervisor's global short-path cap. The watcher previously
// enforced only its own identity quota and could stage a new multi-GiB
// checkout even when other identities had exhausted the shared volume.
const GLOBAL_RUNTIME_DIRECTORY_LIMIT = Math.max(6, MAX_RUNTIME_DIRECTORIES)

// Count caps cannot protect a volume against 2-5 GiB runtime builds.
const configuredMinFreeGiB = Number.parseInt(process.env.PHOENIX_UPDATE_MIN_FREE_GIB ?? '', 10)
const MIN_RUNTIME_DISK_FREE_GIB = Number.isFinite(configuredMinFreeGiB)
  ? Math.max(2, Math.min(64, configuredMinFreeGiB))
  : 8

function normalizeMode(value) {
  const normalized = String(value).trim().toLowerCase()
  if (!['auto', 'notify', 'off'].includes(normalized)) {
    throw new Error(`PHOENIX_UPDATE_MODE must be auto, notify, or off; got ${JSON.stringify(value)}`)
  }
  return normalized
}

let activeLiveUpdateStep
let missingLiveHelperReported = false
let pinnedLiveHelper
function command(bin, args, options = {}) {
  const cwd = options.cwd ?? process.cwd()
  const installRoot = process.env.PHOENIX_INSTALL_ROOT?.trim()
  const env = bin === 'git'
    ? gitSafeDirectoryEnvironment(process.env, [
        ...(installRoot === undefined || installRoot.length === 0 ? [] : [installRoot]),
        cwd,
      ])
    : process.env
  let liveTarget
  let liveState
  if (options.inherit && activeLiveUpdateStep !== undefined) {
    try {
      liveState = statePath(cwd)
      const state = JSON.parse(readFileSync(liveState, 'utf8'))
      if (typeof state?.target === 'string' && /^[a-f0-9]{40}$/iu.test(state.target)) liveTarget = state.target
    } catch { /* preserve old command path without update state */ }
  }
  const liveEligible = liveTarget !== undefined && liveState !== undefined
  // Pin a matched helper/state-module pair in the owner's stable Git dir.
  // The source worktree may be replaced while this updater process is alive.
  const helperCandidate = liveEligible
    ? pinPhoenixUpdateLiveHelper(fileURLToPath(new URL('..', import.meta.url)), liveState)
      // The watcher may outlive its original isolated runtime. Try the
      // explicitly configured persistent install checkout before falling
      // back to the direct command; never execute a missing module path.
      ?? (installRoot && resolve(installRoot) !== resolve(fileURLToPath(new URL('..', import.meta.url)))
        && remoteMatchesExpected(resolve(installRoot))
        ? pinPhoenixUpdateLiveHelper(resolve(installRoot), liveState)
        : undefined)
    : undefined
  if (helperCandidate !== undefined) pinnedLiveHelper = helperCandidate
  const liveHelper = pinnedLiveHelper
  const streamLive = liveEligible && validPinnedPhoenixUpdateLiveHelper(liveHelper)
  const directStream = liveEligible && !streamLive
  if (directStream && !missingLiveHelperReported) {
    missingLiveHelperReported = true
    console.error('[PHOENIX UPDATE] optional live output helper missing; '
      + 'running the original updater command with direct console streaming.')
  }
  const liveArgs = streamLive ? [
    liveHelper,
    JSON.stringify({ cwd, bin, args, step: activeLiveUpdateStep, target: liveTarget, statePath: liveState }),
  ] : args
  const result = spawnSync(streamLive ? process.execPath : bin, liveArgs, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: streamLive || directStream ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env,
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs, killSignal: 'SIGTERM' }),
  })
  // Preserve the native log stream while collecting any real exception output.
  if (options.inherit && result.stdout) process.stdout.write(result.stdout)
  if (options.inherit && result.stderr) process.stderr.write(result.stderr)
  if (result.error !== undefined) {
    if (options.allowFailure) return { ok: false, stdout: '', stderr: result.error.message, status: 1 }
    result.error.diagnostic = [result.error.stack, result.stderr, result.stdout].filter(Boolean).join('\n')
    throw result.error
  }
  const status = result.status ?? 1
  const stdout = typeof result.stdout === 'string' ? result.stdout.trim() : ''
  const stderr = typeof result.stderr === 'string' ? result.stderr.trim() : ''
  if (status !== 0 && !options.allowFailure) {
    const error = new Error(`${bin} ${args.join(' ')} failed (${status})${stderr.length > 0 ? `: ${stderr}` : ''}`)
    error.exitCode = status
    error.diagnostic = [stderr && `STDERR:\n${stderr}`, stdout && `STDOUT:\n${stdout}`].filter(Boolean).join('\n')
    throw error
  }
  return { ok: status === 0, stdout, stderr, status }
}

function git(root, args, options = {}) {
  return command('git', args, { cwd: root, ...options })
}

function projectPnpmSpecifier(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const configured = typeof manifest.packageManager === 'string' ? manifest.packageManager.trim() : ''
  if (!/^pnpm@[^\s]+$/u.test(configured)) {
    throw new Error(`package.json must pin packageManager to pnpm@<version>; got ${JSON.stringify(manifest.packageManager)}`)
  }
  return configured
}

function corepack(root, args, options = {}) {
  const resolvedArgs = args[0] === 'pnpm'
    ? [projectPnpmSpecifier(root), ...args.slice(1)]
    : [...args]
  if (process.platform === 'win32') {
    const commandProcessor = process.env.ComSpec ?? 'cmd.exe'
    return command(commandProcessor, ['/d', '/s', '/c', 'corepack.cmd', ...resolvedArgs], { cwd: root, ...options })
  }
  return command('corepack', resolvedArgs, { cwd: root, ...options })
}

function node(root, args, options = {}) {
  return command(process.execPath, args, { cwd: root, ...options })
}

function repositoryRoot() {
  const result = command('git', ['rev-parse', '--show-toplevel'], { allowFailure: true })
  if (!result.ok || result.stdout.length === 0) return undefined
  return resolve(result.stdout)
}

function gitDirectory(root) {
  const value = git(root, ['rev-parse', '--git-dir']).stdout
  return isAbsolute(value) ? value : resolve(root, value)
}

function gitCommonDirectory(root) {
  const result = command('git', ['rev-parse', '--git-common-dir'], { cwd: root, allowFailure: true })
  if (!result.ok || result.stdout.length === 0) return undefined
  return isAbsolute(result.stdout) ? resolve(result.stdout) : resolve(root, result.stdout)
}

function controlDirectory(root) {
  return gitCommonDirectory(root) ?? gitDirectory(root)
}

function statePath(root) {
  return join(controlDirectory(root), STATE_FILE)
}

function preparedPath(root) {
  return join(controlDirectory(root), PREPARED_FILE)
}

/** Read only the durable updater state; journal and checkout data stay separate. */
function durableUpdateState(root) {
  try {
    const value = JSON.parse(readFileSync(statePath(root), 'utf8'))
    return value?.schema === 1 && typeof value.status === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

function activeRuntimePath(root) {
  return join(controlDirectory(root), ACTIVE_RUNTIME_FILE)
}

function readActiveRuntime(root) {
  const path = activeRuntimePath(root)
  if (!existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value?.schema !== 1 || typeof value.target !== 'string' || !/^[0-9a-f]{40}$/iu.test(value.target)) return undefined
    if (typeof value.path !== 'string' || value.path.trim().length === 0) return undefined
    return value
  } catch {
    return undefined
  }
}

function validatedActiveRuntime(root) {
  const value = readActiveRuntime(root)
  if (value === undefined) return undefined

  // The supervisor writes the active-runtime marker during prewarm, while
  // the OLD Host can still be serving requests. A marker without the
  // supervisor's post-boot health attestation is a candidate, not "current".
  if (typeof value.healthyAt !== 'string' || !Number.isFinite(Date.parse(value.healthyAt))) return undefined

  const candidate = resolve(value.path)
  if (!existsSync(candidate) || !sameRepositoryWorktree(root, candidate)) return undefined

  const head = git(candidate, ['rev-parse', 'HEAD'], { allowFailure: true })
  const status = git(candidate, ['status', '--porcelain=v1', '--untracked-files=all'], { allowFailure: true })
  if (!head.ok || head.stdout !== value.target || !status.ok || status.stdout.length > 0) return undefined

  return { ...value, path: candidate }
}

// The newly launched Host may start its own watcher before the supervisor
// stamps the real health checkpoint. The old source checkout is not a reason
// to rebuild the exact runtime this process is booting. Do not declare it
// current yet: only the supervisor can attest health, or roll it back.
function awaitingOwnRuntimeHealth(root, now = Date.now()) {
  if (process.env.PHOENIX_UPDATE_SUPERVISED !== '1') return false
  const runtime = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  const active = readActiveRuntime(root)
  if (!runtime || !active || Number.isFinite(Date.parse(active.healthyAt ?? ''))
    || runtimePathKey(runtime) !== runtimePathKey(active.path)
    || !sameRepositoryWorktree(root, runtime)) return false
  const age = now - Date.parse(active.activatedAt ?? '')
  if (!Number.isFinite(age) || age < 0 || age > 300_000) return false
  const state = durableUpdateState(root)
  if (!state || state.target !== active.target || !['restarting', 'applying', 'ready', 'preparing'].includes(state.status)) return false
  const head = git(runtime, ['rev-parse', 'HEAD'], { allowFailure: true })
  return head.ok && head.stdout === active.target
}

function effectiveCurrentCommit(root) {
  return validatedActiveRuntime(root)?.target ?? currentCommit(root)
}

function restartRequestPath(root) {
  return join(controlDirectory(root), RESTART_REQUEST_FILE)
}

function refreshRequestPath(root) {
  return join(controlDirectory(root), REFRESH_REQUEST_FILE)
}

function remoteMatchesExpected(root) {
  const result = git(root, ['remote', 'get-url', REMOTE], { allowFailure: true })
  if (!result.ok) return false
  const normalized = result.stdout.replace(/\\/g, '/').replace(/\.git$/i, '')
  const expected = EXPECTED_REPOSITORY.toLowerCase()
  return normalized.toLowerCase().includes(`github.com/${expected}`)
    || normalized.toLowerCase().includes(`github.com:${expected}`)
}

function currentBranch(root) {
  return git(root, ['branch', '--show-current']).stdout
}

function currentCommit(root) {
  return git(root, ['rev-parse', 'HEAD']).stdout
}

function worktreeChanges(root) {
  const output = git(root, ['status', '--porcelain=v1', '--untracked-files=all']).stdout
  return output.length === 0 ? [] : output.split(/\r?\n/u).filter(Boolean)
}

function cleanWorktree(root) {
  return worktreeChanges(root).length === 0
}

function isManagedInstall(root) {
  return existsSync(join(root, MANAGED_MARKER))
}

function parseManifest(text) {
  const value = JSON.parse(text)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('stable update manifest must be an object')
  }
  if (value.schema !== 1 || value.product !== 'PHOENIX' || value.channel !== 'stable') {
    throw new Error('stable update manifest identity mismatch')
  }
  if (!['main', 'stable'].includes(value.sourceBranch)) {
    throw new Error('stable update manifest must nominate main or stable')
  }
  if (typeof value.sourceCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(value.sourceCommit)) {
    throw new Error('stable update manifest contains an invalid sourceCommit')
  }
  if (typeof value.publishedAt !== 'string' || Number.isNaN(Date.parse(value.publishedAt))) {
    throw new Error('stable update manifest contains an invalid publishedAt')
  }
  return value
}

function waitForFetchRetry(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function fetchBranchCommit(root, branch, label, attempts = FETCH_ATTEMPTS, timeoutMs) {
  const safeLabel = label.replace(/[^A-Za-z0-9._-]/gu, '-')
  const localRef = `refs/phoenix/update/fetch-${String(process.pid)}-${safeLabel}`
  let lastFailure

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = git(root, [
      'fetch', '--quiet', REMOTE,
      `+refs/heads/${branch}:${localRef}`,
    ], { allowFailure: true, timeoutMs })
    if (result.ok) {
      const commit = git(root, ['rev-parse', `${localRef}^{commit}`]).stdout
      git(root, ['update-ref', '-d', localRef], { allowFailure: true })
      return commit
    }

    lastFailure = result
    if (attempt < attempts) {
      console.error(`[PHOENIX UPDATE] ${label} fetch attempt ${String(attempt)}/${String(attempts)} failed; retrying...`)
      waitForFetchRetry(FETCH_RETRY_MS * attempt)
    }
  }

  git(root, ['update-ref', '-d', localRef], { allowFailure: true })
  const detail = lastFailure?.stderr?.trim()
  throw new Error(`git fetch ${label} failed after ${String(attempts)} attempts${detail?.length > 0 ? `: ${detail}` : ''}`)
}

function fetchStableManifest(root, attempts = FETCH_ATTEMPTS, timeoutMs) {
  const channelCommit = fetchBranchCommit(root, CHANNEL_BRANCH, 'stable-channel', attempts, timeoutMs)
  const text = git(root, ['show', `${channelCommit}:${CHANNEL_PATH}`]).stdout
  return parseManifest(text)
}

function fetchTarget(root, manifest, attempts = FETCH_ATTEMPTS, timeoutMs) {
  // The channel manifest is the signed identity/metadata record. The promoted
  // branch is the moving release pointer. Reading only manifest.sourceCommit
  // made later commits on origin/stable invisible until somebody published a
  // second channel commit, which is the failure this watcher must avoid.
  const target = fetchBranchCommit(root, STABLE_SOURCE_BRANCH, STABLE_SOURCE_BRANCH, attempts, timeoutMs)
  const exists = git(root, ['cat-file', '-e', `${target}^{commit}`], { allowFailure: true })
  if (!exists.ok) throw new Error(`stable target ${target} is not available after fetching ${REMOTE}/${STABLE_SOURCE_BRANCH}`)
  return target
}

function relation(root, current, target) {
  if (current === target) return 'current'
  if (git(root, ['merge-base', '--is-ancestor', current, target], { allowFailure: true }).ok) return 'upgrade'
  if (git(root, ['merge-base', '--is-ancestor', target, current], { allowFailure: true }).ok) return 'ahead'
  return 'diverged'
}

function inspectUpdate(root, options = {}) {
  if (UPDATE_MODE === 'off') return { status: 'off' }
  if (!remoteMatchesExpected(root)) return { status: 'foreign-remote' }
  const branch = currentBranch(root)
  const attempts = options.fetchAttempts ?? FETCH_ATTEMPTS
  const manifest = fetchStableManifest(root, attempts, options.fetchTimeoutMs)
  const target = fetchTarget(root, manifest, attempts, options.fetchTimeoutMs)
  const sourceCurrent = currentCommit(root)
  const activeRuntime = validatedActiveRuntime(root)
  const current = activeRuntime?.target ?? sourceCurrent
  const state = relation(root, current, target)
  return {
    status: state,
    branch,
    current,
    sourceCurrent,
    target,
    manifest,
    sourceBranch: STABLE_SOURCE_BRANCH,
    activeRuntime,
  }
}

function recoveryRef(root, commit) {
  git(root, ['update-ref', 'refs/phoenix/recovery/last-good', commit])
}

function writeState(root, state) {
  try {
    writePhoenixUpdateState(statePath(root), {
      schema: 1,
      ...state,
      at: state.at ?? new Date().toISOString(),
    })
  } catch (error) {
    console.error(`[PHOENIX UPDATE] warning: could not persist update state: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function updateCommandStep(root, step, commandFn) {
  let target
  try {
    const current = JSON.parse(readFileSync(statePath(root), 'utf8'))
    if (typeof current?.target === 'string') target = current.target
  } catch { /* legacy state without a target */ }
  const path = statePath(root)
  recordPhoenixUpdateStep(path, step, 'started', target)
  const previousLiveStep = activeLiveUpdateStep
  activeLiveUpdateStep = step
  try {
    const result = commandFn()
    recordPhoenixUpdateStep(path, step, 'ok', target, 0)
    return result
  } catch (error) {
    recordPhoenixUpdateStep(path, step, 'failed', target,
      Number.isInteger(error?.exitCode) ? error.exitCode : 1,
      error?.diagnostic || (error instanceof Error ? error.stack ?? error.message : String(error)))
    throw error
  } finally {
    activeLiveUpdateStep = previousLiveStep
  }
}

function updateFacts(inspection) {
  return {
    current: inspection.current,
    target: inspection.target,
    channelPublishedAt: inspection.manifest.publishedAt,
  }
}

function canMutateBranch(branch) {
  return branch === 'main' || branch === STABLE_SOURCE_BRANCH
}

function stableUpdateAction(root, inspection) {
  return classifyStableUpdate({
    status: inspection.status,
    branch: inspection.branch,
    managed: isManagedInstall(root),
    mode: UPDATE_MODE,
    stableBranch: STABLE_SOURCE_BRANCH,
    isolatedRuntime: process.env.PHOENIX_UPDATE_SUPERVISED === '1',
  })
}

function canReplaceDiverged(root, inspection) {
  return stableUpdateAction(root, inspection) === 'replace'
}

function changedFiles(root, current, target) {
  const output = git(root, ['diff', '--name-only', '--diff-filter=ACMRT', current, target]).stdout
  return output.length === 0 ? [] : output.split(/\r?\n/u).filter(Boolean)
}

function dependencyGraphChanged(files) {
  return files.some(file => (
    file === 'package.json'
    || file === 'pnpm-lock.yaml'
    || file === 'pnpm-workspace.yaml'
    || file === '.npmrc'
    || file.endsWith('/package.json')
  ))
}

function canReuseDependencies(installed, plan) {
  return installed && plan.mode === 'none' && !dependencyGraphChanged(plan.files)
}

function documentationOnly(files) {
  return files.length > 0 && files.every(file => (
    file.startsWith('docs/')
    || file.startsWith('.agents/')
    || file === 'README.md'
    || file === 'AGENTS.md'
    || file.endsWith('.md')
    || file.endsWith('.mdx')
  ))
}

function updatePlan(root, inspection) {
  const files = changedFiles(root, inspection.current, inspection.target)
  let mode = 'full'
  if (files.length === 0 || documentationOnly(files)) {
    mode = 'none'
  } else if (!dependencyGraphChanged(files) && files.every(file => file.startsWith('packages/client/'))) {
    mode = 'client'
  }
  return { mode, files }
}

function stageBaseDirectory() {
  const configured = process.env.PHOENIX_UPDATE_TEMP?.trim()
  if (configured !== undefined && configured.length > 0) return resolve(configured)
  if (process.platform === 'win32') return join(homedir(), 'p')
  return join(homedir(), '.phoenix-update')
}

function stageIdentity(root) {
  const common = gitCommonDirectory(root) ?? resolve(root)
  const normalized = process.platform === 'win32' ? common.toLowerCase() : common
  return createHash('sha256').update(normalized).digest('hex').slice(0, 10)
}

function stageDirectory(root) {
  const base = stageBaseDirectory()
  mkdirSync(base, { recursive: true })
  return join(base, `phoenix-stage-${stageIdentity(root)}`)
}

function runtimePathKey(path) {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function updaterRuntimeDirectories(root) {
  const base = stageBaseDirectory()
  if (!existsSync(base)) return []
  const identity = stageIdentity(root)
  const pattern = new RegExp(`^phoenix-runtime-${identity}-[0-9a-f]{12}$`, 'iu')
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && pattern.test(entry.name))
    .map(entry => join(base, entry.name))
}

function allUpdaterRuntimeDirectories() {
  const base = stageBaseDirectory()
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory()
      && /^phoenix-runtime-[0-9a-f]{10}-[0-9a-f]{12}$/iu.test(entry.name))
    .map(entry => join(base, entry.name))
}

function updaterRuntimeMtimeMs(path) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return Number.NEGATIVE_INFINITY
  }
}

function updaterRegisteredWorktrees(root) {
  const result = git(root, ['worktree', 'list', '--porcelain'], { allowFailure: true })
  if (!result.ok) return undefined
  const paths = new Set()
  for (const line of result.stdout.split(/\r?\n/u)) {
    if (!line.startsWith('worktree ')) continue
    const path = line.slice('worktree '.length).trim()
    if (path.length > 0) paths.add(runtimePathKey(path))
  }
  return paths
}

function removeUpdaterRuntime(root, path, registeredWorktrees) {
  const key = runtimePathKey(path)
  if (registeredWorktrees === undefined || !registeredWorktrees.has(key)
    || existsSync(join(path, '.phoenix-keep')) || !sameRepositoryWorktree(root, path)) return false

  const removed = git(root, ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', path], {
    allowFailure: true,
  })
  if (removed.ok || !existsSync(path)) return true

  const refreshed = updaterRegisteredWorktrees(root)
  if (refreshed !== undefined && !refreshed.has(key)) return false
  return false
}

function cleanupUpdaterRuntimeStorage(root, { ensureCapacity = false } = {}) {
  // The live supervisor has the actual Host lifecycle and Windows process census.
  // Never race its handoff janitor from the supervised watcher.
  if (process.env.PHOENIX_UPDATE_SUPERVISED === '1') {
    return { removed: 0, remaining: updaterRuntimeDirectories(root).length }
  }
  const keep = new Set()
  const active = readActiveRuntime(root)
  if (active?.path !== undefined) keep.add(runtimePathKey(active.path))
  const inheritedRuntimeRoot = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  if (inheritedRuntimeRoot !== undefined && inheritedRuntimeRoot.length > 0) {
    keep.add(runtimePathKey(inheritedRuntimeRoot))
  }

  const registered = updaterRegisteredWorktrees(root)
  if (registered === undefined) return { removed: 0, remaining: updaterRuntimeDirectories(root).length }
  const inactive = updaterRuntimeDirectories(root)
    .filter(path => !keep.has(runtimePathKey(path)) && !existsSync(join(path, '.phoenix-keep')))
    .sort((left, right) => {
      const backup = typeof active?.previousHealthyPath === 'string' ? runtimePathKey(active.previousHealthyPath) : undefined
      return Number(runtimePathKey(right) === backup) - Number(runtimePathKey(left) === backup)
        || updaterRuntimeMtimeMs(right) - updaterRuntimeMtimeMs(left)
    })

  const backupLimit = Math.max(MAX_INACTIVE_RUNTIME_BACKUPS,
    active !== undefined && !Number.isFinite(Date.parse(active.healthyAt ?? '')) ? 1 : 0)
  let removed = 0
  // Keep the most recent recovery copy; reclaim oldest eligible extras first.
  for (const candidate of inactive.slice(backupLimit).reverse()) {
    if (!removeUpdaterRuntime(root, candidate, registered)) continue
    removed += 1
    console.error(`[PHOENIX UPDATE] updater janitor removed obsolete isolated runtime: ${candidate}`)
  }

  // Capacity pressure is not permission to discard the last recovery copy.
  // The caller checks disk headroom and the hard cap after this safe sweep.
  git(root, ['worktree', 'prune', '--expire', 'now'], { allowFailure: true })
  return { removed, remaining: updaterRuntimeDirectories(root).length }
}

/**
 * Prevent new runtime allocation when the real drive free space is low.
 * Disk failures are not a reason to consume another multi-GiB worktree.
 */
function updaterRuntimeDiskHasHeadroom() {
  let free
  try {
    const volume = statfsSync(stageBaseDirectory())
    free = volume.bavail * volume.bsize
  } catch {
    // Fail closed only on Windows, where unbounded short-path runtime
    // duplication was observed; retain cross-platform historical behavior.
    if (process.platform === 'win32') {
      console.error('[PHOENIX UPDATE] disk-space inspection failed; no new runtime allocated. '
        + 'Run node scripts/phoenix-storage-audit.mjs --diagnose')
      return false
    }
    return true
  }
  if (Number.isFinite(free) && free >= MIN_RUNTIME_DISK_FREE_GIB * 1024 ** 3) return true
  console.error('[PHOENIX UPDATE] runtime allocation paused: only '
    + (Number.isFinite(free) ? (free / (1024 ** 3)).toFixed(2) + ' GiB' : 'unknown')
    + ' free, below the ' + String(MIN_RUNTIME_DISK_FREE_GIB)
    + ' GiB safety reserve. Keep existing Host running; inspect .dsh, p, and pnpm '
    + 'using node scripts/phoenix-storage-audit.mjs --diagnose')
  return false
}

function updaterRuntimeStorageHasCapacity(root, target) {
  const targetRuntime = join(
    stageBaseDirectory(),
    `phoenix-runtime-${stageIdentity(root)}-${target.slice(0, 12)}`,
  )
  if (existsSync(targetRuntime)) return true

  const { remaining } = cleanupUpdaterRuntimeStorage(root, { ensureCapacity: true })
  if (!updaterRuntimeDiskHasHeadroom()) return false
  const globalCount = allUpdaterRuntimeDirectories().length
  if (globalCount >= GLOBAL_RUNTIME_DIRECTORY_LIMIT) {
    const now = Date.now()
    if (now - lastStorageWarningAt >= STORAGE_WARNING_INTERVAL_MS) {
      console.error(
        '[PHOENIX UPDATE] global runtime capacity blocked ('
        + String(globalCount) + '/' + String(GLOBAL_RUNTIME_DIRECTORY_LIMIT)
        + ' across checkout identities). No new runtime will be allocated; '
        + 'the supervisor will retry guarded legacy cleanup. '
        + 'Use scripts/phoenix-windows-storage-repair.ps1 for offline repair.',
      )
      lastStorageWarningAt = now
    }
    return false
  }
  if (remaining < MAX_RUNTIME_DIRECTORIES) return true
  if (process.platform === 'win32' && process.env.PHOENIX_UPDATE_SUPERVISED === '1'
    && !Number.isFinite(configuredRuntimeDirectoryLimit)
    && hasDetachedRuntimeReserve({
      directories: updaterRuntimeDirectories(root),
      registered: updaterRegisteredWorktrees(root),
      activePath: validatedActiveRuntime(root)?.path,
      limit: MAX_RUNTIME_DIRECTORIES,
      pathKey: runtimePathKey,
    })) return true

  const now = Date.now()
  if (now - lastStorageWarningAt >= STORAGE_WARNING_INTERVAL_MS) {
    console.error(
      `[PHOENIX UPDATE] runtime storage safety limit reached (${String(remaining)}/${String(MAX_RUNTIME_DIRECTORIES)}); `
      + 'the current Host will stay online and storage cleanup will be retried before another runtime is created. '
      + 'If it remains blocked, close PHOENIX and run scripts/phoenix-windows-storage-repair.ps1 -Apply from your checkout.',
    )
    lastStorageWarningAt = now
  }
  return false
}

function sameRepositoryWorktree(root, stage) {
  if (!existsSync(stage)) return false
  const rootCommon = gitCommonDirectory(root)
  const stageCommon = gitCommonDirectory(stage)
  if (rootCommon === undefined || stageCommon === undefined) return false
  return process.platform === 'win32'
    ? rootCommon.toLowerCase() === stageCommon.toLowerCase()
    : rootCommon === stageCommon
}

function childDirectories(root) {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
    .map(entry => join(root, entry.name))
}

function pruneStaleWorkspaceShells(stage) {
  const candidates = [
    ...childDirectories(join(stage, 'vendor')),
    ...childDirectories(join(stage, 'packages')).flatMap(group => childDirectories(group)),
    join(stage, 'apps', 'cli'),
  ]

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    const relativePath = relative(stage, candidate).replace(/\\/gu, '/')
    const tracked = git(stage, ['ls-files', '--', relativePath], { allowFailure: true })
    if (!tracked.ok || tracked.stdout.length > 0) continue
    rmSync(candidate, { recursive: true, force: true })
    console.error(`[PHOENIX UPDATE] pruned stale staging workspace ${relativePath}`)
  }
}

function missingTrackedFiles(stage, limit = 32) {
  const listed = git(stage, ['ls-files'], { allowFailure: true })
  if (!listed.ok) throw new Error(`could not enumerate tracked files in staging worktree: ${listed.stderr || 'git ls-files failed'}`)

  const missing = []
  for (const relativePath of listed.stdout.split(/\r?\n/u)) {
    if (relativePath.length === 0) continue
    if (existsSync(join(stage, relativePath))) continue
    missing.push(relativePath)
    if (missing.length >= limit) break
  }
  return missing
}

function ensureStagingMaterialized(stage, target) {
  let missing = missingTrackedFiles(stage)
  if (missing.length === 0) return

  console.error(
    `[PHOENIX UPDATE] staging worktree is incomplete (${String(missing.length)}+ tracked file(s) missing); restoring it before build...`,
  )
  // A stale sparse-checkout/skip-worktree state can leave a linked worktree
  // partially materialized even when HEAD/index are correct. Disable it for the
  // updater-only worktree, then force the target tree back onto disk.
  git(stage, ['sparse-checkout', 'disable'], { allowFailure: true })
  git(stage, ['reset', '--hard', target], { inherit: true })

  missing = missingTrackedFiles(stage)
  if (missing.length > 0) {
    throw new Error(
      `staging worktree remains incomplete after repair: ${missing.join(', ')}`,
    )
  }
  console.error('[PHOENIX UPDATE] staging worktree materialization repaired successfully.')
}

function stagingStorageError(message) {
  return Object.assign(new Error(message), { code: 'PHOENIX_STAGING_STORAGE' })
}

function stagingQuarantineBlocks(root) {
  const stage = stageDirectory(root)
  if (!existsSync(stage) || sameRepositoryWorktree(root, stage)) return false
  const prefix = `phoenix-stage-${stageIdentity(root)}-conflict-`.toLowerCase()
  return readdirSync(stageBaseDirectory(), { withFileTypes: true }).some(entry =>
    entry.isDirectory() && entry.name.toLowerCase().startsWith(prefix))
}

function quarantineConflictingStagingPath(root, stage) {
  // This exact path is reserved for the current checkout by stageIdentity().
  // A leftover directory can survive a checkout move or a broken worktree
  // registration, making Git unable to prove repository ownership. Do not
  // delete an unverified directory: move it aside, prune stale Git metadata,
  // and let the updater recreate its canonical stage. The supervisor later
  // garbage-collects these conflict directories after the normal grace period.
  git(root, ['worktree', 'prune', '--expire', 'now'], { allowFailure: true })
  if (!existsSync(stage) || sameRepositoryWorktree(root, stage)) return

  // Never turn repeated staging conflicts into an unlimited series of copies.
  const prefix = `phoenix-stage-${stageIdentity(root)}-conflict-`.toLowerCase()
  if (readdirSync(stageBaseDirectory(), { withFileTypes: true }).some(entry =>
    entry.isDirectory() && entry.name.toLowerCase().startsWith(prefix))) {
    throw stagingStorageError('PHOENIX staging quarantine already exists; guarded storage repair is required before creating another copy.')
  }
  const quarantine = `${stage}-conflict-${String(process.pid)}-${String(Date.now())}`
  try {
    renameSync(stage, quarantine)
  } catch (error) {
    throw stagingStorageError(
      `PHOENIX staging path is occupied by an unverifiable directory and could not be moved aside: ${stage}: `
      + `${error instanceof Error ? error.message : String(error)}`,
    )
  }

  git(root, ['worktree', 'prune', '--expire', 'now'], { allowFailure: true })
  console.error(
    `[PHOENIX UPDATE] quarantined stale/conflicting staging path: ${stage} -> ${quarantine}`,
  )
}

function ensureStagingWorktree(root, target) {
  const stage = stageDirectory(root)
  if (existsSync(stage) && !sameRepositoryWorktree(root, stage)) {
    quarantineConflictingStagingPath(root, stage)
  }
  if (existsSync(stage)) {
    if (!sameRepositoryWorktree(root, stage)) {
      throw stagingStorageError(`PHOENIX staging path remains unverifiable after repair: ${stage}`)
    }
    console.error(`[PHOENIX UPDATE] reusing persistent staging worktree ${stage}`)
    git(stage, ['reset', '--hard', target], { inherit: true })
    git(stage, ['clean', '-fd'], { allowFailure: true })
    pruneStaleWorkspaceShells(stage)
    ensureStagingMaterialized(stage, target)
    return stage
  }
  const stageCount = readdirSync(stageBaseDirectory(), { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && /^phoenix-stage-[0-9a-f]{10}(?:-conflict-\d+-\d+)?$/iu.test(entry.name)).length
  if (stageCount >= 6 || !updaterRuntimeDiskHasHeadroom()) {
    throw stagingStorageError('PHOENIX staging storage capacity reached; no additional staging tree will be allocated.')
  }
  console.error(`[PHOENIX UPDATE] creating persistent staging worktree ${stage}`)
  git(root, ['worktree', 'add', '--detach', '--force', stage, target], { inherit: true })
  ensureStagingMaterialized(stage, target)
  return stage
}

function recoverStaleStagingIndexLock(root) {
  const stage = stageDirectory(root)
  if (!sameRepositoryWorktree(root, stage)) return
  const stageGit = gitDirectory(stage)
  const lock = join(stageGit, 'index.lock')
  if (!existsSync(lock)) return
  try {
    unlinkSync(lock)
    console.error(`[PHOENIX UPDATE] recovered stale staging lock: ${lock}`)
  } catch (error) {
    console.error(`[PHOENIX UPDATE] warning: could not recover stale staging lock: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function readPrepared(root) {
  const path = preparedPath(root)
  if (!existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    if (typeof value.target !== 'string' || !/^[0-9a-f]{40}$/i.test(value.target)) return undefined
    if (typeof value.base !== 'string' || !/^[0-9a-f]{40}$/i.test(value.base)) return undefined
    if (!['full', 'client', 'none'].includes(value.mode)) return undefined
    return value
  } catch {
    return undefined
  }
}

function writePrepared(root, inspection, plan) {
  writePhoenixUpdateState(preparedPath(root), {
    schema: 1,
    target: inspection.target,
    base: inspection.current,
    mode: plan.mode,
    files: plan.files,
    behaviorGate: 1,
    preparedAt: new Date().toISOString(),
  })
}

function clearPrepared(root) {
  try {
    unlinkSync(preparedPath(root))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear prepared marker: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function stagedCandidateValid(root, target) {
  const prepared = readPrepared(root)
  if (prepared?.target !== target || prepared.behaviorGate !== 1) return false
  if (prepared.base !== effectiveCurrentCommit(root)) return false
  const stage = stageDirectory(root)
  if (!sameRepositoryWorktree(root, stage)) return false
  const stageHead = git(stage, ['rev-parse', 'HEAD'], { allowFailure: true })
  const stageStatus = git(stage, ['status', '--porcelain=v1', '--untracked-files=all'], { allowFailure: true })
  return stageHead.ok
    && stageHead.stdout === target
    && stageStatus.ok
    && stageStatus.stdout.length === 0
}

function preparedCandidateValid(root, target) {
  return stagedCandidateValid(root, target) && cleanWorktree(root)
}

/**
 * A different supervisor may finish activating this exact SHA while our
 * preflight is still building or while a cached candidate is being reused.
 * Once the verified runtime is already active, "restart to activate" is stale
 * and must never re-arm the bridge or overwrite the current idle status.
 */
function reconcileAlreadyActiveTarget(root, inspection) {
  const activeRuntime = validatedActiveRuntime(root)
  if (activeRuntime?.target !== inspection.target) return false
  clearPrepared(root)
  if (readRestartRequest(root)?.target === inspection.target) clearRestartRequest(root)
  writeState(root, {
    status: 'current',
    phase: 'idle',
    current: inspection.target,
    sourceCurrent: inspection.sourceCurrent,
    runtimePath: activeRuntime.path,
    detail: `Stable ${inspection.target.slice(0, 12)} is already active in the verified isolated runtime; no restart is required.`,
  })
  console.error(`[PHOENIX UPDATE] stable ${inspection.target.slice(0, 12)} is already active and verified; discarded stale prepared/restart state.`)
  return true
}

function writePreparedState(root, inspection, plan) {
  if (reconcileAlreadyActiveTarget(root, inspection)) return
  if (cleanWorktree(root)) {
    writeState(root, { status: 'ready', phase: 'ready', ...updateFacts(inspection) })
    return
  }
  writeState(root, {
    status: 'ready',
    phase: 'runtime',
    ...updateFacts(inspection),
    detail: `Stable update ${inspection.target.slice(0, 12)} is prepared in isolated staging (${plan.mode}); local changes remain protected; restart to activate the verified isolated runtime.`,
  })
}

function ensureDependencies(root, label, plan, onPhase) {
  const installed = existsSync(join(root, 'node_modules', '.pnpm'))
  // Persistent staging worktrees can retain stale pnpm workspace links even
  // when the lockfile and package manifests are unchanged. Any update that
  // compiles code must refresh the frozen install before building. Only a
  // documentation-only update may safely reuse an existing dependency tree.
  if (canReuseDependencies(installed, plan)) {
    console.error(`[PHOENIX UPDATE] ${label}: reusing installed dependencies for documentation-only update.`)
    return
  }
  onPhase('dependencies')
  console.error(`[PHOENIX UPDATE] ${label}: refreshing locked dependencies...`)
  updateCommandStep(root, 'dependencies', () =>
    corepack(root, ['pnpm', 'install', '--frozen-lockfile'], { inherit: true }))
}

function buildAndSmoke(root, label, plan, onPhase = () => {}) {
  ensureDependencies(root, label, plan, onPhase)

  if (plan.mode === 'full') {
    onPhase('build')
    console.error(`[PHOENIX UPDATE] ${label}: full build (${String(plan.files.length)} changed file(s))...`)
    updateCommandStep(root, 'build', () =>
      corepack(root, ['pnpm', 'run', 'build'], { inherit: true }))

    const builtBin = join(root, 'apps', 'cli', 'lib', 'bin.js')
    if (!existsSync(builtBin)) throw new Error(`${label}: full build did not produce apps/cli/lib/bin.js`)
    onPhase('smoke')
    console.error(`[PHOENIX UPDATE] ${label}: smoke-testing built launcher...`)
    updateCommandStep(root, 'smoke', () =>
      node(root, [builtBin, '--version'], { inherit: true }))
    return
  }

  if (plan.mode === 'client') {
    onPhase('build')
    console.error(`[PHOENIX UPDATE] ${label}: incremental client build (${String(plan.files.length)} changed file(s))...`)
    updateCommandStep(root, 'build', () =>
      corepack(root, ['pnpm', 'exec', 'tsx', 'scripts/build.ts', '--scope', 'client'], { inherit: true }))
  } else {
    console.error(`[PHOENIX UPDATE] ${label}: documentation-only update; build skipped.`)
  }

  onPhase('smoke')
  console.error(`[PHOENIX UPDATE] ${label}: smoke-testing source launcher...`)
  updateCommandStep(root, 'smoke', () =>
    node(root, ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--version'], { inherit: true }))
}

function promotedTargetStillCurrent(root, target) {
  const latest = fetchBranchCommit(root, STABLE_SOURCE_BRANCH, `${STABLE_SOURCE_BRANCH}-final`, 1)
  if (latest === target) return { current: true, latest }

  clearPrepared(root)
  writeState(root, {
    status: 'checking',
    phase: 'superseded',
    current: effectiveCurrentCommit(root),
    target: latest,
    detail: `Prepared stable ${target.slice(0, 12)} was superseded by ${latest.slice(0, 12)} during preflight; the stale candidate will not be activated.`,
  })
  console.error(
    `[PHOENIX UPDATE] prepared candidate ${target.slice(0, 12)} became stale during preflight; `
    + `latest stable is ${latest.slice(0, 12)}. Discarding the stale activation and checking again now.`,
  )
  return { current: false, latest }
}

function checkCandidateBehavior(stage, label, plan, report) {
  let phase
  const progress = value => {
    phase = value
    report(value)
  }
  try {
    buildAndSmoke(stage, label, plan, progress)
  } catch (error) {
    if (plan.mode !== 'client' || !['build', 'smoke'].includes(phase)) throw error
    console.error('[PHOENIX RECOVERY] Incremental staging failed. Trying one full rebuild in the inactive copy.')
    plan.mode = 'full'
    buildAndSmoke(stage, label, plan, progress)
  }
  if (plan.mode === 'none') return
  report('smoke')
  const checks = [
    'packages/guard/quality-policy/tests/quality-policy.spec.ts',
    'packages/hardness/adapters/tests/proactivity-engine.spec.ts',
    'packages/client/ui-conversation/tests/desktop-live.client.spec.ts',
  ]
  for (const file of checks) {
    if (!existsSync(join(stage, file))) throw new Error('Missing candidate regression suite: ' + file)
  }
  corepack(stage, ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=2', ...checks], { inherit: true })
}

function stageCandidate(root, inspection) {
  const target = inspection.target
  const facts = updateFacts(inspection)
  const plan = updatePlan(root, inspection)
  if (reconcileAlreadyActiveTarget(root, inspection)) {
    return { prepared: false, plan, latestTarget: target }
  }
  if (stagedCandidateValid(root, target)) {
    const freshness = promotedTargetStillCurrent(root, target)
    if (!freshness.current) return { prepared: false, plan, latestTarget: freshness.latest }

    console.error(`[PHOENIX UPDATE] stable ${target.slice(0, 12)} was already prepared; reusing cached staging result.`)
    writePreparedState(root, inspection, plan)
    return { prepared: true, plan, latestTarget: target }
  }

  clearPrepared(root)
  writeState(root, { status: 'preparing', phase: 'source', ...facts })
  console.error(`[PHOENIX UPDATE] preparing stable ${target.slice(0, 12)} while PHOENIX remains available...`)
  const stage = ensureStagingWorktree(root, target)
  try {
    checkCandidateBehavior(stage, `preflight ${target.slice(0, 12)}`, plan, (phase) => {
      writeState(root, { status: 'preparing', phase, ...facts })
    })

    // The stable pointer may advance while a full build is running. Never queue
    // activation for the SHA observed before the build unless it is still the
    // promoted stable target now that preflight has completed.
    const freshness = promotedTargetStillCurrent(root, target)
    if (!freshness.current) return { prepared: false, plan, latestTarget: freshness.latest }
    // The Host can switch to this target while the expensive build runs.
    if (reconcileAlreadyActiveTarget(root, inspection)) {
      return { prepared: false, plan, latestTarget: target }
    }

    writePrepared(root, inspection, plan)
    writePreparedState(root, inspection, plan)
    if (cleanWorktree(root)) {
      console.error(`[PHOENIX UPDATE] stable ${target.slice(0, 12)} is prepared (${plan.mode}). Restart PHOENIX to activate it.`)
    } else {
      console.error(`[PHOENIX UPDATE] stable ${target.slice(0, 12)} is prepared in isolated staging; local changes remain protected; restart to activate the verified isolated runtime.`)
    }
    return { prepared: true, plan, latestTarget: target }
  } catch (error) {
    clearPrepared(root)
    throw error
  }
}

function rollback(root, previous, failedTarget, cause) {
  console.error(`[PHOENIX UPDATE] installation of ${failedTarget.slice(0, 12)} failed: ${cause instanceof Error ? cause.message : String(cause)}`)
  console.error(`[PHOENIX UPDATE] rolling back to ${previous.slice(0, 12)}...`)
  writeState(root, {
    status: 'rolling-back',
    phase: 'activate',
    current: previous,
    target: failedTarget,
    detail: cause instanceof Error ? cause.message : String(cause),
  })
  try {
    git(root, ['reset', '--hard', previous], { inherit: true })
    const rollbackPlan = { mode: 'full', files: changedFiles(root, failedTarget, previous) }
    buildAndSmoke(root, `rollback ${previous.slice(0, 12)}`, rollbackPlan, (phase) => {
      writeState(root, {
        status: 'rolling-back',
        phase,
        current: previous,
        target: failedTarget,
      })
    })
    clearPrepared(root)
    writeState(root, {
      status: 'rolled-back',
      previous,
      current: previous,
      failedTarget,
    })
    console.error('[PHOENIX UPDATE] rollback succeeded; PHOENIX will continue on the last known-good version.')
    return true
  } catch (rollbackError) {
    console.error(`[PHOENIX UPDATE] CRITICAL: rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
    writeState(root, {
      status: 'rollback-failed',
      previous,
      failedTarget,
      detail: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
    })
    return false
  }
}

function applyUpdate(root, inspection, options = {}) {
  const replacingDivergedRelease = inspection.status === 'diverged'
  if (inspection.status !== 'upgrade' && !canReplaceDiverged(root, inspection)) return false
  if (!canMutateBranch(inspection.branch)) {
    console.error(`[PHOENIX UPDATE] stable update detected on branch ${inspection.branch}; refusing to mutate a development checkout.`)
    writeState(root, {
      status: 'available',
      phase: 'development-branch',
      ...updateFacts(inspection),
      detail: `Stable update detected. Switch this checkout to main or ${STABLE_SOURCE_BRANCH} to activate it.`,
    })
    return false
  }
  if (replacingDivergedRelease && !isManagedInstall(root)) {
    console.error('[PHOENIX UPDATE] the stable checkout has unrelated history but is not marked as managed; refusing to replace it automatically.')
    writeState(root, {
      status: 'paused',
      phase: 'diverged',
      ...updateFacts(inspection),
      detail: 'The stable checkout has unrelated Git history. A managed installation is required before PHOENIX can replace it safely.',
    })
    return false
  }
  if (!cleanWorktree(root)) {
    console.error('[PHOENIX UPDATE] update available, but this checkout has local changes. Auto-update is paused to protect user work.')
    writeState(root, {
      status: 'paused',
      phase: 'worktree',
      ...updateFacts(inspection),
      detail: 'The PHOENIX checkout has local changes.',
    })
    return false
  }
  if (UPDATE_MODE === 'notify') {
    console.error(`[PHOENIX UPDATE] stable update ${inspection.target.slice(0, 12)} is available (notify-only mode).`)
    writeState(root, { status: 'available', phase: 'notify', ...updateFacts(inspection) })
    return false
  }

  const previous = inspection.current
  const target = inspection.target
  const plan = updatePlan(root, inspection)
  const action = replacingDivergedRelease ? 'replacing divergent managed release' : 'activating stable update'
  console.error(`[PHOENIX UPDATE] ${action} (${plan.mode}): ${previous.slice(0, 12)} -> ${target.slice(0, 12)}`)
  git(root, ['diff', '--check', previous, target])
  if (!options.prepared || !preparedCandidateValid(root, target)) {
    const staged = stageCandidate(root, inspection)
    if (!staged.prepared) return false
  }
  if (!cleanWorktree(root)) throw new Error('worktree changed during preflight; refusing live update')

  recoveryRef(root, previous)
  try {
    writeState(root, { status: 'applying', phase: 'activate', ...updateFacts(inspection) })
    if (replacingDivergedRelease) git(root, ['reset', '--hard', target], { inherit: true })
    else git(root, ['merge', '--ff-only', target], { inherit: true })
    buildAndSmoke(root, `live ${target.slice(0, 12)}`, plan, (phase) => {
      writeState(root, { status: 'applying', phase, ...updateFacts(inspection) })
    })
    clearPrepared(root)
    writeState(root, {
      status: 'updated',
      phase: 'complete',
      previous,
      current: target,
      target,
      channelPublishedAt: inspection.manifest.publishedAt,
    })
    console.error(`[PHOENIX UPDATE] update installed successfully. Recovery ref: refs/phoenix/recovery/last-good -> ${previous.slice(0, 12)}`)
    return true
  } catch (error) {
    if (!rollback(root, previous, target, error)) process.exitCode = 12
    return false
  }
}

function parentAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

const sleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms))

async function waitForPollOrParentExit(root, parentPid, waitMs) {
  const deadline = Date.now() + waitMs
  while (parentAlive(parentPid) && Date.now() < deadline) {
    if (existsSync(refreshRequestPath(root))) return
    await sleep(Math.min(500, Math.max(0, deadline - Date.now())))
  }
}

function pollInterval() {
  const raw = Number(process.env.PHOENIX_UPDATE_POLL_MS ?? DEFAULT_POLL_MS)
  if (!Number.isFinite(raw)) return DEFAULT_POLL_MS
  return Math.max(MIN_POLL_MS, Math.floor(raw))
}

function readRestartRequest(root) {
  const path = restartRequestPath(root)
  if (!existsSync(path)) return undefined
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    if (typeof value.target !== 'string' || !/^[0-9a-f]{40}$/i.test(value.target)) return undefined
    return { target: value.target }
  } catch {
    return undefined
  }
}

function clearRestartRequest(root) {
  try {
    unlinkSync(restartRequestPath(root))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear restart request: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function clearRefreshRequest(root) {
  try {
    unlinkSync(refreshRequestPath(root))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error(`[PHOENIX UPDATE] warning: could not clear refresh request: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

function relaunchPhoenix(root) {
  const launcher = join(root, 'phoenix-windows.cmd')
  let child
  if (process.platform === 'win32' && existsSync(launcher)) {
    const commandProcessor = process.env.ComSpec ?? 'cmd.exe'
    child = spawn(commandProcessor, ['/d', '/s', '/c', `call \"${launcher}\"`], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    })
  } else {
    const builtBin = join(root, 'apps', 'cli', 'lib', 'bin.js')
    child = spawn(process.execPath, [builtBin, 'web'], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      env: process.env,
    })
  }
  child.once('error', (error) => {
    console.error(`[PHOENIX UPDATE] relaunch failed: ${error.message}`)
  })
  child.unref()
}

async function finishAfterParentExit(root, pending, preparedTarget) {
  // A supervised watcher never owns the PHOENIX lifecycle. The external
  // supervisor serializes Host restarts and must be the only process allowed to
  // relaunch the application; otherwise a watcher exit can create duplicate
  // Hosts and concurrent OAuth refreshes.
  if (process.env.PHOENIX_UPDATE_SUPERVISED === '1') return

  const request = readRestartRequest(root)
  if (request !== undefined) {
    clearRestartRequest(root)
    let shouldRelaunch = true
    try {
      const fresh = inspectUpdate(root)
      if (fresh.status === 'upgrade' || canReplaceDiverged(root, fresh)) {
        if (fresh.target !== request.target) {
          throw new Error(`restart target changed from ${request.target} to ${fresh.target}`)
        }
        applyUpdate(root, fresh, { prepared: preparedTarget === fresh.target || preparedCandidateValid(root, fresh.target) })
      } else if (fresh.status !== 'current') {
        throw new Error(`restart requested while updater state is ${fresh.status}`)
      }
    } catch (error) {
      console.error(`[PHOENIX UPDATE] restart activation failed safely: ${error instanceof Error ? error.message : String(error)}`)
      writeState(root, {
        status: 'error',
        phase: 'restart',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    if (process.exitCode === 12) shouldRelaunch = false
    if (shouldRelaunch) relaunchPhoenix(root)
    return
  }

  if (pending !== undefined && UPDATE_MODE === 'auto') {
    try {
      const fresh = inspectUpdate(root)
      if (fresh.status === 'upgrade' || canReplaceDiverged(root, fresh)) {
        applyUpdate(root, fresh, { prepared: preparedTarget === fresh.target || preparedCandidateValid(root, fresh.target) })
      }
    } catch (error) {
      console.error(`[PHOENIX UPDATE] deferred installation failed safely: ${error instanceof Error ? error.message : String(error)}`)
      writeState(root, {
        status: 'error',
        phase: 'deferred',
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

// The watcher is replaced with each active runtime; the supervisor may not
// be. Run the new janitor from this release so legacy installations migrate
// automatically, with no manual PowerShell step or dependency on the network.
function runLiveStorageMigration(root, capacityTarget) {
  if (process.platform !== 'win32' || process.env.PHOENIX_UPDATE_SUPERVISED !== '1') return
  const runtime = process.env.PHOENIX_RUNTIME_ROOT?.trim()
  if (!runtime) return
  const helper = join(runtime, 'scripts', 'phoenix-windows-supervisor.mjs')
  if (!existsSync(helper)) return
  const state = durableUpdateState(root)
  if (!state || !['current', 'updated', 'checking', 'paused', 'available'].includes(state.status)) return
  const args = [helper, '--live-storage-migration']
  if (capacityTarget !== undefined) args.push('--capacity-target', capacityTarget)
  const result = spawnSync(process.execPath, args, {
    cwd: root, env: process.env, windowsHide: true, stdio: 'inherit', timeout: 120_000,
  })
  if (result.error || result.status !== 0) {
    console.error('[PHOENIX STORAGE] automatic migration deferred; retrying on a later idle sweep.')
  }
}

async function watch(root, parentPid) {
  if (UPDATE_MODE === 'off') return

  let announcedTarget
  let pending
  let preparedTarget
  let consecutiveNetworkFailures = 0
  let lastNetworkWarningAt = Number.NEGATIVE_INFINITY
  let blockedStorageTarget
  let nextStorageRetryAt = 0
  let nextStageRetryAt = 0
  let nextLiveStorageMigrationAt = Date.now() + 30_000
  cleanupUpdaterRuntimeStorage(root)
  recoverStaleStagingIndexLock(root)
  clearRefreshRequest(root)
  const retained = durableUpdateState(root)
  // The watcher may restart while the supervisor is relaunching the Host.
  // Never erase its in-flight status or a real failed health checkpoint.
  if (!isProtectedUpdateStateDuringNetworkRetry(retained)) {
    writeState(root, {
      status: 'checking',
      phase: 'channel',
      current: effectiveCurrentCommit(root),
    })
  }

  while (parentAlive(parentPid)) {
    if (Date.now() >= nextLiveStorageMigrationAt) {
      nextLiveStorageMigrationAt = Date.now() + STORAGE_RETRY_MS
      runLiveStorageMigration(root)
    }
    const manualRefreshRequested = existsSync(refreshRequestPath(root))
    clearRefreshRequest(root)
    // This check is independent of network availability. If the supervisor
    // never accepts an activation request, stop an otherwise endless loop and
    // persist the evidence where the currently running Host can display it.
    if (process.env.PHOENIX_UPDATE_SUPERVISED === '1'
      && diagnoseStalledPhoenixActivation(statePath(root))) {
      pending = undefined
      preparedTarget = undefined
      await waitForPollOrParentExit(root, parentPid, pollInterval())
      continue
    }
    if (awaitingOwnRuntimeHealth(root)) {
      await waitForPollOrParentExit(root, parentPid, 3000)
      continue
    }
    let inspection
    let repollImmediately = false
    try {
      // Watch mode makes one network attempt per poll. A failed internet
      // connection must never hold the updater in three consecutive ~20s Git
      // timeouts or compete with the live model/tool traffic.
      inspection = inspectUpdate(root, { fetchAttempts: 1, fetchTimeoutMs: WATCH_FETCH_TIMEOUT_MS })
      consecutiveNetworkFailures = 0
    } catch (error) {
      // Channel/network failures are temporary check failures. Back off across
      // failures while still allowing a manual refresh marker to wake the wait.
      consecutiveNetworkFailures += 1
      const retryMs = Math.min(
        MAX_NETWORK_BACKOFF_MS,
        pollInterval() * 2 ** Math.min(consecutiveNetworkFailures - 1, 4),
      )
      // Repeated offline probes are expected, not a crashed Host. Keep the
      // first failure visible and suppress identical recurring noise. Manual
      // refresh markers still wake the backoff wait immediately.
      const now = Date.now()
      if (now - lastNetworkWarningAt >= NETWORK_WARNING_INTERVAL_MS) {
        console.error(
          `[PHOENIX UPDATE] stable channel unreachable; keeping active Host and retrying in ${String(Math.ceil(retryMs / 1000))}s: `
          + `${error instanceof Error ? error.message : String(error)}`,
        )
        lastNetworkWarningAt = now
      }
      const currentState = durableUpdateState(root)
      if (!isProtectedUpdateStateDuringNetworkRetry(currentState)) {
        writeState(root, {
          status: 'checking',
          phase: 'retry',
          detail: `The stable channel is temporarily unavailable. PHOENIX will retry in about ${String(Math.ceil(retryMs / 1000))} seconds.`,
        })
      }
      await waitForPollOrParentExit(root, parentPid, retryMs)
      continue
    }

    try {
      // A new Host that repeatedly crashes before its health checkpoint must
      // not be relaunched automatically on every stable-channel poll. Preserve
      // the last-known-good Host and wait for a new release or an explicit Retry.
      const failedActivation = durableUpdateState(root)
      if (process.env.PHOENIX_UPDATE_SUPERVISED === '1'
        && !manualRefreshRequested
        && failedActivation?.status === 'error'
        && ['health-check', 'supervisor-timeout'].includes(failedActivation.phase)
        && failedActivation.target === inspection.target) {
        pending = undefined
        preparedTarget = undefined
        await waitForPollOrParentExit(root, parentPid, pollInterval())
        continue
      }
      const action = stableUpdateAction(root, inspection)
      switch (action) {
        case 'development':
          pending = undefined
          preparedTarget = undefined
          clearPrepared(root)
          writeState(root, {
            status: 'available',
            phase: 'development-branch',
            ...updateFacts(inspection),
            detail: `Stable update ${inspection.target.slice(0, 12)} is available, but development branch ${inspection.branch} is protected.`,
          })
          break
        case 'pause':
          pending = undefined
          preparedTarget = undefined
          clearPrepared(root)
          writeState(root, {
            status: 'paused',
            phase: inspection.status,
            ...updateFacts(inspection),
            detail: inspection.status === 'diverged'
              ? 'The stable checkout has unrelated Git history and is not marked as managed.'
              : 'The PHOENIX checkout cannot be changed automatically.',
          })
          break
        case 'notify':
          pending = inspection
          writeState(root, { status: 'available', phase: 'notify', ...updateFacts(inspection) })
          break
        case 'isolate':
        case 'apply':
        case 'replace': {
          // Health can become verified while the asynchronous channel fetch
          // runs. Reconcile once more before touching the staging worktree.
          if (reconcileAlreadyActiveTarget(root, inspection)) {
            pending = undefined
            preparedTarget = undefined
            break
          }
          // A failed staging allocation is separate from the isolated runtime cap.
          // Keep the current Host and do not rerun preparation on every poll.
          if (!manualRefreshRequested && Date.now() < nextStageRetryAt) break
          if (stagingQuarantineBlocks(root)) {
            throw stagingStorageError(`An earlier staging quarantine is blocking the canonical staging directory: ${stageDirectory(root)}`)
          }
          if (process.env.PHOENIX_UPDATE_SUPERVISED === '1') {
            // A clean, fast-forwardable release checkout can use the verified
            // staged activator in place if Windows has locked all spare runtime
            // slots. Do not strand it at 3/3 merely because a zero-downtime
            // isolated handoff is unavailable. Other checkout/dirty paths must
            // still pass the isolated-runtime capacity guard.
            const inPlaceFallbackEligible = action === 'apply'
              && inspection.status === 'upgrade'
              && inspection.current === inspection.sourceCurrent
              && inspection.activeRuntime === undefined
              && readActiveRuntime(root) === undefined
              && (!process.env.PHOENIX_RUNTIME_ROOT
                || runtimePathKey(process.env.PHOENIX_RUNTIME_ROOT) === runtimePathKey(root))
              && cleanWorktree(root)
            if (inPlaceFallbackEligible) {
              blockedStorageTarget = undefined
              nextStorageRetryAt = 0
            } else {
            // Avoid touching a known busy runtime on every channel poll.
            // Changes to the candidate SHA bypass this wait; an unchanged
            // target is retried after a bounded five-minute pause.
            if (!manualRefreshRequested && blockedStorageTarget === inspection.target && Date.now() < nextStorageRetryAt) break
            if (!updaterRuntimeStorageHasCapacity(root, inspection.target)) {
              pending = undefined
              preparedTarget = undefined
              clearPrepared(root)
              writeState(root, {
                status: 'paused',
                phase: 'storage',
                ...updateFacts(inspection),
                detail: 'PHOENIX is attempting a guarded live storage repair while the current Host remains online.',
              })
              console.error('[PHOENIX UPDATE] storage capacity blocked; attempting guarded live repair now.')
              runLiveStorageMigration(root, inspection.target)
              nextLiveStorageMigrationAt = Date.now() + STORAGE_RETRY_MS
              // Never equate a successful helper exit with reclaimed storage.
              // The same real directory and disk guards must pass again.
              if (!updaterRuntimeStorageHasCapacity(root, inspection.target)) {
                blockedStorageTarget = inspection.target
                nextStorageRetryAt = Date.now() + STORAGE_RETRY_MS
                writeState(root, {
                  status: 'paused',
                  phase: 'storage',
                  ...updateFacts(inspection),
                  detail: 'Live storage repair could not safely release enough capacity. PHOENIX remains online and will retry automatically. A locked or protected runtime or low disk space may require attention; Retry attempts repair immediately.',
                })
                break
              }
              console.error('[PHOENIX UPDATE] storage capacity recovered; resuming update without stopping the current Host.')
            }
            blockedStorageTarget = undefined
            nextStorageRetryAt = 0
            }
          }
          pending = inspection
          if (preparedTarget !== inspection.target) {
            if (announcedTarget !== inspection.target) {
              announcedTarget = inspection.target
              console.error(`[PHOENIX UPDATE] new stable version ${inspection.target.slice(0, 12)} detected.`)
            }
            const staged = stageCandidate(root, inspection)
            nextStageRetryAt = 0
            if (staged.prepared) {
              preparedTarget = inspection.target
            } else {
              pending = undefined
              preparedTarget = undefined
              repollImmediately = true
            }
          } else {
            if (reconcileAlreadyActiveTarget(root, inspection)) {
              pending = undefined
              preparedTarget = undefined
              repollImmediately = true
            } else {
              writePreparedState(root, inspection, updatePlan(root, inspection))
            }
          }
          break
        }
        case 'unchanged':
          switch (inspection.status) {
            case 'current':
              pending = undefined
              preparedTarget = undefined
              clearPrepared(root)
              writeState(root, {
                status: 'current',
                phase: 'idle',
                current: inspection.current,
                ...(inspection.activeRuntime === undefined
                  ? {}
                  : {
                      runtimePath: inspection.activeRuntime.path,
                      sourceCurrent: inspection.sourceCurrent,
                      detail: inspection.sourceCurrent === inspection.current
                        ? undefined
                        : `Stable ${inspection.current.slice(0, 12)} is already active in the verified isolated runtime; no update action is required.`,
                    }),
              })
              break
            case 'ahead':
              writeState(root, {
                status: 'paused',
                phase: 'ahead',
                current: inspection.current,
                target: inspection.target,
                detail: 'This checkout is ahead of the promoted stable version.',
              })
              break
            case 'foreign-remote':
              writeState(root, {
                status: 'paused',
                phase: inspection.status,
                detail: 'The configured Git remote is not the official PHOENIX repository.',
              })
              break
            case 'off':
              writeState(root, { status: 'off', phase: 'off' })
              return
            default:
              throw new Error(`unhandled watcher state ${JSON.stringify(inspection.status)}`)
          }
          break
        default:
          throw new Error(`unhandled stable update action ${JSON.stringify(action)}`)
      }
    } catch (error) {
      if (error?.code === 'PHOENIX_STAGING_STORAGE') {
        pending = undefined
        preparedTarget = undefined
        clearPrepared(root)
        nextStageRetryAt = Date.now() + STORAGE_RETRY_MS
        writeState(root, {
          status: 'paused',
          phase: 'staging-storage',
          ...updateFacts(inspection),
          detail: `Staging storage is blocked: ${error.message}. Guarded repair will run while PHOENIX remains online. Protected or locked directories are retained; Retry requests another attempt.`,
        })
        console.error(`[PHOENIX UPDATE] staging storage blocked; attempting guarded live repair before another preparation: ${error.message}`)
        runLiveStorageMigration(root)
        nextLiveStorageMigrationAt = Date.now() + STORAGE_RETRY_MS
        if (!stagingQuarantineBlocks(root)) {
          // The blocker may have been a global stage cap or disk capacity;
          // keep the retry delay instead of spinning on that other condition.
          console.error('[PHOENIX UPDATE] staging quarantine no longer blocks the canonical path; the next controlled retry will revalidate all storage guards.')
        }
        await waitForPollOrParentExit(root, parentPid, pollInterval())
        continue
      }
      console.error(`[PHOENIX UPDATE] watcher check failed safely: ${error instanceof Error ? error.message : String(error)}`)
      writeState(root, {
        status: 'error',
        phase: 'prepare',
        detail: error instanceof Error ? error.message : String(error),
      })
    }

    if (repollImmediately) continue
    await waitForPollOrParentExit(root, parentPid, pollInterval())
  }

  await finishAfterParentExit(root, pending, preparedTarget)
}

function selfTest() {
  const valid = parseManifest(JSON.stringify({
    schema: 1,
    product: 'PHOENIX',
    channel: 'stable',
    sourceBranch: 'main',
    sourceCommit: 'a'.repeat(40),
    publishedAt: '2026-08-23T00:00:00Z',
  }))
  if (valid.sourceCommit !== 'a'.repeat(40)) throw new Error('manifest self-test failed')
  let rejected = false
  try {
    parseManifest(JSON.stringify({ ...valid, product: 'NOT-PHOENIX' }))
  } catch {
    rejected = true
  }
  if (!rejected) throw new Error('identity rejection self-test failed')

  const fullPlan = { mode: 'full', files: ['apps/web/src/example.ts'] }
  const clientPlan = { mode: 'client', files: ['packages/client/src/example.ts'] }
  const docsPlan = { mode: 'none', files: ['README.md'] }
  if (canReuseDependencies(true, fullPlan)) throw new Error('full build must refresh dependencies')
  if (canReuseDependencies(true, clientPlan)) throw new Error('client build must refresh dependencies')
  if (!canReuseDependencies(true, docsPlan)) throw new Error('documentation-only update should reuse installed dependencies')
  if (canReuseDependencies(false, docsPlan)) throw new Error('missing dependencies must always be installed')

  console.log('PHOENIX updater self-test: PASS')
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    selfTest()
    return
  }

  const root = repositoryRoot()
  if (root === undefined) {
    if (!args.includes('--watch')) console.error('[PHOENIX UPDATE] not a source checkout; updater skipped.')
    return
  }

  if (args.includes('--watch')) {
    const index = args.indexOf('--parent-pid')
    const parentPid = index >= 0 ? Number(args[index + 1]) : NaN
    if (!Number.isInteger(parentPid) || parentPid <= 0) throw new Error('--watch requires --parent-pid <pid>')
    await watch(root, parentPid)
    return
  }

  const inspection = inspectUpdate(root)
  switch (inspection.status) {
    case 'off':
      return
    case 'current':
      if (args.includes('--check')) {
        const activeRuntime = readActiveRuntime(root)
        if (activeRuntime !== undefined && activeRuntime.target !== inspection.current) {
          console.log(
            `PHOENIX source is current at ${inspection.current}, but active isolated runtime is ${activeRuntime.target} at ${activeRuntime.path}. Restart PHOENIX to reconcile the runtime.`,
          )
        } else {
          console.log(`PHOENIX is current at ${inspection.current}`)
        }
      }
      return
    case 'upgrade':
    case 'diverged':
      if (inspection.status === 'diverged' && !canReplaceDiverged(root, inspection)) {
        if (args.includes('--check')) console.log('PHOENIX stable checkout history is not safely replaceable; managed installation required.')
        return
      }
      if (args.includes('--check')) {
        const plan = updatePlan(root, inspection)
        const action = inspection.status === 'diverged' ? 'replacement available' : `update available (${plan.mode})`
        console.log(`PHOENIX ${action}: ${inspection.current} -> ${inspection.target}`)
        return
      }
      applyUpdate(root, inspection)
      return
    case 'ahead':
      if (args.includes('--check')) console.log('PHOENIX checkout is ahead of the stable channel; no downgrade will be attempted.')
      return
    case 'foreign-remote':
      console.error(`[PHOENIX UPDATE] ${REMOTE} is not the official ${EXPECTED_REPOSITORY} repository; automatic updates are disabled.`)
      return
    default:
      throw new Error(`unhandled updater state ${JSON.stringify(inspection.status)}`)
  }
}

await main().catch(error => {
  console.error(`[PHOENIX UPDATE] failed closed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exitCode = 1
})