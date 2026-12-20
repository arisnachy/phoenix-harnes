import { configuredLocalMedia } from './local-media-install.js'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

type TrialFiles = Record<'exe' | 'diffusion' | 'encoder' | 'vae', string> & { vision?: string }
type TrialArgs = { prompt: string; seed: number; width: number; height: number; reference?: Blob }
interface TrialWorker {
  verifyQwenTrial(root: string, signal: AbortSignal, needsVision?: boolean): Promise<TrialFiles>
  runQwenTrial(root: string, files: TrialFiles, args: TrialArgs, signal: AbortSignal): Promise<Buffer>
}

export function configuredQwenTrialRoot(allowIncomplete = false): string | undefined {
  if (process.platform !== 'win32') return undefined
  try {
    const root = readFileSync(join(resolvePhoenixHome(), 'qwen-image-trial-root.txt'), 'utf8').trim()
    if (isAbsolute(root) && (allowIncomplete || [
      ['cuda12','sd-cli.exe'],
      ['verified-models','qwen-image-2.1-turbo-Q5_K_S.gguf'],
      ['verified-models','Qwen3-VL-8B-Instruct-UD-Q4_K_XL.gguf'],
      ['verified-models','qwen_image_2.1_vae_bf16.safetensors'],
    ].every((parts) => {
      try { return statSync(join(root,...parts)).isFile() } catch { return false }
    }))) return root
  } catch { /* Owner has not set an external Qwen-Image root. */ }
  return configuredLocalMedia()?.qwenRoot
}

/** Read the owner's local default without changing other image engines. */
export function qwenImagePreferred(): boolean {
  if (process.platform !== 'win32') return false
  try {
    return readFileSync(join(resolvePhoenixHome(), 'image-backend-preference.txt'), 'utf8').trim() === 'qwen-image'
  } catch { return false }
}

/** Presence only; this does not allocate GPU memory or certify readiness. */
export function qwenImageTrialStatus(): 'no_configurado' | 'archivos_incompletos' | 'archivos_presentes' {
  const root = configuredQwenTrialRoot()
  if (root === undefined) return 'no_configurado'
  const artifacts = [
    ['cuda12', 'sd-cli.exe'],
    ['verified-models', 'qwen-image-2.1-turbo-Q5_K_S.gguf'],
    ['verified-models', 'Qwen3-VL-8B-Instruct-UD-Q4_K_XL.gguf'],
    ['verified-models', 'qwen_image_2.1_vae_bf16.safetensors'],
  ] as const
  return artifacts.every((parts) => {
    try { return statSync(join(root, ...parts)).isFile() } catch { return false }
  }) ? 'archivos_presentes' : 'archivos_incompletos'
}

export async function loadQwenTrialWorker(): Promise<TrialWorker> {
  const url = new URL('../../../../scripts/phoenix-qwen-image-trial.mjs', import.meta.url)
  return await import(url.href) as TrialWorker
}
