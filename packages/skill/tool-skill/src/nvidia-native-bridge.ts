/** Native NVIDIA tools, scoped by the existing PHOENIX tool registry. */
import type { Context } from '@phoenix-ai/cordis'
import { defineTool } from '@phoenix-ai/dsh-tools'
import { nvidiaChat, probeNvidiaService, readCuoptSolution, rerankNvidia, submitCuopt, type ServiceKind, type RerankInput } from './nvidia-services.ts'

const ENV = {
  retriever: 'PHOENIX_NVIDIA_RETRIEVER_ORIGIN',
  dynamo: 'PHOENIX_NVIDIA_DYNAMO_ORIGIN',
  tensorrt: 'PHOENIX_NVIDIA_TENSORRT_ORIGIN',
  cuopt: 'PHOENIX_NVIDIA_CUOPT_ORIGIN',
} as const
const kinds = ['retriever', 'dynamo', 'tensorrt', 'cuopt'] as const
const hints: Record<ServiceKind, string> = {
  retriever: 'Rank existing candidate passages by relevance; keep document references and validate evidence.',
  dynamo: 'Run a bounded local specialist inference request when the configured model is useful.',
  tensorrt: 'Run a bounded local specialist inference request through TensorRT-LLM.',
  cuopt: 'Solve an explicitly specified optimization problem; submission is not a solution.',
}

/** Resolve a configured owner-controlled origin.
 * @param kind - Service role.
 * @param env - Owner environment.
 * @returns Validated loopback origin, if enabled.
 */
export function nvidiaServiceOrigin(kind: ServiceKind, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.PHOENIX_NVIDIA_NATIVE_TOOLS !== '1') return undefined
  const value = env[ENV[kind]]
  if (!value) return undefined
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
    return url.origin
  } catch { return undefined }
}

function requestWithSignal(signal: AbortSignal): typeof fetch {
  return (url, init) => fetch(url, { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]), redirect: 'error' })
}

/** Discover configured services without sending conversation content.
 * @param env - Owner environment.
 * @param request - HTTP transport.
 * @returns Per-service reachability and usage guidance.
 */
export async function discoverNvidiaServices(env: NodeJS.ProcessEnv, request: typeof fetch) {
  return await Promise.all(kinds.map(async kind => {
    const origin = nvidiaServiceOrigin(kind, env)
    if (origin === undefined) return { kind, configured: false, reachable: false, whenToUse: hints[kind] }
    const status = await probeNvidiaService(kind, origin, request)
    return { kind, configured: true, reachable: status.reachable, elapsedMs: status.elapsedMs, whenToUse: hints[kind] }
  }))
}

function inputObject(value: string): Record<string, unknown> {
  if (value.length > 256_000) throw new Error('NVIDIA input exceeds limit')
  const data: unknown = JSON.parse(value)
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected an input JSON object')
  return data as Record<string, unknown>
}

// A single service call at a time avoids concurrent requests from multiple agents.
// This is not a GPU resource lease: only independently provisioned services may be enabled.
let busy = false
async function withService<T>(kind: ServiceKind, signal: AbortSignal, work: (origin: string, request: typeof fetch) => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const origin = nvidiaServiceOrigin(kind)
  if (origin === undefined) throw new Error('NVIDIA service disabled or not configured')
  if (busy) throw new Error('NVIDIA service busy; use existing tools or defer')
  busy = true
  try { return await work(origin, requestWithSignal(signal)) }
  finally { busy = false }
}

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const input = { type: 'string' as const, required: true as const, description: 'Bounded JSON object containing only task data authorized for the configured local service; no secrets or hidden context.' }

/** Register enabled capabilities in the scoped tool registry.
 * @param ctx - PHOENIX plugin context.
 */
