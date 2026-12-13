#!/usr/bin/env node
// Isolated native slot-persistence qualification. Never changes the live Host,
// executes tools, downloads a model, or uploads a prompt. Node >=22.19.
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile, mkdtemp, rm, stat, realpath, mkdir, rename } from 'node:fs/promises'
import { request } from 'node:http'
import { availableParallelism, freemem } from 'node:os'
import { memoryPlan, desktopCuda, cudaEnv } from './phoenix-hearth-hardware.mjs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { resolveLocalArtifact, artifactIdentity, estimateKv } from './phoenix-local-artifact.mjs'
import { preparePersistentPrefix } from './phoenix-cognitive-aot.mjs'
import { servePersistentPrefix } from './phoenix-cognitive-live.mjs'
import { compileKnownBlocks } from './phoenix-cognitive-authored-variants.mjs'

export function stableToolTemplate(template) {
  if (typeof template !== 'string') return template
  const loop = String.raw`    {%- for tool in tools %}
        {{- "\n" }}
        {{- tool | tojson }}
    {%- endfor %}`
  const end = String.raw`    {{- '<|im_end|>\n' }}
{%- else %}
    {%- if messages[0].role == 'system' %}`
  if (template.split(loop).length !== 2 || template.split(end).length !== 2
    || template.indexOf(end) < template.indexOf(loop)) return template
  // Only re-position definitions already present on this exact request. In
  // particular, never add a tool to a restricted browser stage or replay a
  // stale permission. Keep the native parser's complete tools array.
  const core = "['skill_search', 'system_runtime_inspect', 'tool_search']"
  const head = `    {%- set phoenix = namespace(count=0) %}
    {%- for tool in tools %}
        {%- if tool.function.name in ${core} %}
            {%- set phoenix.count = phoenix.count + 1 %}
        {%- endif %}
    {%- endfor %}
    {%- for tool in tools %}
        {%- if phoenix.count != 3 or tool.function.name in ${core} %}
            {{- "\\n" }}
            {{- tool | tojson }}
        {%- endif %}
    {%- endfor %}`
  const tail = `    {%- if phoenix.count == 3 and tools|length > 3 %}
        {{- "\\n\\nAdditional available functions:\\n<tools>" }}
        {%- for tool in tools %}
            {%- if tool.function.name not in ${core} %}
                {{- "\\n" }}
                {{- tool | tojson }}
            {%- endif %}
        {%- endfor %}
        {{- "\\n</tools>" }}
    {%- endif %}`
  return template.replace(loop, head).replace(end, tail + '\n' + end)
}

// Keep the native empty Instant marker when a generated reply becomes history.
// Never carry hidden reasoning into older turns. Unknown templates stay intact.
export function stableInstantTemplate(template) {
  if (typeof template !== 'string') return
  const marker = String.raw`{%- if loop.index0 > ns.last_query_index %}
            {{- '<|im_start|>' + message.role + '\n<think>\n' + reasoning_content + '\n</think>\n\n' + content }}
        {%- else %}
            {{- '<|im_start|>' + message.role + '\n' + content }}
        {%- endif %}`
  if (template.split(marker).length !== 2 || !template.includes("{{- '<think>\\n\\n</think>\\n\\n' }}")) return
  return template.replace(marker, marker.replace('{%- else %}',
    "{%- elif enable_thinking is defined and enable_thinking is false and not reasoning_content %}\n"
    + "            {{- '<|im_start|>' + message.role + '\\n<think>\\n\\n</think>\\n\\n' + content }}\n        {%- else %}"))
}

const run = promisify(execFile)
const sha = value => createHash('sha256').update(value).digest('hex')
async function fileSha(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(chunk)
  return hash.digest('hex')
}
const positive = value => Number.isSafeInteger(value) && value > 0

export function measuredDecodeThreads(profile, model, threads, parallelism) {
  return profile?.model === model && profile.threads === threads && positive(profile.decodeThreads)
    && profile.decodeThreads <= parallelism ? profile.decodeThreads : threads
}
const number = (value, name) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Missing or invalid evidence: ' + name)
  return value
}
const count = (value, name) => {
  const n = number(value, name)
  if (!Number.isSafeInteger(n)) throw new Error('Invalid token count: ' + name)
  return n
}

/** Preserve all message and tool definitions. Change only sampling and
 * transport for the controlled A/B test. No tools are dispatched. */
