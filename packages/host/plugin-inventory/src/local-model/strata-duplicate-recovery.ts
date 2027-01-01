import { execFile } from 'node:child_process'
import { readdir, readFile, lstat, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve, basename, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

type Receipt = readonly [string, number, number, number, string, string | null, boolean | null]
const run = promisify(execFile)
const maxArchivedReceipts = 128
const maxOwnerProcesses = maxArchivedReceipts + 1
const isPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535
const isPid = (pid: unknown): pid is number => typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Read only the exact identity format written by Phoenix after a successful Strata claim. */
export function parseStrataOwnerReceipt(value: unknown): Receipt | undefined {
  if (!Array.isArray(value) || value.length !== 7 || typeof value[0] !== 'string' || !value[0].startsWith('strata:')
    || !isPid(value[1]) || !isPort(value[2]) || !isPid(value[3]) || typeof value[4] !== 'string'
    || !/^win:\d+$/u.test(value[4]) || !(value[5] === null || typeof value[5] === 'string')
    || !(value[6] === null || typeof value[6] === 'boolean')) return undefined
  return value as unknown as Receipt
}

function ledger(root: string): string { return join(root, '.strata-mcp', 'phoenix-owned-servers') }

/** Keep ownership of earlier ports across host updates so they cannot become invisible duplicates. */
export async function rememberStrataOwnerReceipt(root: string, identity: string): Promise<void> {
  const receipt = parseStrataOwnerReceipt(JSON.parse(identity))
  if (!receipt) return
  const dir = ledger(root)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await lstat(dir)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe Strata ownership ledger')
  const target = join(dir, String(receipt[2]) + '.json')
  const tmp = target + '.' + randomUUID()
  try {
    await writeFile(tmp, identity, { flag: 'wx', mode: 0o600 })
    await rename(tmp, target)
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined)
  }
}

async function readReceipt(file: string): Promise<Receipt | undefined> {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return
    return parseStrataOwnerReceipt(JSON.parse(await readFile(file, 'utf8')))
  } catch { return undefined }
}

