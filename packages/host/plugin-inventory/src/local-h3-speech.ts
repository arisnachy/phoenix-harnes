import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { resolvePhoenixHome } from './local-model/node-runtime.js'

const program = `import hashlib, io, pathlib, re, sys, wave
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
text = sys.argv[2]
cue = model.parent / 'expressions' / 'laughing.wav'
laugh = b''
match = re.match(r'^[¡!]?(?:ja){2,}[!., ]+(?=[¡¿A-Za-zÁÉÍÓÚ])',text,re.I)
if match and cue.is_file() and cue.stat().st_size < 2000000:
    data = cue.read_bytes()
    if hashlib.sha256(data).hexdigest() == 'fa8b150fbebc85e744bf88ec3a4e59c778f004e6538bf0c68421c426011633e2':
        with wave.open(io.BytesIO(data),'rb') as sample:
            import numpy as np
            pcm = np.frombuffer(sample.readframes(sample.getnframes()),dtype='<i2').astype(np.int32)
            laugh = (pcm.reshape(-1,2).sum(axis=1)//2).astype('<i2').tobytes()
buf = io.BytesIO()
with wave.open(buf,'wb') as out:
    if sys.argv[2]:
        voice = PiperVoice.load(str(model),use_cuda=False)
        speech = io.BytesIO()
        with wave.open(speech,'wb') as dst:
            voice.synthesize_wav(text[match.end():] if laugh else text,dst)
        speech.seek(0)
        with wave.open(speech,'rb') as src:
            if laugh and src.getparams()[:3] != (1,2,22050):
                raise ValueError('Incompatible cue sample rate')
            out.setparams(src.getparams())
            out.writeframes(laugh + src.readframes(src.getnframes()))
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
