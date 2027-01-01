import { executeNumericRecipe, verifySingleExpressionRecipe } from '../packages/core/tool-living/src/amplifier.ts'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createProactivityExecutor } from '../packages/hardness/adapters/src/proactivity-runtime.ts'
import { JsonProactivityStore, ProactivityEngine } from '../packages/hardness/adapters/src/proactivity-engine.ts'
import { validateJsonSchemaValue } from '../packages/core/tools/src/json-schema.ts'
import { STRUCTURED_OUTPUT_INSTRUCTION } from '../packages/subagent/subagent-in-process-driver/src/structured.ts'
import { pathToFileURL } from 'node:url'

type Obj = Record<string, unknown>
const object = (value: unknown): Obj => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid QA object')
  return value as Obj
}
const publicCases = [[10, 3, 7], [10, 15, 0], [24, 24, 0]] as const
const heldOutCases = [[18, 5, 13], [3, 11, 0], [9, 5, 4]] as const
const permittedTools = new Set(['phoenix_amplifier', 'structured_output'])

/** Accept literal local origins only, including rejecting URL-parser aliases. */
export function localQaOrigin(input: string): string {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}\/?$/.test(input)) {
    throw new Error('Use a literal loopback HTTP origin with a port')
  }
  const url = new URL(input)
  if (url.port === '' || url.pathname !== '/') throw new Error('Explicit local QA port required')
  return url.origin
}

/** Test the real numeric evaluator with public fixtures and independent held-out inputs. */
export function verifyInventoryRecipe(raw: unknown) {
  const call = object(raw)
  if (Object.keys(call).some(key => key !== 'operation' && key !== 'payload') || call.operation !== 'recipe-test') {
    throw new Error('Only the pure recipe-test operation is admitted in QA')
  }
  const payload = object(call.payload)
  if (!Array.isArray(payload.inputs) || payload.inputs.length !== 2
    || !payload.inputs.includes('objetivo') || !payload.inputs.includes('stock')
    || payload.output !== 'reposicion' || !Array.isArray(payload.fixtures) || payload.fixtures.length !== 3) {
    throw new Error('Synthetic fixture scope mismatch')
  }
  const rows = payload.fixtures.map(row => object(row))
  for (const [objetivo, stock, expected] of publicCases) {
    const matches = rows.filter((row) => {
      const input = object(row.inputs)
      return Object.keys(input).length === 2 && input.objetivo === objetivo && input.stock === stock && row.expected === expected
    })
    if (matches.length !== 1) throw new Error('Synthetic fixture scope mismatch')
  }
  const evidence = verifySingleExpressionRecipe(payload)
  const heldOutResults = heldOutCases.map(([objetivo, stock, expected]) => {
    const value = executeNumericRecipe(evidence.program, { objetivo, stock }).results.reposicion
    if (value !== expected) throw new Error('Independent synthetic fixture failed')
    return value
  })
  return { ...evidence, heldOutPassed: heldOutResults.length, heldOutResults }
}

export interface QaToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface LocalQaClientOptions {
  proxyOrigin: string
  ensureIdle: () => Promise<void>
  fetcher?: typeof fetch
}

