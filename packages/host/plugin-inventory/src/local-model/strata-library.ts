import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { LocalLibraryEntry, LocalLibrarySnapshot } from '../types.ts'

const upstream = 'https://github.com/Niko1221/Strata'
const maxOutput = 4_000_000
const ttl = 5 * 60_000
let cached: LocalLibrarySnapshot | undefined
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

/** Use only a local administrator-selected checkout or known user installation locations. */
function sourceRoot(): string {
  const configured = process.env.PHOENIX_STRATA_SOURCE
  if (configured && !isAbsolute(configured)) throw new Error('Strata source must be absolute')
  const roots = configured ? [configured] : [join(homedir(), 'Strata'), join(homedir(), 'Documents', 'Strata'),
    ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Strata', 'install')] : []),
    join(homedir(), '.local', 'share', 'strata', 'install')]
  for (const root of roots) for (const folder of [root, join(root, 'terminal')]) {
    if (existsSync(join(folder, 'setup.py')) && existsSync(join(folder, 'tools', 'strata_mcp.py'))) return folder
  }
  throw new Error('Strata control not found; configure PHOENIX_STRATA_SOURCE to the official local checkout')
}

/** Bounded stdio JSON-RPC client. No shell, model downloads or inference calls. */
function readCatalog(): Promise<unknown> {
  const root = sourceRoot()
  const configured = process.env.PHOENIX_STRATA_PYTHON
  if (configured && !isAbsolute(configured)) throw new Error('Strata Python path must be absolute')
  return new Promise((resolve, reject) => {
    const child = spawn(configured || (process.platform === 'win32' ? 'python' : 'python3'),
      [join(root, 'tools', 'strata_mcp.py'), '--src', root],
      { cwd: root, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = '', bytes = 0, finished = false
    const timer = setTimeout(() => finish(new Error('Strata catalog timed out')), 30_000)
    function finish(error?: Error, result?: unknown): void {
      if (finished) return
      finished = true; clearTimeout(timer)
      child.stdin.end(); child.kill()
      if (error) reject(error); else resolve(result)
    }
    const send = (method: string, params: object, id?: number): void => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, ...(id === undefined ? {} : { id }) }) + '\n')
    }
    child.on('error', () => finish(new Error('Unable to launch Strata control')))
    child.on('exit', () => finish(new Error('Strata control exited before responding')))
    child.stdin.on('error', () => finish(new Error('Strata control input unavailable')))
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
            send('tools/call', { name: 'strata_models', arguments: {} }, 2)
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
  if (!cached || Date.now() - Date.parse(cached.fetchedAt) >= ttl) {
    inflight ??= (async () => {
      const entries = parseStrataLibrary(await readCatalog())
      return { entries, fetchedAt: new Date().toISOString() }
    })().finally(() => { inflight = undefined })
    try { cached = await inflight } catch (error) {
      if (!cached) throw error
      cached = { ...cached, stale: true }
    }
  }
  const q = query.trim().toLowerCase()
  return { ...cached, entries: cached.entries.filter(entry => !q || (entry.name + ' ' + (entry.strataId ?? '')).toLowerCase().includes(q)).slice(0, 100) }
}
