import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import './promote-client-artifacts.ts'

const root = process.cwd()

function source(path: string): string {
  return readFileSync(resolve(root, path), 'utf8')
}

describe('prepared client self-update contract', () => {
  it('ships the client artifact promoter required by the prepared activator', () => {
    expect(() => source('scripts/promote-client-artifacts.ts')).not.toThrow()
  })

  it('verifies prepared client artifacts with the staged target helper before touching live', () => {
    const activator = source('scripts/phoenix-activate-prepared.mjs')

    expect(activator).toContain(
      "node(stage, ['--import', 'tsx/esm', 'scripts/promote-client-artifacts.ts', '--from', stage, '--verify-only'], { inherit: true })",
    )
  })

  it('supports managed realignment when a prepared stable target diverges', () => {
    const activator = source('scripts/phoenix-activate-prepared.mjs')

    expect(activator).toContain('classifyPreparedActivation')
    expect(activator).toContain("git(root, ['reset', '--hard', target], { inherit: true })")
    expect(activator).toContain('refs/phoenix/recovery/pre-stable-realign')
    expect(activator).toContain('requires a managed installation')
  })

  it('reanchors a stale prepared base inside the activator after all target checks pass', () => {
    const activator = source('scripts/phoenix-activate-prepared.mjs')

    expect(activator).toContain('prepared base ${previousBase.slice(0, 12)} became stale before activation')
    expect(activator).toContain("mode: 'full'")
    expect(activator).toContain('reanchoredFromBase: previousBase')
    expect(activator).toContain("writeFileSync(preparedPath, JSON.stringify(prepared, undefined, 2) + '\\n', 'utf8')")
  })

  it('allows verify-only to inspect a stage using the helper from that same stage', () => {
    const promoter = source('scripts/promote-client-artifacts.ts')

    expect(promoter).toContain("if (source === root && !values['verify-only'])")
  })

  it('keeps direct live-checkout activation fail-closed while allowing isolated runtime activation', () => {
    const updater = source('scripts/phoenix-auto-update.mjs')
    const supervisor = source('scripts/phoenix-windows-supervisor.mjs')

    const fixture = mkdtempSync(join(tmpdir(), 'phoenix-update-gate-'))
    try {
      const checkout = join(fixture, 'checkout')
      const active = join(fixture, 'active')
      const stage = join(fixture, 'stage')
      const foreign = join(fixture, 'foreign')
      const config = join(fixture, 'empty-gitconfig')
      const hooks = join(fixture, 'empty-hooks')
      mkdirSync(checkout)
      mkdirSync(hooks)
      writeFileSync(config, '')
      const env = {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: config,
      }
      const git = (cwd: string, args: string[], options: { allowFailure?: boolean } = {}) => {
        const r = spawnSync('git', ['-c', 'core.hooksPath=' + hooks, '-c', 'user.name=Update fixture',
          '-c', 'user.email=fixture@example.test', ...args], { cwd, env, encoding: 'utf8', timeout: 10_000 })
        if (r.status !== 0 && !options.allowFailure) throw new Error(r.stderr || r.error?.message || 'fixture git failed')
        return { ok: r.status === 0, stdout: r.stdout?.trim() ?? '' }
      }
      git(checkout, ['init', '--template='])
      const commit = (message: string) => {
        git(checkout, ['commit', '--allow-empty', '-m', message])
        return git(checkout, ['rev-parse', 'HEAD']).stdout
      }
      const sourceSha = commit('source')
      const activeSha = commit('previous healthy isolated update')
      const target = commit('next staged update')
      git(checkout, ['checkout', '--detach', sourceSha])
      git(checkout, ['worktree', 'add', '--detach', active, activeSha])
      git(checkout, ['worktree', 'add', '--detach', stage, target])
      git(fixture, ['clone', '--no-hardlinks', '--no-checkout', checkout, foreign])
      git(foreign, ['checkout', '--detach', target])

      let stagedPath = stage
      const markers = join(checkout, '.git')
      const PREPARED_FILE = 'phoenix-update-prepared.json'
      const ACTIVE_RUNTIME_FILE = 'phoenix-active-runtime.json'
      const prepared = (base: string) => {
        writeFileSync(join(markers, PREPARED_FILE), JSON.stringify({ target, base, mode: 'full', behaviorGate: 1 }))
      }
      const markActive = (healthyAt?: string, stampedSha = activeSha) => {
        writeFileSync(join(markers, ACTIVE_RUNTIME_FILE), JSON.stringify({ schema: 1, target: stampedSha, path: active, healthyAt }))
      }
      const functions = (from: string, until: string) => {
        const start = updater.indexOf('function ' + from + '(')
        const end = updater.indexOf('function ' + until + '(', start)
        expect(start).toBeGreaterThanOrEqual(0)
        expect(end).toBeGreaterThan(start)
        return updater.slice(start, end)
      }
      // Evaluate the actual gates but not the updater CLI, which can perform writes.
      const { stagedCandidateValid, preparedCandidateValid } = runInNewContext([
        functions('gitDirectory', 'statePath'),
        functions('preparedPath', 'restartRequestPath'),
        functions('currentCommit', 'isManagedInstall'),
        functions('sameRepositoryWorktree', 'childDirectories'),
        functions('readPrepared', 'reconcileAlreadyActiveTarget'),
        '({ stagedCandidateValid, preparedCandidateValid })',
      ].join('\n'), {
        join, resolve, isAbsolute, existsSync, readFileSync,
        git: (cwd: string, args: string[], options: { allowFailure?: boolean }) => {
          if (args[0] !== 'rev-parse' && args[0] !== 'status') throw new Error('unexpected updater git command')
          return git(cwd, args, options)
        },
        PREPARED_FILE, ACTIVE_RUNTIME_FILE, process: { platform: process.platform },
        command: (bin: string, args: string[], options: { cwd: string; allowFailure?: boolean }) => {
          if (bin !== 'git' || args[0] !== 'rev-parse') throw new Error('unexpected updater command')
          return git(options.cwd, args, options)
        },
        stageDirectory: () => stagedPath,
      }) as {
        stagedCandidateValid: (checkout: string, target: string) => boolean
        preparedCandidateValid: (checkout: string, target: string) => boolean
      }

      const healthyAt = '2026-12-03T00:00:00.000Z'
      prepared(activeSha)
      markActive()
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      markActive(healthyAt, sourceSha)
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      markActive(healthyAt)
      writeFileSync(join(markers, PREPARED_FILE), JSON.stringify({ target, base: activeSha, mode: 'full' }))
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      prepared(activeSha)
      expect(stagedCandidateValid(checkout, target)).toBe(true)
      expect(preparedCandidateValid(checkout, target)).toBe(true)
      prepared(sourceSha)
      expect(stagedCandidateValid(checkout, target)).toBe(false)

      // Unverified or dirty active state cannot replace the checked-out baseline.
      writeFileSync(join(active, 'active-untracked.txt'), 'dirty')
      expect(stagedCandidateValid(checkout, target)).toBe(true)
      prepared(activeSha)
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      rmSync(join(active, 'active-untracked.txt'))
      expect(stagedCandidateValid(checkout, target)).toBe(true)

      const localWork = join(checkout, 'user-draft.txt')
      writeFileSync(localWork, 'user work')
      expect(stagedCandidateValid(checkout, target)).toBe(true)
      expect(preparedCandidateValid(checkout, target)).toBe(false)
      const stageFile = join(stage, 'staging-untracked.txt')
      writeFileSync(stageFile, 'dirty staging')
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      rmSync(stageFile)
      git(stage, ['checkout', '--detach', activeSha])
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      stagedPath = foreign
      expect(git(foreign, ['rev-parse', 'HEAD']).stdout).toBe(target)
      expect(git(foreign, ['status', '--porcelain=v1']).stdout).toBe('')
      expect(stagedCandidateValid(checkout, target)).toBe(false)
      expect(readFileSync(localWork, 'utf8')).toBe('user work')
      expect(git(checkout, ['rev-parse', 'HEAD']).stdout).toBe(sourceSha)
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
    expect(updater).toContain('Auto-update is paused to protect user work')

    expect(supervisor).toContain('function activatePreparedRuntime(target)')
    expect(supervisor).toContain('function persistentRuntime(target)')
    expect(supervisor).toContain('const ACTIVE_RUNTIME_FILE = \'phoenix-active-runtime.json\'')
    expect(supervisor).toContain('runtimeRoot = runtime.path')
  }, 30_000)

  it('prepares dirty checkouts and advertises isolated-runtime activation instead of waiting for a clean checkout', () => {
    const updater = source('scripts/phoenix-auto-update.mjs')
    const supervisor = source('scripts/phoenix-windows-supervisor.mjs')
    const applyCaseStart = updater.indexOf("case 'apply':")
    const unchangedCaseStart = updater.indexOf("case 'unchanged':", applyCaseStart)
    const applyCase = updater.slice(applyCaseStart, unchangedCaseStart)

    expect(updater).toContain('function stagedCandidateValid(root, target)')
    expect(updater).toContain('function writePreparedState(root, inspection, plan)')
    expect(applyCase.indexOf('stageCandidate(root, inspection)')).toBeGreaterThanOrEqual(0)
    expect(applyCase).not.toContain('const localChanges = worktreeChanges(root)')
    expect(updater).toContain('local changes remain protected; restart to activate the verified isolated runtime.')
    expect(updater).not.toContain('activation waits for a clean checkout.')

    expect(supervisor).not.toContain('automatic update watcher paused for this session')
    expect(supervisor).toContain('activating the verified update in an isolated runtime; the live checkout will not be modified')
    expect(supervisor).toContain('activatePreparedRuntime(requestedTarget)')
  })

  it('uses the isolated runtime for host launch and configuration preflight without changing update control ownership', () => {
    const supervisor = source('scripts/phoenix-windows-supervisor.mjs')

    expect(supervisor).toContain('cwd: runtimeRoot')
    expect(supervisor).toContain('PHOENIX_RUNTIME_ROOT: runtimeRoot')
    expect(supervisor).toContain('restoreActiveRuntime()')
    expect(supervisor).toContain('cwd: root,')
  })
  it('reports activation only after the new supervised Host health checkpoint', () => {
    const activator = source('scripts/phoenix-activate-prepared.mjs')
    const supervisor = source('scripts/phoenix-windows-supervisor.mjs')
    expect(activator).toContain("const awaitingHost = process.env.PHOENIX_UPDATE_SUPERVISED === '1'")
    expect(activator).toContain("status: awaitingHost ? 'restarting' : 'updated'")
    expect(supervisor).toContain("const head = gitValue(path, ['rev-parse', 'HEAD'])")
    expect(supervisor).toContain('assertRuntimeLaunchIdentity(hostRuntimeRoot, launchIdentity)')
    expect(supervisor).toContain('launchIdentity?.sourceHead === target && launchIdentity.compiled')
    expect(supervisor).toContain('gitClean(hostRuntimeRoot)')
    expect(supervisor).toContain("recordPhoenixUpdateStep(stateFile, 'health-check', 'ok', target, 0)")
    expect(supervisor).toContain("...updateState, status: 'updated', phase: 'complete'")
    expect(supervisor).toContain("status: 'error', phase: 'runtime-activation'")
  })

})
