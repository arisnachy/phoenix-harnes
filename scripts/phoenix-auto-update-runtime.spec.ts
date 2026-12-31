import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const updater = readFileSync(resolve('scripts/phoenix-auto-update.mjs'), 'utf8')
const supervisor = readFileSync(resolve('scripts/phoenix-windows-supervisor.mjs'), 'utf8')
const managedUpdater = readFileSync(resolve('scripts/phoenix-managed-update.mjs'), 'utf8')
const updatePowerShell = readFileSync(resolve('update-phoenix.ps1'), 'utf8')
const storageRepair = readFileSync(resolve('scripts/phoenix-windows-storage-repair.ps1'), 'utf8')
const desktop = readFileSync(resolve('apps/desktop-windows/Program.cs'), 'utf8')
const build = readFileSync(resolve('scripts/build.ts'), 'utf8')
const stableWorkflow = readFileSync(resolve('.github/workflows/phoenix-stable-update-channel.yml'), 'utf8')

describe('new Host does not rebuild the release it is still booting', () => {
  it('waits only for the exact supervised candidate with a fresh unattested health marker', () => {
    const start = updater.indexOf('function awaitingOwnRuntimeHealth(root')
    const end = updater.indexOf('\nfunction effectiveCurrentCommit', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const now=Date.parse('2026-12-31T03:13:00Z')
    const target='a'.repeat(40)
    let value: { target:string;path:string;activatedAt:string;healthyAt?:string }|undefined={
      target,path:'own-runtime',activatedAt:'2026-12-31T03:12:00Z',
    }
    let state={ status:'restarting',target }
    let head=target
    const env={ PHOENIX_UPDATE_SUPERVISED:'1',PHOENIX_RUNTIME_ROOT:'own-runtime' }
    const { awaitingOwnRuntimeHealth }=runInNewContext(
      updater.slice(start,end)+'\n({awaitingOwnRuntimeHealth})',
      { process:{ env },readActiveRuntime:()=>value,durableUpdateState:()=>state,
        runtimePathKey:(path:string)=>path,sameRepositoryWorktree:()=>true,
        git:()=>({ ok:true,stdout:head }),Date },
    ) as { awaitingOwnRuntimeHealth:(root:string,now:number)=>boolean }
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(true)
    expect(awaitingOwnRuntimeHealth('source',now+301_000)).toBe(false)
    value={ ...value!,healthyAt:'2026-12-31T03:13:00Z' }
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(false)
    value={ target,path:'another-runtime',activatedAt:'2026-12-31T03:12:00Z' }
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(false)
    value={ target,path:'own-runtime',activatedAt:'2026-12-31T03:12:00Z' }
    head='b'.repeat(40)
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(false)
    head=target
    state={ status:'error',target }
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(false)
    state={ status:'restarting',target }
    env.PHOENIX_UPDATE_SUPERVISED='0'
    expect(awaitingOwnRuntimeHealth('source',now)).toBe(false)
    const watch=updater.slice(updater.indexOf('async function watch(root, parentPid)'))
    expect(watch.indexOf('if (awaitingOwnRuntimeHealth(root))')).toBeGreaterThan(0)
    expect(watch.indexOf('if (awaitingOwnRuntimeHealth(root))')).toBeLessThan(watch.indexOf('inspection = inspectUpdate'))
  })
})

describe('automatic live repair of paused runtime storage', () => {
  it('invokes the guarded helper for the exact target and rechecks capacity before staging', () => {
    const begin = updater.indexOf("console.error('[PHOENIX UPDATE] storage capacity blocked; attempting guarded live repair now.')")
    const end = updater.indexOf("console.error('[PHOENIX UPDATE] storage capacity recovered;", begin)
    expect(begin).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(begin)
    const repair = updater.slice(begin, end)
    expect(repair.indexOf('runLiveStorageMigration(root, inspection.target)')).toBeLessThan(
      repair.indexOf('if (!updaterRuntimeStorageHasCapacity(root, inspection.target))'))
    expect(repair).toContain("status: 'paused'")
    expect(repair).toContain('break')
    expect(updater).toContain('!manualRefreshRequested && blockedStorageTarget === inspection.target')
    expect(supervisor).toContain('reclaimInactiveBackupForCapacity(persistentRuntime(target), { liveMigration: true })')
    const start = updater.indexOf('function runLiveStorageMigration(root, capacityTarget)')
    const stop = updater.indexOf('\nasync function watch(', start)
    const spawn = vi.fn(() => ({ status: 0 }))
    const { runLiveStorageMigration } = runInNewContext(
      updater.slice(start, stop) + '\n({ runLiveStorageMigration })',
      {
        process: { platform: 'win32', execPath: 'node', env: {
          PHOENIX_UPDATE_SUPERVISED: '1', PHOENIX_RUNTIME_ROOT: 'active',
        } },
        join, existsSync: () => true,
        durableUpdateState: () => ({ status: 'paused', phase: 'storage' }),
        spawnSync: spawn, console: { error: () => {} },
      },
    ) as { runLiveStorageMigration: (root: string, target: string) => void }
    const target = 'a'.repeat(40)
    runLiveStorageMigration('source', target)
    expect(spawn).toHaveBeenCalledWith('node', [
      join('active', 'scripts', 'phoenix-windows-supervisor.mjs'),
      '--live-storage-migration', '--capacity-target', target,
    ], expect.objectContaining({ cwd: 'source', timeout: 120_000 }))
  })

  it('reclaims only an idle same-checkout slot and refuses deletion if the live lease or census fails', () => {
    const start = supervisor.indexOf('function reclaimInactiveBackupForCapacity(nextRuntime,')
    const end = supervisor.indexOf('\n/**', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const paths = new Set(['active', 'rollback', 'old'])
    let lease = true
    let census: Set<string> | undefined = new Set(['old'])
    let revokeOnCensus = false
    let protectedOld = false
    const remove = vi.fn((path: string) => paths.delete(path))
    const { reclaimInactiveBackupForCapacity } = runInNewContext(
      supervisor.slice(start, end) + '\n({ reclaimInactiveBackupForCapacity })',
      {
        liveStorageMigrationAllowed: () => lease,
        runtimeRoot: 'active', root: 'source', supervisorSourceRoot: 'active',
        runtimePathKey: (path: string) => path,
        readActiveRuntimeRecord: () => ({ path: 'active', previousHealthyPath: 'rollback' }),
        process: { platform: 'win32', env: {} },
        registeredWorktreePaths: () => new Set(paths),
        runtimeDirectoriesForCleanup: () => [...paths],
        existsSync: () => false, join,
        runtimeProtectedByOwningCheckout: (path: string) => protectedOld && path === 'old',
        managedDirectoryMtimeMs: () => 0,
        MAX_RUNTIME_DIRECTORIES: 3,
        MAX_INACTIVE_RUNTIME_BACKUPS: 1,
        windowsProcessReferences: () => {
          if (revokeOnCensus) lease = false
          return census
        },
        removeManagedWorktree: remove,
        console: { error: () => {} },
      },
    ) as { reclaimInactiveBackupForCapacity: (target: string, opts: { liveMigration: boolean }) => void }
    const repair = () => { reclaimInactiveBackupForCapacity('new', { liveMigration: true }) }
    repair()
    census = undefined
    repair()
    census = new Set()
    protectedOld = true
    repair()
    protectedOld = false
    lease = false
    repair()
    lease = true
    revokeOnCensus = true
    repair()
    expect(remove).not.toHaveBeenCalled()
    lease = true
    revokeOnCensus = false
    repair()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove.mock.calls[0]?.[0]).toBe('old')
    expect([...paths]).toEqual(['active', 'rollback'])
  })
})

describe('real Windows disk headroom guard', () => {
  it('blocks a multi-GiB supervisor runtime when there is only 5 GiB free', () => {
    const start = supervisor.indexOf('function assertRuntimeDiskHeadroom() {')
    const end = supervisor.indexOf('\nfunction assertRuntimeStorageCapacity(nextRuntime) {', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    let gib = 5
    const guard = runInNewContext(
      supervisor.slice(start, end) + '\n({ assertRuntimeDiskHeadroom })',
      {
        statfsSync: () => ({ bavail: gib, bsize: 1024 ** 3 }),
        runtimeBaseDirectory: () => 'C:/Users/test/p',
        MIN_RUNTIME_DISK_FREE_GIB: 8,
        process: { platform: 'win32' },
        console: { error: () => {} },
      },
    ) as { assertRuntimeDiskHeadroom: () => void }
    expect(() => { guard.assertRuntimeDiskHeadroom() }).toThrow(/only 5\.00 GiB free/u)
    gib = 12
    expect(() => { guard.assertRuntimeDiskHeadroom() }).not.toThrow()
    expect(supervisor).toContain('assertRuntimeDiskHeadroom()')
    expect(supervisor).toContain('function assertRuntimeStorageCapacity(nextRuntime)')
  })

  it('stops the supervised watcher before a fresh runtime allocation', () => {
    const start = updater.indexOf('function updaterRuntimeDiskHasHeadroom() {')
    const end = updater.indexOf('\nfunction updaterRuntimeStorageHasCapacity(root, target) {', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    let free = 3
    const error = vi.fn()
    const guard = runInNewContext(
      updater.slice(start, end) + '\n({ updaterRuntimeDiskHasHeadroom })',
      {
        statfsSync: () => ({ bavail: free, bsize: 1024 ** 3 }),
        stageBaseDirectory: () => 'C:/Users/test/p',
        MIN_RUNTIME_DISK_FREE_GIB: 8,
        process: { platform: 'win32' }, console: { error },
      },
    ) as { updaterRuntimeDiskHasHeadroom: () => boolean }
    expect(guard.updaterRuntimeDiskHasHeadroom()).toBe(false)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('below the 8 GiB safety reserve'))
    free = 20
    expect(guard.updaterRuntimeDiskHasHeadroom()).toBe(true)
    expect(updater).toContain('if (!updaterRuntimeDiskHasHeadroom()) return false')
    expect(updater).toContain("phase: 'storage'")
  })

  it('the storage diagnostic measures both p and .dsh instead of assuming p explains disk loss', () => {
    const audit = readFileSync(resolve('scripts/phoenix-storage-audit.mjs'), 'utf8')
    expect(audit).toContain("name: 'persistent-.dsh'")
    expect(audit).toContain("name: 'managed-p'")
    expect(audit).toContain("name: 'pnpm-store'")
    expect(audit).toContain("name: 'git-objects'")
    expect(audit).toContain('diskFreeDeltaBytes')
    expect(audit).toContain("args.indexOf('--snapshot')")
    expect(audit).not.toContain('rmSync(')
  })
})

describe('failed isolated runtime storage reclamation', () => {
  it('reclaims only a failed unactivated candidate after a build error', () => {
    const start = supervisor.indexOf('function cleanupFailedPreparedRuntime(target) {')
    const end = supervisor.indexOf('\nfunction assertRuntimeStorageCapacity(nextRuntime) {', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const remove = vi.fn(() => true)
    const registered = new Set(['failed-runtime'])
    let candidate = 'failed-runtime'
    let active = { path: 'live-marker' }
    let protectedByCheckout = false
    let references: Set<string> | undefined = new Set()
    const { cleanupFailedPreparedRuntime } = runInNewContext(
      supervisor.slice(start, end) + '\n({ cleanupFailedPreparedRuntime })',
      {
        persistentRuntime: () => candidate,
        runtimePathKey: (path: string) => path.toLowerCase(),
        runtimeRoot: 'running-host',
        root: 'checkout',
        supervisorSourceRoot: 'supervisor-runtime',
        process: { platform: 'win32' },
        windowsProcessReferences: () => references,
        join,
        readActiveRuntimeRecord: () => active,
        existsSync: (path: string) => path === candidate && !path.endsWith('.phoenix-keep'),
        runtimeProtectedByOwningCheckout: () => protectedByCheckout,
        registeredWorktreePaths: () => registered,
        removeManagedWorktree: remove,
        console: { error: () => {} },
      },
    ) as { cleanupFailedPreparedRuntime: (target: string) => void }
    cleanupFailedPreparedRuntime('sha')
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('failed-runtime', registered, true)

    for (const protectedPath of ['running-host', 'checkout', 'supervisor-runtime', 'live-marker']) {
      candidate = protectedPath
      cleanupFailedPreparedRuntime('sha')
    }
    expect(remove).toHaveBeenCalledTimes(1)

    candidate = 'owned-by-other-checkout'
    protectedByCheckout = true
    cleanupFailedPreparedRuntime('sha')
    expect(remove).toHaveBeenCalledTimes(1)
    protectedByCheckout = false
    active = { path: 'another-live-host' }
    references = undefined
    cleanupFailedPreparedRuntime('sha')
    references = new Set([candidate])
    cleanupFailedPreparedRuntime('sha')
    expect(remove).toHaveBeenCalledTimes(1)
    references = new Set()
    cleanupFailedPreparedRuntime('sha')
    expect(remove).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenLastCalledWith('owned-by-other-checkout', registered, true)
  })
})

describe('optional live update helper fallback', () => {
  const start = supervisor.indexOf('function runChecked(cwd, bin, args, label) {')
  const end = supervisor.indexOf('\nfunction runPnpm(cwd, args, label) {', start)
  const runner = supervisor.slice(start, end) + '\n({ runChecked })'

  function commandRunner(overrides: Record<string, unknown>) {
    return runInNewContext(runner, {
      readUpdateState: () => undefined,
      updateStatePath: () => 'state.json',
      pinPhoenixUpdateLiveHelper: () => undefined,
      validPinnedPhoenixUpdateLiveHelper: () => false,
      pinnedLiveHelper: undefined,
      existsSync: () => false,
      join,
      process: { execPath: 'node.exe', env: {} },
      hideRuntimeWindows: true,
      missingLiveHelperReported: false,
      reportSupervisorStep: vi.fn(),
      console: { error: vi.fn() },
      ...overrides,
    }) as { runChecked: (cwd: string, bin: string, args: string[], label: string) => void }
  }

  it('prewarms an isolated replacement with the native Git command when the old helper is absent', () => {
    const spawn = vi.fn(() => ({ status: 0, stdout: null, stderr: null }))
    const steps = vi.fn()
    const errors = vi.fn()
    const { runChecked } = commandRunner({
      restartRequestTarget: () => 'a'.repeat(40),
      readUpdateState: () => ({ target: 'a'.repeat(40) }),
      supervisorSourceRoot: 'old-runtime',
      spawnSync: spawn,
      reportSupervisorStep: steps,
      console: { error: errors },
    })

    runChecked('checkout', 'git', ['worktree', 'add', '--detach', 'replacement', 'target'],
      'create isolated runtime worktree')
    expect(spawn).toHaveBeenCalledWith('git', ['worktree', 'add', '--detach', 'replacement', 'target'],
      expect.objectContaining({ cwd: 'checkout', stdio: 'inherit' }))
    expect(steps).toHaveBeenNthCalledWith(1, 'git-worktree', 'started')
    expect(steps).toHaveBeenNthCalledWith(2, 'git-worktree', 'ok', 0)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('optional live output helper missing'))
    expect(updater).toContain('const directStream = liveEligible && !streamLive')
    expect(updater).toContain("stdio: streamLive || directStream ? 'inherit'")
  })

  it('recovers an obsolete supervisor helper from the verified persistent checkout', () => {
    const helper = join('durable-git', 'checked-pair', 'phoenix-update-live-command.mjs')
    const attempted: string[] = []
    const spawn = vi.fn(() => ({ status: 0, stdout: null, stderr: null }))
    const { runChecked } = commandRunner({
      root: 'durable-checkout',
      supervisorSourceRoot: 'old-runtime-without-command-helper',
      officialPhoenixRemote: () => true,
      pinPhoenixUpdateLiveHelper: (source: string) => {
        attempted.push(source)
        return source === 'durable-checkout' ? helper : undefined
      },
      validPinnedPhoenixUpdateLiveHelper: (path: string) => path === helper,
      restartRequestTarget: () => 'f'.repeat(40),
      updateStatePath: () => 'durable-git/state.json',
      existsSync: () => true,
      spawnSync: spawn,
    })

    runChecked('durable-checkout', 'git', ['status'], 'create isolated runtime worktree')
    expect(attempted).toEqual(['old-runtime-without-command-helper', 'durable-checkout'])
    expect(spawn).toHaveBeenCalledWith('node.exe', [
      helper,
      JSON.stringify({ cwd: 'durable-checkout', bin: 'git', args: ['status'],
        step: 'git-worktree', target: 'f'.repeat(40), statePath: 'durable-git/state.json' }),
    ], expect.objectContaining({ cwd: 'durable-checkout', stdio: 'inherit' }))
  })

  it('never reads helper scripts from a different untrusted checkout', () => {
    const pins: string[] = []
    const spawn = vi.fn(() => ({ status: 0, stdout: null, stderr: null }))
    const { runChecked } = commandRunner({
      root: 'untrusted-checkout',
      supervisorSourceRoot: 'old-runtime',
      officialPhoenixRemote: () => false,
      pinPhoenixUpdateLiveHelper: (source: string) => {
        pins.push(source)
        return undefined
      },
      restartRequestTarget: () => 'a'.repeat(40),
      spawnSync: spawn,
    })

    runChecked('untrusted-checkout', 'git', ['status'], 'create isolated runtime worktree')
    expect(pins).toEqual(['old-runtime'])
    expect(spawn).toHaveBeenCalledWith('git', ['status'],
      expect.objectContaining({ cwd: 'untrusted-checkout', stdio: 'inherit' }))
  })

  it('reports a real failing native command rather than a missing Node module error', () => {
    const spawn = vi.fn(() => ({ status: 31, stdout: null, stderr: null }))
    const steps = vi.fn()
    const { runChecked } = commandRunner({
      restartRequestTarget: () => 'b'.repeat(40),
      supervisorSourceRoot: 'old-runtime',
      spawnSync: spawn,
      reportSupervisorStep: steps,
    })

    expect(() => {
      runChecked('checkout', 'git', ['worktree', 'add'], 'create isolated runtime worktree')
    }).toThrow('create isolated runtime worktree exited with 31')
    expect(steps).toHaveBeenCalledWith('git-worktree', 'failed', 31, '')
    expect(spawn).toHaveBeenCalledWith('git', ['worktree', 'add'],
      expect.objectContaining({ cwd: 'checkout', stdio: 'inherit' }))
  })

  it('streams rich journal output from a pinned helper outside the disposable runtime', () => {
    const spawn = vi.fn(() => ({ status: 0, stdout: null, stderr: null }))
    const { runChecked } = commandRunner({
      restartRequestTarget: () => 'c'.repeat(40),
      supervisorSourceRoot: 'runtime',
      pinPhoenixUpdateLiveHelper: () => join('durable-git', 'verified-pair', 'phoenix-update-live-command.mjs'),
      validPinnedPhoenixUpdateLiveHelper: () => true,
      existsSync: () => true,
      spawnSync: spawn,
    })

    runChecked('checkout', 'git', ['status'], 'create isolated runtime worktree')
    expect(spawn).toHaveBeenCalledWith('node.exe', [
      join('durable-git', 'verified-pair', 'phoenix-update-live-command.mjs'),
      JSON.stringify({
        cwd: 'checkout', bin: 'git', args: ['status'], step: 'git-worktree',
        target: 'c'.repeat(40), statePath: 'state.json',
      }),
    ], expect.objectContaining({ cwd: 'checkout', stdio: 'inherit' }))
  })
})

describe('PHOENIX supervised updater runtime isolation', () => {
  it('does not launch a duplicate web host into a busy 3080 port or kill the current listener', () => {
    expect(supervisor).toContain("import { createServer } from 'node:net'")
    expect(supervisor).toContain('function existingHostOnPort(port)')
    expect(supervisor).toContain('if (port !== undefined && await existingHostOnPort(port))')
    expect(supervisor).toContain('finalCode = 0')
    expect(supervisor).not.toContain('taskkill /IM node.exe')
  })

  it('limits offline watcher fetch latency while preserving manual refresh and live Host', () => {
    expect(updater).toContain('const WATCH_FETCH_TIMEOUT_MS = 25_000')
    expect(updater).toContain('timeout: options.timeoutMs')
    expect(updater).toContain('fetchTimeoutMs: WATCH_FETCH_TIMEOUT_MS')
    expect(updater).toContain('const MAX_NETWORK_BACKOFF_MS = 15 * 60 * 1000')
    expect(updater).toContain('const NETWORK_WARNING_INTERVAL_MS = 30 * 60 * 1000')
    expect(updater).toContain('now - lastNetworkWarningAt >= NETWORK_WARNING_INTERVAL_MS')
    expect(updater).toContain('await waitForPollOrParentExit(root, parentPid, retryMs)')
    expect(updater).toContain('status: \'checking\',')
    expect(updater).not.toContain('throw new Error(\'PHOENIX shutdown due to offline')
  })

  it('publishes only a verified stable HEAD without rewriting protected stable from main', () => {
    expect(stableWorkflow).toContain('target="$(git rev-parse origin/stable)"')
    expect(stableWorkflow).toContain('Confirm the guarded release is still stable HEAD')
    expect(stableWorkflow).toContain('git push origin HEAD:phoenix/update-channel')
    expect(stableWorkflow).not.toContain('--force-with-lease="refs/heads/stable:')
  })

  it('shares updater control markers through the common Git directory across worktrees', () => {
    expect(updater).toContain('function controlDirectory(root)')
    expect(updater).toContain('return gitCommonDirectory(root) ?? gitDirectory(root)')
    expect(updater).toContain('join(controlDirectory(root), STATE_FILE)')
    expect(updater).toContain('join(controlDirectory(root), PREPARED_FILE)')
  })

  it('does not report a checkout as simply current when an older isolated runtime is still marked active', () => {
    expect(updater).toContain("const ACTIVE_RUNTIME_FILE = 'phoenix-active-runtime.json'")
    expect(updater).toContain('function readActiveRuntime(root)')
    expect(updater).toContain('activeRuntime.target !== inspection.current')
    expect(updater).toContain('active isolated runtime is')
    expect(updater).toContain('Restart PHOENIX to reconcile the runtime')
  })

  it('drops a prepared SHA when stable moves during preflight and immediately repolls', () => {
    expect(updater).toContain('function promotedTargetStillCurrent(root, target)')
    expect(updater).toContain("phase: 'superseded'")
    expect(updater).toContain('became stale during preflight')
    expect(updater).toContain('if (!staged.prepared) return false')
    expect(updater).toContain('let repollImmediately = false')
    expect(updater).toContain('if (repollImmediately) continue')
  })

  it('retires stale prepared state when an independently activated runtime already owns the target SHA', () => {
    const begin = updater.indexOf('function reconcileAlreadyActiveTarget(root, inspection)')
    const end = updater.indexOf('\nfunction writePreparedState(', begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const source = updater.slice(begin, end)
    const writes: Record<string, unknown>[] = []
    const cleared: string[] = []
    const active = { target: 'a'.repeat(40), path: 'active-runtime' }
    const { reconcileAlreadyActiveTarget } = runInNewContext(
      source + '\n({ reconcileAlreadyActiveTarget })',
      {
        validatedActiveRuntime: () => active,
        clearPrepared: () => { cleared.push('prepared') },
        readRestartRequest: () => ({ target: active.target }),
        clearRestartRequest: () => { cleared.push('restart') },
        writeState: (_root: string, state: Record<string, unknown>) => { writes.push(state) },
        console: { error: () => {} },
      },
    ) as { reconcileAlreadyActiveTarget: (root: string, inspection: { target: string; sourceCurrent: string }) => boolean }
    expect(reconcileAlreadyActiveTarget('checkout', { target: 'b'.repeat(40), sourceCurrent: 'c'.repeat(40) })).toBe(false)
    expect(writes).toHaveLength(0)
    expect(reconcileAlreadyActiveTarget('checkout', { target: active.target, sourceCurrent: 'c'.repeat(40) })).toBe(true)
    expect(cleared).toEqual(['prepared', 'restart'])
    expect(writes).toMatchObject([{ status: 'current', phase: 'idle', current: active.target, runtimePath: 'active-runtime' }])
    expect(updater).toContain('if (reconcileAlreadyActiveTarget(root, inspection)) return')
    expect(updater).toContain('if (reconcileAlreadyActiveTarget(root, inspection)) {')
    expect(updater).toContain('repollImmediately = true')
  })

  it('uses a verified active isolated runtime as the effective update baseline', () => {
    expect(updater).toContain('function validatedActiveRuntime(root)')
    expect(updater).toContain('function effectiveCurrentCommit(root)')
    expect(updater).toContain('const activeRuntime = validatedActiveRuntime(root)')
    expect(updater).toContain('const current = activeRuntime?.target ?? sourceCurrent')
    expect(updater).toContain('prepared.base !== effectiveCurrentCommit(root)')
    expect(updater).toContain('already active in the verified isolated runtime; no update action is required')
  })

  it('allows the supervisor to stage stable while the source checkout stays on a development branch', () => {
    expect(updater).toContain("isolatedRuntime: process.env.PHOENIX_UPDATE_SUPERVISED === '1'")
    expect(updater).toContain("case 'isolate':")
  })

  it('loads the active updater but anchors its Git work to the persistent install checkout', () => {
    expect(supervisor).toContain("const activeUpdater = join(runtimeRoot, 'scripts', 'phoenix-auto-update.mjs')")
    expect(supervisor).toContain("const activeShim = join(runtimeRoot, 'scripts', 'phoenix-windows-command-shim.mjs')")
    expect(supervisor).toContain('cwd: root')
    expect(supervisor).toContain('PHOENIX_RUNTIME_ROOT: runtimeRoot')
    expect(supervisor).toContain('PHOENIX_INSTALL_ROOT: root')
  })

  it('recovers a missing watcher pair from the unchanged official checkout without mixing runtimes', () => {
    const start = supervisor.indexOf('function startWatcher() {')
    const end = supervisor.indexOf('\nfunction superviseWatcher()', start)
    const spawn = vi.fn()
    const paths = new Set([
      join('source', 'scripts', 'phoenix-auto-update.mjs'),
      join('source', 'scripts', 'phoenix-windows-command-shim.mjs'),
      join('active', 'scripts', 'phoenix-auto-update.mjs'),
    ])
    const official = vi.fn(() => true)
    const git = vi.fn(() => true)
    const env: Record<string, string> = {}
    const { startWatcher } = runInNewContext(
      supervisor.slice(start, end) + '\n({ startWatcher })',
      {
        root: 'source', runtimeRoot: 'active', join, spawn,
        existsSync: (path: string) => paths.has(path),
        officialPhoenixRemote: official, gitSucceeds: git,
        process: { env, pid: 42, execPath: 'node' },
        console: { error: vi.fn() },
      },
    ) as { startWatcher: () => unknown }
    startWatcher()
    expect(spawn).toHaveBeenCalledWith('node', [
      join('source', 'scripts', 'phoenix-windows-command-shim.mjs'),
      join('source', 'scripts', 'phoenix-auto-update.mjs'),
      '--watch', '--parent-pid', '42',
    ], expect.objectContaining({ cwd: 'source' }))
    spawn.mockClear()
    git.mockReturnValue(false)
    expect(() => startWatcher()).toThrow(/No complete trusted updater/)
    expect(spawn).not.toHaveBeenCalled()
    env.PHOENIX_AUTO_UPDATE = '0'
    expect(startWatcher()).toBeUndefined()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reconciles a missing watcher without duplicating a healthy worker or overriding opt-out', () => {
    const start = supervisor.indexOf('function superviseWatcher() {')
    const end = supervisor.indexOf('\n// Only a verified fast-forward', start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const env: Record<string, string> = { PHOENIX_AUTO_UPDATE: '0' }
    const child = { pid: 123, exitCode: null, once: vi.fn() }
    const startWatcher = vi.fn(() => env.PHOENIX_AUTO_UPDATE === '0' ? undefined : child)
    const stopWatcher = vi.fn()
    const { superviseWatcher } = runInNewContext(
      supervisor.slice(start, end) + '\n({ superviseWatcher })',
      {
        process: { env }, shutdownRequested: false, startWatcher, stopWatcher,
        WATCHER_RESTART_DELAY_MS: 1000, WATCHER_MAX_RESTART_DELAY_MS: 60000,
        WATCHER_STABLE_MS: 60000, console: { error: vi.fn() },
      },
    ) as { superviseWatcher: () => {
      ensureRunning: () => void
      status: () => { state: string; pid: number | null }
      stop: () => Promise<void>
    } }
    const guard = superviseWatcher()
    expect(guard.status()).toEqual({ state: 'disabled', pid: null })
    guard.ensureRunning()
    expect(startWatcher).toHaveBeenCalledTimes(1)
    env.PHOENIX_AUTO_UPDATE = '1'
    guard.ensureRunning()
    expect(guard.status()).toEqual({ state: 'running', pid: 123 })
    guard.ensureRunning()
    guard.ensureRunning()
    expect(startWatcher).toHaveBeenCalledTimes(2)
    return guard.stop().then(() => {
      guard.ensureRunning()
      expect(guard.status()).toEqual({ state: 'stopping', pid: null })
      expect(startWatcher).toHaveBeenCalledTimes(2)
      expect(stopWatcher).toHaveBeenCalledWith(child)
    })
  })

  it('clears the consumed prepared marker before relaunching an isolated runtime', () => {
    expect(supervisor).toContain('function clearPreparedRecord()')
    expect(supervisor).toContain('clearPreparedRecord()')
  })

  it('reanchors runtime-prepared candidates to the live HEAD before in-place activation', () => {
    expect(supervisor).toContain('function reanchorPreparedForLiveActivation(target)')
    expect(supervisor).toContain("const liveHead = gitValue(root, ['rev-parse', 'HEAD'])")
    expect(supervisor).toContain('if (prepared.base === liveHead) return true')
    expect(supervisor).toContain("mode: 'full'")
    expect(supervisor).toContain('reanchoredFromBase:')
    expect(supervisor).toContain('if (!reanchorPreparedForLiveActivation(requestedTarget))')
  })

  it('arms the prepared restart bridge after updater-driven incremental client builds', () => {
    expect(build).toContain("if (scope === 'client') armPreparedRestart(root, buildEnvironment)")
    expect(build).toContain("'phoenix-prepared-restart-bridge.mjs'")
    expect(build).toContain("'--arm-staging'")
  })
  it('namespaces persistent updater worktrees per checkout so stale clones cannot block updates', () => {
    expect(updater).toContain("import { createHash } from 'node:crypto'")
    expect(updater).toContain('function stageIdentity(root)')
    expect(updater).toContain('`phoenix-stage-${stageIdentity(root)}`')
    expect(supervisor).toContain('function stageIdentity()')
    expect(supervisor).toContain('`phoenix-stage-${stageIdentity()}`')
    expect(supervisor).toContain('`phoenix-runtime-${stageIdentity()}-${target.slice(0, 12)}`')
  })

  it('self-heals an occupied canonical staging path without deleting unverified data', () => {
    expect(updater).toContain('function quarantineConflictingStagingPath(root, stage)')
    expect(updater).toContain("git(root, ['worktree', 'prune', '--expire', 'now'], { allowFailure: true })")
    expect(updater).toContain('renameSync(stage, quarantine)')
    expect(updater).toContain('quarantined stale/conflicting staging path')
    expect(updater).toContain('if (existsSync(stage) && !sameRepositoryWorktree(root, stage))')
    expect(updater).not.toContain('PHOENIX staging path exists but is not this repository')
  })


  it('retries orphan cleanup after Windows releases exited Host and updater handles', () => {
    const finish = supervisor.lastIndexOf('await stopWatcherSupervisor()')
    const close = supervisor.indexOf('supervisorInstanceLock?.close()', finish)
    expect(finish).toBeGreaterThan(-1)
    expect(close).toBeGreaterThan(finish)
    expect(supervisor.slice(finish, close)).toContain('reapDormantStage: shutdownRequested')
    expect(supervisor.slice(finish, close)).toContain('final storage cleanup deferred')
  })

  it('does not let other checkouts exhaust this Windows runtime quota', () => {
    const begin = supervisor.indexOf('function runtimeDirectoriesForCleanup()')
    const end = supervisor.indexOf('\nfunction stageDirectoriesForCleanup()', begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const source = supervisor.slice(begin, end) + '\n({ runtimeDirectoriesForCleanup })'
    const currentId = 'c844c9f3ab'
    const otherId = 'abcde12345'
    const names = [
      `phoenix-runtime-${currentId}-0123456789ab`,
      `phoenix-runtime-${otherId}-aaaaaaaaaaaa`,
      `phoenix-runtime-${otherId}-bbbbbbbbbbbb`,
      'phoenix-runtime-unmanaged',
    ]
    const { runtimeDirectoriesForCleanup } = runInNewContext(source, {
      runtimeBaseDirectory: () => 'p',
      stageIdentity: () => currentId,
      readdirSync: () => names.map(name => ({ name, isDirectory: () => true })),
      join,
    }) as { runtimeDirectoriesForCleanup: () => string[] }
    expect(runtimeDirectoriesForCleanup()).toEqual([join('p', names[0]!)])
  })

  it('offline repair uses the owning checkout identity and never reports a locked 3/3 as success', () => {
    expect(storageRepair).toContain('rev-parse --git-common-dir')
    expect(storageRepair).toContain('[System.Security.Cryptography.SHA256]::Create()')
    expect(storageRepair).toContain('[regex]::Escape($identity)')
    expect(storageRepair).toContain('if ($after.Count -ge $configuredLimit)')
    expect(storageRepair).toContain('cleanup could not free runtime capacity')
    expect(storageRepair).toContain('Close Phoenix normally before -Apply')
    expect(storageRepair).toContain('Get-CimInstance Win32_Process')
    expect(storageRepair).toContain('Select-Object ProcessId, Name')
    expect(storageRepair).toContain('Associated Handles')
  })

  it('reclaims retired dirty worktrees and documents explicit cleanup of old projects', () => {
    const start = supervisor.indexOf('function detachedStorageCandidateKind(')
    const end = supervisor.indexOf('\nfunction detachedStorageCandidates(', start)
    const inspect = supervisor.slice(start, end)
    expect(start).toBeGreaterThan(0)
    expect(inspect).toContain('sameRepository(path)')
    expect(inspect).not.toContain('gitClean(path)')
    expect(inspect).toContain('runtimeProtectedByOwningCheckout(path)')
    expect(inspect).toContain('stageProtectedByOwningCheckout(path)')
    expect(storageRepair).toContain('PurgeOldWorkspaces')
    expect(storageRepair).toContain('OlderThanDays')
    expect(storageRepair).toContain('.phoenix-keep')
    expect(storageRepair).toContain('Retired workspaces actually removed:')
  })

  it('retires old official-checkout worktrees only with verified ownership and no recent heartbeat', () => {
    const start = supervisor.indexOf('function retiredPhoenixCheckoutOwner(path) {')
    const end = supervisor.indexOf('\n/**\n * Retire old, official updater worktrees', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const owner = resolve('legacy-phoenix')
    const common = join(owner, '.git')
    const current = join(resolve('current-phoenix'), '.git')
    const candidate = join(resolve('p'), 'phoenix-runtime-32354d723e-6906da8e0db8')
    const now = Date.now()
    let old = true
    let heartbeat = now - 9 * 24 * 60 * 60_000
    let remote = 'https://github.com/arisnachy/phoenix-harnes.git'
    let registered = true
    const { retiredPhoenixCheckoutOwner } = runInNewContext(
      supervisor.slice(start, end) + '\n({ retiredPhoenixCheckoutOwner })',
      {
        process: { platform: 'win32' },
        officialPhoenixRemote: () => true,
        managedDirectoryAgeMs: () => old ? 9 * 24 * 60 * 60_000 : 1_000,
        RETIRED_CHECKOUT_MIN_AGE_MS: 7 * 24 * 60 * 60_000,
        absoluteGitPath: (_cwd: string, value: string) => value,
        gitValue: (cwd: string, args: string[]) => {
          if (args[0] === 'rev-parse') return cwd === candidate ? common : current
          if (args[0] === 'remote') return remote
          if (args[0] === 'worktree') return registered ? 'worktree ' + candidate + '\nHEAD abc' : 'worktree ' + owner
          return undefined
        },
        root: resolve('current-phoenix'),
        runtimePathKey: (path: string) => path.toLowerCase(),
        existsSync: (path: string) => path !== join(candidate, '.phoenix-keep'),
        statSync: () => ({ isFile: () => true }),
        join, dirname: (path: string) => resolve(path, '..'),
        readFileSync: () => JSON.stringify({ schema: 1, at: new Date(heartbeat).toISOString() }),
        SUPERVISOR_HEARTBEAT_FILE: 'phoenix-update-supervisor-heartbeat.json',
        Date,
      },
    ) as { retiredPhoenixCheckoutOwner: (path: string) => string | undefined }
    expect(retiredPhoenixCheckoutOwner(candidate)).toBe(owner)
    heartbeat = now
    expect(retiredPhoenixCheckoutOwner(candidate)).toBeUndefined()
    heartbeat = now - 9 * 24 * 60 * 60_000
    old = false
    expect(retiredPhoenixCheckoutOwner(candidate)).toBeUndefined()
    old = true
    remote = 'https://github.com/not-our/repository'
    expect(retiredPhoenixCheckoutOwner(candidate)).toBeUndefined()
    remote = 'https://github.com/arisnachy/phoenix-harnes.git'
    registered = false
    expect(retiredPhoenixCheckoutOwner(candidate)).toBeUndefined()
  })

  it('removes dormant linked worktrees through their original Git, never a broad recursive delete', () => {
    const start = supervisor.indexOf('function removeRetiredPhoenixWorktree(path, owner) {')
    const end = supervisor.indexOf('\nfunction detachedStorageCandidateKind(', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const oldCheckout = 'C:/old-phoenix'
    const candidate = 'C:/p/phoenix-runtime-32354d723e-6906da8e0db8'
    const writes: string[] = []
    let allowed = false
    let removed = false
    let gitStatus = 0
    const gitRemove = vi.fn(() => {
      if (gitStatus === 0) removed = true
      return { status: gitStatus }
    })
    const { removeRetiredPhoenixWorktree } = runInNewContext(
      supervisor.slice(start, end) + '\n({ removeRetiredPhoenixWorktree })',
      {
        retiredPhoenixCheckoutOwner: () => allowed ? oldCheckout : undefined,
        gitValue: () => 'a'.repeat(40),
        spawnSync: gitRemove,
        existsSync: (path: string) => path !== candidate || !removed,
        runtimePathKey: (path: string) => path.toLowerCase(),
        join,
        ACTIVE_RUNTIME_FILE: 'phoenix-active-runtime.json',
        PREPARED_FILE: 'phoenix-update-prepared.json',
        readFileSync: (path: string) => JSON.stringify(path.endsWith('phoenix-active-runtime.json')
          ? { schema: 1, path: candidate }
          : { schema: 1, target: 'a'.repeat(40) }),
        unlinkSync: (path: string) => { writes.push(path) },
      },
    ) as { removeRetiredPhoenixWorktree: (candidate: string, owner: string) => boolean }

    expect(removeRetiredPhoenixWorktree(candidate, oldCheckout)).toBe(false)
    expect(gitRemove).not.toHaveBeenCalled()
    allowed = true
    gitStatus = 1
    expect(removeRetiredPhoenixWorktree(candidate, oldCheckout)).toBe(false)
    expect(writes).toHaveLength(0)
    gitStatus = 0
    expect(removeRetiredPhoenixWorktree(candidate, oldCheckout)).toBe(true)
    expect(gitRemove).toHaveBeenCalledWith(
      'git', ['-c', 'core.longpaths=true', 'worktree', 'remove', '--force', candidate],
      expect.objectContaining({ cwd: oldCheckout }),
    )
    expect(writes).toContain(join(oldCheckout, '.git', 'phoenix-active-runtime.json'))
    expect(writes).not.toContain(join(oldCheckout, '.git', 'phoenix-update-prepared.json'))
  })

  it('skips old runtimes when their owning checkout is running or process verification fails', () => {
    const start = supervisor.indexOf('function cleanupDetachedLegacyStorage(')
    const end = supervisor.indexOf('\nfunction cleanupObsoleteRuntimes(', start)
    const owner = 'old-phoenix-root'
    const candidate = 'old-phoenix-runtime'
    const retired = vi.fn(() => true)
    let busy: Set<string> | undefined = new Set([owner])
    const { cleanupDetachedLegacyStorage } = runInNewContext(
      supervisor.slice(start, end) + '\n({ cleanupDetachedLegacyStorage })',
      {
        nextDetachedStorageSweepAt: 0,
        DETACHED_STORAGE_SWEEP_INTERVAL_MS: 0,
        registeredWorktreePaths: () => new Set(),
        detachedStorageCandidates: () => [{ path: candidate, kind: 'retired' }],
        runtimePathKey: (path: string) => path,
        retiredPhoenixCheckoutOwner: () => owner,
        windowsProcessReferences: (paths: string[]) => {
          expect(paths).toContain(candidate)
          expect(paths).toContain(owner)
          return busy
        },
        managedDirectoryAgeMs: () => 8 * 24 * 60 * 60_000,
        DETACHED_STORAGE_MIN_AGE_MS: 24 * 60 * 60_000,
        detachedStorageCandidateKind: () => 'retired',
        removeRetiredPhoenixWorktree: retired,
        console: { error: () => {} },
        Date,
      },
    ) as { cleanupDetachedLegacyStorage: (keep: Set<string>, reportBusy?: boolean) => void }
    cleanupDetachedLegacyStorage(new Set(), true)
    expect(retired).not.toHaveBeenCalled()
    busy = undefined
    cleanupDetachedLegacyStorage(new Set(), true)
    expect(retired).not.toHaveBeenCalled()
    busy = new Set()
    cleanupDetachedLegacyStorage(new Set(), true)
    expect(retired).toHaveBeenCalledTimes(1)
    expect(retired).toHaveBeenCalledWith(candidate, owner)
  })

  it('caps runtime copies while keeping age-based staging cleanup', () => {
    expect(supervisor).toContain('DEFAULT_UPDATE_STORAGE_RETENTION_MS = 6 * 60 * 60 * 1000')
    expect(supervisor).toContain('PHOENIX_UPDATE_STORAGE_RETENTION_MS')
    expect(supervisor).toContain("process.env.PHOENIX_UPDATE_RUNTIME_BACKUPS ?? ''")
    expect(supervisor).toContain('MAX_INACTIVE_RUNTIME_BACKUPS')
    expect(supervisor).toContain('PHOENIX_UPDATE_RUNTIME_LIMIT')
    expect(supervisor).toContain('MAX_RUNTIME_DIRECTORIES')
    expect(supervisor).toContain('function assertRuntimeStorageCapacity(nextRuntime)')
    expect(supervisor).toContain('runtime storage safety limit reached')
    expect(supervisor).toContain('assertRuntimeStorageCapacity(runtime)')
    expect(supervisor).toContain('DEFAULT_STORAGE_SWEEP_MS = 5 * 60 * 1000')
    expect(supervisor).toContain('PHOENIX_UPDATE_STORAGE_SWEEP_MS')
    expect(supervisor).toContain('nextStorageSweepAt = Date.now() + STORAGE_SWEEP_MS')
    expect(updater).toContain('function cleanupUpdaterRuntimeStorage(root, { ensureCapacity = false } = {})')
    expect(updater).toContain('updater janitor removed obsolete isolated runtime')
    expect(updater).toContain('function updaterRuntimeStorageHasCapacity(root, target)')
    expect(updater).toContain('process.env.PHOENIX_RUNTIME_ROOT?.trim()')
    expect(updater).toContain("phase: 'storage'")
    expect(supervisor).toContain('function runtimeDirectoriesForCleanup()')
    expect(supervisor).toContain('/^phoenix-runtime-[0-9a-f]{10}-[0-9a-f]{12}$/iu')
    expect(supervisor).toContain('function runtimeProtectedByOwningCheckout(path)')
    expect(supervisor).toContain('const inactiveRuntimes = runtimeDirectoriesForCleanup()')
    expect(supervisor).toContain('if (retainedInactiveRuntimes < inactiveBackupLimit)')
    expect(supervisor).not.toContain('if (managedDirectoryAgeMs(candidate) < UPDATE_STORAGE_RETENTION_MS) continue')
    expect(supervisor).toContain('Math.min(UPDATE_STORAGE_RETENTION_MS, 6 * 60 * 60 * 1000)')
    expect(supervisor).toContain('function stageDirectoriesForCleanup()')
    expect(supervisor).toContain('/^phoenix-stage-[0-9a-f]{10}(?:-conflict-\\d+-\\d+)?$/iu')
    expect(supervisor).toContain('managedDirectoryAgeMs(candidate) < STAGE_STORAGE_RETENTION_MS) continue')
    expect(supervisor).toContain('removed stale updater staging worktree')
  })

  it('uses the fourth slot after EBUSY without sacrificing the recovery copy', () => {
    const begin = updater.indexOf('function cleanupUpdaterRuntimeStorage(root,')
    const end = updater.indexOf('\nfunction sameRepositoryWorktree(root,', begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const routines = updater.slice(begin, end)

    const base = join('phoenix', 'p')
    const active = join(base, 'phoenix-runtime-sim-active')
    const backup = join(base, 'phoenix-runtime-sim-backup')
    const busy = join(base, 'phoenix-runtime-sim-busy')
    const paths = new Set([active, backup, busy])
    const attempts: string[] = []
    const warnings = vi.fn()
    const environment = {
      MAX_INACTIVE_RUNTIME_BACKUPS: 1,
      MAX_RUNTIME_DIRECTORIES: 4,
      GLOBAL_RUNTIME_DIRECTORY_LIMIT: 6,
      STORAGE_WARNING_INTERVAL_MS: 15 * 60 * 1000,
      stageBaseDirectory: () => base,
      stageIdentity: () => 'sim',
      statfsSync: () => ({ bavail: 32 * 1024 ** 3, bsize: 1 }),
      MIN_RUNTIME_DISK_FREE_GIB: 8,
      join,
      existsSync: () => false,
      runtimePathKey: (path: string) => path.toLowerCase(),
      readActiveRuntime: () => ({ path: active, previousHealthyPath: backup, healthyAt: '2026-12-03T00:00:00Z' }),
      updaterRegisteredWorktrees: () => new Set(paths),
      updaterRuntimeDirectories: () => [...paths],
      allUpdaterRuntimeDirectories: () => [...paths],
      updaterRuntimeMtimeMs: (path: string) => path === backup ? 300 : path === busy ? 100 : 400,
      removeUpdaterRuntime: (_root: string, path: string) => {
        attempts.push(path)
        if (path === busy || path.endsWith('locked-extra')) return false // EBUSY
        paths.delete(path)
        return true
      },
      git: () => ({ ok: true }),
      process: { env: { PHOENIX_RUNTIME_ROOT: active } },
      console: { error: warnings },
    }
    const source = 'let lastStorageWarningAt = Number.NEGATIVE_INFINITY;\n'
      + routines + '\n({ updaterRuntimeStorageHasCapacity })'
    const { updaterRuntimeStorageHasCapacity } = runInNewContext(source, environment) as {
      updaterRuntimeStorageHasCapacity: (root: string, target: string) => boolean
    }
    expect(updaterRuntimeStorageHasCapacity('checkout', 'a'.repeat(40))).toBe(true)
    expect(paths.has(active)).toBe(true)
    expect(paths.has(busy)).toBe(true)
    expect(paths.has(backup)).toBe(true)
    expect(attempts).not.toContain(active)
    expect(attempts).not.toContain(backup)
    paths.add(join(base, 'locked-extra'))
    expect(updaterRuntimeStorageHasCapacity('checkout', 'b'.repeat(40))).toBe(false)
    expect(paths.has(backup)).toBe(true)
    expect(attempts).not.toContain(backup)
    expect(paths).toHaveProperty('size', 4)
  })

  it('preserves one recovery copy while reclaiming older eligible runtimes', () => {
    expect(updater).toContain('inactive.slice(backupLimit).reverse()')
    expect(supervisor).toContain('inactive.slice(backupLimit).reverse()')
    expect(updater).toContain(': 4')
    expect(supervisor).toContain(': 4')
    expect(updater).toContain('cleanupUpdaterRuntimeStorage(root, { ensureCapacity: true })')
    expect(updater).toContain('if (active?.path !== undefined) keep.add(runtimePathKey(active.path))')
    expect(updater).toContain('process.env.PHOENIX_RUNTIME_ROOT?.trim()')
    expect(updater).toContain('if (existsSync(targetRuntime)) return true')
    expect(supervisor).toContain('function reclaimInactiveBackupForCapacity(nextRuntime, { liveMigration = false } = {})')
    expect(supervisor).toContain('!runtimeProtectedByOwningCheckout(path)')
    expect(supervisor).toContain('if (runtimeDirectoriesForCleanup().length < MAX_RUNTIME_DIRECTORIES) break')
    expect(supervisor).toContain('reclaimInactiveBackupForCapacity(nextRuntime)')
    expect(supervisor).toContain('if (active?.path) keep.add(runtimePathKey(active.path))')
  })

  it('keeps clean release checkouts updatable when Windows locks a stale isolated runtime', () => {
    expect(updater).toContain("const inPlaceFallbackEligible = action === 'apply'")
    expect(updater).toContain("inspection.status === 'upgrade'")
    expect(updater).toContain('inspection.current === inspection.sourceCurrent')
    expect(updater).toContain('inspection.activeRuntime === undefined')
    expect(updater).toContain('readActiveRuntime(root) === undefined')
    expect(updater).toContain('cleanWorktree(root)')
    expect(updater).toContain('if (inPlaceFallbackEligible) {')
    expect(supervisor).toContain('function safeInPlacePreparedFallback(target)')
    expect(supervisor).toContain('runtimeRoot !== root || readActiveRuntimeRecord() !== undefined')
    expect(supervisor).toContain("gitSucceeds(root, ['merge-base', '--is-ancestor', current, target])")
    expect(supervisor).toContain('safe-inplace-update-handoff')
    expect(supervisor).toContain("if (hostEvent.kind === 'safe-inplace-update-handoff')")
    expect(supervisor).toContain('const activationCode = activatePrepared()')
  })

  it('shows orphaned-runtime EBUSY only when storage capacity is truly blocked', () => {
    expect(supervisor).toContain('const storageAtHardCap = runtimeDirectoriesForCleanup().length >= MAX_RUNTIME_DIRECTORIES')
    expect(supervisor).toContain('cleanupObsoleteRuntimes([runtimeRoot], { reportBusy: storageAtHardCap })')
    expect(supervisor).toContain('const busyManagedRuntimeRetryAt = new Map()')
  })

  it('defers routine Windows EBUSY cleanup quietly but exposes capacity-critical locks', () => {
    const begin = supervisor.indexOf('const busyManagedRuntimeRetryAt = new Map()')
    const end = supervisor.indexOf('\nfunction removeManagedWorktree(', begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const routines = supervisor.slice(begin, end)
    const warnings = vi.fn()
    const attempted: string[] = []
    const { removeOrphanedManagedDirectory } = runInNewContext(
      routines + '\n({ removeOrphanedManagedDirectory })',
      {
        runtimePathKey: (path: string) => path,
        rmSync: (path: string) => {
          attempted.push(path)
          const err = new Error('Windows still holds a runtime handle') as NodeJS.ErrnoException
          err.code = 'EBUSY'
          throw err
        },
        existsSync: () => true,
        console: { error: warnings },
      },
    ) as { removeOrphanedManagedDirectory: (path: string, reportBusy?: boolean) => boolean }
    // Normal idle janitor must not fill the build console with warnings.
    expect(removeOrphanedManagedDirectory('old-runtime', false)).toBe(false)
    expect(warnings).not.toHaveBeenCalled()
    // Actual full-capacity recovery still exposes the actionable lock.
    expect(removeOrphanedManagedDirectory('critical-runtime', true)).toBe(false)
    expect(warnings).toHaveBeenCalledTimes(1)
    expect(String(warnings.mock.calls[0]?.[0])).toContain('EBUSY')
    // Backoff prevents immediate repeated Windows filesystem churn.
    expect(removeOrphanedManagedDirectory('critical-runtime', true)).toBe(false)
    expect(attempted).toEqual(['old-runtime', 'critical-runtime'])
  })

  it('does not prune runtime files while supervised updater is preparing a build', () => {
    const begin = supervisor.indexOf('async function waitForHostEvent(')
    const end = supervisor.indexOf('\nif (process.argv.includes(\'--cleanup-storage\'))', begin)
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const loop = supervisor.slice(begin, end)
    expect(loop).toContain("readUpdateState()?.status !== 'preparing'")
    expect(loop).toContain('!watcherSupervisor?.isActive()')
    expect(supervisor).toContain('isActive() {')
    expect(supervisor).toContain('!stopping && watcher !== undefined && watcher.exitCode === null')
    expect(loop).toContain('cleanupObsoleteRuntimes()')
    // Capacity checks and explicit offline repairs must still report EBUSY.
    expect(supervisor).toContain('cleanupObsoleteRuntimes([runtimeRoot], { reportBusy: storageAtHardCap })')
    expect(supervisor).toContain('reportBusy: true,\n    releaseRollback: false,')
  })

  it('backs off blocked Windows storage and avoids repeating EBUSY or capacity warnings in every poll', () => {
    expect(updater).toContain('const STORAGE_RETRY_MS = 5 * 60 * 1000')
    expect(updater).toContain('scripts/phoenix-windows-storage-repair.ps1 -Apply')
    expect(supervisor).toContain('scripts/phoenix-windows-storage-repair.ps1 -Apply')
    expect(updater).toContain('const STORAGE_WARNING_INTERVAL_MS = 15 * 60 * 1000')
    expect(updater).toContain('now - lastStorageWarningAt >= STORAGE_WARNING_INTERVAL_MS')
    expect(updater).toContain('blockedStorageTarget === inspection.target && Date.now() < nextStorageRetryAt')
    expect(updater).toContain('nextStorageRetryAt = Date.now() + STORAGE_RETRY_MS')
    expect(updater).toContain('blockedStorageTarget = undefined')
    expect(supervisor).toContain('const busyManagedRuntimeRetryAt = new Map()')
    expect(supervisor).toContain('BUSY_MANAGED_RUNTIME_RETRY_MS = 5 * 60 * 1000')
    expect(supervisor).toContain('busyManagedRuntimeRetryAt.set(key, Date.now() + BUSY_MANAGED_RUNTIME_RETRY_MS)')
    expect(supervisor).toContain('busyManagedRuntimeRetryAt.delete(key)')
  })

  it('prunes ignored stale workspace shells before reusing persistent staging', () => {
    expect(updater).toContain('function pruneStaleWorkspaceShells(stage)')
    expect(updater).toContain("git(stage, ['ls-files', '--', relativePath]")
    expect(updater).toContain('rmSync(candidate, { recursive: true, force: true })')
    expect(updater).toContain('pruneStaleWorkspaceShells(stage)')
  })

  it('pins updater and nested builds to the pnpm version declared by the project', () => {
    expect(updater).toContain('function projectPnpmSpecifier(root)')
    expect(updater).toContain('[projectPnpmSpecifier(root), ...args.slice(1)]')
    expect(managedUpdater).toContain('const pnpmSpecifier = projectPnpmSpecifier(root)')
    expect(managedUpdater).toContain("packageManagerCommand('corepack', [pnpmSpecifier, ...args]")
    expect(build).toContain('function projectPnpmSpecifier(root: string)')
    expect(build).toContain("'corepack.cmd', pnpmSpecifier")
    expect(build).toContain('args: [pnpmSpecifier, ...args]')
    expect(build).not.toContain('environment.npm_execpath')
    expect(build).not.toContain('pnpmInvocation(args, environment)')
  })

  const managedPackageManager = (platform: string, pin: string, corepackAvailable: boolean) => {
    const start = managedUpdater.indexOf('function projectPnpmSpecifier(root)')
    const end = managedUpdater.indexOf('function repositoryRoot()', start)
    const command = vi.fn((_bin: string, args: string[]) => ({
      ok: !args.includes('--version') || corepackAvailable,
    }))
    const pnpm = runInNewContext(managedUpdater.slice(start, end) + '\npnpm', {
      process: { platform, env: { ComSpec: 'C:/Windows/System32/cmd.exe' } },
      join,
      readFileSync: () => JSON.stringify({ packageManager: pin }),
      command,
    }) as (root: string, args: string[], options?: { inherit: boolean }) => void
    return { command, pnpm }
  }

  it('runs the locked updater build through the Windows command interpreter', () => {
    const { command, pnpm } = managedPackageManager('win32', 'pnpm@11.7.0', true)
    const root = 'C:/Users/Test User/PHOENIX'
    pnpm(root, ['run', 'build'], { inherit: true })
    expect(command.mock.calls).toEqual([
      ['C:/Windows/System32/cmd.exe', ['/d', '/s', '/c', 'corepack.cmd', '--version'], {
        cwd: root, allowFailure: true,
      }],
      ['C:/Windows/System32/cmd.exe', ['/d', '/s', '/c', 'corepack.cmd', 'pnpm@11.7.0', 'run', 'build'], {
        cwd: root, inherit: true,
      }],
    ])
  })

  it('uses the pinned npm fallback on Windows if Corepack is unavailable', () => {
    const { command, pnpm } = managedPackageManager('win32', 'pnpm@11.7.0', false)
    const root = 'C:/Users/Test User/PHOENIX'
    pnpm(root, ['install', '--frozen-lockfile'])
    expect(command).toHaveBeenLastCalledWith('C:/Windows/System32/cmd.exe', [
      '/d', '/s', '/c', 'npm.cmd', 'exec', '--yes', 'pnpm@11.7.0', '--', 'install', '--frozen-lockfile',
    ], { cwd: root })
  })

  it('rejects a package-manager pin containing Windows command metacharacters', () => {
    const { command, pnpm } = managedPackageManager('win32', 'pnpm@11.7.0&invalid', true)
    expect(() => { pnpm('sandbox', ['run', 'build']) }).toThrow(/packageManager/u)
    expect(command).not.toHaveBeenCalled()
  })

  it('continues launching Corepack directly outside Windows', () => {
    const { command, pnpm } = managedPackageManager('linux', 'pnpm@11.7.0', true)
    pnpm('/tmp/phoenix test', ['run', 'build'])
    expect(command).toHaveBeenLastCalledWith('corepack', ['pnpm@11.7.0', 'run', 'build'], {
      cwd: '/tmp/phoenix test',
    })
  })

  it('fails desktop startup closed after a newer stable target is known but cannot be activated', () => {
    expect(managedUpdater).toContain("const STARTUP_CHECK = process.argv.includes('--startup')")
    expect(managedUpdater).toContain('let staleTargetDiscovered = false')
    expect(managedUpdater).toContain('process.exitCode = 13')
    expect(managedUpdater).toContain("blockStaleStartup('update/preflight failed after discovering a newer stable target')")
  })

  it('propagates managed updater semantic exit codes through PowerShell to the desktop', () => {
    expect(updatePowerShell).toContain('if ($null -ne $code -and $code -ne 0) { exit $code }')
    expect(updatePowerShell).toContain('$code -eq 13')
    expect(desktop).toContain('if (updateProcess.ExitCode == 13)')
    expect(desktop).toContain('La versión vieja no se iniciará')
  })

})

describe('managed updater activation and rollback', () => {
  const previous = 'a'.repeat(40)
  const target = 'b'.repeat(40)
  const root = 'synthetic checkout'
  const manifest = { publishedAt: '2026-12-05T00:00:00.000Z' }

  function bench(failure?: 'live' | 'recovery') {
    const start = managedUpdater.indexOf('function blockStaleStartup(reason)')
    const stop = managedUpdater.indexOf('function normalizeMode(value)', start)
    const recovery = managedUpdater.indexOf('function assertCheckoutIdentity(root')
    const main = managedUpdater.indexOf('async function main()', recovery)
    const process = { exitCode: 0 }
    let head = previous
    const git = vi.fn((_root: string, args: string[]) => {
      if (args[0] === 'rev-parse') return { stdout: head }
      if (args[0] === 'branch') return { stdout: 'stable' }
      if (args[0] === 'merge' || args[0] === 'reset') head = args[2] ?? head
      return { stdout: '' }
    })
    const writeState = vi.fn()
    const stageCandidate = vi.fn()
    const cleanWorktree = vi.fn(() => true)
    const buildAndSmoke = vi.fn((_root: string, phase: string) => {
      if ((failure !== undefined && phase.startsWith('live stable')) ||
          (failure === 'recovery' && phase.startsWith('recovery'))) throw new Error('Build failed')
    })
    const { applyStable } = runInNewContext(
      managedUpdater.slice(start, stop) + managedUpdater.slice(recovery, main) + '\n({ applyStable })',
      {
        cleanWorktree, stageCandidate, git, writeState, buildAndSmoke, process,
        STARTUP_CHECK: true, UPDATE_MODE: 'auto', console: { error: () => {} },
      },
    ) as { applyStable: (root: string, previous: string, next: string, metadata: typeof manifest, state: string, branch: string) => void }
    const apply = () => { applyStable(root, previous, target, manifest, 'upgrade', 'stable') }
    return { apply, git, process, writeState, stageCandidate, buildAndSmoke, cleanWorktree }
  }

  it('records the candidate as healthy only after the live build and smoke pass', () => {
    const run = bench()
    run.apply()
    expect(run.stageCandidate).toHaveBeenCalledExactlyOnceWith(root, target)
    expect(run.git).toHaveBeenCalledWith(root, ['merge', '--ff-only', target], { inherit: true })
    expect(run.git).toHaveBeenLastCalledWith(root, ['update-ref', 'refs/phoenix/recovery/last-good', target])
    expect(run.buildAndSmoke).toHaveBeenCalledExactlyOnceWith(root, 'live stable bbbbbbbbbbbb')
    expect(run.writeState).toHaveBeenCalledExactlyOnceWith(root, expect.objectContaining({
      status: 'updated', previous, current: target,
    }))
    expect(run.process.exitCode).toBe(0)
  })

  it('restores the exact previous revision when activation fails and blocks stale startup', () => {
    const run = bench('live')
    run.apply()
    expect(run.git).toHaveBeenLastCalledWith(root, ['reset', '--keep', previous], { inherit: true })
    expect(run.buildAndSmoke).toHaveBeenLastCalledWith(root, 'recovery aaaaaaaaaaaa')
    expect(run.writeState).toHaveBeenCalledExactlyOnceWith(root, expect.objectContaining({
      status: 'rolled-back', previous, failedTarget: target,
    }))
    expect(run.process.exitCode).toBe(13)
  })

  it('reports an unrecoverable rollback instead of claiming a healthy runtime', () => {
    const run = bench('recovery')
    run.apply()
    expect(run.writeState).toHaveBeenCalledExactlyOnceWith(root, expect.objectContaining({
      status: 'rollback-failed', previous, failedTarget: target,
    }))
    expect(run.process.exitCode).toBe(12)
  })

  it('refuses live writes if the checkout becomes dirty during preflight', () => {
    const run = bench()
    run.cleanWorktree.mockReturnValueOnce(true).mockReturnValueOnce(false)
    expect(run.apply).toThrow(/Checkout changed/u)
    expect(run.stageCandidate).toHaveBeenCalledExactlyOnceWith(root, target)
    expect(run.git).toHaveBeenCalledWith(root, ['diff', '--check', previous, target])
    expect(run.git).not.toHaveBeenCalledWith(root, ['merge', '--ff-only', target], { inherit: true })
    expect(run.buildAndSmoke).not.toHaveBeenCalled()
    expect(run.writeState).not.toHaveBeenCalled()
  })
})

describe('PHOENIX runtime garbage collector health and quota regression', () => {
  it('keeps the rollback cushion during probation but discards inactive versions after verified health', () => {
    const start = supervisor.indexOf('function cleanupObsoleteRuntimes(')
    const end = supervisor.indexOf('\n// A busy orphan must not make', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const removed: string[] = []
    const registered = new Set(['active', 'backup-new', 'backup-old'])
    const { cleanupObsoleteRuntimes } = runInNewContext(
      supervisor.slice(start, end) + '\n({ cleanupObsoleteRuntimes })',
      {
        runtimePathKey: (path: string) => path,
        readActiveRuntimeRecord: () => ({ path: 'active' }),
        runtimeRoot: 'active',
        root: 'source',
        supervisorSourceRoot: 'source',
        existsSync: () => false,
        join,
        windowsProcessReferences: () => new Set(),
        process: { env: {}, platform: 'win32' },
        registeredWorktreePaths: () => registered,
        runtimeDirectoriesForCleanup: () => ['active', 'backup-new', 'backup-old'],
        runtimeProtectedByOwningCheckout: () => false,
        managedDirectoryMtimeMs: (path: string) => path === 'backup-new' ? 30 : 10,
        MAX_INACTIVE_RUNTIME_BACKUPS: 1,
        persistentStage: () => 'current-stage',
        stageDirectoriesForCleanup: () => [],
        removeManagedWorktree: (path: string) => { removed.push(path); return true },
        spawnSync: () => ({ status: 0 }),
        cleanupDetachedLegacyStorage: () => {},
        console: { error: () => {} },
      },
    ) as { cleanupObsoleteRuntimes: (keep?: string[], opts?: {
      releaseRollback?: boolean
    }) => void }
    cleanupObsoleteRuntimes()
    expect(removed).toEqual(['backup-old'])
    removed.length = 0
    cleanupObsoleteRuntimes([], { releaseRollback: true })
    expect(removed).toEqual(['backup-old', 'backup-new'])
    expect(removed).not.toContain('active')
    expect(supervisor).toContain('healthyCheckpointWritten = true')
  })

  it('does not count a directory left behind by Git as reclaimed', () => {
    const start = supervisor.indexOf('function removeManagedWorktree(')
    const end = supervisor.indexOf('\n}\n', start) + 2
    let pathExists = true
    const { removeManagedWorktree } = runInNewContext(
      supervisor.slice(start, end) + '\n({ removeManagedWorktree })',
      {
        runtimePathKey: (path: string) => path,
        registeredWorktreePaths: () => new Set(['stage']),
        existsSync: (path: string) => path === 'stage' && pathExists,
        join,
        sameRepository: () => true,
        spawnSync: () => ({ status: 0 }),
        root: 'source',
        console: { error: () => {} },
      },
    ) as { removeManagedWorktree: (path: string) => boolean }
    expect(removeManagedWorktree('stage')).toBe(false)
    pathExists = false
    expect(removeManagedWorktree('stage')).toBe(true)
  })

  it('only removes the current stage offline/after orderly shutdown and with no lease or process', () => {
    const start = supervisor.indexOf('function cleanupObsoleteRuntimes(')
    const end = supervisor.indexOf('\n// A busy orphan must not make', start)
    const removed: string[] = []
    let stageLease = false
    let prepared = false
    let busy: Set<string> | undefined = new Set()
    let preparing = false
    const { cleanupObsoleteRuntimes } = runInNewContext(
      supervisor.slice(start, end) + '\n({ cleanupObsoleteRuntimes })',
      {
        liveStorageMigrationAllowed: () => true,
        runtimePathKey: (path: string) => path,
        readActiveRuntimeRecord: () => ({ path: 'active' }),
        runtimeRoot: 'active',
        root: 'source',
        supervisorSourceRoot: 'source',
        existsSync: () => false,
        join,
        process: { env: {}, platform: 'win32' },
        registeredWorktreePaths: () => new Set(['stage']),
        runtimeDirectoriesForCleanup: () => ['active'],
        runtimeProtectedByOwningCheckout: () => false,
        managedDirectoryMtimeMs: () => 10,
        managedDirectoryAgeMs: () => 7 * 60 * 60 * 1000,
        MAX_INACTIVE_RUNTIME_BACKUPS: 1,
        persistentStage: () => 'stage',
        stageDirectoriesForCleanup: () => ['stage'],
        sameRepository: () => true,
        stageProtectedByOwningCheckout: () => stageLease,
        readPreparedRecord: () => prepared ? { target: 'a'.repeat(40) } : undefined,
        readUpdateState: () => preparing ? { status: 'preparing' } : { status: 'updated' },
        windowsProcessReferences: () => busy,
        removeManagedWorktree: (path: string) => { removed.push(path); return true },
        spawnSync: () => ({ status: 0 }),
        cleanupDetachedLegacyStorage: () => {},
        retireIntegratedWorkspaces: () => {},
        runtimeBaseDirectory: () => 'base',
        console: { error: () => {} },
        STAGE_STORAGE_RETENTION_MS: 60 * 60 * 1000,
      },
    ) as { cleanupObsoleteRuntimes: (keep?: string[], opts?: {
      reapDormantStage?: boolean
      liveMigration?: boolean
    }) => void }
    cleanupObsoleteRuntimes()
    cleanupObsoleteRuntimes([], { liveMigration: true })
    stageLease = true
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    stageLease = false
    prepared = true
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    prepared = false
    preparing = true
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    preparing = false
    busy = undefined
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    busy = new Set(['stage'])
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    expect(removed).toEqual([])
    busy = new Set()
    cleanupObsoleteRuntimes([], { reapDormantStage: true })
    expect(removed).toEqual(['stage'])
    expect(storageRepair).toContain("SetEnvironmentVariable('PHOENIX_OFFLINE_STORAGE_REPAIR', '1'")
    const liveRepair = supervisor.indexOf("if (process.argv.includes('--live-storage-migration'))")
    const offlineRepair = supervisor.indexOf("if (process.argv.includes('--cleanup-storage'))", liveRepair)
    expect(supervisor.slice(liveRepair, offlineRepair)).not.toContain('reapDormantStage')
    const healthyCheckpoint = supervisor.indexOf('healthyCheckpointWritten = true')
    const nextHostEvent = supervisor.indexOf('await waitForHostEvent(', healthyCheckpoint)
    const healthySweep = supervisor.slice(healthyCheckpoint, nextHostEvent)
    expect(healthySweep).toContain('cleanupObsoleteRuntimes()')
    expect(healthySweep).not.toContain('reapDormantStage')
    expect(supervisor).toMatch(/reapDormantStage: (?:offlineRepair|process\.env\.PHOENIX_OFFLINE_STORAGE_REPAIR === '1')/)
  })

  it('enumerates old evidence/workspace folders separately and requires explicit named purge', () => {
    expect(storageRepair).toContain('[string[]]$WorkspaceNames = @()')
    expect(storageRepair).toContain('$WorkspaceNames -contains $_.Name')
    expect(storageRepair).toContain('[System.IO.FileAttributes]::ReparsePoint')
    expect(storageRepair).toContain('if ($PurgeOldWorkspaces)')
    expect(storageRepair).toContain('if (-not $Apply)')
    expect(storageRepair).toContain('Get-RetiredWorkspaces')
    expect(storageRepair).toContain('(Join-Path $_.FullName ".git")')
    expect(storageRepair).toContain('(Join-Path $_.FullName ".phoenix-keep")')
    expect(storageRepair).toContain('Close Phoenix normally before -Apply')
  })

  it('stops updater allocation at the global cap across checkout identities', () => {
    const start = updater.indexOf('function updaterRuntimeStorageHasCapacity(root, target) {')
    const end = updater.indexOf('\nfunction sameRepositoryWorktree(root, stage)', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const warning = vi.fn()
    let otherIdentityRuntimes = 6
    const { updaterRuntimeStorageHasCapacity } = runInNewContext(
      updater.slice(start, end) + '\n({ updaterRuntimeStorageHasCapacity })',
      {
        stageBaseDirectory: () => 'p',
        stageIdentity: () => 'c844c9f3ab',
        join,
        existsSync: () => false,
        cleanupUpdaterRuntimeStorage: () => ({ remaining: 1 }),
        updaterRuntimeDiskHasHeadroom: () => true,
        allUpdaterRuntimeDirectories: () => Array.from({ length: otherIdentityRuntimes }, (_, index) => String(index)),
        GLOBAL_RUNTIME_DIRECTORY_LIMIT: 6,
        MAX_RUNTIME_DIRECTORIES: 3,
        STORAGE_WARNING_INTERVAL_MS: 15 * 60 * 1000,
        lastStorageWarningAt: Number.NEGATIVE_INFINITY,
        Date,
        console: { error: warning },
      },
    ) as { updaterRuntimeStorageHasCapacity: (root: string, target: string) => boolean }
    expect(updaterRuntimeStorageHasCapacity('checkout', 'a'.repeat(40))).toBe(false)
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('global runtime capacity blocked'))
    otherIdentityRuntimes = 5
    expect(updaterRuntimeStorageHasCapacity('checkout', 'a'.repeat(40))).toBe(true)
    expect(updater).toContain('GLOBAL_RUNTIME_DIRECTORY_LIMIT = Math.max(6, MAX_RUNTIME_DIRECTORIES)')
  })
})

describe('cross-checkout PHOENIX disk growth prevention', () => {
  it('caps all strict generated runtimes across checkout identities without deleting them blindly', () => {
    expect(supervisor).toContain('GLOBAL_RUNTIME_DIRECTORY_LIMIT')
    expect(supervisor).toContain('function globalRuntimeDirectoriesForCleanup()')
    expect(supervisor).toContain('global PHOENIX runtime storage limit reached')
    expect(supervisor).toContain('const DETACHED_STORAGE_MIN_AGE_MS = 24 * 60 * 60 * 1000')
    expect(supervisor.indexOf('cleanupObsoleteRuntimes([runtimeRoot]'))
      .toBeLessThan(supervisor.indexOf('const globalCount = globalRuntimeDirectoriesForCleanup().length'))
  })
})

describe('PHOENIX transient stable channel retry', () => {
  it('keeps verified and in-flight update states intact while offline', () => {
    const start = updater.indexOf('function isProtectedUpdateStateDuringNetworkRetry(')
    const end = updater.indexOf('\n}', start)
    expect(start).toBeGreaterThan(-1)
    const { isProtectedUpdateStateDuringNetworkRetry } = runInNewContext(
      updater.slice(start, end + 2) + '\n({ isProtectedUpdateStateDuringNetworkRetry })',
    ) as { isProtectedUpdateStateDuringNetworkRetry: (state?: { status?: string; phase?: string }) => boolean }
    for (const status of ['preparing', 'ready', 'restarting', 'applying']) {
      expect(isProtectedUpdateStateDuringNetworkRetry({ status })).toBe(true)
    }
    expect(isProtectedUpdateStateDuringNetworkRetry({ status: 'error', phase: 'health-check' })).toBe(true)
    expect(isProtectedUpdateStateDuringNetworkRetry({ status: 'checking' })).toBe(false)
    expect(isProtectedUpdateStateDuringNetworkRetry({ status: 'error', phase: 'prepare' })).toBe(false)
  })
})


describe('staging quarantine recovery', () => {
  it('classifies a blocked canonical stage without accumulating another quarantine', () => {
    const start = updater.indexOf('function stagingStorageError(')
    const end = updater.indexOf('function quarantineConflictingStagingPath(', start)
    let existing = true
    let owned = false
    let entries = [{ isDirectory: () => true, name: 'phoenix-stage-1234567890-conflict-4-5' }]
    const api = runInNewContext(updater.slice(start, end) + '\n({stagingStorageError, stagingQuarantineBlocks})', {
      stageDirectory: () => 'stage', existsSync: () => existing, sameRepositoryWorktree: () => owned,
      stageIdentity: () => '1234567890', stageBaseDirectory: () => 'base', readdirSync: () => entries,
    }) as { stagingStorageError: (message: string) => Error & { code: string }; stagingQuarantineBlocks: (root: string) => boolean }
    expect(api.stagingStorageError('blocked').code).toBe('PHOENIX_STAGING_STORAGE')
    expect(api.stagingQuarantineBlocks('root')).toBe(true)
    owned = true
    expect(api.stagingQuarantineBlocks('root')).toBe(false)
    owned = false
    existing = false
    expect(api.stagingQuarantineBlocks('root')).toBe(false)
    existing = true
    entries = [{ isDirectory: () => true, name: 'phoenix-stage-9999999999-conflict-4-5' }]
    expect(api.stagingQuarantineBlocks('root')).toBe(false)
  })

  it('persists a paused staging state and invokes live repair with no pending deferred activation', () => {
    const start = updater.indexOf("if (error?.code === 'PHOENIX_STAGING_STORAGE')")
    const end = updater.indexOf('watcher check failed safely:', start)
    expect(start).toBeGreaterThan(0)
    const branch = updater.slice(start, end)
    expect(branch).toContain("status: 'paused'")
    expect(branch).toContain("phase: 'staging-storage'")
    expect(branch).toContain('pending = undefined')
    expect(branch).toContain('preparedTarget = undefined')
    expect(branch).toContain('nextStageRetryAt = Date.now() + STORAGE_RETRY_MS')
    expect(branch.indexOf('writeState(root')).toBeLessThan(branch.indexOf('runLiveStorageMigration(root)'))
    expect(updater).toContain('!manualRefreshRequested && Date.now() < nextStageRetryAt')
  })

  it('accelerates only a proven own orphan, never foreign metadata or a live registration', () => {
    const start = supervisor.indexOf('function ownedOrphanedStageQuarantine(')
    const end = supervisor.indexOf('function cleanupBlockingStageQuarantines(', start)
    let pointer = 'gitdir: /repo/.git/worktrees/old'
    let metadataExists = false
    let keep = false
    let linkedFile = true
    let symlink = false
    const candidate = '/base/phoenix-stage-1234567890-conflict-1-2'
    const api = runInNewContext(supervisor.slice(start, end) + '\n({ownedOrphanedStageQuarantine})', {
      root: '/repo', runtimePathKey: (p:string) => p, join: (...p:string[]) => p.join('/'), resolve: (_a:string,b:string) => b, dirname: (p:string) => p.slice(0,p.lastIndexOf('/')),
      existsSync: (p:string) => p.endsWith('.phoenix-keep') ? keep : metadataExists,
      lstatSync: () => ({ isDirectory: () => true, isFile: () => linkedFile, isSymbolicLink: () => symlink }),
      readFileSync: () => pointer, absoluteGitPath: () => '/repo/.git',
      gitValue: () => '/repo/.git', detachedWorktreeMetadata: () => true,
    }) as { ownedOrphanedStageQuarantine: (p:string, registered?:Set<string>) => boolean }
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(true)
    expect(api.ownedOrphanedStageQuarantine(candidate, undefined)).toBe(false)
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set([candidate]))).toBe(false)
    keep = true
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(false)
    keep = false
    metadataExists = true
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(false)
    metadataExists = false
    pointer = 'gitdir: /other/.git/worktrees/old'
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(false)
    pointer = 'gitdir: /repo/.git/worktrees/old'
    symlink = true
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(false)
    symlink = false
    linkedFile = false
    expect(api.ownedOrphanedStageQuarantine(candidate, new Set())).toBe(false)
  })

  it('recovers the canonical orphan only when a quarantine exists and preserves busy or unverified stages', () => {
    const start = supervisor.indexOf('function cleanupBlockingStageQuarantines(')
    const end = supervisor.indexOf('function cleanupObsoleteRuntimes(', start)
    const canonical = '/base/phoenix-stage-1234567890'
    const quarantine = canonical + '-conflict-1-2'
    let stages = [canonical, quarantine]
    let lease = true
    let proven = new Set(stages)
    let busy = new Set<string>()
    const removed: string[] = []
    const api = runInNewContext(supervisor.slice(start, end) + '\n({cleanupBlockingStageQuarantines})', {
      root: '/repo', supervisorSourceRoot: '/active', runtimeRoot: '/active',
      process: { env: {} }, readActiveRuntimeRecord: () => ({ path: '/active' }),
      runtimePathKey: (p: string) => p, persistentStage: () => canonical,
      liveStorageMigrationAllowed: () => lease, registeredWorktreePaths: () => new Set(),
      stageDirectoriesForCleanup: () => stages,
      ownedOrphanedStageQuarantine: (p: string) => proven.has(p),
      windowsProcessReferences: () => busy,
      runtimeProtectedByOwningCheckout: () => false, stageProtectedByOwningCheckout: () => false,
      removeOrphanedManagedDirectory: (p: string) => { removed.push(p); return true },
      console: { error: () => {} },
    }) as { cleanupBlockingStageQuarantines: () => void }
    api.cleanupBlockingStageQuarantines()
    expect(removed).toEqual([canonical, quarantine])
    removed.length = 0
    stages = [canonical]
    api.cleanupBlockingStageQuarantines()
    expect(removed).toEqual([])
    stages = [canonical, quarantine]
    busy = new Set([canonical])
    proven = new Set([canonical])
    api.cleanupBlockingStageQuarantines()
    expect(removed).toEqual([])
    lease = false
    busy.clear()
    api.cleanupBlockingStageQuarantines()
    expect(removed).toEqual([])
  })
})
