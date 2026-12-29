import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, appendFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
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

// Optional resident-server section: { backend: 'vulkan'|'cuda'|'cpu', device, threads }.
// Absent or partial values fall back to safe defaults; invalid values exit(2).
const serverOptions = config.server && typeof config.server === 'object' ? config.server : {}
const backend = process.argv.includes('--mobile-audio') ? 'cpu' : (serverOptions.backend ?? 'cpu')
if (!['vulkan', 'cuda', 'cpu'].includes(backend)) process.exit(2)
const device = serverOptions.device ?? 0
if (!Number.isInteger(device) || device < 0 || device > 16) process.exit(2)
const threads = serverOptions.threads ?? 6
if (!Number.isInteger(threads) || threads < 1 || threads > 64) process.exit(2)

const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(?:SystemRoot|WINDIR|SYSTEMDRIVE|PATH|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PATHEXT|ComSpec|ProgramFiles(?:\(x86\))?)$/iu.test(k)))
const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const playEncoded = Buffer.from("$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); while (($line = [Console]::In.ReadLine()) -ne $null) { if ($line) { $p = [System.Media.SoundPlayer]::new($line); $p.Load(); $p.PlaySync(); $p.Dispose() } }", 'utf16le').toString('base64')
// Dedicated child process only. Mobile requests cannot change the output of a Desktop daemon.
const mobileAudio = process.argv.includes('--mobile-audio')
const renderOnly = process.argv.includes('--render-only')
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')

// Diagnostics go to a capped file: the host may not drain this process's stderr.
const logPath = join(tmpdir(), 'phoenix-fish-s2-daemon.log')
async function log(...parts) {
  try {
    const info = await stat(logPath).catch(() => ({ size: 0 }))
    if (info.size > 512_000) await rm(logPath, { force: true })
    await appendFile(logPath, `[${new Date().toISOString()}] ${parts.join(' ')}\n`)
  } catch {}
}

let verified = false

async function verify(signal) {
  if (verified) return
  const started = Date.now()
  for (const key of keys) {
    const asset = config.assets[key]
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(asset.path, { signal })) hash.update(bytes)
    if (hash.digest('hex') !== asset.sha256) throw new Error('Fish local voice asset failed verification')
  }
  verified = true
  await log(`verify ok in ${Date.now() - started}ms`)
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

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason) }, { once: true })
  })
}

