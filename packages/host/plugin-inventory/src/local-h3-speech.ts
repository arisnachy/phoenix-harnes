import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

const program = `import hashlib, io, pathlib, sys, wave
try:
    from piper_tts import PiperVoice
except ImportError:
    from piper import PiperVoice
model = pathlib.Path(sys.argv[1])
for path, digest in [(model, '3ef40a71ea63852cd8ab7e6fa7d2ecdcfa67a0b47c9c48e3f10e02ee02083ea0'),
                     (model.with_suffix('.onnx.json'), '1afc81f703c0e4cb3b4d7c0dca096b8b54a98806807f0170cf5eb5557723c12d')]:
    with path.open('rb') as f:
        if hashlib.sha256(f.read()).hexdigest() != digest:
            raise ValueError('Unexpected voice model')
buf = io.BytesIO()
with wave.open(buf,'wb') as out:
    if sys.argv[2]:
        PiperVoice.load(str(model),use_cuda=False).synthesize_wav(sys.argv[2],out)
    else:
        out.setparams((1,2,22050,0,'NONE','NONE'))
        out.writeframes(bytes(4410))
sys.stdout.buffer.write(buf.getvalue())
`

/** Resolve only the installed Spanish voice, never a path supplied by the model.
 * @param language - Requested speech language.
 * @returns CPU renderer for literal dialogue or undefined for native H3 audio.
 */
export function spanishH3Guide(language?: string) {
  if (process.platform !== 'win32' || !/^(?:spanish|español|es(?:-[a-z0-9]+)?)$/iu.test(language?.trim() ?? '')) return undefined
  let root: string
  try {
    root = readFileSync(join(resolvePhoenixHome(), 'piper-voice-root.txt'), 'utf8').trim()
  } catch { return undefined }
  if (!isAbsolute(root)) return undefined
  const python = join(root, '.venv', 'Scripts', 'python.exe')
  return async (text: string, signal: AbortSignal) => {
    const { stdout } = await promisify(execFile)(python,
      ['-I', '-X', 'utf8', '-c', program, join(root, 'es_MX-claude-high.onnx'), text],
      { signal, encoding: 'buffer', windowsHide: true, maxBuffer: 8_000_000, timeout: 45_000 })
    return stdout
  }
}
