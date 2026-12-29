/** Owner-opt-in idle training, with chat-first cancellation and no shell dispatch. */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { freemem } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { dshHomePath } from '@phoenix-ai/dsh-home-paths'
import { writeFileAtomic } from '@phoenix-ai/dsh-atomic-write'

interface IdleJob {
  readonly id: string
  readonly resumeAdapter?: string
  readonly model: string
  readonly train: string
  readonly eval: string
  readonly modelLabel: string
  readonly backend: 'qlora' | 'airllm'
  readonly steps: number
  readonly startHour?: number
  readonly endHour?: number
  readonly trainSha256?: string
  readonly evalSha256?: string
  readonly idleSeconds: number
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}
/** Validate the owner-created schedule; never accept arbitrary commands or Python modules. */
export function parseIdleJob(value: unknown): IdleJob | undefined {
  const v = object(value)
  if (!v || v.enabled !== true || v.reviewedData !== true
    || typeof v.id !== 'string' || !/^[a-f0-9]{32}$/u.test(v.id)
    || typeof v.model !== 'string' || !isAbsolute(v.model)
    || typeof v.train !== 'string' || !isAbsolute(v.train)
    || typeof v.eval !== 'string' || !isAbsolute(v.eval) || v.train === v.eval
    || typeof v.modelLabel !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/u.test(v.modelLabel)
    || (v.backend !== 'qlora' && v.backend !== 'airllm')
    || typeof v.steps !== 'number' || !Number.isSafeInteger(v.steps) || v.steps < 1 || v.steps > 100
    || typeof v.idleSeconds !== 'number' || !Number.isSafeInteger(v.idleSeconds)
    || v.idleSeconds < 300 || v.idleSeconds > 86400) return undefined
  if (v.resumeAdapter !== undefined && (v.backend !== 'qlora' || typeof v.resumeAdapter !== 'string'
    || !isAbsolute(v.resumeAdapter))) return undefined
  const { startHour, endHour, trainSha256, evalSha256 } = v
  const hour = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 24
  const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v)
  if ((startHour !== undefined || endHour !== undefined) && (!hour(startHour) || !hour(endHour) || startHour === endHour)) return
  if ((trainSha256 !== undefined || evalSha256 !== undefined) && (!hash(trainSha256) || !hash(evalSha256))) return
  return { ...(typeof v.resumeAdapter === 'string' ? { resumeAdapter:v.resumeAdapter } : {}),
    ...(hour(startHour) && hour(endHour) ? { startHour, endHour } : {}),
    ...(hash(trainSha256) && hash(evalSha256) ? { trainSha256, evalSha256 } : {}),
    id: v.id, model: v.model, train: v.train, eval: v.eval,
    modelLabel: v.modelLabel, backend: v.backend, steps: v.steps, idleSeconds: v.idleSeconds }
}

/** This window controls admission only. Foreground activity always preempts training. */
export function learningWindow(job: Pick<IdleJob, 'startHour' | 'endHour'>, hour = new Date().getHours()): boolean {
  const { startHour: start, endHour: end } = job
  if (start === undefined || end === undefined) return start === end
  return start < end ? hour >= start && hour < end : start !== end && (hour >= start || hour < end)
}

