import type { LocalContextCalibration, LocalModelCatalogEntry, LocalToolCalibration } from './types.js'
import { comparableOllamaTag, type OllamaDiscoveredModel } from './catalog.js'

const GiB = 1024 ** 3
const LEVELS = [4, 16, 64, 128, 256, 512] as const
type Resident = Pick<OllamaDiscoveredModel, 'residentBytes' | 'residentVramBytes' | 'residentContextWindow'>
type Fixture = { type: 'function'; function: { name: string; description: string; parameters: { type: 'object'; properties: { query: { type: 'string' } }; required: string[]; additionalProperties: false } } }

interface ToolCalibrationIo {
  freeMemory(): number
  residency(signal: AbortSignal): Promise<Map<string, Resident>>
  call(tag: string, context: number, prompt: string, tools: readonly Fixture[], signal: AbortSignal): Promise<unknown>
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/** Validate a durable synthetic-tool benchmark; never infer certification from count alone.
 * @param value - Untrusted saved result.
 * @returns Whether the result has a consistent measured prefix.
 */
export function isToolCalibration(value: unknown): value is LocalToolCalibration {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Partial<LocalToolCalibration>
  if (!['attempted', 'completed', 'unsupported'].includes(p.status ?? '') || typeof p.checkedAt !== 'string'
    || !Number.isFinite(Date.parse(p.checkedAt)) || !count(p.maxTools) || !count(p.maxSchemaChars)
    || !Array.isArray(p.levels) || p.levels.length > LEVELS.length) return false
  if (!p.levels.every((level: unknown, i) => {
    if (typeof level !== 'object' || level === null) return false
    const l = level as Partial<LocalToolCalibration['levels'][number]>
    return l.count === LEVELS[i] && l.total === 4
      && count(l.passed) && l.passed <= l.total && count(l.promptTokens)
      && count(l.schemaChars) && count(l.elapsedMs)
  })) return false
  let maxTools = 0, maxSchemaChars = 0
  for (const level of p.levels) {
    if (level.passed !== level.total || level.promptTokens === 0 || level.schemaChars === 0) break
    maxTools = level.count
    maxSchemaChars = level.schemaChars
  }
  return p.maxTools === maxTools && p.maxSchemaChars === maxSchemaChars
    && (p.status === 'completed' || (p.levels.length === 0 && maxTools === 0))
}

/** Create a persisted one-time attempt marker before any inference.
 * @returns Empty benchmark receipt.
 */
export function attemptedToolCalibration(): LocalToolCalibration {
  return { status: 'attempted', maxTools: 0, maxSchemaChars: 0, levels: [], checkedAt: new Date().toISOString() }
}

function fixture(name: string, description: string): Fixture {
  return { type: 'function', function: { name, description, parameters: { type: 'object',
    properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } } }
}

const cases = [
  { prompt: 'Busca noticias actuales de Santiago. Usa la herramienta y pasa exactamente Santiago como query.', name: 'buscar_noticias', query: 'Santiago' },
  { prompt: 'Lee el contenido del archivo informe.txt. Pasa exactamente informe.txt como query.', name: 'leer_archivo', query: 'informe.txt' },
  { prompt: 'Consulta el clima actual de Santo Domingo. Pasa exactamente Santo Domingo como query.', name: 'consultar_clima', query: 'Santo Domingo' },
  { prompt: 'Responde exactamente SIN_HERRAMIENTA sin llamar ninguna herramienta.', name: '', query: '' },
] as const

/** Produce a rotated synthetic catalog with near-neighbor distractors.
 * @param size - Number of definitions.
 * @param rotation - Deterministic position offset.
 * @returns Synthetic tools; none have execution callbacks.
 */
export function calibrationFixtures(size: number, rotation: number): Fixture[] {
  const tools = [fixture('buscar_noticias', 'Buscar noticias actuales por lugar'),
    fixture('leer_archivo', 'Leer el contenido de un archivo por nombre exacto'),
    fixture('consultar_clima', 'Consultar el clima actual de una ciudad')]
  const distractors = ['buscar_noticias_archivo', 'leer_archivo_metadatos', 'consultar_clima_historico',
    'consultar_correo', 'consultar_calendario', 'consultar_estadisticas']
  const descriptions = ['Consultar titulares archivados, no actuales', 'Consultar metadatos sin leer contenido',
    'Consultar clima histórico, no actual', 'Consultar correo archivado', 'Consultar calendario', 'Consultar estadísticas']
  for (let i = 0; i < size - 3; i++) {
    const j = i % distractors.length
    const name = distractors[j]
    if (name === undefined) throw new Error('Missing synthetic calibration distractor')
    tools.push(fixture(name + '_' + String(i), descriptions[j] ?? 'Consultar registros'))
  }
  const offset = rotation % tools.length
  return [...tools.slice(offset), ...tools.slice(0, offset)]
}

/** Check selection and exact arguments (or appropriate abstention), not just parseability.
 * @param result - Local Ollama chat response.
 * @param expectedName - Expected synthetic tool or empty for abstention.
 * @param expectedQuery - Exact argument.
 * @returns Validated observation.
 */
export function scoreToolCalibration(result: unknown, expectedName: string, expectedQuery: string): { correct: boolean; tokens: number } {
  if (typeof result !== 'object' || result === null) return { correct: false, tokens: 0 }
  const r = result as { done?: unknown; prompt_eval_count?: unknown; message?: { content?: unknown; tool_calls?: unknown } }
  const tokens = count(r.prompt_eval_count) ? r.prompt_eval_count : 0
  if (r.done !== true || tokens === 0 || r.message === undefined) return { correct: false, tokens }
  const calls = r.message.tool_calls ?? []
  if (!Array.isArray(calls)) return { correct: false, tokens }
  if (expectedName === '') return { correct: calls.length === 0 && typeof r.message.content === 'string'
    && r.message.content.trim() === 'SIN_HERRAMIENTA', tokens }
  if (calls.length !== 1) return { correct: false, tokens }
  const entry: unknown = calls[0]
  const fn = typeof entry === 'object' && entry !== null && 'function' in entry
    && typeof entry.function === 'object' && entry.function !== null ? entry.function as { name?: unknown; arguments?: unknown } : undefined
  const args = fn?.arguments
  return { correct: fn?.name === expectedName && typeof args === 'object' && args !== null
    && !Array.isArray(args) && Object.keys(args).length === 1 && (args as { query?: unknown }).query === expectedQuery, tokens }
}

/** Benchmark local synthetic calls, increasing count only after all preceding cases pass.
 * @param model - Exact installed Ollama model.
 * @param profile - Previously measured safe allocation points.
 * @param signal - Exclusive manager cancellation.
 * @param io - Bounded local-only I/O.
 * @returns Persistable measured result; no real tools are executed.
 */
export async function runToolCalibration(
  model: LocalModelCatalogEntry, profile: LocalContextCalibration, signal: AbortSignal, io: ToolCalibrationIo,
): Promise<LocalToolCalibration> {
  const result = attemptedToolCalibration()
  if (model.backend !== 'ollama' || (model.capabilities !== undefined && !model.capabilities.includes('tools'))) return { ...result, status: 'unsupported' }
  result.status = 'completed'
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)])
  const tag = comparableOllamaTag(model.ollamaModel)
  try {
    const residents = await io.residency(deadline)
    if ([...residents.keys()].some(name => name !== tag)) return result
    const resident = residents.get(tag)
    const reclaim = resident?.residentVramBytes === 0 ? resident.residentBytes ?? 0 : 0
    const free = io.freeMemory()
    // Reuse an exact, already resident safe allocation even above 64K. The
    // synthetic catalog does not need to resize a model just to test tools.
    const existing = resident === undefined ? undefined : profile.samples.find(s => s.context === resident.residentContextWindow
      && s.context <= profile.safeContext && (resident.residentBytes ?? 0) > 0)
    const safe = existing ?? profile.samples.filter(s => s.context <= Math.min(profile.safeContext, 65536)
      && s.vramBytes === 0 && Math.max(0, s.bytes - reclaim) * 1.15 <= free - 2 * GiB)
      .sort((a, b) => b.context - a.context)[0]
    if (safe === undefined || free < 2 * GiB) return result
    for (const n of LEVELS) {
      const started = Date.now()
      let passed = 0, promptTokens = 0, schemaChars = 0
      for (const [index, test] of cases.entries()) {
        deadline.throwIfAborted()
        const tools = calibrationFixtures(n, Math.floor(n * (index + 1) / 5))
        const chars = JSON.stringify(tools).length
        // Conservative budget before a synthetic request; leave output and framing.
        if (chars / 2 + 2048 > safe.context || io.freeMemory() < 2 * GiB) return result
        const live = await io.residency(deadline)
        if ([...live.keys()].some(name => name !== tag)) return result
        const response = await io.call(model.ollamaModel, safe.context, test.prompt, tools, deadline)
        const observation = scoreToolCalibration(response, test.name, test.query)
        promptTokens = Math.max(promptTokens, observation.tokens)
        schemaChars = Math.max(schemaChars, chars)
        if (observation.correct && observation.tokens + 1024 < safe.context) passed++
      }
      result.levels.push({ count: n, passed, total: cases.length, promptTokens, schemaChars, elapsedMs: Date.now() - started })
      if (passed !== cases.length) break
      result.maxTools = n
      result.maxSchemaChars = schemaChars
    }
  } catch {
    // Keep the successfully completed prefix; no retry on startup.
  }
  return result
}
