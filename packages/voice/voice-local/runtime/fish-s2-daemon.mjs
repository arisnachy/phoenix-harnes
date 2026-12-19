import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'

if (process.platform !== 'win32' || !isAbsolute(process.argv[2] ?? '')) process.exit(1)
const config = JSON.parse(await readFile(process.argv[2], 'utf8'))
const keys = ['exe', 'model', 'tokenizer', 'reference', 'laugh']
for (const key of keys) {
  const asset = config.assets?.[key]
  if (typeof asset?.path !== 'string' || !isAbsolute(asset.path) ||
      typeof asset.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(asset.sha256)) process.exit(2)
  await access(asset.path)
}
if (typeof config.referenceText !== 'string' || !config.referenceText.trim() || config.referenceText.length > 250) process.exit(2)

const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(?:SystemRoot|WINDIR|SYSTEMDRIVE|PATH|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PATHEXT|ComSpec|ProgramFiles(?:\(x86\))?)$/iu.test(k)))
const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const play = Buffer.from("$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $p=[System.Media.SoundPlayer]::new([Console]::In.ReadToEnd()); $p.Load(); $p.PlaySync()", 'utf16le').toString('base64')
const renderOnly = process.argv.includes('--render-only')
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
let verified = false

async function verify(signal) {
  if (verified) return
  for (const key of keys) {
    const asset = config.assets[key]
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(asset.path, { signal })) hash.update(bytes)
    if (hash.digest('hex') !== asset.sha256) throw new Error('Fish local voice asset failed verification')
  }
  verified = true
}

function run(command, args, input, signal) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
    const abort = () => child.kill()
    let failure
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    child.stdin.on('error', () => {})
    child.once('error', error => { failure = error })
    child.once('close', code => {
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else if (failure || code !== 0) reject(failure ?? Error('Fish local subprocess failed: ' + code))
      else resolve()
    })
    child.stdin.end(input, 'utf8')
  })
}

function pcm16(input) {
  if (input.length < 48 || input.length > 48_000_000 || input.toString('ascii', 0, 4) !== 'RIFF'
      || input.toString('ascii', 8, 12) !== 'WAVE') throw Error('Invalid Fish WAV file')
  let fmt, data
  for (let i = 12; i + 8 <= input.length;) {
    const key = input.toString('ascii', i, i + 4)
    const n = input.readUInt32LE(i + 4)
    if (i + 8 + n > input.length) throw Error('Truncated Fish WAV file')
    if (key === 'fmt ') fmt = input.subarray(i + 8, i + 8 + n)
    if (key === 'data') data = input.subarray(i + 8, i + 8 + n)
    i += 8 + n + (n & 1)
  }
  if (!fmt || fmt.length < 16 || !data?.length) throw Error('Missing Fish audio')
  const type = fmt.readUInt16LE(0), channels = fmt.readUInt16LE(2), rate = fmt.readUInt32LE(4)
  const bits = fmt.readUInt16LE(14)
  if (channels !== 1 || rate < 8000 || rate > 48000) throw Error('Unsupported Fish audio format')
  if (type === 1 && bits === 16 && data.length % 2 === 0) return input
  if (type !== 3 || bits !== 32 || data.length % 4 !== 0) throw Error('Unsupported Fish sample encoding')
  const out = Buffer.alloc(44 + data.length / 2)
  out.write('RIFF', 0); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28)
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34)
  out.write('data', 36); out.writeUInt32LE(out.length - 44, 40)
  for (let i = 0; i < data.length; i += 4) {
    const sample = data.readFloatLE(i)
    if (!Number.isFinite(sample)) throw Error('Invalid Fish audio sample')
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + i / 2)
  }
  return out
}

async function speak(frame, signal) {
  await verify(signal)
  const temp = await mkdtemp(join(tmpdir(), 'phoenix-fish-local-'))
  try {
    for (const part of frame.parts) {
      signal.throwIfAborted()
      if (part.kind === 'laugh') {
        if (!renderOnly) await run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', play],
          config.assets.laugh.path, signal)
        continue
      }
      const speech = join(temp, 'speech.wav')
      const wav = join(temp, 'play.wav')
      await run(config.assets.exe.path, ['--model', config.assets.model.path, '--tokenizer',
        config.assets.tokenizer.path, '--prompt-audio', config.assets.reference.path,
        '--prompt-text', config.referenceText, '-text', part.text, '-threads', '6',
        '-temp', '0.8', '-max-tokens', '512', '--output', speech], '', signal)
      await writeFile(wav, pcm16(await readFile(speech, { signal })), { flag: 'wx', signal })
      if (!renderOnly) await run(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', play], wav, signal)
      await rm(speech, { force: true }); await rm(wav, { force: true })
    }
  } finally {
    await rm(join(temp, 'speech.wav'), { force: true })
    await rm(join(temp, 'play.wav'), { force: true })
    await rmdir(temp)
  }
}

const jobs = new Map()
let tail = Promise.resolve()
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
function shutdown() { for (const controller of jobs.values()) controller.abort(); rl.close() }
rl.on('close', () => { for (const controller of jobs.values()) controller.abort() })
process.once('SIGTERM', shutdown)
rl.on('line', line => {
  if (line.length > 8000) return
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame?.type === 'shutdown') { shutdown(); return }
  if (typeof frame?.id !== 'string' || !/^[a-f0-9-]{36}$/iu.test(frame.id)) return
  if (frame.type === 'cancel') { jobs.get(frame.id)?.abort(); return }
  if (frame.type !== 'speak' || jobs.has(frame.id)) return
  if (typeof frame.language !== 'string' || !/^es(?:-|$)/iu.test(frame.language)
    || !Array.isArray(frame.parts) || !frame.parts.length || frame.parts.length > 5 || jobs.size >= 2
    || !frame.parts.every(part => part?.kind === 'laugh' ||
      (part?.kind === 'speak' && typeof part.text === 'string' && part.text.length > 0 && part.text.length <= 200
       && /^(?:\[[a-z -]{1,30}\] )?[^\[\]<>]+$/u.test(part.text)))) {
    emit({ type: 'error', id: frame.id, message: 'La voz local no aceptó la frase.' })
    return
  }
  const controller = new AbortController()
  jobs.set(frame.id, controller)
  tail = tail.then(async () => {
    try { await speak(frame, controller.signal); emit({ type: 'done', id: frame.id }) }
    catch { emit({ type: 'error', id: frame.id, message: 'Fish local no terminó la síntesis.' }) }
    finally { jobs.delete(frame.id) }
  })
})
emit({ type: 'ready' })