/** Receipts are bounded; newer entries overwrite only their own port. */
export async function readStrataOwnerReceipts(root: string): Promise<Receipt[]> {
  const dir = ledger(root)
  const items = new Map<number, Receipt>()
  const current = await readReceipt(join(root, '.strata-mcp', 'phoenix-owner.json'))
  if (current) items.set(current[2], current)
  let names: string[]
  try {
    names = (await readdir(dir)).filter(name => /^\d+\.json$/u.test(name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [...items.values()]
    throw error
  }
  if (names.length > maxArchivedReceipts) throw new Error('Strata ownership ledger exceeds the safe inventory limit')
  for (const name of names) {
    const value = await readReceipt(join(dir, name))
    if (value && name === String(value[2]) + '.json' && !items.has(value[2])) items.set(value[2], value)
  }
  return [...items.values()]
}

interface Listener { pid: number; port: number; token: string; executable: string }
interface Health { service?: string; loaded?: boolean; model?: string; max_context?: number; api_key?: boolean }
interface Queue { busy?: boolean; queued?: number }
export interface DuplicateDependencies {
  listeners: (pids: readonly number[]) => Promise<readonly Listener[]>
  health: (port: number) => Promise<Health>
  status: (port: number) => Promise<Queue>
  unload: (port: number) => Promise<{ status?: string }>
}

/** Match the process creation token and its own loopback listener, never just a port or PID. */
export async function releaseOwnedStrataDuplicates(
  receipts: readonly Receipt[], retainedPort: number | undefined,
  model: { id: string; modelName: string; context: number; profileHash?: string },
  root: string, deps: DuplicateDependencies,
): Promise<number[]> {
  const others = receipts.filter(r => r[2] !== retainedPort)
  if (!others.length) return []
  const listeners = await deps.listeners([...new Set(others.map(r => r[3]))])
  const released: number[] = []
  const components = resolve(dirname(root), 'components').toLowerCase()
  for (const receipt of others) {
    const [id, context, port, pid, token, profile] = receipt
    const verified = listeners.find(l => l.pid === pid && l.port === port && l.token === token
      && basename(l.executable).toLowerCase() === 'python.exe'
      && resolve(l.executable).toLowerCase().startsWith(components + sep))
    if (!verified) continue
    const health = await deps.health(port)
    if (health.service !== 'strata' || health.api_key !== false) {
      throw new Error('A previous Strata owner could not be verified; no model was unloaded')
    }
    if (health.loaded === false) continue
    if (health.loaded !== true || id !== model.id || health.model !== model.modelName
      || context !== model.context || health.max_context !== model.context
      || profile !== (model.profileHash ?? null)) {
      throw new Error('A different Strata profile is still resident; no model was unloaded')
    }
    const status = await deps.status(port)
    if (status.busy !== false || status.queued !== 0) throw new Error('A previous Strata model is busy; wait for it to finish')
    // Never use strata_stop here: the controller may stop its currently tracked port instead.
    if ((await deps.unload(port)).status !== 'unloaded') throw new Error('Strata did not confirm unloading the duplicate')
    const after = await deps.health(port)
    if (after.service !== 'strata' || after.loaded !== false) throw new Error('Duplicate Strata remains resident')
    released.push(port)
  }
  return released
}

async function getJson<T>(port: number, path: string, method = 'GET'): Promise<T> {
  if (!isPort(port)) throw new Error('Invalid Strata loopback port')
  const response = await fetch('http://127.0.0.1:' + String(port) + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(method === 'POST' ? 120_000 : 3_000),
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
  })
  if (!response.ok) throw new Error('Strata recovery refused: HTTP ' + String(response.status))
  return await response.json() as T
}

/** Detach the four identity fields of each Windows listener from untrusted JSON.
 * @param value - Decoded PowerShell inventory response.
 * @returns Only structurally valid candidate listeners, not ownership authorization.
 */
export function parseWindowsStrataListenerRows(value: unknown): Listener[] {
  if (!Array.isArray(value)) throw new Error('Invalid Strata process inventory')
  const rows: unknown[] = value
  return rows.flatMap((row) => {
    if (!record(row) || !isPid(row.pid) || !isPort(row.port)
      || typeof row.token !== 'string' || typeof row.executable !== 'string') return []
    return [{ pid: row.pid, port: row.port, token: row.token, executable: row.executable }]
  })
}

/** Parse only an engine registration whose filename agrees with its PID.
 * @param filename - Exact basename of the bounded registration file.
 * @param value - Decoded registration, not trusted to authorize any action.
 * @returns A candidate parent/process identity or undefined for malformed registration.
 */
export function parseStrataProcessRegistration(
  filename: string, value: unknown,
): { pid: number; parentPid: number; token: string } | undefined {
  if (!record(value) || value.role !== 'engine' || !isPid(value.pid) || !record(value.parent)
    || !isPid(value.parent.pid) || typeof value.parent.token !== 'string' || !/^w:\d+$/u.test(value.parent.token)
    || filename !== String(value.pid) + '.json') return undefined
  return { pid: value.pid, parentPid: value.parent.pid, token: value.parent.token.replace(/^w:/u, 'win:') }
}

/** Windows uses process creation time from Get-Process, the same identity as Strata. */
export async function windowsStrataListeners(pids: readonly number[]): Promise<Listener[]> {
  if (process.platform !== 'win32' || pids.length === 0) return []
  if (pids.length > maxOwnerProcesses || !pids.every(isPid)) throw new Error('Invalid Strata process inventory')
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$ids = $env:PHOENIX_STRATA_OWNER_PIDS.Split(",") | ForEach-Object { [int]$_ }',
    '$items = @(); foreach($id in $ids) {',
    '  $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if (!$p) { continue }',
    '  $links = @(Get-NetTCPConnection -OwningProcess $id -State Listen -ErrorAction SilentlyContinue)',
    '  foreach ($l in $links) { if ($l.LocalAddress -eq "127.0.0.1") {',
    '    $items += @{ pid=$p.Id; port=$l.LocalPort; token=("win:" + $p.StartTime.ToFileTimeUtc()); executable=$p.Path }',
    '  }}',
    '}',
    'ConvertTo-Json -InputObject @($items) -Compress',
  ].join('; ')
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await run(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 10_000, maxBuffer: 128_000,
    env: { ...process.env, PHOENIX_STRATA_OWNER_PIDS: pids.join(',') },
  })
  return parseWindowsStrataListenerRows(JSON.parse(stdout) as unknown)
}