function readSmall(path: string): unknown {
  try {
    if (statSync(path).size > 16_384) return undefined
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch { return undefined }
}

/** One host-owned worker, admitted only after continuous verified idle time. */
export class IdleLearningScheduler {
  private idleSince = Date.now()
  private child: ChildProcess | undefined
  private timer: NodeJS.Timeout | undefined
  private activeId: string | undefined
  private interrupted = false
  private stopped = false
  private checking = false
  private settle: Promise<void> = Promise.resolve()
  private readonly attempted = new Set<string>()

  constructor(private readonly idle: () => Promise<boolean>,
    private readonly root = dshHomePath('local-learning')) {}

  start(): void {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => { void this.tick() }, 5_000)
    this.timer.unref()
  }

  /** A user/agent turn takes priority immediately, even between polling ticks. */
  activity(): void {
    this.idleSince = Date.now()
    if (this.child !== undefined) {
      this.interrupted = true
      this.child.kill('SIGKILL')
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.activity()
    await this.settle
  }

  private async tick(): Promise<void> {
    if (this.stopped || this.checking) return
    this.checking = true
    try {
      const job = parseIdleJob(readSmall(resolve(this.root, 'schedule.json')))
      if (!job || (this.activeId !== undefined && job.id !== this.activeId) || !await this.idle()) {
        this.activity()
        return
      }
      if (this.stopped || this.child !== undefined || !learningWindow(job) || this.attempted.has(job.id)
        || Date.now() - this.idleSince < job.idleSeconds * 1000 || freemem() < 4 * 1024 ** 3) return
      const receiptPath = resolve(this.root, 'receipts', job.id + '.json')
      if (readSmall(receiptPath) !== undefined) return
      const script = resolve(process.env.PHOENIX_RUNTIME_ROOT ?? process.cwd(), 'scripts', 'phoenix-local-learning.py')
      if (!statSync(script).isFile()) return
      // Persist admission before launching: restart never repeats an unverified job.
      this.attempted.add(job.id)
      await writeFileAtomic(receiptPath, JSON.stringify({ state: 'admitted', at: Date.now() }), { mode: 0o600, dirMode: 0o700 })
      if (this.stopped || !await this.idle() || Date.now() - this.idleSince < job.idleSeconds * 1000) {
        await writeFileAtomic(receiptPath, JSON.stringify({ state: 'interrupted', at: Date.now() }), { mode: 0o600, dirMode: 0o700 })
        return
      }
      this.interrupted = false
      this.activeId = job.id
      const output = resolve(this.root, 'candidate-' + job.id)
      const child = spawn(process.env.PHOENIX_LEARNING_PYTHON ?? 'python', [
        script, 'train', '--model', job.model, '--output', output,
        '--train', job.train, '--eval', job.eval, '--reviewed-data', '--report-telemetry',
        '--model-label', job.modelLabel, '--backend', job.backend, '--steps', String(job.steps),
        ...(job.trainSha256 && job.evalSha256 ? ['--train-sha256', job.trainSha256, '--eval-sha256', job.evalSha256] : []),
        '--seq-len', '1024', ...(job.resumeAdapter ? ['--resume-adapter', job.resumeAdapter] : []),
      ], { shell: false, windowsHide: true, stdio: 'ignore' })
      this.child = child
      this.settle = new Promise<void>((done) => {
        let finished = false
        const finish = async (code: number | null): Promise<void> => {
          if (finished) return
          finished = true
          const interrupted = this.interrupted
          try {
            // A terminated direct worker can leave its exclusive lock; only
            // remove the lock if its exact PID belongs to this exited child.
            const lock = dshHomePath('telemetry', 'local-training.lock')
            if (child.pid !== undefined && (await readFile(lock, 'utf8').catch(() => '')).trim() === String(child.pid)) {
              await unlink(lock).catch(() => undefined)
            }
            const status = object(readSmall(resolve(output, 'status.json')))
            const state = interrupted ? 'interrupted' : code === 0 && status?.state === 'completed' ? 'completed' : 'failed'
            if (state !== 'completed' && status?.state === 'running') {
              const updated = { ...status, state: 'failed', at: Date.now() }
              await writeFileAtomic(resolve(output, 'status.json'), JSON.stringify(updated), { mode: 0o600, dirMode: 0o700 })
              const latestPath = dshHomePath('telemetry', 'local-training.json')
              const latest = object(readSmall(latestPath))
              if (typeof status.runId === 'string' && latest?.runId === status.runId) {
                await writeFileAtomic(latestPath, JSON.stringify(updated), { mode: 0o600, dirMode: 0o700 })
              }
              const historyPath = dshHomePath('telemetry', 'local-training-history.json')
              try {
                if (statSync(historyPath).size <= 1_048_576) {
                  const history: unknown = JSON.parse(readFileSync(historyPath, 'utf8'))
                  if (Array.isArray(history)) {
                    const rows = history.slice(0, 32).map(row => object(row)?.runId === status.runId ? updated : row)
                    await writeFileAtomic(historyPath, JSON.stringify(rows), { mode: 0o600, dirMode: 0o700 })
                  }
                }
              } catch { /* Preserve unrelated history if the report cannot be reconciled. */ }
            }
            await writeFileAtomic(receiptPath, JSON.stringify({ state, at: Date.now() }), { mode: 0o600, dirMode: 0o700 })
          } finally {
            this.child = undefined
            this.activeId = undefined
            this.idleSince = Date.now()
            done()
          }
        }
        child.once('error', () => { void finish(null).catch(() => undefined) })
        child.once('exit', (code) => { void finish(code).catch(() => undefined) })
      })
    } catch { /* Missing schedule, unavailable idle proof or filesystem failure: never train. */ }
    finally { this.checking = false }
  }
}