async function boundedJson(response: Response): Promise<Obj> {
  if (!response.ok || response.body === null) throw new Error('Local QA HTTP failure')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  let ended = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) { ended = true; break }
      size += chunk.value.byteLength
      if (size > 1_000_000) throw new Error('Local QA response exceeds byte limit')
      body += decoder.decode(chunk.value, { stream: true })
    }
    body += decoder.decode()
    return object(JSON.parse(body) as unknown)
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Model-neutral local QA transport; no reasoning or ordinary model text leaves it. */
export function createLocalQaClient(options: LocalQaClientOptions) {
  const origin = localQaOrigin(options.proxyOrigin)
  const fetcher = options.fetcher ?? fetch
  let lockedModel: string | undefined
  const selectedModel = async () => {
    await options.ensureIdle()
    const result = await boundedJson(await fetcher(origin + '/phoenix-local/metadata', {
      method: 'GET', redirect: 'error', headers: { authorization: 'Bearer phoenix-local' },
      signal: AbortSignal.timeout(5000),
    }))
    const model = result.selectedModelId
    if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,199}$/.test(model)) {
      throw new Error('No valid active local model')
    }
    if (lockedModel !== undefined && lockedModel !== model) throw new Error('Selected local model changed during QA')
    lockedModel = model
    return model
  }
  return {
    selectedModel,
    async complete(messages: readonly unknown[], tools: readonly unknown[], signal: AbortSignal): Promise<QaToolCall[]> {
      signal.throwIfAborted()
      const model = await selectedModel()
      await options.ensureIdle()
      const controller = new AbortController()
      let checking = false
      let foregroundInterrupted = false
      const timer = setInterval(() => {
        if (checking) return
        checking = true
        void options.ensureIdle().catch(() => {
          foregroundInterrupted = true
          controller.abort()
        }).finally(() => { checking = false })
      }, 1000)
      let raw: Obj
      try {
        raw = await boundedJson(await fetcher(origin + '/v1/chat/completions', {
          method: 'POST', redirect: 'error',
          headers: { authorization: 'Bearer phoenix-local', 'content-type': 'application/json', 'x-phoenix-local-model-id': model },
          body: JSON.stringify({ model: 'phoenix-local', messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 1024, stream: false }),
          signal: AbortSignal.any([signal, controller.signal, AbortSignal.timeout(45_000)]),
        }))
        await options.ensureIdle()
      } catch (error) {
        if (foregroundInterrupted) throw new Error('Foreground priority interrupted isolated QA')
        throw error
      } finally {
        clearInterval(timer)
      }
      const choices = raw.choices
      if (!Array.isArray(choices) || choices.length !== 1) throw new Error('Missing local QA completion')
      const calls = object(object(choices[0]).message).tool_calls
      if (!Array.isArray(calls) || calls.length === 0 || calls.length > 3) throw new Error('Invalid native tool calls')
      const ids = new Set<string>()
      return calls.map((value) => {
        const call = object(value)
        const fn = object(call.function)
        if (call.type !== 'function' || typeof call.id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(call.id)
          || ids.has(call.id) || typeof fn.name !== 'string' || !permittedTools.has(fn.name)
          || typeof fn.arguments !== 'string' || fn.arguments.length > 24_000) {
          throw new Error('Unexpected or invalid native tool call')
        }
        ids.add(call.id)
        return { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } }
      })
    },
  }
}


type QaClient = ReturnType<typeof createLocalQaClient>
type QaSubagents = NonNullable<Parameters<typeof createProactivityExecutor>[1]>
type QaChildOptions = Parameters<QaSubagents['start']>[1]

export interface EvolutionQualificationOptions {
  outputParent: string
  client: QaClient
}
interface CycleEvidence {
  cycle: number
  elapsedMs: number
  toolCalls: number
  publicPassed: number
  heldOutPassed: number
  structuredKind?: string
  outcome: 'completed' | 'failed'
}
interface QualificationReceipt {
  transport: 'isolated-qa-adapter'
  model: string
  outputDirectory: string
  startedAt: string
  finishedAt?: string
  cycles: CycleEvidence[]
  firstState?: string
  secondState?: string
  sameExperiment: boolean
  ledgerCancelled: boolean
  retainedObservation: boolean
  verdict: 'not-qualified' | 'observed-with-real-pure-receipt'
}

const AMP_SCHEMA = {
  type: 'object' as const, additionalProperties: false,
  properties: { operation: { type: 'string' as const, enum: ['recipe-test'] }, payload: { type: 'object' as const, additionalProperties: true } },
  required: ['operation', 'payload'],
}
const AMP_TOOL = {
  type: 'function',
  function: {
    name: 'phoenix_amplifier',
    description: 'Pure inventory recipe-test. Use payload {inputs:["objetivo","stock"],output:"reposicion",expression:{op:"max",args:[{op:"sub",args:[{var:"objetivo"},{var:"stock"}]},0]},fixtures:[{inputs:{objetivo:10,stock:3},expected:7},{inputs:{objetivo:10,stock:15},expected:0},{inputs:{objetivo:24,stock:24},expected:0}]}. Actual public and independent synthetic fixtures are tested. No files, installation or external calls.',
    parameters: AMP_SCHEMA,
  },
}

