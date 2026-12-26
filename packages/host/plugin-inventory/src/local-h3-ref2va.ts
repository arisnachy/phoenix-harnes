import { lstatSync, readFileSync, statSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { dirname, join, relative, win32 } from 'node:path'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

export const singularityH3Profile = 'singularity-v3-turbofusion8'
export const originalH3Profile = 'original-anyflow4'
const originalCheckpoint = 'minimax_h3_ref2va_pruned_int8_convrot.safetensors'
const singularityCheckpoint = 'Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_TurboFusion8s_pruned_int8_convrot.safetensors'

type Ref2vaProfile = { id: string }

/** The owner's local preference persists independently from the launcher process. */
export function configuredRef2vaProfile(): Ref2vaProfile {
  const marker = join(resolvePhoenixHome(), 'video-ref2va-profile.json')
  try {
    const file = lstatSync(marker)
    if (!file.isFile() || file.isSymbolicLink() || file.size > 4096) throw Error('Preferencia Ref2VA local inválida.')
    const data = JSON.parse(readFileSync(marker, 'utf8').replace(/^\uFEFF/u, '')) as Record<string, unknown>
    if (data?.version !== 1 || (data.id !== 'hybrid-anyflow4' && data.id !== singularityH3Profile && data.id !== originalH3Profile)) {
      throw Error('Perfil Ref2VA local inválido.')
    }
    return { id: data.id }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    return { id: process.env.PHOENIX_H3_PROFILE || 'hybrid-anyflow4' }
  }
}

type Ref2vaMedia = { root: string; runtime: string; python: string; profile?: string }
interface Ref2vaWorker {
  prepareRef2vaWav(input: Buffer, seconds: number): Buffer
  verifyRef2va(root: string, signal: AbortSignal, preference?: Ref2vaProfile): Promise<Ref2vaMedia>
  renderRef2va(media: Ref2vaMedia, reference: Buffer, prompt: string, signal: AbortSignal,
    seconds?: number, previous?: Buffer, guide?: Buffer, namedRefs?: readonly Buffer[], seed?: number,
    previousTail?: Buffer): Promise<Buffer>
  renderRef2vaTakes(media: Ref2vaMedia, reference: Buffer, prompt: string, signal: AbortSignal,
    seconds?: number, previous?: Buffer, guide?: Buffer, namedRefs?: readonly Buffer[], seed?: number,
    previousTail?: Buffer): AsyncIterable<Buffer>
}

/**
 * Read the explicit owner setting for a pre-existing Windows Ref2VA runtime.
 * @returns Existing root when the entry points and hybrid weights are present.
 */
export function configuredRef2vaRoot(): string | undefined {
  if (process.platform !== 'win32') return undefined
  try {
    const marker = join(resolvePhoenixHome(), 'video-ref2va-root.txt')
    const root = readFileSync(marker, 'utf8').replace(/^\uFEFF/u, '').trim()
    if (!win32.isAbsolute(root) || !/^[a-z]:[\\/]/iu.test(root)) return undefined
    const runtime = join(root, 'runtime', 'ComfyUI_windows_portable')
    const preference = configuredRef2vaProfile()
    const checkpoint = join(root, 'models', 'diffusion_models', preference.id === singularityH3Profile
      ? singularityCheckpoint : preference.id===originalH3Profile ? originalCheckpoint : 'minimax_h3_hybrid_fl2va_ref2va_b30-49-int8.safetensors')
    return statSync(join(runtime, 'python_embeded', 'python.exe')).isFile()
      && statSync(join(runtime, 'ComfyUI', 'main.py')).isFile()
      && statSync(checkpoint).isFile()
      ? root : undefined
  } catch { return undefined }
}

/** Import the packaged worker without starting ComfyUI.
 * @returns Render and asset verification functions.
 */
export async function loadRef2vaWorker(): Promise<Ref2vaWorker> {
  const url = new URL('../../../../scripts/phoenix-ref2va-worker.mjs', import.meta.url)
  return await import(url.href) as Ref2vaWorker
}

/**
 * Read only a named PCM guide from the active workspace.
 * @param workspace - Active local workspace, not a tool-supplied directory.
 * @param filename - Explicitly requested WAV base name.
 * @param signal - Cancellation signal for the local read.
 * @returns Bounded WAV bytes for the MiniMax worker.
 */
export async function readRef2vaGuide(workspace: string, filename: string, signal: AbortSignal): Promise<Buffer> {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_ .-]{0,119}\.wav$/iu.test(filename)
    || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])\./iu.test(filename)) {
    throw Error('Usa solo el nombre del WAV que está en la raíz del espacio de trabajo.')
  }
  signal.throwIfAborted()
  const root = await realpath(workspace)
  const source = await realpath(join(root, filename))
  if (relative(root, dirname(source))) throw Error('El WAV debe estar dentro del espacio de trabajo.')
  const file = await open(source, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size < 44 || info.size > 3_200_000) throw Error('WAV local inválido o demasiado grande.')
    const data = Buffer.alloc(info.size)
    const { bytesRead } = await file.read(data, 0, info.size, 0)
    signal.throwIfAborted()
    if (bytesRead !== info.size) throw Error('No se pudo leer el WAV completo.')
    return data
  } finally {
    await file.close()
  }
}