/** The upstream status command only knows configured ports and the most recent
 * server receipt. Discover registered older loopback listeners too, but never
 * treat their presence alone as authorization to unload them. */
export async function assertNoUntrackedStrata(root: string, knownPorts: readonly number[]): Promise<void> {
  if (process.platform !== 'win32') return
  const dir = join(dirname(root), 'procs')
  let names: string[]
  try {
    names = (await readdir(dir)).filter(name => /^\d+\.json$/u.test(name))
  } catch { return }
  if (names.length > 128) throw new Error('Strata process inventory exceeds a safe limit')
  const parents = new Map<number, string>()
  for (const n of names) {
    try {
      const file = join(dir, n)
      const info = await lstat(file)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 8192) continue
      const registration = parseStrataProcessRegistration(n, JSON.parse(await readFile(file, 'utf8')) as unknown)
      if (!registration) continue
      try { process.kill(registration.pid, 0) } catch { continue }
      parents.set(registration.parentPid, registration.token)
    } catch { /* A stale or malformed registration is not an owner. */ }
  }
  const listeners = await windowsStrataListeners([...parents.keys()])
  const components = resolve(dirname(root), 'components').toLowerCase()
  for (const l of listeners) {
    if (parents.get(l.pid) !== l.token || knownPorts.includes(l.port)
      || basename(l.executable).toLowerCase() !== 'python.exe'
      || !resolve(l.executable).toLowerCase().startsWith(components + sep)) continue
    const health = await getJson<Health>(l.port, '/health').catch(() => undefined)
    if (health?.service === 'strata' && health.loaded === false) continue
    throw new Error('Another registered Strata instance is resident or unavailable; no duplicate model was started')
  }
}

interface OwnerPresence {
  pids: ReadonlySet<number>
  ports: ReadonlySet<number>
}

async function windowsOwnerPresence(): Promise<OwnerPresence> {
  // Obtain complete snapshots. Failure to list either inventory is not absence.
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$pids = @(Get-Process | ForEach-Object { $_.Id })',
    '$ports = @(Get-NetTCPConnection -ErrorAction Stop | Where-Object { $_.State -eq "Listen" } | ForEach-Object { $_.LocalPort })',
    'ConvertTo-Json -InputObject @{ pids = $pids; ports = $ports } -Compress',
  ].join('; ')
  const exe = join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await run(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 10_000, maxBuffer: 128_000,
  })
  const result: unknown = JSON.parse(stdout)
  if (!record(result) || !Array.isArray(result.pids) || !Array.isArray(result.ports)
    || !result.pids.every(value => value === 0 || isPid(value)) || !result.ports.every(isPort)) {
    throw new Error('Could not verify Strata receipt liveness')
  }
  return { pids: new Set(result.pids), ports: new Set(result.ports) }
}

