import { spawn } from 'node:child_process'
import { freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { access } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const GiB = 1024 ** 3
const base = 'http://127.0.0.1:11434'
let starting: Promise<boolean> | undefined

/**
 * Set defaults for a Phoenix-owned Ollama process only. Explicit native
 * settings take precedence; never modify the user's global environment.
 * GPU backend selection and model placement remain with Ollama.
 * @param source - Environment inherited by the owned child.
 * @param total - Physical RAM bytes.
 * @param free - Available physical RAM bytes.
 * @returns Environment for the local server process.
 */
export function productionOllamaEnvironment(
  source: NodeJS.ProcessEnv, total: number, free: number,
): NodeJS.ProcessEnv {
  const roomy = Number.isFinite(total) && Number.isFinite(free)
    && total >= 32 * GiB && free >= 12 * GiB
  const env = { ...source }
  env['OLLAMA_HOST'] = '127.0.0.1:11434'
  env['OLLAMA_FLASH_ATTENTION'] ??= '1'
  // Q8 is the documented low-loss option for memory-constrained servers.
  // Q4 is deliberately not an automatic global default: its quality tradeoff
  // varies by model, and the server setting affects every loaded model.
  const kv = source['PHOENIX_OLLAMA_KV_PROFILE']
  if (kv === 'f16' || kv === 'q8_0' || kv === 'q4_0') env['OLLAMA_KV_CACHE_TYPE'] ??= kv
  else if (Number.isFinite(total) && Number.isFinite(free) && total > 0 && free > 0
    && free <= total && !roomy && env['OLLAMA_FLASH_ATTENTION'] === '1') {
    env['OLLAMA_KV_CACHE_TYPE'] ??= 'q8_0'
  }
  env['OLLAMA_NUM_PARALLEL'] ??= '1'
  env['OLLAMA_MAX_LOADED_MODELS'] ??= roomy ? '2' : '1'
  env['OLLAMA_MAX_QUEUE'] ??= '32'
  env['OLLAMA_KEEP_ALIVE'] ??= roomy ? '30m' : '10m'
  env['OLLAMA_GPU_OVERHEAD'] ??= String(GiB)
  // Do not force Vulkan, ROCm, CUDA, an iGPU, or multi-GPU spreading. Native
  // discovery selects compatible devices and respects explicit visibility masks.
  return env
}

/** Recognize an actual refused TCP connection; timeouts and HTTP errors are
 * not permission to start a competing daemon.
 * @param error - Rejected local fetch.
 * @returns Whether loopback refused the connection.
 */
export function isOllamaConnectionRefused(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const cause = error.cause
  return typeof cause === 'object' && cause !== null && 'code' in cause
    && cause.code === 'ECONNREFUSED'
}

async function ready(): Promise<boolean> {
  try {
    const response = await fetch(base + '/api/version', {
      redirect: 'error', signal: AbortSignal.timeout(1000),
    })
    if (!response.ok) { await response.body?.cancel(); return false }
    const result: unknown = await response.json()
    return typeof result === 'object' && result !== null && 'version' in result
      && typeof result.version === 'string'
  } catch { return false }
}

async function launch(): Promise<boolean> {
  if (await ready()) return true
  if (process.env['PHOENIX_OLLAMA_MANAGED_START'] === '0') return false
  // Recheck immediately before spawning; never take over an occupied port.
  try {
    const response = await fetch(base + '/api/version', {
      redirect: 'error', signal: AbortSignal.timeout(1000),
    })
    await response.body?.cancel()
    return false
  } catch (error) {
    if (!isOllamaConnectionRefused(error)) return false
  }
  let executable = 'ollama'
  if (process.platform === 'win32' && process.env['LOCALAPPDATA']) {
    const installed = join(process.env['LOCALAPPDATA'], 'Programs', 'Ollama', 'ollama.exe')
    try { await access(installed); executable = installed } catch { /* use PATH for other installations */ }
  }
  const child = spawn(executable, ['serve'], {
    env: productionOllamaEnvironment(process.env, totalmem(), freemem()),
    windowsHide: true, stdio: 'ignore',
  })
  let failed = false
  child.once('error', () => { failed = true })
  const stop = (): void => { if (child.exitCode === null && child.signalCode === null) child.kill() }
  process.once('exit', stop)
  child.once('close', () => { process.removeListener('exit', stop) })
  for (let attempt = 0; attempt < 40 && !failed && child.exitCode === null && child.signalCode === null; attempt++) {
    if (await ready()) {
      // Do not prevent a graceful Host exit merely because Ollama is resident.
      child.unref()
      return true
    }
    await delay(250)
  }
  stop()
  // Another legitimate local Ollama may have won the bind race.
  return ready()
}

/** Start the native production server on demand, only when the normal loopback
 * endpoint is absent. Existing external daemons and in-flight requests stay intact.
 * @returns Whether a local Ollama server is available.
 */
export function ensureProductionOllama(): Promise<boolean> {
  starting ??= launch().finally(() => { starting = undefined })
  return starting
}
