import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

export interface LocalMediaInstall {
  readonly h3Root: string
  readonly qwenRoot: string
  readonly converter: string
}

export function configuredLocalMedia(allowIncomplete = false): LocalMediaInstall | undefined {
  if (process.platform !== 'win32') return undefined
  const candidates = [join(resolvePhoenixHome(), 'local-media-install.json')]
  if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'PHOENIX','media','minimax-h3-rtx3060-v1','ready.json'))
  for (const file of candidates) {
    try {
      const value = JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/u,'')) as Partial<LocalMediaInstall> & { schema?: unknown; profile?: unknown }
      if (value.schema !== 1 || value.profile !== 'minimax-h3-rtx3060-v1'
        || typeof value.h3Root !== 'string' || !/^[A-Z]:[\\/]/iu.test(value.h3Root)
        || typeof value.qwenRoot !== 'string' || !/^[A-Z]:[\\/]/iu.test(value.qwenRoot)
        || typeof value.converter !== 'string' || !/^[A-Z]:[\\/]/iu.test(value.converter)
        || !isAbsolute(value.converter) || !/[\\/]python\.exe$/iu.test(value.converter)) continue
      const h3Root = value.h3Root
      if (!allowIncomplete && ![
        value.converter, join(value.qwenRoot,'cuda12','sd-cli.exe'),
        ...['minimax_h3_fl2va_pruned_int8_convrot.safetensors','qwen3vl_32b_minimax_h3-Q4_K_M.gguf',
          'minimax_h3_video_vae_int8_convrot.safetensors','minimax_h3_audio_vae_fp32.safetensors']
          .map(file => join(h3Root,'models',file)),
      ].every(existsSync)) continue
      return { h3Root: value.h3Root, qwenRoot: value.qwenRoot, converter: value.converter }
    } catch { /* Ignore missing manifests or an installation not yet verified. */ }
  }
  return undefined
}
