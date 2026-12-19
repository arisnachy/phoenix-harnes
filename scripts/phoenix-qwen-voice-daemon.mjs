import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

const root = process.argv[2]
if (process.platform !== 'win32' || !root || !isAbsolute(root)) process.exit(1)
const piper = process.argv.includes('--piper')
const noPlayback = process.argv.includes('--render-only')
const exe = piper ? join(root, '.venv', 'Scripts', 'python.exe') : join(root, 'qwen-tts.exe')
const piperModel = join(root, 'es_MX-claude-high.onnx')
const weights = join(root, 'models', 'qwen-talker-1.7b-voicedesign-Q8_0.gguf')
const codec = join(root, 'models', 'qwen-tokenizer-12hz-Q8_0.gguf')
const pins = piper ? [
  [piperModel, '3ef40a71ea63852cd8ab7e6fa7d2ecdcfa67a0b47c9c48e3f10e02ee02083ea0'],
  [piperModel + '.json', '1afc81f703c0e4cb3b4d7c0dca096b8b54a98806807f0170cf5eb5557723c12d'],
] : [
  [exe, '1cfed2e23327e31612b52ef4f0f692ef784588ef9e10e64e8f8d6df5428021f0'],
  [weights, '575610ab1ddcca4dca6bd9a64bcd859d93bbad8764f9cab24e1dbc0c51f62276'],
  [codec, '1883beeed99348fc35e23dd225e9082f93f6f8c109330a33d935baa8acdbfd94'],
]
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const play = Buffer.from("$ErrorActionPreference='Stop'; $file=[Console]::In.ReadToEnd(); $player=[System.Media.SoundPlayer]::new($file); $player.Load(); $player.PlaySync()", 'utf16le').toString('base64')
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
const jobs = new Map()
let tail = Promise.resolve()
let verified
function verify(signal) {
  if (!verified) verified = (async () => {
    for (const [path, expected] of pins) {
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(path, { signal })) hash.update(bytes)
      if (hash.digest('hex') !== expected) throw new Error('Local voice asset failed verification')
    }
  })().catch(error => { verified = undefined; throw error })
  return verified
}

function run(command, args, stdin, env, signal) {
  signal.throwIfAborted()
  return new Promise((ok, fail) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env })
    const cancel = () => child.kill()
    let error
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    child.stdin.on('error', () => {})
    child.once('error', e => { error = e })
    child.once('close', code => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) fail(signal.reason)
      else if (error || code !== 0) fail(error || new Error('Local voice command failed: ' + code))
      else ok()
    })
    child.stdin.end(stdin, 'utf8')
  })
}

// One serialized CPU session, no CUDA allocation and no user text on the command line.
const piperProgram = `
import json,sys,wave,winsound,io,pathlib
try:
 from piper_tts import PiperVoice
except ImportError:
 from piper import PiperVoice
voice=PiperVoice.load(sys.argv[1],use_cuda=False)
print('ready',flush=True)
for line in sys.stdin:
 text,path,cue=json.loads(line)
 if cue in ('laughing','sighing'):
  clip=pathlib.Path(sys.argv[1]).parent/'expressions'/(cue+'.wav')
  if clip.stat().st_size>2000000: raise ValueError('oversized cue')
  data=clip.read_bytes()
  with wave.open(io.BytesIO(data),'rb') as source:
   if source.getsampwidth()!=2 or not 0<source.getnframes()<=source.getframerate()*5:
    raise ValueError('invalid cue')
  if not path: winsound.PlaySound(data,winsound.SND_MEMORY)
 if path:
  with wave.open(path,'wb') as audio:
   voice.synthesize_wav(text,audio)
 else:
  for chunk in voice.synthesize(text):
   buf=io.BytesIO()
   with wave.open(buf,'wb') as audio:
    audio.setnchannels(chunk.sample_channels)
    audio.setsampwidth(chunk.sample_width)
    audio.setframerate(chunk.sample_rate)
    audio.writeframes(chunk.audio_int16_bytes)
   winsound.PlaySound(buf.getvalue(),winsound.SND_MEMORY)
 print('done',flush=True)
`
let resident
function newPiper() {
  const child = spawn(exe, ['-I','-X','utf8','-u','-c',piperProgram,piperModel],
    { windowsHide:true, stdio:['pipe','pipe','ignore'] })
  const lines = createInterface({input:child.stdout})
  const clear = () => {
    if (resident?.child === child) resident = undefined
    lines.close()
    if (child.exitCode === null) child.kill()
  }
  child.once('error',clear)
  child.stdin.once('error',clear)
  child.once('close',clear)
  const ready = new Promise(resolve => {
    const closed = () => resolve(false)
    lines.once('close',closed)
    lines.once('line',line => {
      lines.off('close',closed)
      resolve(line === 'ready')
    })
  })
  return {child,lines,clear,ready}
}
async function renderPiper(text,path,signal,cue) {
  signal.throwIfAborted()
  const worker = resident ??= newPiper()
  if (!await worker.ready) throw Error('Piper failed to initialize')
  signal.throwIfAborted()
  await new Promise((resolve,reject) => {
    function finish(ok) {
      worker.lines.off('line',line)
      worker.lines.off('close',closed)
      signal.removeEventListener('abort',worker.clear)
      if (ok) resolve()
      else reject(signal.reason ?? Error('Piper worker stopped'))
    }
    const closed = () => finish(false)
    const line = message => { if (message === 'done') finish(true) }
    worker.lines.once('close',closed)
    worker.lines.on('line',line)
    signal.addEventListener('abort',worker.clear,{once:true})
    worker.child.stdin.write(JSON.stringify([text,path,cue]) + '\n')
  })
}
process.once('exit', () => resident?.clear())

