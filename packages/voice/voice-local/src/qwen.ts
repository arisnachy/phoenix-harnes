import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

interface QwenVoiceDiscovery {
  readonly home?: string
  readonly platform?: NodeJS.Platform
  readonly exists?: (path: string) => boolean
  readonly read?: (path: string) => string | undefined
}

/** Discover an explicitly configured per-user Qwen CPU voice installation without starting it. */
export function detectInstalledQwenVoice(options: QwenVoiceDiscovery = {}):
  { readonly command: string; readonly args: readonly string[] } | undefined {
  if ((options.platform ?? process.platform) !== 'win32') return undefined
  const home = options.home ?? (process.env['PHOENIX_HOME']?.trim() || join(homedir(), '.phoenix'))
  const exists = options.exists ?? existsSync
  const read = options.read ?? ((path: string) => {
    try { return readFileSync(path, 'utf8') } catch { return undefined }
  })
  const root = read(join(home, 'qwen-voice-root.txt'))?.trim()
  if (root === undefined || !isAbsolute(root)) return undefined
  const required = [
    join(root, 'qwen-tts.exe'), join(root, 'models', 'qwen-talker-1.7b-voicedesign-Q8_0.gguf'),
    join(root, 'models', 'qwen-tokenizer-12hz-Q8_0.gguf'),
  ]
  if (!required.every(exists)) return undefined
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL('../../../../scripts/phoenix-qwen-voice-daemon.mjs', import.meta.url)), root],
  }
}


/** Discover Piper only when its per-user installation is explicitly enabled. */
export function detectInstalledPiperVoice(options: QwenVoiceDiscovery = {}):
  { readonly command: string; readonly args: readonly string[]; readonly expressions: readonly ('laughing' | 'sighing')[] } | undefined {
  if ((options.platform ?? process.platform) !== 'win32') return undefined
  const home = options.home ?? (process.env['PHOENIX_HOME']?.trim() || join(homedir(), '.phoenix'))
  const exists = options.exists ?? existsSync
  const read = options.read ?? ((path: string) => {
    try { return readFileSync(path, 'utf8') } catch { return undefined }
  })
  const root = read(join(home, 'piper-voice-root.txt'))?.trim()
  if (root === undefined || !isAbsolute(root)) return undefined
  const required = [
    join(root, '.venv', 'Scripts', 'python.exe'),
    join(root, 'es_MX-claude-high.onnx'),
    join(root, 'es_MX-claude-high.onnx.json'),
  ]
  if (!required.every(exists)) return undefined
  return {
    expressions: (['laughing', 'sighing'] as const).filter(cue => exists(join(root, 'expressions', cue + '.wav'))),
    command: process.execPath,
    args: [fileURLToPath(new URL('../../../../scripts/phoenix-qwen-voice-daemon.mjs', import.meta.url)), root, '--piper'],
  }
}
