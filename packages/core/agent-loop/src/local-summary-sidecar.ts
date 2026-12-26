import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

type Probe = 'ready' | 'refused' | 'unavailable'
type Installation = { executable: string; models: string }

async function probe(signal: AbortSignal): Promise<Probe> {
  try {
    const response = await fetch('http://127.0.0.1:11449/api/tags', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]), redirect: 'error',
    })
    if (!response.ok) return 'unavailable'
    const value = await response.json() as { models?: { name?: unknown; model?: unknown }[] }
    return Array.isArray(value.models) && value.models.some(entry => entry.name === 'qwen2.5:1.5b' || entry.model === 'qwen2.5:1.5b')
      ? 'ready' : 'unavailable'
  } catch (error: unknown) {
    // Never try to take ownership of a slow or incompatible listening service.
    const cause = error instanceof TypeError ? error.cause : undefined
    return !signal.aborted && typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ECONNREFUSED'
      ? 'refused' : 'unavailable'
  }
}

function installed(): Installation | undefined {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return undefined
  const executable = join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe')
  const candidates = process.env.PHOENIX_LOCAL_SUMMARY_MODELS
    ? [process.env.PHOENIX_LOCAL_SUMMARY_MODELS]
    : [join(homedir(), '.phoenix', 'local-summary', 'models'), join(homedir(), 'p', 'phoenix-finix-summary-cpu-lab', 'models')]
  if (!existsSync(executable)) return undefined
  for (const models of candidates) {
    if (!isAbsolute(models)) continue
    const manifest = join(models, 'manifests', 'registry.ollama.ai', 'library', 'qwen2.5', '1.5b')
    try { if (statSync(manifest).isFile()) return { executable, models } } catch { /* not provisioned */ }
  }
  return undefined
}

function launch(installation: Installation): ChildProcess {
  return spawn(installation.executable, ['serve'], {
    shell: false, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, OLLAMA_HOST: '127.0.0.1:11449', OLLAMA_MODELS: installation.models,
      CUDA_VISIBLE_DEVICES: '-1', HIP_VISIBLE_DEVICES: '-1', ROCR_VISIBLE_DEVICES: '-1',
      OLLAMA_VULKAN: '0', OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1' },
  })
}

/** One optional CPU-only sidecar per host; never starts or kills a user's unrelated Ollama. */
export class LocalSummarySidecar {
  private leases = 0
  private child: ChildProcess | undefined
  private retryAt = 0

  constructor(private readonly check = probe, private readonly find = installed,
    private readonly start = launch,
    private readonly sleep: (ms: number, value: undefined, options: { signal: AbortSignal }) => Promise<void> = delay) {}

  acquire(): () => void {
    this.leases++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--this.leases === 0) {
        const child = this.child
        this.child = undefined
        this.retryAt = 0
        child?.kill()
      }
    }
  }

  async ready(signal: AbortSignal): Promise<boolean> {
    const status = await this.check(signal)
    if (signal.aborted) return false
    if (status === 'ready') return true
    if (status !== 'refused' || !this.leases) return false
    if (!this.child) {
      if (Date.now() < this.retryAt) return false
      this.retryAt = Date.now() + 30_000
      const installation = this.find()
      if (!installation) return false
      try {
        const child = this.start(installation)
        this.child = child
        const clear = () => { if (this.child === child) this.child = undefined }
        child.once('error', clear)
        child.once('exit', clear)
      } catch { return false }
    }
    // The first summary may be skipped; preparation must never delay the agent turn.
    for (let attempt = 0; attempt < 8 && this.child && this.leases && !signal.aborted; attempt++) {
      try { await this.sleep(500, undefined, { signal }) } catch { return false }
      if (await this.check(signal) === 'ready' && !signal.aborted && this.leases) return true
    }
    return false
  }
}

export const localSummarySidecar = new LocalSummarySidecar()