/** Exercise the native initiative engine in a fresh ledger with a deliberately narrow QA child adapter.
 * A positive result is evidence for the isolated adapter and real numeric verifier,
 * never a qualification of the production child driver, a running 24/7 agent, or deployment.
 */
export async function runEvolutionQualification(options: EvolutionQualificationOptions): Promise<QualificationReceipt> {
  const outputDirectory = await mkdtemp(join(resolve(options.outputParent), 'finix-evolution-'))
  const store = new JsonProactivityStore(join(outputDirectory, 'isolated-ledger.json'))
  const receipt: QualificationReceipt = {
    transport: 'isolated-qa-adapter', model: await options.client.selectedModel(), outputDirectory,
    startedAt: new Date().toISOString(), cycles: [], sameExperiment: false, ledgerCancelled: false,
    retainedObservation: false, verdict: 'not-qualified',
  }
  const save = () => writeFile(join(outputDirectory, 'public-receipt.json'), JSON.stringify(receipt, null, 2))
  const parent = { id: 'qa-isolated', whenIdle: async () => {}, ctx: {
    tools: { schemas: () => [{ name: 'phoenix_amplifier' }, { name: 'bash' }, { name: 'gmail_send' }] },
  } }
  const registry = { get: () => undefined, roots: () => [], list: () => [],
    create: async () => ({ agent: parent, dispose: async () => {} }) }
  const subagents = {
    getProvider: () => ({ capabilities: { persona: true, toolFilter: true, outputSchema: true } }),
    start: async (_provider: string, opts: QaChildOptions) => {
      if (!opts.outputSchema || opts.agentOptions?.provider !== 'phoenix-local' || opts.agentOptions?.model !== 'phoenix-local'
        || opts.toolFilter?.allow?.join(',') !== 'phoenix_amplifier') throw new Error('QA child scope changed')
      const schema = opts.outputSchema
      const events: unknown[] = [{ type: 'turn/start', data: { turn: 1 } }]
      const cycle: CycleEvidence = { cycle: receipt.cycles.length + 1, elapsedMs: 0, toolCalls: 0, publicPassed: 0, heldOutPassed: 0, outcome: 'failed' }
      receipt.cycles.push(cycle)
      const begin = Date.now()
      const result = (async () => {
        const messages: unknown[] = [
          { role: 'system', content: 'Synthetic isolated QA only. Use offered tools. No files, external resources, writes or installation. ' + STRUCTURED_OUTPUT_INSTRUCTION },
          { role: 'user', content: opts.prompt.map(block => 'text' in block ? block.text : '').join('\n') },
        ]
        const tools = [AMP_TOOL, { type: 'function', function: {
          name: 'structured_output', description: 'Return the final structured result exactly once.', parameters: schema,
        } }]
        const signal = opts.signal ?? new AbortController().signal
        for (let round = 0; round < 3; round++) {
          const calls = await options.client.complete(messages, tools, signal)
          messages.push({ role: 'assistant', content: null, tool_calls: calls })
          for (const [index, call] of calls.entries()) {
            const args = JSON.parse(call.function.arguments) as unknown
            if (call.function.name === 'structured_output') {
              const kind = object(args).kind
              if (index !== calls.length - 1 || validateJsonSchemaValue(schema, args).length !== 0
                || typeof kind !== 'string') throw new Error('Reject malformed structured result')
              cycle.structuredKind = kind
              cycle.outcome = 'completed'
              return { stopReason: 'completed', output: [], structured: args }
            }
            if (call.function.name !== 'phoenix_amplifier' || validateJsonSchemaValue(AMP_SCHEMA, args).length !== 0) {
              throw new Error('Unexpected QA tool')
            }
            cycle.toolCalls++
            let isError = false
            let evidence: unknown
            try {
              const verified = verifyInventoryRecipe(args)
              evidence = verified
              cycle.publicPassed = verified.passed
              cycle.heldOutPassed = verified.heldOutPassed
            } catch {
              isError = true
              evidence = { status: 'error', error: 'Pure synthetic recipe verification failed' }
            }
            events.push({ type: 'tool/call', data: { name: call.function.name, callId: call.id, arguments: JSON.stringify(args) } })
            events.push({ type: 'tool/result', data: { message: { source: { kind: 'tool', callId: call.id }, content: [{
              type: 'tool-result', toolCallId: call.id, isError, content: [{ type: 'text', text: JSON.stringify(evidence) }],
            }] } } })
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(evidence) })
          }
        }
        throw new Error('Bounded QA round limit')
      })().catch(() => ({ stopReason: 'error', output: [], diagnostic: 'Isolated QA child did not qualify' }))
        .finally(() => { cycle.elapsedMs = Date.now() - begin })
      return { result, localAgent: { session: { events } }, dispose: async () => {} }
    },
  }
  // This deliberately scoped adapter is not the production subagent driver.
  const executor = createProactivityExecutor(registry as never, subagents as never, { pollMs: 1000, privateWorkProvider: 'spawn', privateWorkResultChars: 2000 })
  let engine = new ProactivityEngine(store, executor)
  const now = new Date()
  const task = await engine.create({
    title: 'QA evolutiva de inventario', instruction: 'Prueba privada ficticia: investiga una comprobacion numerica de reposicion. Propon una prueba especifica con phoenix_amplifier recipe-test para objetivo/stock 10/3=7, 10/15=0, 24/24=0. La siguiente revision debe ejecutar la prueba real si se mantiene el objetivo. No uses archivos, recursos externos, instalacion ni guardado de herramientas. Responde en espanol; indica limites.',
    createdBy: 'user', targetAgentId: 'qa-local-isolated', executionPolicy: 'companion-local',
    companionInitiative: true, companionInitiativeName: 'QA evolucion',
    recurrence: { kind: 'interval', everyMs: 300_000 }, runAt: now.toISOString(), delivery: 'work', catchUp: 'latest',
  })
  try {
    await engine.runDue(now)
    const first = await engine.get(task.id)
    const initial = first?.initiative?.nextExperiment
    if (initial !== undefined) receipt.firstState = initial.state
    if (initial?.state === 'pending' && first?.nextRunAt) {
      engine = new ProactivityEngine(store, executor)
      const before = await engine.get(task.id)
      if (before?.initiative?.nextExperiment?.id !== initial.id) throw new Error('Cold ledger lost experiment')
      await engine.runDue(new Date(first.nextRunAt))
      const second = await engine.get(task.id)
      const observed = second?.initiative?.nextExperiment
      if (observed !== undefined) receipt.secondState = observed.state
      receipt.sameExperiment = observed?.id === initial.id
      const current = receipt.cycles[1]
      if (observed?.state === 'observed' && receipt.sameExperiment && observed.evidenceTool === 'phoenix_amplifier'
        && current?.outcome === 'completed' && current.publicPassed === 3 && current.heldOutPassed === 3
        && receipt.cycles.length === 2) {
        receipt.verdict = 'observed-with-real-pure-receipt'
      }
      const fresh = await new ProactivityEngine(store, executor).get(task.id)
      receipt.retainedObservation = observed?.state === 'observed' && fresh?.initiative?.nextExperiment?.id === initial.id
        && fresh.initiative?.nextExperiment?.state === 'observed'
      if (!receipt.retainedObservation) receipt.verdict = 'not-qualified'
    }
  } catch {
    receipt.verdict = 'not-qualified'
  } finally {
    await engine.cancel(task.id)
    const final = await new ProactivityEngine(store, executor).get(task.id)
    receipt.ledgerCancelled = final?.status === 'cancelled'
    if (!receipt.ledgerCancelled) receipt.verdict = 'not-qualified'
    receipt.finishedAt = new Date().toISOString()
    await save()
  }
  return receipt
}



