// Owned by the Windows desktop supervisor. No external endpoint, credentials
// or executable paths can be supplied through the model profile.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { fork } from 'node:child_process'
import { homedir, availableParallelism, freemem } from 'node:os'
import { join } from 'node:path'

const count = n => Number.isSafeInteger(n) && n > 0

export function desktopPlan(profile, state, parallelism, memory) {
  const id = state?.selectedModelId
  const safe = state?.contextCalibrations?.[id]?.safeContext
  const native = state?.contextCalibrations?.[id]?.nativeContext
  // Ollama's calibration can occur during a build. Reevaluate the separate
  // native allocation with room for recurrent buffers and the OS.
  const fits = count(native) && profile?.context <= native && count(memory?.weights)
    && count(memory.attentionBytes) && count(memory.free)
    && memory.free >= memory.weights + memory.attentionBytes + 3 * 1024 ** 3
  if (profile?.schema !== 1 || state?.mode !== 'always-on' || typeof id !== 'string'
    || !id.startsWith('ollama:') || profile.model !== id || !state.installedModelIds?.includes(id)
    || !count(safe) || !count(profile.context) || (profile.context > safe && !fits) || profile.context < 4096
    || !count(profile.threads) || !count(parallelism) || !count(profile.micro)
    || !count(profile.batch) || profile.micro > profile.batch || profile.batch > profile.context) return
  return [id, profile.context, 'f16', profile.batch, profile.micro, Math.min(profile.threads, parallelism), 0]
}

// Use a measured window for a newly selected model. Never copy another
// tag's geometry, context, acceleration profile or captured conversation.
export function calibratedPlan(state, parallelism, memory) {
  const id = state?.selectedModelId
  const calibration = state?.contextCalibrations?.[id]
  const context = calibration?.safeContext
  const preference = state?.contextPreferences?.[id]
  if (state?.mode !== 'always-on' || typeof id !== 'string' || !id.startsWith('ollama:')
    || !state.installedModelIds?.includes(id) || !count(context) || context < 4096
    || !count(calibration.nativeContext) || context > calibration.nativeContext
    || (preference !== undefined && preference !== 'auto') || !count(parallelism)
    || !count(memory?.weights) || !count(memory?.free) || !count(memory?.full)) return
  const fits = bytes => count(bytes) && memory.free >= memory.weights + bytes + 3 * 1024 ** 3
  const kv = fits(memory.full) ? 'f16' : fits(memory.compact) ? 'q8_0' : undefined
  if (!kv) return
  const threads = Math.max(1, Math.floor(parallelism / 2))
  return [id, context, kv, 512, 256, threads, 0]
}

async function newModelPlan(state) {
  const id = state.selectedModelId
  const context = state.contextCalibrations?.[id]?.safeContext
  if (!id?.startsWith('ollama:') || !count(context) || state.mode !== 'always-on') return
  // Avoid starting a second copy beside an already loaded Ollama runner.
  if (process.env.OLLAMA_HOST) return
  try {
    const response = await fetch('http://127.0.0.1:11434/api/ps', {
      redirect: 'error', signal: AbortSignal.timeout(750),
    })
    if (!response.ok) return
    const { models } = await response.json()
    if (!Array.isArray(models) || models.length) return
  } catch (error) {
    if (error?.cause?.code !== 'ECONNREFUSED') return
  }
  const { resolveLocalArtifact, estimateKv } = await import('./phoenix-local-artifact.mjs')
  const artifact = await resolveLocalArtifact(id, undefined, undefined, { textOnly: true })
  if (!artifact.samplingDefaults || !artifact.metadata.values['tokenizer.chat_template']) return
  const weights = artifact.paths.reduce((sum, path) => sum + lstatSync(path).size, 0)
    + (artifact.projector ? lstatSync(artifact.projector.path).size : 0)
  return calibratedPlan(state, availableParallelism(), { weights, free: freemem(),
    full: estimateKv(artifact.metadata, context)?.attentionBytes,
    compact: estimateKv(artifact.metadata, context, 'q8_0')?.attentionBytes })
}

function readPrivate(file) {
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new Error('Unsafe desktop profile')
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function recoverDesktopOwner(lock, config, probe = pid => process.kill(pid, 0)) {
  if (!existsSync(lock)) return
  const guard = lock + '.recover'
  writeFileSync(guard, String(process.pid), { flag: 'wx', mode: 0o600 })
  try {
    const pid = readPrivate(lock)
    if (!count(pid)) return
    try { probe(pid); return } catch (error) { if (error?.code !== 'ESRCH') return }
    if (readPrivate(lock) !== pid) return
    if (existsSync(config)) unlinkSync(config)
    unlinkSync(lock)
  } finally { unlinkSync(guard) }
}

let child
let childRoot
let ownedEnvironment

/** Retire only the subprocess this supervisor owns. Disconnect lets the
 * snapshot worker abort native inference and release its private AOT lock.
 * Do not delete the saved cognitive state or kill a foreign PID.
 */
export async function retireDesktopWorker(owned, timeoutMs = 30_000) {
  if (!owned) return
  if (owned.exitCode !== null || owned.signalCode !== null) return
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      owned.off('exit', onExit)
      owned.off('error', onError)
    }
    const onExit = () => { cleanup(); resolve() }
    const onError = error => { cleanup(); reject(error) }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Could not confirm prior Hearth worker retired'))
    }, timeoutMs)
    owned.once('exit', onExit)
    owned.once('error', onError)
    try {
      if (owned.connected) owned.disconnect()
    } catch (error) {
      onError(error)
    }
  })
}

