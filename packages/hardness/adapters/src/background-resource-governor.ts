/** Low-cost, read-only background-work gate. It never adjusts drivers, clocks, fans, or voltage. */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { freemem, totalmem, homedir, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/** Bounded driver-provided GPU metrics and available system memory; null marks unavailable measurements.
 */
export interface ResourceSample {
  readonly gpus: readonly { temperatureC: number | null; utilizationPercent: number | null }[]
  readonly freeFraction: number
  readonly expectedNvidia: boolean
}

/** Admission or deferral outcome for optional background work with a machine-readable state and reason.
 */
export interface BackgroundResourceDecision {
  readonly allowed: boolean
  readonly state: string
  readonly reason: string
}

/** Resource-admission and ongoing interruption interface for owned background cycles.
 */
export interface BackgroundResourceGate {
  admit(): Promise<BackgroundResourceDecision>
  watch(interrupt: (reason: string) => void): () => void
}

function metric(value: string, min: number, max: number): number | null {
  if (!/^-?\d+(?:\.\d+)?$/u.test(value)) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= min && number <= max ? number : null
}

/** Read driver-provided temperature and current utilization; no probing of process names or private work.
 * @returns Driver GPU observations and free-memory fraction without inspecting process contents.
 */
export async function readBackgroundResourceSample(): Promise<ResourceSample> {
  const windows = platform() === 'win32'
  const root = process.env.SystemRoot || 'C:\\Windows'
  const candidates = windows
    ? [join(root, 'System32', 'nvidia-smi.exe'), join(process.env.ProgramFiles || 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe')]
    : platform() === 'linux' ? ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi'] : []
  const executable = candidates.find(path => existsSync(path))
  const freeFraction = totalmem() > 0 ? freemem() / totalmem() : Number.NaN
  if (executable === undefined) return { gpus: [], expectedNvidia: false, freeFraction }
  try {
    const { stdout } = await promisify(execFile)(executable,
      ['--query-gpu=temperature.gpu,utilization.gpu', '--format=csv,noheader,nounits'],
      { cwd: homedir(), timeout: 3000, windowsHide: true, maxBuffer: 16_384 })
    const gpus = stdout.trim().split(/\r?\n/u).slice(0, 16).map((row) => {
      const parts = row.split(',').map(x => x.trim())
      return { temperatureC: metric(parts[0] ?? '', -20, 130), utilizationPercent: metric(parts[1] ?? '', 0, 100) }
    })
    return { gpus, expectedNvidia: true, freeFraction }
  } catch { return { gpus: [], expectedNvidia: true, freeFraction } }
}

/** One shared governor for recurring companion cycles. Admission and active
 * monitoring use fresh evidence, with hysteresis rather than busy-polling. */
export class BackgroundResourceGovernor implements BackgroundResourceGate {
  private knownNvidia = false
  private cooling = false
  private restUntil = 0
  private reading: Promise<ResourceSample> | undefined
  constructor(private readonly read: () => Promise<ResourceSample> = readBackgroundResourceSample,
    private readonly monitorEveryMs = 15_000) {}

  private sample(): Promise<ResourceSample> {
    if (this.reading !== undefined) return this.reading
    const job = this.read().catch(() => ({ gpus: [], expectedNvidia: this.knownNvidia, freeFraction: Number.NaN }))
      .finally(() => { if (this.reading === job) this.reading = undefined })
    this.reading = job
    return job
  }

  private async decide(active: boolean): Promise<BackgroundResourceDecision> {
    const sample = await this.sample()
    const reject = (reason: string, state = 'deferred'): BackgroundResourceDecision => ({ allowed: false, reason, state })
    if (!Number.isFinite(sample.freeFraction) || sample.freeFraction < 0.10 || sample.freeFraction > 1) return reject('MEMORY_PRESSURE')
    if (sample.expectedNvidia || sample.gpus.length > 0) this.knownNvidia = true
    if (sample.gpus.length === 0) return this.knownNvidia
      ? reject('GPU_TELEMETRY_UNAVAILABLE') : { allowed: true, reason: 'NO_SUPPORTED_GPU_SENSOR', state: 'unmonitored' }
    const temps = sample.gpus.map(gpu => gpu.temperatureC)
    if (temps.some(temp => temp === null || !Number.isFinite(temp) || temp < -20 || temp > 130)) return reject('GPU_TELEMETRY_UNAVAILABLE')
    const hottest = Math.max(...temps.filter((value): value is number => value !== null))
    if (hottest >= 75) {
      this.cooling = true
      return reject('GPU_HOT', 'cooling')
    }
    if (hottest >= 70) {
      this.cooling = true
      return active ? { allowed: true, reason: 'GPU_WARM', state: 'warm' } : reject('GPU_WARM', 'cooling')
    }
    if (!active && this.cooling && hottest > 65) return reject('GPU_COOLING', 'cooling')
    if (hottest <= 65) this.cooling = false
    if (!active) {
      if (sample.gpus.some(gpu => gpu.utilizationPercent === null || !Number.isFinite(gpu.utilizationPercent))) return reject('GPU_TELEMETRY_UNAVAILABLE')
      if (sample.gpus.some(gpu => (gpu.utilizationPercent ?? 100) > 35)) return reject('GPU_ALREADY_BUSY')
    }
    return { allowed: true, reason: 'READY', state: 'ready' }
  }

  async admit(): Promise<BackgroundResourceDecision> {
    if (Date.now() < this.restUntil) return { allowed: false, reason: 'BACKGROUND_REST', state: 'deferred' }
    return this.decide(false)
  }

  watch(interrupt: (reason: string) => void): () => void {
    let stopped = false
    let checking = false
    const stop = (): void => {
      if (stopped) return
      stopped = true
      this.restUntil = Math.max(this.restUntil, Date.now() + 30_000)
      clearInterval(timer)
    }
    const timer = setInterval(() => {
      if (stopped || checking) return
      checking = true
      void this.decide(true).then((result) => {
        if (!stopped && !result.allowed) { stop(); interrupt(result.reason) }
      }).finally(() => { checking = false })
    }, Math.max(1000, this.monitorEveryMs))
    timer.unref()
    return stop
  }
}
