#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { freemem, totalmem } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { stat } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

const GiB = 1024 ** 3
const primary = 'http://127.0.0.1:11434'
const profiles = ['f16', 'q8_0', 'q4_0']

/** Only fully measured, quality-passing trials may recommend a change. */
export function selectKvProfile(samples) {
  const baseline = samples.find(row => row.profile === 'f16' && row.passed === true)
  if (!baseline || !Number.isFinite(baseline.elapsedMs) || baseline.elapsedMs <= 0) return null
  const valid = samples.filter(row => profiles.includes(row.profile) && row.passed === true
    && Number.isFinite(row.elapsedMs) && row.elapsedMs > 0
    && Number.isFinite(row.residentBytes) && row.residentBytes > 0
    && row.context === baseline.context && row.promptTokens >= baseline.context * 0.4
    && row.elapsedMs <= baseline.elapsedMs * 1.15)
  return valid.sort((left, right) => left.residentBytes - right.residentBytes || left.elapsedMs - right.elapsedMs)[0]?.profile ?? null
}

function validTag(model) {
  return typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/u.test(model)
    && !/cloud|remote/iu.test(model)
}

/** Per-child settings only; no user-wide environment or normal server changes. */
export function kvTrialEnv(env, port, modelDir, profile) {
  if (!profiles.includes(profile) || !Number.isSafeInteger(port) || port < 1024 || port > 65535
    || port === 11434 || typeof modelDir !== 'string' || !isAbsolute(modelDir)) throw new Error('Invalid isolated trial configuration')
  return { ...env, OLLAMA_HOST: '127.0.0.1:' + port, OLLAMA_MODELS: modelDir,
    OLLAMA_NO_CLOUD: '1', OLLAMA_FLASH_ATTENTION: '1', OLLAMA_KV_CACHE_TYPE: profile,
    OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1', OLLAMA_MAX_QUEUE: '1',
    OLLAMA_KEEP_ALIVE: '2m' }
}

async function json(base, path, signal, body) {
  const response = await fetch(base + path, { redirect: 'error', signal,
    ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  if (!response.ok || response.body === null) throw new Error('Local Ollama HTTP ' + response.status)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 2 * 1024 * 1024) throw new Error('Local benchmark response too large')
      text += decoder.decode(part.value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  return JSON.parse(text)
}

function exact(payload, model) {
  return Array.isArray(payload?.models) ? payload.models.find(row => row?.name === model || row?.model === model) : undefined
}

async function requireIdle(signal) {
  const status = await json(primary, '/api/ps', signal)
  if (!Array.isArray(status?.models) || status.models.length !== 0) throw new Error('Normal Ollama must be idle with no resident models')
}

async function freePort() {
  const server = createServer()
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept) })
  const port = server.address().port
  await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()))
  if (port === 11434) throw new Error('Unexpected normal server port')
  return port
}

async function stopOwned(child, exited) {
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill()
  await Promise.race([exited, delay(5000)])
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await Promise.race([exited, delay(5000)])
  }
  if (child.exitCode === null && child.signalCode === null) throw new Error('Isolated server did not terminate; stop further trials')
}

async function trial({ executable, modelDir, model, digest, version, context, profile, size, signal }) {
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const child = spawn(executable, ['serve'], { env: kvTrialEnv(process.env, port, modelDir, profile),
    windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] })
  let spawnError
  child.on('error', error => { spawnError = error })
  const exited = new Promise(accept => { child.once('close', accept) })
  try {
    const ready = Date.now() + 30_000
    let healthy = false
    while (Date.now() < ready && !spawnError && child.exitCode === null && child.signalCode === null) {
      signal.throwIfAborted()
      try {
        const reply = await json(base, '/api/version', AbortSignal.any([signal, AbortSignal.timeout(1500)]))
        if (reply?.version === version) { healthy = true; break }
      } catch { /* wait for the owned server */ }
      await delay(250, undefined, { signal })
    }
    if (!healthy) throw new Error('Isolated server did not start with the expected version')
    const installed = exact(await json(base, '/api/tags', signal), model)
    if (installed?.digest !== digest || installed?.remote_host || installed?.remote_model) throw new Error('Exact local model mismatch')
    const info = await json(base, '/api/show', signal, { model })
    if (info?.remote_host || info?.remote_model || !info?.capabilities?.includes('completion')) throw new Error('Not a local completion model')
    const token = 'PHX-' + randomBytes(6).toString('hex').toUpperCase()
    const lines = Array.from({length: Math.floor(context / 26)}, (_, index) =>
      'Record ' + index + ': sensor values are normal and no repair is required.')
    lines[Math.floor(lines.length / 2)] = 'The exact verification code is ' + token + '.'
    const prompt = lines.join('\n') + '\nReturn only the exact verification code.'
    const started = performance.now()
    const result = await json(base, '/api/chat', signal, {
      model, stream: false, messages: [{ role: 'user', content: prompt }],
      ...(info.capabilities.includes('thinking') ? { think: false } : {}),
      options: { num_ctx: context, num_predict: 96, temperature: 0 }, keep_alive: '2m',
    })
    const elapsedMs = Math.round(performance.now() - started)
    const resident = exact(await json(base, '/api/ps', signal), model)
    const promptTokens = result?.prompt_eval_count
    const passed = result?.done === true && result?.model === model && typeof result?.message?.content === 'string'
      && result.message.content.trim() === token && Number.isSafeInteger(promptTokens) && promptTokens >= context * 0.4
      && resident?.digest === digest && resident?.context_length === context
      && Number.isFinite(resident?.size) && resident.size >= size
    return { profile, passed, context, promptTokens: Number.isSafeInteger(promptTokens) ? promptTokens : null, elapsedMs,
      residentBytes: Number.isFinite(resident?.size) ? resident.size : null,
      residentVramBytes: Number.isFinite(resident?.size_vram) ? resident.size_vram : null,
      prefillTokensPerSecond: result?.prompt_eval_duration > 0 ? promptTokens * 1e9 / result.prompt_eval_duration : null,
      decodeTokensPerSecond: result?.eval_duration > 0 ? result.eval_count * 1e9 / result.eval_duration : null }
  } finally {
    if (!spawnError) await stopOwned(child, exited)
  }
}

