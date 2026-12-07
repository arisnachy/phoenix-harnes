/** Read only owner-promoted adapters bound to the exact managed GGUF artifact. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { dshHomePath } from '@phoenix-ai/dsh-home-paths'
import { writeFileAtomic } from '@phoenix-ai/dsh-atomic-write'

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}
function pointer(id: string): string | undefined {
  return /^[A-Za-z0-9_.-]{1,100}$/u.test(id) ? dshHomePath('local-learning', 'adapters', id + '.json') : undefined
}
async function read(path: string): Promise<Record<string, unknown> | undefined> {
  if ((await stat(path)).size > 16_384) return undefined
  return object(JSON.parse(await readFile(path, 'utf8')) as unknown)
}
async function matches(path: string, raw: unknown): Promise<boolean> {
  const expected = object(raw)
  const actual = await stat(path)
  return actual.isFile() && expected?.size === actual.size && expected.mtimeMs === Math.floor(actual.mtimeMs)
}
async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    const bytes: unknown = chunk
    if (!Buffer.isBuffer(bytes)) throw new Error('Expected binary adapter file contents')
    hash.update(bytes)
  }
  return hash.digest('hex')
}

/**
 * Resolves only an enabled adapter bound to the current base model and verified on disk.
 * @param id - Managed local model ID used to look up the promotion receipt.
 * @param modelPath - Path to the base artifact selected for inference.
 * @returns The verified adapter path, or undefined to run the base model alone.
 */
export async function resolveLearnedAdapter(id: string, modelPath: string): Promise<string | undefined> {
  const file = pointer(id)
  if (file === undefined) return undefined
  try {
    const receipt = await read(file)
    if (!receipt || receipt.enabled !== true || receipt.modelId !== id
      || typeof receipt.model !== 'string' || resolve(receipt.model) !== resolve(modelPath)
      || typeof receipt.adapter !== 'string' || !isAbsolute(receipt.adapter)
      || resolve(receipt.adapter) === resolve(modelPath)) return undefined
    const base = object(receipt.base)
    const candidate = object(receipt.candidate)
    if (!base || !candidate || typeof base.cases !== 'number' || base.cases < 8
      || !Number.isSafeInteger(base.cases) || candidate.cases !== base.cases
      || typeof base.passed !== 'number' || !Number.isSafeInteger(base.passed) || base.passed < 0
      || typeof candidate.passed !== 'number' || !Number.isSafeInteger(candidate.passed)
      || candidate.passed <= base.passed || candidate.passed > base.cases
      || candidate.passed / base.cases < .75
      || typeof base.seconds !== 'number' || !Number.isFinite(base.seconds) || base.seconds <= 0
      || typeof candidate.seconds !== 'number' || !Number.isFinite(candidate.seconds) || candidate.seconds <= 0
      || candidate.seconds > base.seconds * 1.5) return undefined
    if (!await matches(modelPath, receipt.baseFingerprint) || !await matches(receipt.adapter, receipt.adapterFingerprint)) return undefined
    // The base was hashed during evaluation; fast startup checks its file identity.
    // Rehash the smaller adapter before allowing it into the runtime.
    if (typeof receipt.baseSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(receipt.baseSha256)
      || typeof receipt.adapterSha256 !== 'string' || await digest(receipt.adapter) !== receipt.adapterSha256) return undefined
    return receipt.adapter
  } catch { return undefined }
}

/**
 * Disables the current adapter only when its receipt still matches the rejected candidate.
 * @param id - Managed local model ID holding the receipt.
 * @param adapter - Exact adapter path that failed.
 */
export async function rejectLearnedAdapter(id: string, adapter: string): Promise<void> {
  const file = pointer(id)
  if (file === undefined) return
  try {
    const receipt = await read(file)
    if (receipt?.enabled !== true || receipt.adapter !== adapter) return
    await writeFileAtomic(file, JSON.stringify({ ...receipt, enabled: false, rejectedAt: Date.now() }), { mode: 0o600, dirMode: 0o700 })
  } catch { /* The base fallback must not depend on persistence. */ }
}

/**
 * Reads an enabled CPU configuration backed by repeatable performance measurements.
 * @param id - Managed local model whose tuning receipt to inspect.
 * @param modelPath - Current base artifact, checked against the receipt fingerprint.
 * @param logicalCpus - Observed logical CPU count for matching the measured host configuration.
 * @returns The validated worker thread count, or undefined to keep the ordinary setting.
 */
export async function resolveLearnedThreads(id: string, modelPath: string, logicalCpus: number): Promise<number | undefined> {
  if (!/^[A-Za-z0-9_.-]{1,100}$/u.test(id)) return undefined
  try {
    const receipt = await read(dshHomePath('local-learning', 'tuning', id + '.json'))
    if (!receipt || receipt.enabled !== true || receipt.modelId !== id
      || receipt.logicalCpus !== logicalCpus || typeof receipt.model !== 'string'
      || resolve(receipt.model) !== resolve(modelPath) || !await matches(modelPath, receipt.baseFingerprint)
      || typeof receipt.threads !== 'number' || !Number.isSafeInteger(receipt.threads)
      || receipt.threads < 1 || receipt.threads > Math.min(16, Math.max(1, logicalCpus - 1))) return undefined
    const baseline = object(receipt.base)
    const first = object(receipt.first)
    const second = object(receipt.second)
    if (!baseline || !first || !second || typeof baseline.cases !== 'number' || baseline.cases < 8
      || typeof baseline.passed !== 'number' || typeof baseline.seconds !== 'number'
      || !Number.isFinite(baseline.seconds) || baseline.seconds <= 0) return undefined
    for (const trial of [first, second]) {
      if (trial.cases !== baseline.cases || typeof trial.passed !== 'number' || trial.passed < baseline.passed
        || trial.passed > baseline.cases || typeof trial.seconds !== 'number' || !Number.isFinite(trial.seconds)
        || trial.seconds <= 0 || trial.seconds > baseline.seconds * .9) return undefined
    }
    return receipt.threads
  } catch { return undefined }
}
