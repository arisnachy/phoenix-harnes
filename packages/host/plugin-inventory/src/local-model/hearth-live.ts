import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { LocalModelCatalogEntry } from './types.js'
import { NativeOllamaChatError } from './ollama-native-chat.js'

/** Explicit private loopback bridge; never route to a remote URL or another model. */
export interface HearthLiveRoute {
  vision?: boolean
  parked?: boolean
  port: number
  key: string
  modelTag: string
  context: number
}
const unavailable = (): NativeOllamaChatError => new NativeOllamaChatError(
  'Hearth: el motor persistente no está preparado o su identidad no es válida. No se cambió de motor automáticamente.',
  503, 'hearth_live_unavailable',
)

/** Read the opt-in configuration written by the qualified live service. */
export async function readHearthLiveRoute(model: LocalModelCatalogEntry | undefined): Promise<HearthLiveRoute | undefined> {
  const config = process.env['PHOENIX_LOCAL_HEARTH_CONFIG']
  if (config === undefined || model?.backend !== 'ollama') return undefined
  if (!isAbsolute(config)) throw unavailable()
  try {
    const info = await lstat(config)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw unavailable()
    const value = JSON.parse(await readFile(config, 'utf8')) as Partial<HearthLiveRoute> & { schema?: number } | null
    if (value === null || value.schema !== 1 || typeof value.modelTag !== 'string'
      || typeof value.port !== 'number' || !Number.isSafeInteger(value.port) || value.port < 1024 || value.port > 65535
      || value.port === 17842 || value.port === 11434
      || typeof value.key !== 'string' || !/^[a-f0-9]{64}$/u.test(value.key)
      || typeof value.context !== 'number' || !Number.isSafeInteger(value.context) || value.context < 4096
      || value.context > 1048576) throw unavailable()
    if (value.modelTag !== model.ollamaModel) return undefined
    if (model.nativeContextWindow !== undefined && value.context > model.nativeContextWindow) throw unavailable()
    return { port: value.port, key: value.key, modelTag: value.modelTag, context: value.context }
  } catch { throw unavailable() }
}

/** Verify the live model and actual qualified context, not just a config file. */
export async function verifyHearthLive(route: HearthLiveRoute, signal: AbortSignal): Promise<void> {
  try {
    const res = await fetch('http://127.0.0.1:' + String(route.port) + '/health', {
      headers: { authorization: 'Bearer ' + route.key },
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    if (!res.ok) { await res.body?.cancel(); throw unavailable() }
    const status = await res.json() as {
      schema?: number
      ready?: boolean
      modelTag?: string
      context?: number
      prefixTokens?: number
      onDemand?: boolean
      parked?: boolean
      vision?: boolean
    } | null
    if (status?.schema !== 1 || status.ready !== true || status.modelTag !== route.modelTag
      || status.context !== route.context || typeof status.prefixTokens !== 'number'
      || !Number.isSafeInteger(status.prefixTokens) || status.prefixTokens < (status.onDemand === true ? 0 : 1)
      || status.prefixTokens >= route.context) throw unavailable()
    if (status.parked === true) route.parked = true
    if (status.vision === true) route.vision = true
  } catch { throw unavailable() }
}

/** Automatic acceleration is optional until the first inference dispatch.
 * Explicitly pinned routes retain their strict identity checks. */
export async function readyHearthRoute(
  model: LocalModelCatalogEntry | undefined, signal: AbortSignal,
): Promise<HearthLiveRoute | undefined> {
  const managed = process.env['PHOENIX_LOCAL_HEARTH_MODEL']
  if (managed && model?.id !== managed) return undefined
  try {
    const route = await readHearthLiveRoute(model)
    if (route) await verifyHearthLive(route, signal)
    return route
  } catch (error) {
    if (!managed || signal.aborted) throw error
    return undefined
  }
}

/** Relay the original chat body, including all tool schemas and messages. */
export function requestHearthLive(route: HearthLiveRoute, body: Uint8Array<ArrayBuffer>, adaptive: boolean, signal: AbortSignal,
  thinking?: boolean | string | null): Promise<Response> {
  // Keep the selected desktop reasoning mode when bypassing Ollama.
  if (thinking != null) {
    const wire = JSON.parse(new TextDecoder().decode(body)) as {
      chat_template_kwargs?: Record<string, unknown>
      reasoning_effort?: string
    }
    wire.chat_template_kwargs = { ...wire.chat_template_kwargs, enable_thinking: thinking !== false }
    if (typeof thinking === 'string') wire.reasoning_effort = thinking
    body = new TextEncoder().encode(JSON.stringify(wire))
  }
  return fetch('http://127.0.0.1:' + String(route.port) + '/v1/chat/completions', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: 'Bearer ' + route.key, 'content-type': 'application/json',
      ...(adaptive ? { 'x-phoenix-local-adaptive-output': '1' } : {}) }, body,
  })
}

/** Release only our idle native model. Older bridges can decline without blocking selection. */
export async function parkManagedHearth(model: LocalModelCatalogEntry | undefined): Promise<void> {
  if (!model || model.id !== process.env['PHOENIX_LOCAL_HEARTH_MODEL']) return
  try {
    const signal = AbortSignal.timeout(15000)
    const route = await readyHearthRoute(model, signal)
    if (!route) return
    const res = await fetch('http://127.0.0.1:' + String(route.port) + '/park', {
      method: 'POST', headers: { authorization: 'Bearer ' + route.key }, redirect: 'error', signal,
    })
    await res.body?.cancel()
  } catch { /* A stale bridge must not prevent moving to a different model. */ }
}