export function stopDesktopHearth() {
  return retireDesktopWorker(child)
}

/** Launch the worker from the same verified runtime as the desktop Host,
 * not the durable checkout that may intentionally be several releases old.
 */
export async function startDesktopHearth(installRoot) {
  if (child && childRoot !== installRoot) await stopDesktopHearth()
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || process.env.PHOENIX_LOCAL_HEARTH_CONFIG
    || process.env.PHOENIX_LOCAL_CAPTURE_DIR || process.env.PHOENIX_DESKTOP_HEARTH === '0') return {}
  const models = join(homedir(), '.phoenix', 'local-models')
  const root = join(models, 'desktop-hearth')
  const profile = join(root, 'profile.json')
  try {
    if (existsSync(root) && lstatSync(root).isSymbolicLink()) return {}
    const settings = existsSync(profile) ? readPrivate(profile) : {}
    const state = readPrivate(join(models, 'state.json'))
    // A Host reload while another model is selected must retain the private
    // route back to the parked worker. The Host checks the selected tag.
    if (child?.connected && childRoot === installRoot && ownedEnvironment
      && state.mode === 'always-on' && state.installedModelIds?.includes(ownedEnvironment.PHOENIX_LOCAL_HEARTH_MODEL)) return { ...ownedEnvironment }
    let memory
    if (settings.model === state.selectedModelId && settings.model?.startsWith('ollama:')
      && settings.context > state.contextCalibrations?.[settings.model]?.safeContext) {
      const { resolveLocalArtifact, estimateKv } = await import('./phoenix-local-artifact.mjs')
      const artifact = await resolveLocalArtifact(settings.model, undefined, undefined, { textOnly: true })
      memory = { weights: artifact.paths.reduce((sum, path) => sum + lstatSync(path).size, 0),
        attentionBytes: estimateKv(artifact.metadata, settings.context).attentionBytes, free: freemem() }
    }
    const existing = settings.model === state.selectedModelId
    const plan = existing ? desktopPlan(settings, state, availableParallelism(), memory) : await newModelPlan(state)
    if (!plan) return {}
    const [id, context, kv, batch, micro, threads, gpu] = plan
    const exe = join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'lib', 'ollama', 'llama-server.exe')
    const script = join(installRoot, 'scripts', 'phoenix-cognitive-snapshot.mjs')
    const a = join(root, 'request-a.json'), b = join(root, 'request-b.json')
    const config = join(root, 'hearth-live.json')
    if (![exe, script].every(file => lstatSync(file).isFile())) return {}
    const replay = existing && [a, b].every(file => existsSync(file) && lstatSync(file).isFile())
    if (!existsSync(root)) mkdirSync(root, { mode: 0o700 })
    const lock = join(root, 'aot-private', 'aot.lock')
    if (!child) recoverDesktopOwner(lock, config)
    if (!child && !existsSync(lock) && !existsSync(config)) {
      childRoot = installRoot
      child = fork(script, [exe, id, replay ? b : '--live-input', root, context, kv,
        batch, micro, threads, gpu, ...(replay ? [a] : [])].map(String), {
        windowsHide: true, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...process.env, PHOENIX_COGNITIVE_AOT: '1', PHOENIX_COGNITIVE_LIVE: '1',
          PHOENIX_COGNITIVE_COMPILE: '0', PHOENIX_HEARTH_SUPERVISED: '1' },
      })
      child.stdout.on('data', data => console.info('[PHOENIX Hearth]', data.toString().trim()))
      child.stderr.on('data', () => console.warn('[PHOENIX Hearth] Native preparation reported an error'))
      const owned = child
      const clearOwned = () => {
        if (child === owned) { child = undefined; childRoot = undefined; ownedEnvironment = undefined }
      }
      child.once('error', () => {
        console.warn('[PHOENIX Hearth] Could not start native preparation')
        if (!owned.pid) clearOwned()
      })
      child.once('exit', clearOwned)
      child.unref()
      child.channel?.unref()
      child.stdout.unref?.()
      child.stderr.unref?.()
    }
    ownedEnvironment = { PHOENIX_LOCAL_HEARTH_CONFIG: config, PHOENIX_LOCAL_COGNITIVE_PREWARM: '0',
      ...(child?.pid ? { PHOENIX_LOCAL_HEARTH_PID: String(child.pid) } : {}),
      PHOENIX_LOCAL_HEARTH_MODEL: id, PHOENIX_LOCAL_HEARTH_CONTEXT: String(context) }
    return { ...ownedEnvironment }
  } catch { return {} }
}