async function speak(frame, signal) {
  await verify(signal)
  if (piper && !noPlayback) {
    let cue = frame.expression
    for (const chunk of frame.chunks) {
      if (!chunk.trim()) continue
      await renderPiper(chunk,null,signal,cue)
      cue = undefined
    }
    return
  }
  const style = (frame.gender === 'masculine' ? 'Adult male' : 'Adult female')
    + ' voice speaking conversational Dominican Spanish, warm and clear, natural pauses. Read the given text without adding words.'
  const text = frame.chunks.join(' ').trim()
  const temp = await mkdtemp(join(tmpdir(), 'phoenix-qwen-voice-'))
  const wav = join(temp, 'speech.wav')
  try {
    if (piper) {
      await renderPiper(text,wav,signal,frame.expression)
    } else {
      await run(exe, ['--model', weights, '--codec', codec, '--instruct', style, '--lang', 'Spanish', '--seed', '42', '-o', wav],
        text, { ...process.env, QWENTTS_N_THREADS: '4' }, signal)
    }
    signal.throwIfAborted()
    const audio = await readFile(wav, { signal })
    if (audio.length < 44 || audio.subarray(0, 4).toString('ascii') !== 'RIFF'
      || audio.subarray(8, 12).toString('ascii') !== 'WAVE') throw new Error('Invalid local WAV')
    if (!noPlayback) await run(powershell, ['-NoProfile','-NonInteractive','-EncodedCommand',play], wav, process.env, signal)
  } finally {
    await rm(wav, { force: true }).catch(() => {})
    await rmdir(temp).catch(() => {})
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
function shutdown() { for (const controller of jobs.values()) controller.abort(); rl.close(); process.stdin.destroy() }
rl.on('close', () => { resident?.clear(); for (const controller of jobs.values()) controller.abort() })
rl.on('line', line => {
  if (line.length > 8000) return
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame?.type === 'shutdown') { shutdown(); return }
  if (typeof frame?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(frame.id)) return
  if (frame.type === 'cancel') { jobs.get(frame.id)?.abort(); return }
  if (frame.type !== 'speak' || jobs.has(frame.id)) return
  if (!/^es(?:-|$)/i.test(frame.language) || !Array.isArray(frame.chunks)
    || !frame.chunks.every(x => typeof x === 'string') || !frame.chunks.join(' ').trim()
    || frame.chunks.join(' ').length > (piper ? 2000 : 360) || jobs.size >= 2) {
    emit({ type: 'error', id: frame.id, message: 'Voz local no disponible para esta frase.' })
    return
  }
  const controller = new AbortController()
  jobs.set(frame.id, controller)
  tail = tail.then(async () => {
    try { await speak(frame, controller.signal); emit({ type: 'done', id: frame.id }) }
    catch { emit({ type: 'error', id: frame.id, message: 'No se completó la voz local.' }) }
    finally { jobs.delete(frame.id) }
  })
})
if (piper) {
  await verify(new AbortController().signal)
  if (!rl.closed) {
    resident = newPiper()
    if (!await resident.ready) throw Error('Piper failed to initialize')
  }
}
if (!rl.closed) emit({ type: 'ready' })