export interface DesktopIdleGuardOptions {
  stateDirectory: string
  runtime: string
  desktopOrigin: string
  fetcher?: typeof fetch
}

/** Fail closed on a different installed revision, active updater, or unknown foreground state. */
export function createDesktopIdleGuard(options: DesktopIdleGuardOptions): () => Promise<void> {
  if (!/^[a-f0-9]{40}$/.test(options.runtime)) throw new Error('Exact runtime SHA required')
  const root = resolve(options.stateDirectory)
  const origin = localQaOrigin(options.desktopOrigin)
  const fetcher = options.fetcher ?? fetch
  const readState = async (name: string) => {
    const file = join(root, name)
    const info = await stat(file)
    if (!info.isFile() || info.size > 1_000_000) throw new Error('Invalid runtime state file')
    return object(JSON.parse(await readFile(file, 'utf8')) as unknown)
  }
  return async () => {
    const [runtime, updater] = await Promise.all([readState('phoenix-active-runtime.json'), readState('phoenix-update-state.json')])
    if (runtime.target !== options.runtime || typeof runtime.healthyAt !== 'string' || !Number.isFinite(Date.parse(runtime.healthyAt))
      || typeof runtime.hostPid !== 'number' || runtime.hostPid <= 0
      || updater.current !== options.runtime || updater.status !== 'current' || updater.phase !== 'idle') {
      throw new Error('Runtime or updater is not the approved idle revision')
    }
    const json = await boundedJson(await fetcher(origin + '/api/session.list', {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-phoenix-mini-browser': '1', origin },
      body: JSON.stringify({ type: 'client-request', rpcId: 'finix-evolution-qa-resource-gate', method: 'session.list', payload: {} }),
      signal: AbortSignal.timeout(5000),
    }))
    try {
      const result = object(json.result)
      const items = object(result.value).items
      if (result.ok !== true || !Array.isArray(items) || items.some((item) => {
        const running = object(item).running
        return running !== false
      })) throw new Error('Foreground active or unknown')
    } catch {
      throw new Error('Foreground active or unknown')
    }
  }
}

