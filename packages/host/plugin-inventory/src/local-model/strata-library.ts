import { spawn } from 'node:child_process'
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { discoverStrata, controlEnv, refreshStrataFeedIfDue, ensureStrataControl } from './strata-manager.ts'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { LocalLibraryEntry, LocalLibrarySnapshot } from '../types.ts'

const upstream = 'https://github.com/Niko1221/Strata'
const maxOutput = 4_000_000
const ttl = 5 * 60_000
let cached: LocalLibrarySnapshot | undefined
export function invalidateStrataLibrary(): void { cached = undefined }
let snapshotRoot: string | undefined
let inflight: Promise<LocalLibrarySnapshot> | undefined

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function label(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 240 ? value : undefined
}
function size(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Normalize Strata's official read-only MCP result; never convert it into an Ollama tag. */
export function parseStrataLibrary(value: unknown): LocalLibraryEntry[] {
  const root = object(value)
  if (!Array.isArray(root.families)) throw new Error('Invalid Strata catalog')
  const entries = new Map<string, LocalLibraryEntry>()
  for (const raw of root.families.slice(0, 500)) {
    const family = object(raw)
    const title = label(family.title)
    if (!title || !Array.isArray(family.sizes)) continue
    for (const item of family.sizes.slice(0, 500)) {
      const row = object(item)
      const id = label(row.id)
      const model = label(row.model)
      if (!id || !model || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(id)) continue
      const offered = row.offered !== false && family.available !== false
      if (!offered && row.installed !== true) continue
      const downloadGb = size(row.download_gb)
      const memoryGb = size(row.memory_gb)
      const fit = label(row.on_this_pc)
      entries.set(id, { name: title + ' · ' + model, url: upstream,
        strataId: id, strataInstalled: row.installed === true, strataOffered: offered,
        ...((fit === 'fits' || fit === 'may run slower') && (offered || row.installed === true) ? { installId:'strata:' + id } : {}),
        strataUpdate: row.update_available === true,
        ...(downloadGb === undefined ? {} : { downloadGb }),
        ...(memoryGb === undefined ? {} : { memoryGb }),
        ...(fit === undefined ? {} : { fit }),
      })
      if (entries.size >= 1000) return [...entries.values()]
    }
  }
  return [...entries.values()]
}

const cachePath = join(homedir(), '.phoenix', 'strata', 'catalog-v1.json')
async function loadCache(): Promise<LocalLibrarySnapshot | undefined> {
  try {
    const info = await stat(cachePath)
    if (info.size > maxOutput) return undefined
    const raw = object(JSON.parse(await readFile(cachePath, 'utf8')))
    if (typeof raw.fetchedAt !== 'string' || !Number.isFinite(Date.parse(raw.fetchedAt)) || !Array.isArray(raw.entries)) return undefined
    const entries = raw.entries.slice(0, 1000).flatMap((item) => {
      const row = object(item); const id = label(row.strataId); const name = label(row.name)
      if (!id || !name || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(id)) return []
      const downloadGb = size(row.downloadGb); const memoryGb = size(row.memoryGb)
      return [{ name, url: upstream, strataId: id, strataOffered: row.strataOffered !== false,
        ...(downloadGb === undefined ? {} : { downloadGb }), ...(memoryGb === undefined ? {} : { memoryGb }) }]
    })
    return { entries, fetchedAt: raw.fetchedAt, stale: true }
  } catch { return undefined }
}
async function saveCache(snapshot: LocalLibrarySnapshot): Promise<void> {
  const folder = dirname(cachePath)
  const temp = join(folder, 'catalog-' + randomUUID() + '.tmp')
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await writeFile(temp, JSON.stringify(snapshot), { mode: 0o600, flag: 'wx' })
    await rename(temp, cachePath)
  } catch { /* the live catalog remains usable */ }
  finally { await rm(temp, { force: true }).catch(() => undefined) }
}