async function freePort() {
  const probe = createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

function tcpProbe(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    let settled = false
    const finish = outcome => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(outcome)
    }
    const timer = setTimeout(() => finish(false), 2000)
    timer.unref()
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

// --- Resident HTTP server ---------------------------------------------------
// The model is loaded once and reused across utterances instead of being
// reloaded per part. The TCP port only opens once the model is resident, so
// a successful probe means the server is ready to synthesize.
const demoted = new Set()
const candidatesFor = () => (backend === 'cpu' ? ['cpu'] : [backend, 'cpu']).filter(name => !demoted.has(name))
let engine = null

function spawnServer(name, port) {
  const args = ['--server', '-H', '127.0.0.1', '-P', String(port),
    '--model', config.assets.model.path, '--tokenizer', config.assets.tokenizer.path,
    '--prompt-audio', config.assets.reference.path, '--prompt-text', config.referenceText,
    '--threads', String(threads)]
  if (name !== 'cpu') args.push(`--${name}`, String(device))
  const child = spawn(config.assets.exe.path, args, {
    env, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let tail = ''
  child.stderr.on('data', chunk => { if (tail.length < 4000) tail += chunk.toString() })
  child.stderr.on('error', () => {})
  child.on('error', () => {})
  return { child, backend: name, port, stderr: () => tail }
}

async function ensureServer(signal) {
  if (engine && engine.child.exitCode === null) return engine
  const order = candidatesFor()
  if (!order.length) throw Error('Fish local voice server has no viable backend')
  for (const name of order) {
    signal.throwIfAborted()
    const port = await freePort()
    const candidate = spawnServer(name, port)
    const started = Date.now()
    try {
      while (Date.now() - started < (name === 'cpu' ? 240_000 : 180_000)) {
        signal.throwIfAborted()
        if (candidate.child.exitCode !== null) {
          throw Error(`exited code ${candidate.child.exitCode}: ${candidate.stderr().slice(-300)}`)
        }
        if (await tcpProbe(port)) {
          engine = candidate
          await log(`server ready backend=${name} port=${port} in ${Date.now() - started}ms`)
          candidate.child.once('exit', () => { if (engine?.child === candidate) engine = null })
          return candidate
        }
        await sleep(300, signal)
      }
      throw Error('startup timeout')
    } catch (error) {
      candidate.child.kill()
      await log(`server backend=${name} failed: ${error.message}`)
    }
  }
  throw Error('Fish local voice server could not start')
}

async function synthesize(text, signal) {
  const started = Date.now()
  for (let round = 0; ; round++) {
    const active = await ensureServer(signal)
    try {
      for (let busy = 0; busy < 20; busy++) {
        signal.throwIfAborted()
        const form = new FormData()
        form.set('text', text)
        const response = await fetch(`http://127.0.0.1:${active.port}/generate`, {
          method: 'POST', body: form, signal,
        })
        if (response.status === 503) { await sleep(1500, signal); continue }
        if (!response.ok) throw Error(`server returned HTTP ${response.status}`)
        const wav = pcm16(Buffer.from(await response.arrayBuffer()))
        await log(`synthesize ${text.length} chars in ${Date.now() - started}ms backend=${active.backend}`)
        return wav
      }
      throw Error('server stayed busy')
    } catch (error) {
      if (signal.aborted) throw error
      const transport = error instanceof TypeError
        || /ECONNREFUSED|ECONNRESET|fetch failed|socket hang up/iu.test(error.message)
      if (!transport || round >= 1) throw error
      demoted.add(active.backend)
      engine = null
      await log(`synthesis transport error (${error.message}); backend ${active.backend} demoted, restarting`)
    }
  }
}

// Keep one ordered audio sink alive while the next phrase is synthesized.
function openPlayer(signal) {
  signal.throwIfAborted()
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', playEncoded],
    { env, shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
  const abort = () => child.kill()
  signal.addEventListener('abort', abort, { once: true })
  child.stdin.on('error', abort)
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(false))
    child.once('close', code => resolve(code === 0))
  }).finally(() => signal.removeEventListener('abort', abort))
  return { child, closed }
}

async function speak(frame, signal) {
  const started = Date.now()
  if (mobileAudio) {
    await verify(signal)
    let sequence = 0
    for (const part of frame.parts) {
      signal.throwIfAborted()
      const wav = part.kind === 'speak' ? await synthesize(part.text, signal)
        : pcm16(await readFile(config.assets.laugh.path, { signal }))
      if (wav.length > 8 * 1024 * 1024) throw Error('Voice part too large')
      for (let offset = 0; offset < wav.length; offset += 12288) {
        signal.throwIfAborted()
        const chunk = wav.subarray(offset, offset + 12288)
        const message = { type: 'audio', id: frame.id, sequence: sequence++, endPart: offset + chunk.length === wav.length,
          wav: chunk.toString('base64') }
        await new Promise((resolve, reject) => {
          process.stdout.write(JSON.stringify(message) + '\n', error => error ? reject(error) : resolve())
        })
      }
    }
    return
  }
  const temp = await mkdtemp(join(tmpdir(), 'phoenix-fish-local-'))
  const paths = []
  let player
  try {
    await verify(signal)
    if (!renderOnly) player = openPlayer(signal)
    for (const part of frame.parts) {
      signal.throwIfAborted()
      let file = config.assets.laugh.path
      if (part.kind === 'speak') {
        file = join(temp, 'part-' + paths.length + '.wav')
        await writeFile(file, await synthesize(part.text, signal), { flag: 'wx', signal })
      }
      signal.throwIfAborted()
      paths.push(file)
      player?.child.stdin.write(file + '\n', 'utf8')
      if (paths.length === 1) await log('first audio ready ms=' + (Date.now() - started))
    }
    if (player) {
      player.child.stdin.end()
      if (!await player.closed) throw Error('Fish local playback failed')
    }
    signal.throwIfAborted()
    await log('utterance done ms=' + (Date.now() - started) + ' files=' + paths.length)
  } finally {
    if (player) {
      if (player.child.exitCode === null) player.child.kill()
      await player.closed
    }
    if (renderOnly) await log('render-only kept: ' + paths.join(', '))
    else await rm(temp, { recursive: true, force: true })
  }
}

const jobs = new Map()
let tail = Promise.resolve()
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
function shutdown() {
  for (const controller of jobs.values()) controller.abort()
  if (engine && engine.child.exitCode === null) engine.child.kill()
  rl.close(); process.stdin.destroy()
}
rl.on('close', () => {
  for (const controller of jobs.values()) controller.abort()
  if (engine && engine.child.exitCode === null) engine.child.kill()
})
process.once('SIGTERM', shutdown)
process.once('exit', () => { if (engine && engine.child.exitCode === null) engine.child.kill() })
rl.on('line', line => {
  if (line.length > 8000) return
  let frame
  try { frame = JSON.parse(line) } catch { return }
  if (frame?.type === 'shutdown') { shutdown(); return }
  if (typeof frame?.id !== 'string' || !/^[a-f0-9-]{36}$/iu.test(frame.id)) return
  if (frame.type === 'cancel') { jobs.get(frame.id)?.abort(); return }
  if (frame.type !== 'speak' || jobs.has(frame.id)) return
  if (typeof frame.language !== 'string' || !/^es(?:-|$)/iu.test(frame.language)
    || !Array.isArray(frame.parts) || !frame.parts.length || frame.parts.length > 24 || jobs.size >= 2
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