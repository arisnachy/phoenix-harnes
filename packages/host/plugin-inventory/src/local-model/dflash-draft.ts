import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath, statfs } from 'node:fs/promises'
import path from 'node:path'
import { getLocalModel } from './catalog.js'
import { downloadVerifiedArtifact } from './download.js'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

const QWEN_4B_DFLASH = {
  target: 'qwen3.5-4b-q4-k-m',
  file: 'phoenix-qwen35-4b-dflash-Q4_0.gguf',
  digest: '2772878b6b2b4e607c42bfcee5a429b54be27f7a57e86a3108e9e437cb5c79ff',
  size: 367939840,
  source: 'https://huggingface.co/shujunyi/Qwen3.5-4B-DFlash-Q4_0-GGUF/resolve/62493ffc3bf3a1c2351afbebac8b73bcc52c103e/qwen35-4b-dflash-Q4_0.gguf',
} as const

async function regularFile(file: string): Promise<boolean> {
  try { return (await lstat(file)).isFile() } catch { return false }
}

async function verifyDraft(file: string, digest: string, freeBytes: number): Promise<boolean> {
  if (!await regularFile(file)) return false
  const info = await lstat(file)
  if (info.size <= 0 || freeBytes < info.size * 2 + 4_000_000_000) return false
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) {
    const bytes: unknown = chunk
    if (!Buffer.isBuffer(bytes)) return false
    hash.update(bytes)
  }
  return hash.digest('hex') === digest
}

async function safeDestination(file: string): Promise<boolean> {
  try { return (await lstat(file)).isFile() } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/**
 * Resolve an exact, integrity-pinned draft automatically for managed GGUF targets.
 * Unknown targets and external engines are never guessed from model names.
 * @param paths - Managed local model directories.
 * @param modelId - Exact target artifact id selected in PHOENIX.
 * @param freeBytes - Observed free system RAM.
 * @returns Verified draft path, or undefined to keep ordinary inference.
 */
export async function prepareDflashDraft(paths: LocalModelPaths, modelId: string, freeBytes: number): Promise<string | undefined> {
  const mode = process.env['PHOENIX_LOCAL_SPECULATION'] ?? 'auto'
  if (!Number.isFinite(freeBytes) || (mode !== 'auto' && mode !== 'dflash')) return undefined
  const manual = mode === 'dflash'
  if (manual && process.env['PHOENIX_LOCAL_DFLASH_TARGET'] !== modelId) return undefined
  if (!manual && modelId !== QWEN_4B_DFLASH.target) return undefined
  const file = manual ? process.env['PHOENIX_LOCAL_DFLASH_DRAFT'] : QWEN_4B_DFLASH.file
  const digest = manual ? process.env['PHOENIX_LOCAL_DFLASH_SHA256']?.toLowerCase() : QWEN_4B_DFLASH.digest
  if (file === undefined || !/^[a-z0-9][a-z0-9._-]*\.gguf$/iu.test(file)
    || digest === undefined || !/^[a-f0-9]{64}$/u.test(digest)) return undefined
  try {
    const draft = assertManagedLocalModelPath(paths, path.join(paths.modelsDir, file))
    const root = await realpath(paths.root)
    const models = await realpath(paths.modelsDir)
    if (path.relative(path.join(root, 'models'), models) !== '') return undefined
    if (manual) return await verifyDraft(draft, digest, freeBytes) ? draft : undefined

    const model = getLocalModel(modelId)
    if (model?.backend !== 'llama-server'
      || freeBytes < model.estimatedRamBytes + 1_000_000_000 + QWEN_4B_DFLASH.size * 2) return undefined
    if (await verifyDraft(draft, digest, freeBytes)) return draft
    if (!await safeDestination(draft) || !await safeDestination(`${draft}.part`)) return undefined
    const disk = await statfs(models)
    if (disk.bavail * disk.bsize < QWEN_4B_DFLASH.size + 512_000_000) return undefined
    // Optional provisioning cannot hold startup indefinitely. Partial downloads
    // remain resumable, and the regular target still starts on any failure.
    const result = await downloadVerifiedArtifact({
      sourceUrl: QWEN_4B_DFLASH.source,
      destinationPath: draft,
      expectedSha256: digest,
      expectedSizeBytes: QWEN_4B_DFLASH.size,
      fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }),
    })
    return result.path
  } catch {
    return undefined
  }
}