/** Bounded official stdio JSON-RPC client. No shell or arbitrary tool names. */
export async function callStrataTool(tool: 'strata_models' | 'strata_status' | 'strata_benchmark' | 'strata_start' | 'strata_stop' | 'strata_install', args: object, timeoutMs = 30_000): Promise<unknown> {
  const control = discoverStrata()
  const root = control.root
  if (tool === 'strata_start' && control.packaged && control.installRoot !== root) {
    // Control uses the install directory for the MCP entry point even when --src is separate.
    const dir = join(control.installRoot, 'serve')
    await mkdir(dir, { recursive: true })
    if ((await lstat(dir)).isSymbolicLink()) throw new Error('Unexpected Strata serve directory link')
    const entry = join(dir, 'server.py')
    const launcher = [
      '# PHOENIX: run the server bundled with the active Strata interpreter.',
      'import runpy, sys',
      'from pathlib import Path',
      'base = Path(sys.executable).parent',
      'root = base.parent if sys.platform == "win32" else base.parent.parent',
      'server = root / "serve" / "server.py"',
      'if server.resolve() == Path(__file__).resolve(): raise RuntimeError("Invalid Strata control path")',
      'runpy.run_path(str(server), run_name="__main__")',
      '',
    ].join('\n')
    try {
      await writeFile(entry, launcher, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      const info = await lstat(entry)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Invalid Strata server entry point')
    }
  }
  return new Promise((resolve, reject) => {
    const child = spawn(control.python,
      [join(root, 'tools', 'strata_mcp.py'), '--src', root, '--root', control.installRoot],
      { cwd: root, env: controlEnv(control), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = '', bytes = 0, finished = false
    const timer = setTimeout(() => { finish(new Error('Strata control timed out')) }, timeoutMs)
    function finish(error?: Error, result?: unknown): void {
      if (finished) return
      finished = true; clearTimeout(timer)
      child.stdin.end(); child.kill()
      if (error) reject(error); else resolve(result)
    }
    const send = (method: string, params: object, id?: number): void => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) }) + '\n')
    }
    child.on('error', () => { finish(new Error('Unable to launch Strata control')) })
    child.on('exit', () => { finish(new Error('Strata control exited before responding')) })
    child.stdin.on('error', () => { finish(new Error('Strata control input unavailable')) })
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      bytes += Buffer.byteLength(chunk)
      if (bytes > maxOutput) { finish(new Error('Strata catalog too large')); return }
      buffer += chunk
      for (;;) {
        const end = buffer.indexOf('\n')
        if (end < 0) break
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        if (!line.trim()) continue
        try {
          const msg = object(JSON.parse(line))
          if (msg.id !== 1 && msg.id !== 2) continue
          if (msg.error) throw new Error('Strata catalog RPC failed')
          const result = object(msg.result)
          if (msg.id === 1) {
            if (object(result.serverInfo).name !== 'strata') throw new Error('Unexpected MCP server')
            send('notifications/initialized', {})
            send('tools/call', { name: tool, arguments: args }, 2)
          } else {
            if (result.isError === true) throw new Error('Strata models unavailable')
            const content = Array.isArray(result.content) ? result.content : []
            const first = object(content.find(x => object(x).type === 'text'))
            finish(undefined, result.structuredContent ?? (typeof first.text === 'string' ? JSON.parse(first.text) : undefined))
          }
        } catch { finish(new Error('Invalid Strata control response')); return }
      }
    })
    send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'phoenix', version: '1' } }, 1)
  })
}

export async function searchStrataLibrary(query: string): Promise<LocalLibrarySnapshot> {
  const control = await ensureStrataControl()
  refreshStrataFeedIfDue()
  if (snapshotRoot !== control.root || !cached || cached.stale || Date.now() - Date.parse(cached.fetchedAt) >= ttl) {
    inflight ??= (async () => {
      const entries = parseStrataLibrary(await callStrataTool('strata_models', {}))
      const snapshot = { entries, fetchedAt: new Date().toISOString() }
      await saveCache(snapshot)
      snapshotRoot = control.root
      return snapshot
    })().finally(() => { inflight = undefined })
    try { cached = await inflight } catch (error) {
      cached ??= await loadCache()
      if (!cached) throw error
      cached = { ...cached, stale: true }
    }
  }
  const normalized = (value: string): string => value.toLowerCase().replace(/[\s_.-]+/gu, '')
  const q = normalized(query)
  const matches = cached.entries.filter(entry => !q || normalized(entry.name).includes(q) || normalized(entry.strataId ?? '').includes(q))
  return { ...cached, entries: matches.slice(0, 100) }
}
