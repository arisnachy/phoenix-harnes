import { execFile } from 'node:child_process'
import { readdir, readFile, lstat, mkdir, writeFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve, basename, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

type Receipt = readonly [string, number, number, number, string, string | null, boolean | null]
const run = promisify(execFile)
const maxReceipts = 32
const isPort = (port: unknown): port is number => typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isPid = (pid: unknown): pid is number => typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0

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
  try {
    const names = (await readdir(dir)).filter(name => /^\d+\.json$/u.test(name)).slice(0, maxReceipts)
    for (const name of names) {
      const value = await readReceipt(join(dir, name))
      if (value && name === String(value[2]) + '.json' && !items.has(value[2])) items.set(value[2], value)
    }
  } catch { /* No previous owner receipts on an older installation. */ }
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

/** Build the loopback-only URL shared by all recovery reads and unloads. */
export function strataRecoveryUrl(port: number, path: string): string {
  if (!isPort(port)) throw new Error('Invalid Strata loopback port')
  return 'http://127.0.0.1:' + String(port) + path
}

async function getJson<T>(port: number, path: string, method = 'GET'): Promise<T> {
  const response = await fetch(strataRecoveryUrl(port, path), {
    method, redirect: 'error', signal: AbortSignal.timeout(method === 'POST' ? 120_000 : 3_000),
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
  })
  if (!response.ok) throw new Error('Strata recovery refused: HTTP ' + String(response.status))
  return await response.json() as T
}

/** Windows uses process creation time from Get-Process, the same identity as Strata. */
export async function windowsStrataListeners(pids: readonly number[]): Promise<Listener[]> {
  if (process.platform !== 'win32' || pids.length === 0) return []
  if (pids.length > maxReceipts || !pids.every(isPid)) throw new Error('Invalid Strata process inventory')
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
  const data: unknown = JSON.parse(stdout)
  if (!Array.isArray(data)) throw new Error('Invalid Strata process inventory')
  const rows: unknown[] = data
  return rows.flatMap((row) => {
    if (!record(row) || !isPid(row.pid) || !isPort(row.port)
      || typeof row.token !== 'string' || typeof row.executable !== 'string') return []
    return [{ pid: row.pid, port: row.port, token: row.token, executable: row.executable }]
  })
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
      const r: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (!record(r) || r.role !== 'engine' || !isPid(r.pid) || !record(r.parent)
        || !isPid(r.parent.pid) || typeof r.parent.token !== 'string'
        || !/^w:\d+$/u.test(r.parent.token) || n !== String(r.pid) + '.json') continue
      try { process.kill(r.pid, 0) } catch { continue }
      parents.set(r.parent.pid, r.parent.token.replace(/^w:/u, 'win:'))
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

/** Free only older same-profile Phoenix-owned idle servers, never a foreign instance. */
export async function recoverPreviousOwnedStrata(root: string, retainedPort: number | undefined,
  model: { id: string; modelName: string; context: number; profileHash?: string }): Promise<number[]> {
  if (process.platform !== 'win32') return []
  return releaseOwnedStrataDuplicates(await readStrataOwnerReceipts(root), retainedPort, model, root, {
    listeners: windowsStrataListeners,
    health: port => getJson<Health>(port, '/health'),
    status: port => getJson<Queue>(port, '/status'),
    unload: port => getJson<{ status?: string }>(port, '/unload', 'POST'),
  })
}