export function replayRequest(captured) {
  if (!captured || !Array.isArray(captured.messages) || captured.messages.length === 0
    || !captured.messages.some(m => m?.role === 'system' && typeof m.content === 'string' && m.content.length > 0)) {
    throw new Error('Expected a real full text chat request with system instructions')
  }
  // Generic text-chat qualification. Multimodal requests require separate
  // projector/encoder identity and native modality-specific evidence.
  if (captured.messages.some(m => m?.images !== undefined || m?.audio !== undefined)
    || captured.messages.some(m => typeof m?.content !== 'string' && m?.content !== null
    && !(Array.isArray(m?.content) && m.content.every(p => p?.type === 'text')))) {
    throw new Error('Use a text-only captured request for the initial qualification')
  }
  const { stream_options: _streamOptions, max_completion_tokens: _alternateLimit,
    n_predict: _nativeLimit, ...rest } = captured
  return { ...rest, model: 'phoenix-local', stream: false, temperature: 0, seed: 42,
    max_tokens: 32, n: 1, id_slot: 0, cache_prompt: true }
}

/** Model-agnostic capability evidence from the running native server.
 * Unknown or incompatible configurations never qualify for persistence. */
export function verifyRuntimeContext(props, models, requested) {
  const entry = Array.isArray(models?.data) && models.data.length === 1 ? models.data[0] : undefined
  const nativeContext = entry?.meta?.n_ctx_train
  const actualContext = props?.default_generation_settings?.n_ctx
  if (entry?.id !== 'phoenix-local' || props?.total_slots !== 1
    || !positive(nativeContext) || !positive(actualContext) || !positive(requested)
    || actualContext !== requested || actualContext > nativeContext) {
    throw new Error('Native model identity or context is unverified or incompatible')
  }
  return { nativeContext, actualContext, modelAlias: entry.id }
}

export function measureChat(result, elapsedMs, expectedTokens, context) {
  if (!result || result.error || !Array.isArray(result.choices) || result.choices.length !== 1) {
    throw new Error('Native chat did not return a single completed choice')
  }
  const t = result.timings
  const promptTokens = count(result.usage?.prompt_tokens, 'usage.prompt_tokens')
  const cached = count(t?.cache_n, 'cache_n')
  const evaluated = count(t?.prompt_n, 'prompt_n')
  const generated = count(result.usage?.completion_tokens, 'usage.completion_tokens')
  // The native template/tokenizer count may differ by one implicit BOS.
  if (Math.abs(promptTokens - expectedTokens) > 1 || cached + evaluated !== promptTokens
    || promptTokens + generated > context || result.truncated === true
    || result.choices[0]?.finish_reason === 'error') {
    throw new Error('Unverified complete prompt: tokenizer, usage, cache or context disagrees')
  }
  const message = result.choices[0]?.message
  if (!message || typeof message !== 'object' || generated === 0) throw new Error('No generated evidence')
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls.map(c => ({
    type: c.type, name: c.function?.name, arguments: c.function?.arguments,
  })) : []
  const outputHash = sha(JSON.stringify({ content: message.content, reasoning: message.reasoning_content,
    calls, finish: result.choices[0].finish_reason }))
  return { elapsedMs: number(elapsedMs, 'wall time'), promptTokens, cached, evaluated, generated,
    prefillMs: number(t?.prompt_ms, 'prompt_ms'), outputHash }
}

/** Require explicit runtime and model evidence before an isolated trial. */
export function speculativeTrialArgs(mode, help, metadata) {
  if (mode !== 'mtp' && mode !== 'ngram') throw new Error('Unknown speculative trial mode')
  const kind = mode === 'mtp' ? 'draft-mtp' : 'ngram-simple'
  if (!help.includes('--spec-type') || !help.includes(kind)) throw new Error('Runtime lacks ' + kind)
  if (mode === 'mtp') {
    const values = metadata.values
    const architecture = values['general.architecture']
    if (typeof architecture !== 'string' || !positive(values[architecture + '.nextn_predict_layers'])) {
      throw new Error('GGUF does not declare an embedded MTP head')
    }
  }
  return ['--spec-type', kind]
}

/** Decode evidence is measured by the native runtime, not wall time or prefill. */
export function speculativeMetrics(t) {
  const predicted = count(t?.predicted_n, 'predicted_n')
  const decodeMs = number(t?.predicted_ms, 'predicted_ms')
  const drafted = count(t?.draft_n ?? 0, 'draft_n')
  const accepted = count(t?.draft_n_accepted ?? 0, 'draft_n_accepted')
  if (predicted === 0 || decodeMs <= 0 || accepted > drafted || accepted > predicted) {
    throw new Error('Invalid native speculative counters')
  }
  return { predicted, decodeMs, tokensPerSecond: predicted * 1000 / decodeMs,
    drafted, accepted, acceptance: drafted > 0 ? accepted / drafted : null }
}

