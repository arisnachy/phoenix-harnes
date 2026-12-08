import { getRuntimeManifest } from './catalog.js'
import { refreshStrataFeedIfDue } from './strata-manager.js'
import { stableLlamaBuild, stableLlamaAssets } from './llama-stable-release.js'
import { stageLlamaCandidate } from './llama-candidate-stage.js'
import type { LocalModelPaths } from './paths.js'

const sixHours = 6 * 60 * 60_000
const intervalMs = 15 * 60_000
const releases = {
  ollama: 'https://api.github.com/repos/ollama/ollama/releases/latest',
  llama: 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest',
} as const

/** Compare only stable numeric versions; unknown or preview builds require review.
 * @param installed - Observed runtime version.
 * @param candidate - Official stable release tag.
 * @param engine - Runtime version format.
 * @returns Whether the stable candidate is strictly newer.
 */
export function isNewEngineVersion(installed: string, candidate: string, engine: keyof typeof releases): boolean {
  const pattern = engine === 'llama' ? /^b(\d{1,8})$/u : /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/u
  const current = pattern.exec(installed)
  const next = pattern.exec(candidate)
  if (!current || !next) return false
  for (let index = 1; index < next.length; index++) {
    const delta = Number(next[index]) - Number(current[index])
    if (delta !== 0) return delta > 0
  }
  return false
}

async function readObject(url: string, fetcher: typeof fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(url, {
    redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { accept: 'application/json' },
  })
  if (!response.ok || response.body === null) throw new Error('Engine release metadata unavailable')
  const reader = response.body.getReader()
  let bytes = 0
  let body = ''
  const decoder = new TextDecoder()
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 1_048_576) throw new Error('Engine release metadata too large')
      body += decoder.decode(part.value, { stream: true })
    }
    body += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  const value: unknown = JSON.parse(body)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid engine release metadata')
  return value as Record<string, unknown>
}

/** Read-only stable-release discovery; never downloads or executes installers.
 * @param engine - Fixed official upstream source.
 * @param installed - Current runtime or pinned manifest version.
 * @param fetcher - Injectable bounded transport.
 * @returns Valid newer release tag or undefined.
 */
export async function discoverEngineUpdate(engine: keyof typeof releases, installed: string, fetcher = fetch): Promise<string | undefined> {
  const row = await readObject(releases[engine], fetcher)
  const tag = engine === 'llama' ? await stableLlamaBuild(row, fetcher) : row['tag_name']
  if (row['draft'] !== false || row['prerelease'] !== false || typeof tag !== 'string'
    || !isNewEngineVersion(installed, tag, engine)) return undefined
  // Stable semantic releases point to a build archive tagged prerelease.
  // Only follow the digest-verified stable marker, never arbitrary nightly builds.
  if (engine === 'llama' && row['tag_name'] !== tag) {
    const build = await readObject('https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/' + tag, fetcher)
    if (stableLlamaAssets(tag, build, 'cpu') === undefined) return undefined
  }
  return tag
}

/** Periodic Host-owned maintenance: existing signed Strata updater plus read-only
 * Ollama/llama.cpp release discovery. Never replace an external or pinned binary.
 * @param idle - Conservative local lifecycle guard.
 * @param report - Receives validated version notices for Host diagnostics.
 * @param paths - Managed runtime paths for optional isolated staging.
 * @returns Cleanup callback for the owning Host effect.
 */
export function startEngineMaintenance(idle: () => Promise<boolean>, report: (message: string) => void, paths?: LocalModelPaths): () => void {
  if (process.env['PHOENIX_LOCAL_ENGINE_MAINTENANCE'] === '0') return () => undefined
  let disposed = false
  let running = false
  let lastCheck: number | undefined
  const tick = async (): Promise<void> => {
    if (disposed || running) return
    running = true
    try {
      if (!await idle() || disposed) return
      refreshStrataFeedIfDue()
      if (lastCheck !== undefined && Date.now() - lastCheck < sixHours) return
      lastCheck = Date.now()
      const manifest = getRuntimeManifest(process.platform, process.arch)
      const ollama = async (): Promise<void> => {
        const data = await readObject('http://127.0.0.1:11434/api/version', fetch)
        const version = data['version']
        if (typeof version !== 'string' || disposed) return
        const next = await discoverEngineUpdate('ollama', version)
        if (next !== undefined && !disposed) report(`Ollama stable update available: ${version} -> ${next}; use the official updater.`)
      }
      const llama = async (): Promise<void> => {
        if (manifest === undefined || disposed) return
        const next = await discoverEngineUpdate('llama', manifest.version)
        if (next === undefined || disposed) return
        report(`llama.cpp stable update available: ${manifest.version} -> ${next}; verified runtime promotion required.`)
        const backend = process.env['PHOENIX_STAGE_LLAMA_BACKEND']
        if (paths === undefined || (backend !== 'cpu' && backend !== 'cuda' && backend !== 'vulkan') || !await idle() || disposed) return
        const build = await readObject('https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/' + next, fetch)
        const assets = stableLlamaAssets(next, build, backend)
        if (assets === undefined || disposed || !await idle()) return
        try {
          const state = await stageLlamaCandidate(paths, next, backend, assets)
          if (!disposed) report(`llama.cpp ${next} ${backend}: ${state}; no runtime replacement.`)
        } catch { if (!disposed) report('llama.cpp candidate staging failed safely; existing runtime unchanged.') }
      }
      await Promise.allSettled([ollama(), llama()])
    } catch { /* offline or busy: preserve all current runtimes */ }
    finally { running = false }
  }
  const initial = setTimeout(() => { void tick() }, 60_000)
  const interval = setInterval(() => { void tick() }, intervalMs)
  initial.unref(); interval.unref()
  return () => { disposed = true; clearTimeout(initial); clearInterval(interval) }
}