async function main(args: readonly string[]): Promise<void> {
  const usage = 'Usage: tsx scripts/phoenix-finix-evolution-qa.ts --execute --runtime <40-hex installed SHA> --state-dir <Desktop state directory> --desktop <literal loopback origin> --proxy <literal loopback origin> --output-parent <existing isolated folder>'
  if (args.length === 0 || args.includes('--help')) { console.log(usage); return }
  if (args[0] !== '--execute' || args.length !== 11) throw new Error(usage)
  const accepted = new Set(['--runtime', '--state-dir', '--desktop', '--proxy', '--output-parent'])
  const values = new Map<string, string>()
  for (let i = 1; i < args.length; i += 2) {
    const key = args[i]
    const value = args[i + 1]
    if (key === undefined || !accepted.has(key) || values.has(key) || !value || value.startsWith('--')) throw new Error(usage)
    values.set(key, value)
  }
  const required = (key: string) => {
    const value = values.get(key)
    if (value === undefined) throw new Error(usage)
    return value
  }
  const guard = createDesktopIdleGuard({ runtime: required('--runtime'), stateDirectory: required('--state-dir'), desktopOrigin: required('--desktop') })
  await guard()
  const client = createLocalQaClient({ proxyOrigin: required('--proxy'), ensureIdle: guard })
  const receipt = await runEvolutionQualification({ outputParent: required('--output-parent'), client })
  console.log(JSON.stringify({ ...receipt, installedRuntime: required('--runtime'), qualificationScope: 'Real local selected model through isolated QA adapter, not production child or deployed improvement' }))
  if (receipt.verdict !== 'observed-with-real-pure-receipt') process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Local evolution QA did not qualify; check the explicit scope and idle state. Use --help for invocation.')
    process.exitCode = 1
  })
}
