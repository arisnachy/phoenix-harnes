import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { assertManagedLocalModelPath, type LocalModelPaths } from './paths.js'

/** An explicitly installed and pinned DFlash draft; never infer compatibility from a name.
 * @param paths - Managed local model directories.
 * @param modelId - Exact target artifact id selected in PHOENIX.
 * @param freeBytes - Observed free system RAM.
 * @returns Verified draft path, or undefined to keep ordinary inference.
 */
export async function prepareDflashDraft(paths: LocalModelPaths, modelId: string, freeBytes: number): Promise<string | undefined> {
  if (process.env['PHOENIX_LOCAL_SPECULATION'] !== 'dflash'
    || process.env['PHOENIX_LOCAL_DFLASH_TARGET'] !== modelId) return undefined
  const file = process.env['PHOENIX_LOCAL_DFLASH_DRAFT']
  const digest = process.env['PHOENIX_LOCAL_DFLASH_SHA256']?.toLowerCase()
  if (file === undefined || !/^[a-z0-9][a-z0-9._-]*\.gguf$/iu.test(file)
    || digest === undefined || !/^[a-f0-9]{64}$/u.test(digest)) return undefined
  try {
    const draft = assertManagedLocalModelPath(paths, path.join(paths.modelsDir, file))
    const info = await stat(draft)
    if (!info.isFile() || info.size <= 0 || !Number.isFinite(freeBytes)
      || freeBytes < info.size * 2 + 4_000_000_000) return undefined
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(draft)) {
      if (!Buffer.isBuffer(chunk)) return undefined
      hash.update(chunk)
    }
    return hash.digest('hex') === digest ? draft : undefined
  } catch {
    return undefined
  }
}