export function qualifySpeculative(baseline, candidate) {
  const speedup = candidate.decode.tokensPerSecond / baseline.decode.tokensPerSecond
  const sameOutput = baseline.outputHash === candidate.outputHash
  const samePrompt = baseline.promptTokens === candidate.promptTokens
  const passed = sameOutput && samePrompt && baseline.generated === candidate.generated
    && baseline.cached <= 1 && candidate.cached <= 1 && baseline.decode.drafted === 0
    && candidate.decode.accepted > 0 && baseline.decode.predicted >= 32
    && candidate.decode.predicted === baseline.decode.predicted && speedup >= 1.1
  return { speedup, sameOutput, samePrompt, passed }
}

/** Canonicalize identity metadata, not chat/tool order: the latter affects
 * model template semantics. The native rendered token digest is authoritative. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

export function snapshotIdentity(identity, rendered) {
  return sha(JSON.stringify(canonical({ schema: 1, identity, rendered })))
}

export function qualify(cold, restored) {
  const reuse = restored.cached / restored.promptTokens
  return { reuse, sameOutput: cold.outputHash === restored.outputHash,
    samePromptSize: cold.promptTokens === restored.promptTokens,
    speedupPrefill: restored.prefillMs > 0 ? cold.prefillMs / restored.prefillMs : null,
    passed: cold.cached <= 1 && cold.promptTokens === restored.promptTokens
      && reuse >= 0.95 && cold.outputHash === restored.outputHash
      && restored.prefillMs < cold.prefillMs }
}

/** Count the actual common prefix in the model's native token space. */
export function commonTokenPrefix(a, b) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/** A different-turn restore must outperform its own cold reference, not the
 * unrelated first turn. Only the measured common native prefix is reusable. */
export function qualifyDifferentTurn(cold, restored, common) {
  const reusable = Math.max(0, common - 1)
  const matched = Number.isSafeInteger(common) && common > 0 && common <= cold.promptTokens
  const reuse = matched ? restored.cached / common : 0
  const sameOutput = cold.outputHash === restored.outputHash
  return { commonTokens: common, reusedTokens: restored.cached, reuse,
    sameOutput, speedupPrefill: restored.prefillMs > 0 ? cold.prefillMs / restored.prefillMs : null,
    passed: matched && cold.cached <= 1 && cold.promptTokens === restored.promptTokens
      && restored.cached <= common + 1 && restored.cached >= Math.floor(reusable * 0.95)
      && common / cold.promptTokens >= 0.95
      && sameOutput && restored.prefillMs < cold.prefillMs }
}

async function freePort() {
  const server = createServer()
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok) })
  const port = server.address().port
  await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()))
  return port
}

// Unlike the implicit fetch header timeout, this transport has only our explicit
// diagnostic deadline. Never expose raw prompt, generated output or server logs.
function api(port, key, route, payload, signal) {
  return new Promise((ok, fail) => {
    const body = payload === undefined ? undefined : JSON.stringify(payload)
    const req = request({ hostname: '127.0.0.1', port, path: route,
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + key, ...(body === undefined ? {} : {
        'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
      }) }, signal }, res => {
      const parts = []
      let bytes = 0
      res.on('data', part => {
        bytes += part.length
        if (bytes > 16 * 1024 ** 2) { req.destroy(new Error('Native evidence response exceeded size limit')); return }
        parts.push(part)
      })
      res.on('error', fail)
      res.on('aborted', () => fail(new Error('Native evidence response aborted')))
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          fail(new Error('Native route ' + route + ' returned HTTP ' + res.statusCode)); return
        }
        try { ok(JSON.parse(Buffer.concat(parts).toString('utf8'))) }
        catch { fail(new Error('Invalid native JSON from ' + route)) }
      })
    })
    req.on('error', fail)
    req.end(body)
  })
}

const resolveTextArtifact = id => resolveLocalArtifact(id, undefined, undefined, { textOnly: true })

