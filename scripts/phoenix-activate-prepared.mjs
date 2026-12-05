#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { classifyPreparedActivation, isManagedReleaseBranch } from './phoenix-update-policy.mjs'
import { assertPromotedStableTarget } from './phoenix-stable-freshness.mjs'
import { recordPhoenixUpdateStep, writePhoenixUpdateState } from './phoenix-update-state.mjs'

const EXPECTED_REPOSITORY = process.env.PHOENIX_UPDATE_REPOSITORY ?? 'arisnachy/phoenix-harnes'
const REMOTE = process.env.PHOENIX_UPDATE_REMOTE ?? 'origin'
const STABLE_SOURCE_BRANCH = process.env.PHOENIX_UPDATE_STABLE_BRANCH?.trim() || 'stable'
const STATE_FILE = 'phoenix-update-state.json'
const PREPARED_FILE = 'phoenix-update-prepared.json'
const RESTART_REQUEST_FILE = 'phoenix-update-restart-request.json'
const MANAGED_MARKER = '.phoenix-managed-install'

function command(bin, args, options = {}) {
  const result = spawnSync(bin, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: process.env,
  })
  if (options.inherit && result.stdout) process.stdout.write(result.stdout)
  if (options.inherit && result.stderr) process.stderr.write(result.stderr)
  if (result.error !== undefined) {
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

function corepack(root, args, options = {}) {
  if (process.platform === 'win32') {
    const commandProcessor = process.env.ComSpec ?? 'cmd.exe'
    const probe = command(commandProcessor, ['/d', '/s', '/c', 'corepack.cmd', '--version'], { cwd: root, allowFailure: true })
    if (probe.ok) {
      return command(commandProcessor, ['/d', '/s', '/c', 'corepack.cmd', ...args], { cwd: root, ...options })
    }
    // Node releases may no longer ship Corepack. Use the same pinned fallback
    // as the Windows installer; never retry a failed build as a missing tool.
    return command(commandProcessor, ['/d', '/s', '/c', 'npm.cmd', 'exec', '--yes', '--package=corepack@0.34.6', '--', 'corepack', ...args], { cwd: root, ...options })
  }
  return command('corepack', args, { cwd: root, ...options })
}

function node(root, args, options = {}) {
  return command(process.execPath, args, { cwd: root, ...options })
}

function repositoryRoot() {
  const result = command('git', ['rev-parse', '--show-toplevel'], { allowFailure: true })
  if (!result.ok || result.stdout.length === 0) throw new Error('prepared activation requires a Git source checkout')
  return resolve(result.stdout)
}

function absoluteGitPath(root, value) {
  return isAbsolute(value) ? resolve(value) : resolve(root, value)
}

function gitDirectory(root) {
  return absoluteGitPath(root, git(root, ['rev-parse', '--git-dir']).stdout)
}

function gitCommonDirectory(root) {
  return absoluteGitPath(root, git(root, ['rev-parse', '--git-common-dir']).stdout)
}

function durablePath(root, name) {
  return join(gitDirectory(root), name)
}

function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing`)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`${label} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function clearFile(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

function writeState(root, state) {
  writePhoenixUpdateState(durablePath(root, STATE_FILE), { schema: 1, ...state, at: new Date().toISOString() })
}

function stageIdentity(root) {
  return createHash('sha256').update(gitCommonDirectory(root).toLowerCase()).digest('hex').slice(0, 10)
}

function stageDirectory(root) {
  const explicit = process.env.PHOENIX_PREPARED_STAGE?.trim()
  if (explicit !== undefined && explicit.length > 0) return resolve(explicit)

  const configured = process.env.PHOENIX_UPDATE_TEMP?.trim()
  const base = configured !== undefined && configured.length > 0
    ? resolve(configured)
    : process.platform === 'win32' ? join(homedir(), 'p') : join(homedir(), '.phoenix-update')
  mkdirSync(base, { recursive: true })
  return join(base, `phoenix-stage-${stageIdentity(root)}`)
}

function remoteMatchesExpected(root) {
  const result = git(root, ['remote', 'get-url', REMOTE], { allowFailure: true })
  if (!result.ok) return false
  const normalized = result.stdout.replace(/\\/g, '/').replace(/\.git$/i, '').toLowerCase()
  const expected = EXPECTED_REPOSITORY.toLowerCase()
  return normalized.includes(`github.com/${expected}`) || normalized.includes(`github.com:${expected}`)
}

function cleanWorktree(root) {
  return git(root, ['status', '--porcelain=v1', '--untracked-files=all']).stdout.length === 0
}

function validatePrepared(root) {
  const requestPath = durablePath(root, RESTART_REQUEST_FILE)
  const preparedPath = durablePath(root, PREPARED_FILE)
  const request = readJson(requestPath, 'restart request')
  let prepared = readJson(preparedPath, 'prepared update marker')

  if (request?.schema !== 1 || typeof request.target !== 'string' || !/^[0-9a-f]{40}$/i.test(request.target)) {
    throw new Error('restart request has an invalid schema or target')
  }
  if (
    prepared?.schema !== 1
    || typeof prepared.target !== 'string'
    || typeof prepared.base !== 'string'
    || !['client', 'full', 'none'].includes(prepared.mode)
  ) {
    throw new Error('prepared update marker has an invalid schema')
  }
  if (request.target !== prepared.target) {
    throw new Error(`restart target ${request.target} differs from prepared target ${prepared.target}`)
  }
  if (!remoteMatchesExpected(root)) throw new Error(`configured remote ${REMOTE} is not the official PHOENIX repository`)
  const branch = git(root, ['branch', '--show-current']).stdout
  if (!isManagedReleaseBranch(branch, STABLE_SOURCE_BRANCH)) {
    throw new Error(`prepared activation is allowed only on main or ${STABLE_SOURCE_BRANCH}; current branch is ${branch || '(detached)'}`)
  }
  if (!cleanWorktree(root)) throw new Error('live checkout changed after preparation; refusing activation')

  const current = git(root, ['rev-parse', 'HEAD']).stdout
  const currentIsAncestorTarget = git(root, ['merge-base', '--is-ancestor', current, prepared.target], { allowFailure: true }).ok
  const targetIsAncestorCurrent = git(root, ['merge-base', '--is-ancestor', prepared.target, current], { allowFailure: true }).ok
  const activation = classifyPreparedActivation({
    currentIsAncestorTarget,
    targetIsAncestorCurrent,
    managed: existsSync(join(root, MANAGED_MARKER)),
  })
  if (activation === 'reject') {
    if (targetIsAncestorCurrent) throw new Error('prepared target is older than the live checkout')
    throw new Error('prepared target diverges from the live checkout and requires a managed installation')
  }

  const stage = stageDirectory(root)
  if (!existsSync(stage)) throw new Error(`prepared staging worktree is missing: ${stage}`)
  if (gitCommonDirectory(root).toLowerCase() !== gitCommonDirectory(stage).toLowerCase()) {
    throw new Error('prepared staging worktree belongs to another repository')
  }
  if (git(stage, ['rev-parse', 'HEAD']).stdout !== prepared.target) {
    throw new Error('prepared staging HEAD no longer matches the requested target')
  }

  // The release pointer can advance AFTER the watcher finished preflight.
  // Reverify at activation time so an older UI cannot overwrite the theme.
  assertPromotedStableTarget(root, prepared.target, STABLE_SOURCE_BRANCH)

  // The supervisor normally reanchors a prepared record before invoking this
  // activator. A stale updater/bridge can race that write and restore the old
  // runtime base between those two steps. At this boundary we have already
  // proven the live checkout is clean, the branch/remote are managed, the
  // target is policy-allowed, and staging still contains that exact target.
  // Reanchor once more here and force a full build; never reuse client-only
  // artifacts prepared against a different live base.
  if (current !== prepared.base) {
    const previousBase = prepared.base
    prepared = {
      ...prepared,
      base: current,
      mode: 'full',
      reanchoredFromBase: previousBase,
      reanchoredAt: new Date().toISOString(),
    }
    writeFileSync(preparedPath, JSON.stringify(prepared, undefined, 2) + '\n', 'utf8')
    console.error(
      `[PHOENIX UPDATE] prepared base ${previousBase.slice(0, 12)} became stale before activation; `
      + `reanchored safely to live HEAD ${current.slice(0, 12)} and forcing a full build.`,
    )
  }

  return { requestPath, preparedPath, prepared, current, stage, replacing: activation === 'replace' }
}

function smoke(root, mode) {
  if (mode === 'full') {
    const builtBin = join(root, 'apps', 'cli', 'lib', 'bin.js')
    if (!existsSync(builtBin)) throw new Error('full activation did not produce apps/cli/lib/bin.js')
    node(root, [builtBin, '--version'], { inherit: true })
    return
  }
  node(root, ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--version'], { inherit: true })
}

function rollback(root, previous, target, error) {
  recordPhoenixUpdateStep(durablePath(root, STATE_FILE), 'runtime-activation', 'failed', target,
    Number.isInteger(error?.exitCode) ? error.exitCode : 1,
    error?.diagnostic || (error instanceof Error ? error.stack ?? error.message : String(error)))
  console.error(`[PHOENIX UPDATE] activation failed: ${error instanceof Error ? error.message : String(error)}`)
  console.error(`[PHOENIX UPDATE] rolling back ${target.slice(0, 12)} -> ${previous.slice(0, 12)}...`)
  writeState(root, { status: 'rolling-back', phase: 'activate', current: previous, target, detail: error instanceof Error ? error.message : String(error) })
  try {
    git(root, ['reset', '--hard', previous], { inherit: true })
    corepack(root, ['pnpm', 'run', 'build'], { inherit: true })
    smoke(root, 'full')
    writeState(root, { status: 'rolled-back', previous, current: previous, failedTarget: target })
    return true
  } catch (rollbackError) {
    recordPhoenixUpdateStep(durablePath(root, STATE_FILE), 'rollback', 'failed', target,
      Number.isInteger(rollbackError?.exitCode) ? rollbackError.exitCode : 1,
      rollbackError?.diagnostic || (rollbackError instanceof Error ? rollbackError.stack ?? rollbackError.message : String(rollbackError)))
    writeState(root, { status: 'rollback-failed', previous, failedTarget: target, detail: rollbackError instanceof Error ? rollbackError.message : String(rollbackError) })
    console.error(`[PHOENIX UPDATE] CRITICAL: rollback failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
    return false
  }
}

function activate() {
  const root = repositoryRoot()
  const validated = validatePrepared(root)
  const { requestPath, preparedPath, prepared, current, stage, replacing } = validated
  const target = prepared.target
  let activated = false

  const action = replacing ? 'managed release realignment' : 'supervised activation'
  console.error(`[PHOENIX UPDATE] ${action} (${prepared.mode}): ${current.slice(0, 12)} -> ${target.slice(0, 12)}`)
  git(root, ['diff', '--check', current, target])

  // Prove a prepared client artifact set is internally consistent before the
  // managed release checkout is mutated. Use the prepared target's own helper,
  // so older live checkouts do not need to know about newer updater internals.
  if (prepared.mode === 'client') {
    writeState(root, { status: 'applying', phase: 'verify', current, target })
    console.error('[PHOENIX UPDATE] verifying prepared client artifacts before touching the live release checkout...')
    node(stage, ['--import', 'tsx/esm', 'scripts/promote-client-artifacts.ts', '--from', stage, '--verify-only'], { inherit: true })
  }

  git(root, ['update-ref', 'refs/phoenix/recovery/last-good', current])
  if (replacing) git(root, ['update-ref', 'refs/phoenix/recovery/pre-stable-realign', current])

  try {
    writeState(root, { status: 'applying', phase: 'activate', current, target })
    if (replacing) git(root, ['reset', '--hard', target], { inherit: true })
    else git(root, ['merge', '--ff-only', target], { inherit: true })
    activated = true

    if (prepared.mode === 'client') {
      writeState(root, { status: 'applying', phase: 'promote', current, target })
      console.error('[PHOENIX UPDATE] promoting already-built client artifacts from verified staging...')
      node(root, ['--import', 'tsx/esm', 'scripts/promote-client-artifacts.ts', '--from', stage], { inherit: true })
    } else if (prepared.mode === 'full') {
      writeState(root, { status: 'applying', phase: 'build', current, target })
      corepack(root, ['pnpm', 'run', 'build'], { inherit: true })
    } else {
      console.error('[PHOENIX UPDATE] documentation-only activation; no build required.')
    }

    writeState(root, { status: 'applying', phase: 'smoke', current, target })
    smoke(root, prepared.mode)
    clearFile(preparedPath)
    clearFile(requestPath)
    // Compiling and smoke-testing are not proof that the replacement Host
    // actually booted. The external supervisor owns the healthy checkpoint.
    const awaitingHost = process.env.PHOENIX_UPDATE_SUPERVISED === '1'
    writeState(root, {
      status: awaitingHost ? 'restarting' : 'updated',
      phase: awaitingHost ? 'host-health' : replacing ? 'realigned' : 'complete',
      previous: current, current: target, target,
    })
    console.error(`[PHOENIX UPDATE] activation prepared at ${target.slice(0, 12)}; ${awaitingHost ? 'awaiting verified Host health.' : 'unsupervised activation complete.'}`)
    return 0
  } catch (error) {
    clearFile(requestPath)
    if (activated && !rollback(root, current, target, error)) return 12
    if (!activated) {
      recordPhoenixUpdateStep(durablePath(root, STATE_FILE), 'runtime-activation', 'failed', target,
        Number.isInteger(error?.exitCode) ? error.exitCode : 1,
        error?.diagnostic || (error instanceof Error ? error.stack ?? error.message : String(error)))
      writeState(root, { status: 'error', phase: 'activate', current, target, detail: error instanceof Error ? error.message : String(error) })
    }
    return 1
  }
}

process.exitCode = activate()