/** Archive exact bytes only when neither the PID nor its TCP port exists. */
export async function archiveInactiveStrataReceipts(root: string, presence: () => Promise<OwnerPresence>): Promise<number> {
  const dir = ledger(root)
  let names: string[]
  try {
    const info = await lstat(dir)
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe Strata ownership ledger')
    names = (await readdir(dir)).filter(name => /^\d+\.json$/u.test(name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
  // Compact before admission can hit the reader's safety limit.
  if (names.length < 32) return 0
  const control = dirname(dir)
  const currentPath = join(control, 'phoenix-owner.json')
  const original = await readReceipt(currentPath)
  if (!original) return 0
  const seen = await presence()
  const archive = join(control, 'phoenix-archived-servers')
  let archived = 0
  for (const name of names) {
    const src = join(dir, name)
    const receipt = await readReceipt(src)
    if (!receipt || name !== String(receipt[2]) + '.json' || receipt[2] === original[2]
      || seen.pids.has(receipt[3]) || seen.ports.has(receipt[2])) continue
    const current = await readReceipt(currentPath)
    if (!current || JSON.stringify(current) !== JSON.stringify(original)) break
    if (archived === 0) {
      await mkdir(archive, { recursive: true, mode: 0o700 })
      const info = await lstat(archive)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Unsafe Strata ownership archive')
    }
    const latest = await readReceipt(src)
    if (JSON.stringify(latest) !== JSON.stringify(receipt)) continue
    await rename(src, join(archive, name + '.' + randomUUID()))
    archived += 1
  }
  return archived
}
/** Free only older same-profile Phoenix-owned idle servers, never a foreign instance. */
export async function recoverPreviousOwnedStrata(root: string, retainedPort: number | undefined,
  model: { id: string; modelName: string; context: number; profileHash?: string }): Promise<number[]> {
  if (process.platform !== 'win32') return []
  await archiveInactiveStrataReceipts(root, windowsOwnerPresence)
  return releaseOwnedStrataDuplicates(await readStrataOwnerReceipts(root), retainedPort, model, root, {
    listeners: windowsStrataListeners,
    health: port => getJson<Health>(port, '/health'),
    status: port => getJson<Queue>(port, '/status'),
    unload: port => getJson<{ status?: string }>(port, '/unload', 'POST'),
  })
}

interface ReplacementModel {
  id: string
  modelName: string
  context: number
  profileHash?: string
  vision?: boolean
}
interface ReplacedLeaseDependencies {
  receipts(): Promise<readonly Receipt[]>
  tracked(): Promise<unknown>
  previousExited(pid: number): Promise<boolean>
  listeners(pids: readonly number[]): Promise<readonly Listener[]>
  health(port: number): Promise<unknown>
  status(port: number): Promise<unknown>
  officialStatus(): Promise<unknown>
  stop(port: number): Promise<unknown>
}
interface TrackedLease {
  port: number
  pid: number
  ident: string
  model: string
  config: string
}

function trackedLease(v: unknown): TrackedLease | undefined {
  if (!record(v) || !isPort(v.port) || !isPid(v.pid) || typeof v.ident !== 'string'
    || !/^win:\d+$/u.test(v.ident) || typeof v.model !== 'string' || typeof v.config !== 'string') return undefined
  return { port: v.port, pid: v.pid, ident: v.ident, model: v.model, config: v.config }
}

function exactIdleReplacement(status: unknown, lease: TrackedLease, model: ReplacementModel): boolean {
  if (!record(status) || status.loading || (record(status.install) && status.install.running === true)
    || !Array.isArray(status.running) || status.running.length !== 1) return false
  const row: unknown = status.running[0]
  if (!record(row)) return false
  return row.other !== true && row.port === lease.port
    && row.url === 'http://127.0.0.1:' + String(lease.port)
    && row.started_by === 'this MCP server (pid ' + String(lease.pid) + ')'
    && (row.model === model.modelName || row.model === model.id.slice(7)) && row.context === model.context
    && row.images === model.vision && row.api_key_required === false && row.loaded === true
    && row.busy === false && record(row.activity) && row.activity.queued === 0
}

/**
 * Reconcile an abandoned managed lease only for an explicitly enabled always-on
 * runtime. The replacement must be an official, idle instance occupying the
 * exact previously reserved port, not an arbitrary foreign server.
 * Never adopt or forge ownership. Only the official graceful stop is allowed;
 * a new ordinary start must independently qualify the current profile.
 * @param model - Exact freshly qualified model configuration.
 * @param expectedPython - Active official control interpreter.
 * @param deps - Narrow controller and process-identity dependencies.
 * @returns Whether the prior reserved port was safely released.
 */
export async function recoverReplacedStrataLease(
  model: ReplacementModel, expectedPython: string, deps: ReplacedLeaseDependencies,
): Promise<boolean> {
  if (!model.profileHash || !/^[0-9a-f]{64}$/u.test(model.profileHash) || model.vision === undefined
    || !/^strata:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(model.id)) return false
  try {
    const current = trackedLease(await deps.tracked())
    if (!current || current.model !== model.id.slice(7) || current.config !== 'strata-' + model.id.slice(7) + '.json') return false
    const receipts = await deps.receipts()
    const old = receipts.find(r => r[2] === current.port && r[0] === model.id && r[1] === model.context
      && r[6] === model.vision && r[3] !== current.pid && r[4] !== current.ident
      && typeof r[5] === 'string' && /^[0-9a-f]{64}$/u.test(r[5]))
    if (!old || !await deps.previousExited(old[3])) return false
    const initial = await deps.officialStatus()
    if (!exactIdleReplacement(initial, current, model)) return false
    const validListener = async (): Promise<boolean> => {
      const listeners = await deps.listeners([current.pid])
      return listeners.some(l => l.pid === current.pid && l.port === current.port && l.token === current.ident
        && resolve(l.executable).toLowerCase() === resolve(expectedPython).toLowerCase())
    }
    if (!await validListener()) return false
    const health = await deps.health(current.port)
    if (!record(health) || health.service !== 'strata' || health.loaded !== true
      || health.model !== model.modelName || health.max_context !== model.context || health.images !== model.vision
      || health.api_key !== false) return false
    const activity = await deps.status(current.port)
    if (!record(activity) || activity.busy !== false || activity.queued !== 0) return false
    // Re-read the authoritative controller and process identity immediately
    // before the one graceful action, never rely on stale port evidence.
    const latest = trackedLease(await deps.tracked())
    if (JSON.stringify(latest) !== JSON.stringify(current)
      || !exactIdleReplacement(await deps.officialStatus(), current, model)
      || !await validListener() || !await deps.previousExited(old[3])) return false
    const immediatelyBefore = trackedLease(await deps.tracked())
    if (JSON.stringify(immediatelyBefore) !== JSON.stringify(current)) return false
    const stopped = await deps.stop(current.port)
    if (!record(stopped) || stopped.port !== current.port || stopped.model !== current.model
      || stopped.engine_unloaded !== 'unloaded' || stopped.ended_cleanly !== true) return false
    const after = await deps.officialStatus()
    return record(after) && !after.loading && (!record(after.install) || after.install.running !== true)
      && Array.isArray(after.running) && after.running.length === 0
  } catch {
    // Ambiguous stop or identity failure never admits a new model.
    return false
  }
}

/**
 * Real Windows handoff, scoped to the official active Strata control.
 * @param root - Strata installation root.
 * @param expectedPython - Active official control interpreter.
 * @param model - Exact freshly qualified model configuration.
 * @param officialStatus - Official read-only status query.
 * @param stop - Official graceful stop, never a forced process termination.
 * @returns Whether the replaced managed lease was safely released.
 */
export async function recoverReplacedManagedStrata(
  root: string, expectedPython: string, model: ReplacementModel,
  officialStatus: () => Promise<unknown>, stop: (port: number) => Promise<unknown>,
): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const components = resolve(dirname(root), 'components').toLowerCase()
  if (basename(expectedPython).toLowerCase() !== 'python.exe'
    || !resolve(expectedPython).toLowerCase().startsWith(components + sep)) return false
  const trackedPath = join(root, '.strata-mcp', 'server.json')
  return recoverReplacedStrataLease(model, expectedPython, {
    receipts: async () => {
      // Only the last active ownership receipt authorizes a replacement;
      // old ledger ports may have been reassigned to another application.
      const current = await readReceipt(join(root, '.strata-mcp', 'phoenix-owner.json'))
      return current ? [current] : []
    },
    tracked: async () => {
      const info = await lstat(trackedPath)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) return undefined
      return JSON.parse(await readFile(trackedPath, 'utf8')) as unknown
    },
    previousExited: async pid => !(await windowsOwnerPresence()).pids.has(pid),
    listeners: windowsStrataListeners,
    health: port => getJson<unknown>(port, '/health'),
    status: port => getJson<unknown>(port, '/status'),
    officialStatus,
    stop,
  })
}