async function main() {
  const [exeArg, modelArg, captureArg, stateArg, contextArg, kv = 'f16',
    batchArg = '256', microArg = '128', threadArg = '8', gpuArg = '0', nextCaptureArg] = process.argv.slice(2)
  if (!exeArg || !modelArg || !captureArg || !stateArg || !contextArg) {
    throw new Error('Usage: node scripts/phoenix-cognitive-snapshot.mjs <llama-server> <GGUF|ollama:model:tag> <request.json> <private-local-state-dir> <model-specific-context> [f16|q8_0|q4_0] [batch] [ubatch] [threads] [gpu-layers] [second-real-request.json]')
  }
  const [context, batch, micro, threads, gpu] = [contextArg, batchArg, microArg, threadArg, gpuArg].map(Number)
  if (!positive(context) || context < 128 || context > 1048576 || !positive(batch)
    || !positive(micro) || micro > batch || !positive(threads) || !Number.isSafeInteger(gpu) || gpu < 0
    || !['f16', 'q8_0', 'q4_0'].includes(kv)) throw new Error('Invalid explicit lab configuration')

  const [exe, artifact, capture] = await Promise.all([
    realpath(resolve(exeArg)), resolveTextArtifact(modelArg), realpath(resolve(captureArg)),
  ])
  const model = artifact.path
  const arch = artifact.metadata.values['general.architecture']
  const declaredNative = artifact.metadata.values[arch + '.context_length']
  if (positive(declaredNative) && context > declaredNative) throw new Error('Requested context exceeds GGUF native context')
  // Explicitly report that Ollama overlays may differ from native Jinja.
  // A lab replay is not permission to migrate a model's original behavior.
  if (artifact.templateOrParameterOverlay) console.log(JSON.stringify({
    phase: 'compatibility-notice', originalBackendParity: 'unverified-ollama-template-or-parameters',
  }))
  if ((await stat(capture)).size > 16 * 1024 ** 2) throw new Error('Capture exceeds local lab limit')
  let captured
  try { captured = JSON.parse(await readFile(capture, 'utf8')) }
  catch { throw new Error('Cannot read valid captured request JSON') }
  const originalInput = replayRequest(captured)
  let input = originalInput
  const persistentAot = process.env.PHOENIX_COGNITIVE_AOT === '1'
  const live = process.env.PHOENIX_COGNITIVE_LIVE === '1'
  const speculativeTrial = process.env.PHOENIX_SPECULATIVE_TRIAL
  if (speculativeTrial !== undefined) {
    if (live || persistentAot || nextCaptureArg !== undefined || process.env.PHOENIX_COGNITIVE_COMPILE === '1') {
      throw new Error('Speculative qualification is isolated from live inference, AOT and compaction')
    }
    input = { ...input, max_tokens: 256 }
  }
  if (live && (!persistentAot || !modelArg.startsWith('ollama:') || process.env.PHOENIX_COGNITIVE_COMPILE === '1')) {
    throw new Error('Live Hearth requires AOT, an explicit installed Ollama artifact and unchanged production instructions')
  }
  let nextInput
  if (nextCaptureArg !== undefined) {
    const nextCapture = await realpath(resolve(nextCaptureArg))
    if ((await stat(nextCapture)).size > 16 * 1024 ** 2) throw new Error('Second capture exceeds local lab limit')
    try { nextInput = replayRequest(JSON.parse(await readFile(nextCapture, 'utf8'))) }
    catch { throw new Error('Cannot read a valid second real chat request') }
    if (JSON.stringify(nextInput) === JSON.stringify(input)) throw new Error('Second request must differ from the first')
  }
  if (persistentAot && nextInput === undefined) throw new Error('AOT requires two real captures from the same authorized local scope')
  let compaction
  if (process.env.PHOENIX_COGNITIVE_COMPILE === '1') {
    if (!persistentAot || nextInput === undefined) throw new Error('Compaction is available only in the explicit AOT lab')
    const a = compileKnownBlocks(input), b = compileKnownBlocks(nextInput)
    if (!a.applied.length || JSON.stringify(a.applied) !== JSON.stringify(b.applied)) throw new Error('No consistent exact authored compaction candidate found')
    compaction = { originalInput, originalNext: nextInput, applied: a.applied,
      originalChars: b.originalChars, candidateChars: b.candidateChars }
    input = a.request
    nextInput = b.request
  }
  const versionResult = await run(exe, ['--version'], { timeout: 15000, maxBuffer: 1024 * 1024 })
  const version = (versionResult.stdout + versionResult.stderr).trim()
  const helpResult = await run(exe, ['--help'], { timeout: 15000, maxBuffer: 4 * 1024 ** 2 })
  const help = helpResult.stdout + helpResult.stderr
  for (const flag of ['--slot-save-path', '--slots', '--cache-ram', '--no-context-shift', '--api-key-file', '--jinja', '--alias']) {
    if (!help.includes(flag)) throw new Error('Candidate runtime lacks ' + flag + '; use a compatible build')
  }

  const speculativeCandidate = speculativeTrial === undefined ? undefined
    : speculativeTrialArgs(speculativeTrial, help, artifact.metadata)
  let speculativeArgs = speculativeCandidate === undefined ? [] : ['--spec-type', 'none']

  // No copies of model weights are made. File hashes are independent of names.
  const identity = { artifacts: await artifactIdentity(artifact), sourceManifestSha256: artifact.manifestSha256 ?? null,
    architecture: arch, executableSha256: await fileSha(exe),
    versionSha256: sha(version), context, kv, batch, micro, threads, gpu, flashAttention: kv === 'f16' ? 'auto' : 'on',
    requestSha256: sha(JSON.stringify(input)) }
  const root = resolve(stateArg)
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, 'cognitive-proof-'))
  const slotDir = persistentAot ? join(root, 'aot-private') : dir
  const instant = live && help.includes('--chat-template-file')
    ? stableToolTemplate(stableInstantTemplate(artifact.metadata.values['tokenizer.chat_template'])) : undefined
  const templatePath = join(dir, 'instant.jinja')
  const key = randomBytes(32).toString('hex')
  const keyPath = join(dir, 'key.txt')
  const snapshot = 'slot.bin'
  const snapshotPath = join(dir, snapshot)
  const manifestPath = join(dir, 'manifest.json')
  const abort = new AbortController()
  const onInterrupt = () => abort.abort()
  if (process.connected) process.once('disconnect', onInterrupt)
  else if (process.env.PHOENIX_HEARTH_SUPERVISED === '1') abort.abort()
  process.once('SIGINT', onInterrupt)
  process.once('SIGTERM', onInterrupt)
  let active
  let projector = live && help.includes('--mmproj ') && artifact.projector
    && await fileSha(artifact.projector.path) === artifact.projector.sha256 ? artifact.projector.path : undefined
  // Thread placement for single-token generation does not change the
  // checkpoint format. Keep the qualified batch configuration for prefill.
  const supervised = live && process.env.PHOENIX_HEARTH_SUPERVISED === '1' && gpu === 0
  const weights = identity.artifacts.reduce((sum, item) => sum + item.sizeBytes, 0)
  const memory = memoryPlan(weights + (projector ? (await stat(projector)).size : 0),
    estimateKv(artifact.metadata, context, kv)?.attentionBytes, freemem())
  const layers = artifact.metadata.values[arch + '.block_count']
  let accelerator = supervised && positive(layers) && help.includes('--device ') && help.includes('--list-devices')
    ? await desktopCuda(exe, memory.required, abort.signal) : undefined
  let decodeThreads = threads
  if (supervised) {
    try {
      const path = join(root, 'profile.json')
      if ((await stat(path)).size <= 16384) {
        const profile = JSON.parse(await readFile(path, 'utf8'))
        decodeThreads = measuredDecodeThreads(profile, modelArg, threads, availableParallelism())
      }
    } catch { /* No measured profile. Use the qualified default. */ }
  }
  let vision = false
  let deviceCommitted = false
  let runtimeIdentity
  const start = async () => {
    abort.signal.throwIfAborted()
    const port = await freePort()
    abort.signal.throwIfAborted()
    const args = ['--model', model, '--host', '127.0.0.1', '--port', String(port), '--alias', 'phoenix-local',
      '--ctx-size', String(context), '--parallel', '1', '--threads', String(decodeThreads), '--threads-batch', String(threads),
      '--batch-size', String(batch), '--ubatch-size', String(micro), '--n-gpu-layers', String(accelerator ? layers + 1 : gpu),
      '--flash-attn', identity.flashAttention, '--cache-type-k', kv, '--cache-type-v', kv,
      '--cache-ram', '0', '--no-context-shift', '--slots', '--jinja', '--slot-save-path', slotDir,
      '--api-key-file', keyPath, ...speculativeArgs]
    const started = performance.now()
    // Do not inherit alternate model/server options or embedded agent tools.
    let env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^LLAMA_ARG_|^LLAMA_API_KEY$/iu.test(name)))
    if (accelerator) {
      args.push('--device', accelerator.evidence.device)
      env = cudaEnv(env, accelerator.backend)
    }
    // Native rollback checkpoints are disposable hints, not a new KV format.
    // Bound their number on CPU while keeping nearby session branches usable.
    if (live && help.includes('--checkpoint-min-step') && help.includes('--ctx-checkpoints')) {
      args.push('--checkpoint-min-step', String(Math.min(64, micro)), '--ctx-checkpoints', String(supervised && !accelerator ? memory.checkpoints : 8))
    }
    if (projector) args.push('--mmproj', projector)
    if (instant) args.push('--chat-template-file', templatePath)
    if (help.includes('--no-agent')) args.push('--no-agent')
    const child = spawn(exe, args, { cwd: dirname(exe), env, windowsHide: true, stdio: 'ignore' })
    // Register exit before any await; shutdown must prove this exact process ended.
    const exited = new Promise(ok => {
      child.once('exit', (code, signal) => ok({ code, signal }))
      child.once('error', () => ok({ code: -1 }))
    })
    active = { child, exited }
    let ended = false
    void exited.then(() => { ended = true })
    const startup = AbortSignal.any([abort.signal, AbortSignal.timeout(180000)])
    while (!startup.aborted && !ended) {
      try {
        const slots = await api(port, key, '/slots', undefined, AbortSignal.any([startup, AbortSignal.timeout(2000)]))
        if (Array.isArray(slots) && slots.length === 1 && slots[0]?.id === 0 && !ended) {
          if (projector) {
            const props = await api(port, key, '/props', undefined, startup)
            vision = props?.modalities?.vision === true
          }
          deviceCommitted = true
          if (supervised) console.log(JSON.stringify({ phase: 'desktop-hardware',
            requestedDevice: accelerator?.evidence.device ?? 'cpu', decodeThreads,
            checkpoints: accelerator ? 8 : memory.checkpoints }))
          return { port, startupMs: performance.now() - started }
        }
      } catch { /* loading */ }
      await delay(500, undefined, { signal: startup })
    }
    // Never switch backend in the middle of a verified restore. On first
    // boot only, retry the same model, projector and context on CPU.
    if (accelerator && !deviceCommitted && !abort.signal.aborted) {
      await stop()
      accelerator = undefined
      delete runtimeIdentity.cuda
      return start()
    }
    if (projector && ended && !abort.signal.aborted) {
      projector = undefined
      return start()
    }
    throw new Error('Candidate failed startup or did not expose exactly one slot')
  }
  const stop = async () => {
    if (!active) return
    const { child, exited } = active
    if (child.exitCode === null && child.signalCode === null) child.kill()
    const result = await Promise.race([exited, delay(10000, null, { ref: false })])
    if (result === null) {
      child.kill('SIGKILL')
      const forced = await Promise.race([exited, delay(10000, null, { ref: false })])
      if (forced === null) throw new Error('Cannot confirm isolated native process stopped')
    }
    active = undefined
  }
  const deadline = () => AbortSignal.any([abort.signal, AbortSignal.timeout(60 * 60 * 1000)])
  const template = async (server, wire = input, tokenSink, signal = deadline()) => {
    const props = await api(server.port, key, '/props', undefined, signal)
    const models = await api(server.port, key, '/v1/models', undefined, signal)
    if (typeof props.model_path !== 'string' || await realpath(resolve(dirname(exe), props.model_path)) !== model) {
      throw new Error('Native runtime loaded a different model artifact')
    }
    const capabilities = verifyRuntimeContext(props, models, context)
    const rendered = await api(server.port, key, '/apply-template', wire, signal)
    if (typeof rendered.prompt !== 'string' || !rendered.prompt.length) throw new Error('Missing native template evidence')
    const tokens = await api(server.port, key, '/tokenize', { content: rendered.prompt, add_special: true, parse_special: true }, signal)
    if (!Array.isArray(tokens.tokens) || !positive(tokens.tokens.length)) throw new Error('Missing native tokenizer evidence')
    if (tokenSink !== undefined) for (const token of tokens.tokens) tokenSink.push(token)
    if (tokens.tokens.length + wire.max_tokens + 1 > context) throw new Error('Full native prompt does not fit requested context; no truncation allowed')
    return { ...capabilities, promptSha256: sha(rendered.prompt), tokenSha256: sha(JSON.stringify(tokens.tokens)), count: tokens.tokens.length }
  }
  const chat = async (server, expected, wire = input) => {
    const start = performance.now()
    const result = await api(server.port, key, '/v1/chat/completions', wire, deadline())
    const measured = measureChat(result, performance.now() - start, expected.count, context)
    return speculativeCandidate === undefined ? measured : { ...measured, decode: speculativeMetrics(result.timings) }
  }
  try {
    if (instant) await writeFile(templatePath, instant, { flag: 'wx', mode: 0o600 })
    await writeFile(keyPath, key, { flag: 'wx', mode: 0o600 })
    if (speculativeCandidate !== undefined) {
      // Use identical full native input, executable, weights, context and GPU
      // settings in both cold runs. No tool calls are executed by the lab.
      const first = await start()
      const expected = await template(first)
      const baseline = await chat(first, expected)
      await stop()
      abort.signal.throwIfAborted()
      speculativeArgs = speculativeCandidate
      const second = await start()
      const actual = await template(second)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Speculative trial changed native input')
      const candidate = await chat(second, actual)
      await stop()
      const current = await resolveTextArtifact(modelArg)
      if ((current.manifestSha256 ?? null) !== identity.sourceManifestSha256
        || JSON.stringify(current.paths) !== JSON.stringify(artifact.paths)
        || JSON.stringify(await artifactIdentity(current)) !== JSON.stringify(identity.artifacts)
        || await fileSha(exe) !== identity.executableSha256) throw new Error('Speculative trial artifact changed')
      const result = { phase: 'speculative-trial', mode: speculativeTrial, identity,
        baseline, candidate, ...qualifySpeculative(baseline, candidate), applied: false,
        note: 'Single isolated greedy A/B; not TTFT, tool execution, production activation or quality certification.' }
      const reportPath = join(root, 'speculative-bench-' + randomBytes(8).toString('hex') + '.json')
      await writeFile(reportPath + '.tmp', JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
      await rename(reportPath + '.tmp', reportPath)
      console.log(JSON.stringify(result, null, 2))
      if (!result.passed) process.exitCode = 2
      return
    }
    if (persistentAot) {
      // Separate optional lab: compute the exact common token prefix with zero
      // generation, then restore it across actual process restarts. Never
      // change the selected live PHOENIX backend or execute captured tools.
      const { requestSha256: _requestSha256, ...qualified } = identity
      runtimeIdentity = qualified
      if (accelerator) runtimeIdentity.cuda = { ...accelerator.evidence,
        backendSha256: await fileSha(accelerator.backend) }
      const result = await preparePersistentPrefix({ slotDir, runtimeIdentity,
        desktopOnDemand: live && process.env.PHOENIX_HEARTH_SUPERVISED === '1',
        start, stop, template, chat, input, nextInput, compaction,
        call: (server, route, payload) => api(server.port, key, route, payload, deadline()),
        hashFile: fileSha,
        verifyArtifacts: async () => {
          const current = await resolveTextArtifact(modelArg)
          if ((current.manifestSha256 ?? null) !== identity.sourceManifestSha256
            || JSON.stringify(current.paths) !== JSON.stringify(artifact.paths)
            || JSON.stringify(await artifactIdentity(current)) !== JSON.stringify(identity.artifacts)
            || await fileSha(exe) !== identity.executableSha256) throw new Error('Native artifact changed')
        },
        log: value => console.log(JSON.stringify(value)),
        ...(live ? { serve: state => servePersistentPrefix({ ...state, runtimeIdentity, vision,
          context, modelTag: modelArg.slice('ollama:'.length), root, template,
          call: (server, route, payload, signal) => api(server.port, key, route, payload, signal ?? deadline()),
          nativeKey: key, signal: abort.signal, log: value => console.log(JSON.stringify(value)),
        }) } : {}),
      })
      const reportPath = join(root, 'kv-aot-' + randomBytes(8).toString('hex') + '.json')
      await writeFile(reportPath + '.tmp', JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
      await rename(reportPath + '.tmp', reportPath)
      console.log(JSON.stringify(result, null, 2))
      if (result.phase !== 'desktop-stopped' && !result.reuseVerified) process.exitCode = 2
      return
    }
    console.log('PHOENIX COGNITIVE SNAPSHOT | isolated candidate | no prompt logging')
    const first = await start()
    const firstTokens = nextInput === undefined ? undefined : []
    const expected = await template(first, input, firstTokens)
    console.log(JSON.stringify({ phase: 'cold-prefill', templateTokens: expected.count, nativeContext: expected.nativeContext,
      actualContext: expected.actualContext, startupMs: first.startupMs,
      architecture: arch, weightsBytes: identity.artifacts.reduce((sum, item) => sum + item.sizeBytes, 0),
      allocatedAttentionEstimate: estimateKv(artifact.metadata, context, kv) ?? null,
      promptAttentionEstimate: estimateKv(artifact.metadata, expected.count, kv) ?? null }))
    const cold = await chat(first, expected)
    console.log(JSON.stringify({ phase: 'cold-completed', ...cold }))
    if (cold.cached > 1) throw new Error('Cold reference unexpectedly reused a prefix')
    const save = await api(first.port, key, '/slots/0?action=save', { filename: snapshot }, deadline())
    if (!positive(save.n_saved) || save.n_saved < cold.promptTokens - 1 || !positive(save.n_written)) {
      throw new Error('Native snapshot did not save the full prompt state')
    }
    const savedBytes = (await stat(snapshotPath)).size
    const cacheId = snapshotIdentity(identity, expected)
    const manifest = { cacheId, identity, expected, cold, savedBytes,
      nSaved: save.n_saved, snapshotSha256: await fileSha(snapshotPath) }
    await writeFile(manifestPath + '.tmp', JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(manifestPath + '.tmp', manifestPath)
    console.log(JSON.stringify({ phase: 'saved', savedBytes, nSaved: save.n_saved, saveMs: number(save.timings?.save_ms, 'save_ms') }))
    await stop()
    abort.signal.throwIfAborted()
    // Verify the exact binary, model, template and snapshot before restoration.
    const second = await start()
    const nextTemplate = await template(second)
    const persisted = JSON.parse(await readFile(manifestPath, 'utf8'))
    const currentArtifact = await resolveTextArtifact(modelArg)
    if (persisted.cacheId !== snapshotIdentity(identity, nextTemplate)
      || (currentArtifact.manifestSha256 ?? null) !== identity.sourceManifestSha256
      || JSON.stringify(currentArtifact.paths) !== JSON.stringify(artifact.paths)
      || JSON.stringify(persisted.identity) !== JSON.stringify(identity)
      || JSON.stringify(nextTemplate) !== JSON.stringify(persisted.expected)
      || await fileSha(exe) !== identity.executableSha256
      || JSON.stringify(await artifactIdentity(currentArtifact)) !== JSON.stringify(identity.artifacts)
      || await fileSha(snapshotPath) !== persisted.snapshotSha256
      || (await stat(snapshotPath)).size !== persisted.savedBytes) throw new Error('Snapshot identity or integrity mismatch')
    const restoreStart = performance.now()
    const restore = await api(second.port, key, '/slots/0?action=restore', { filename: snapshot }, deadline())
    const restoreWallMs = performance.now() - restoreStart
    if (restore.n_restored !== persisted.nSaved || !positive(restore.n_read)) throw new Error('Incomplete slot restoration')
    const restored = await chat(second, nextTemplate)
    const verdict = qualify(cold, restored)
    let differentTurn
    if (nextInput !== undefined) {
      const nextTokens = []
      const nextEvidence = await template(second, nextInput, nextTokens)
      const common = commonTokenPrefix(firstTokens, nextTokens)
      if (expected.tokenSha256 === nextEvidence.tokenSha256) throw new Error('Second request rendered to identical native tokens')
      console.log(JSON.stringify({ phase: 'different-turn', commonTokens: common,
        firstPromptTokens: expected.count, secondPromptTokens: nextEvidence.count }))
      // Restore the original A snapshot again, not the state after replay A.
      const again = await api(second.port, key, '/slots/0?action=restore', { filename: snapshot }, deadline())
      if (again.n_restored !== persisted.nSaved || !positive(again.n_read)) throw new Error('Incomplete different-turn restoration')
      const warmB = await chat(second, nextEvidence, nextInput)
      await stop()
      const third = await start()
      const coldEvidence = await template(third, nextInput)
      if (JSON.stringify(coldEvidence) !== JSON.stringify(nextEvidence)) throw new Error('Second-turn template changed across restart')
      const coldB = await chat(third, coldEvidence, nextInput)
      differentTurn = { cold: coldB, restored: warmB, ...qualifyDifferentTurn(coldB, warmB, common) }
    }
    const result = { phase: 'complete', cacheId, architecture: arch, nativeContext: expected.nativeContext,
      actualContext: expected.actualContext, kv, cold, restored, savedBytes, saveMs: save.timings.save_ms,
      restoreMs: number(restore.timings?.restore_ms, 'restore_ms'), restoreWallMs,
      coldStartupMs: first.startupMs, restoredStartupMs: second.startupMs, ...verdict,
      ...(differentTurn === undefined ? {} : { differentTurn }),
      note: 'Nonstreaming wall time, not TTFT. Restart qualification, not OS-cold disk or cross-session authorization certification.' }
    // Only sanitized numerical evidence and hashes survive the private lab.
    const reportPath = join(root, 'kv-bench-' + randomBytes(8).toString('hex') + '.json')
    await writeFile(reportPath + '.tmp', JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(reportPath + '.tmp', reportPath)
    console.log(JSON.stringify(result, null, 2))
    console.log('Aggregate report: ' + reportPath)
    if (!verdict.passed || differentTurn?.passed === false) process.exitCode = 2
  } finally {
    try { await stop() }
    finally {
      process.removeListener('disconnect', onInterrupt)
      process.removeListener('SIGINT', onInterrupt)
      process.removeListener('SIGTERM', onInterrupt)
      // Snapshot and API key can contain or protect private context.
      // Delete only this run's private directory; never delete the capture.
      if (!active) await rm(dir, { recursive: true, force: true })
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('Cognitive snapshot proof failed: ' + (error instanceof Error ? error.message : 'unknown'))
    process.exitCode = 1
  })
}