export function registerNvidiaNativeTools(ctx: Context): void {
  if (process.env.PHOENIX_NVIDIA_NATIVE_TOOLS !== '1') return
  ctx.tools.register(defineTool({
    name: 'nvidia_discover',
    description: 'Discover owner-enabled NVIDIA local services, live reachability and when to use them. Call before selecting a NVIDIA capability; reachability is not proof of successful computation. Use ordinary PHOENIX tools if unavailable.',
    parameters: {},
    output,
    async execute(_args, execution) { return JSON.stringify(await discoverNvidiaServices(process.env, requestWithSignal(execution.signal))) },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Discover NVIDIA capabilities' }),
  }))
  if (nvidiaServiceOrigin('retriever')) ctx.tools.register(defineTool({
    name: 'nvidia_rerank',
    description: 'Rank candidate passages for research, document search or memory retrieval using an owner-configured local NeMo Retriever. Use when relevant passages already exist and need semantic relevance ranking. Do not send credentials or patient/private data without authorization. Returns indexes and logits, not verified facts.',
    parameters: { input_json: { ...input, description: 'JSON with model, query and passages (array of strings). Send minimum authorized content.' } },
    output,
    async execute(args, execution) {
      const data = inputObject(args.input_json)
      if (typeof data.model !== 'string' || typeof data.query !== 'string' || !Array.isArray(data.passages) || !data.passages.every(passage => typeof passage === 'string')) throw new Error('Invalid rerank input')
      const ranking = data as unknown as RerankInput
      return JSON.stringify(await withService('retriever', execution.signal, (origin, request) => rerankNvidia(origin, ranking, request)))
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Rank passages with NVIDIA' }),
  }))
  if (nvidiaServiceOrigin('dynamo') || nvidiaServiceOrigin('tensorrt')) ctx.tools.register(defineTool({
    name: 'nvidia_specialist_inference',
    description: 'Use an owner-configured local Dynamo or TensorRT-LLM inference service for a bounded specialist task, not as a replacement for the selected main model. Check availability first; provide only authorized task text and independently verify the output.',
    parameters: {
      backend: { type: 'string', required: true, enum: ['dynamo', 'tensorrt'] as const },
      input_json: { ...input, description: 'JSON containing model, prompt and optional maxTokens (1–2048).' },
    },
    output,
    async execute(args, execution) {
      if (args.backend !== 'dynamo' && args.backend !== 'tensorrt') throw new Error('Invalid backend')
      const data = inputObject(args.input_json)
      return JSON.stringify(await withService(args.backend, execution.signal, (origin, request) => nvidiaChat(origin, data, request)))
    },
    presentCall: () => ({ card: 'generic', kind: 'execute', title: 'NVIDIA specialist inference' }),
  }))
  // Submitting a solver job changes server state: require a distinct owner opt-in.
  if (nvidiaServiceOrigin('cuopt') && process.env.PHOENIX_NVIDIA_CUOPT_SUBMIT === '1') ctx.tools.register(defineTool({
    name: 'nvidia_optimize_submit',
    description: 'Submit an explicitly user-authorized mathematical optimization problem to configured local cuOpt. Use for scheduling, routing or allocation with known objectives and constraints. Never retry an ambiguous submission; a request ID is not a solution.',
    parameters: { input_json: input },
    output,
    async execute(args, execution) {
      if (process.env.PHOENIX_NVIDIA_CUOPT_SUBMIT !== '1') throw new Error('cuOpt submission disabled')
      const data = inputObject(args.input_json)
      return JSON.stringify(await withService('cuopt', execution.signal, (origin, request) => submitCuopt(origin, data, request)))
    },
    presentCall: () => ({ card: 'generic', kind: 'execute', title: 'Submit cuOpt optimization' }),
  }))
  if (nvidiaServiceOrigin('cuopt')) ctx.tools.register(defineTool({
    name: 'nvidia_optimize_result',
    description: 'Read a known cuOpt request ID once. Only solver-confirmed success is a solution; verify constraints before using it.',
    parameters: { request_id: { type: 'string', required: true } },
    output,
    async execute(args, execution) {
      const result = await withService('cuopt', execution.signal, (origin, request) => readCuoptSolution(origin, args.request_id, request))
      const text = JSON.stringify(result)
      if (text.length > 64_000) throw new Error('Solver result exceeds model tool output limit; use approved CLI file workflow')
      return text
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Read cuOpt solution' }),
  }))
}