/** Explicit maintenance benchmark; sequential isolated servers, no automatic activation.
 * The operator must keep all other inference clients idle throughout the test.
 */
export async function calibrateOllamaKv({ executable, modelDir, model, context = 32768, allowQ4 = false, signal = new AbortController().signal }) {
  if (typeof executable !== 'string' || !isAbsolute(executable) || typeof modelDir !== 'string' || !isAbsolute(modelDir)
    || !validTag(model) || !Number.isSafeInteger(context) || context < 4096 || context > 262144) throw new Error('Supply absolute executable/model directory, exact local tag and 4096–262144 context')
  if (!(await stat(executable)).isFile() || !(await stat(modelDir)).isDirectory()) throw new Error('Invalid executable or model directory')
  const check = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  await requireIdle(check)
  const row = exact(await json(primary, '/api/tags', check), model)
  const version = (await json(primary, '/api/version', check))?.version
  if (!row || row.remote_host || row.remote_model || !/^(?:sha256:)?[a-f0-9]{64}$/u.test(row.digest ?? '')
    || !Number.isFinite(row.size) || row.size <= 0 || typeof version !== 'string') throw new Error('Exact local artifact unavailable')
  const samples = []
  for (const profile of allowQ4 ? profiles : profiles.slice(0, 2)) {
    const trialSignal = AbortSignal.any([signal, AbortSignal.timeout(600_000)])
    await requireIdle(trialSignal)
    const reserve = Math.max(2 * GiB, totalmem() * 0.15)
    // Do not credit unknown VRAM or pagefile for experimental cold allocation.
    if (freemem() < reserve + row.size * 1.25 + 2 * GiB) throw new Error('Insufficient physical RAM for isolated benchmark')
    const pressure = new AbortController()
    let checking = false
    const monitor = setInterval(() => {
      if (freemem() < reserve) pressure.abort(new Error('Physical memory reserve reached'))
      if (checking) return
      checking = true
      void requireIdle(AbortSignal.timeout(1500)).catch(() => pressure.abort(new Error('Normal server became busy')))
        .finally(() => { checking = false })
    }, 1000)
    monitor.unref()
    try {
      samples.push(await trial({ executable, modelDir, model, digest: row.digest, version, context, profile, size: row.size,
        signal: AbortSignal.any([trialSignal, pressure.signal]) }))
    } finally { clearInterval(monitor) }
  }
  return { model, digest: row.digest, runtime: version, context, synthetic: true, samples,
    recommendedProfile: selectKvProfile(samples), applied: false,
    note: 'Synthetic retrieval and residency checks only; actual Flash Attention/KV kernel selection and broader quality require runtime diagnostics.' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [executable, modelDir, model, context, flag] = process.argv.slice(2)
  const cancel = new AbortController()
  process.once('SIGINT', () => cancel.abort())
  process.once('SIGTERM', () => cancel.abort())
  try {
    const result = await calibrateOllamaKv({ executable, modelDir, model, context: Number(context ?? 32768), allowQ4: flag === '--q4', signal: cancel.signal })
    console.log(JSON.stringify(result, null, 2))
    if (result.recommendedProfile === null) process.exitCode = 1
  } catch (error) { console.error(error instanceof Error ? error.message : 'KV calibration failed'); process.exitCode = 1 }
}
