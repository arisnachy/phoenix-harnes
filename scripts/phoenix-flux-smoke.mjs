import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { generateFluxPng } from './phoenix-flux-client.mjs'

const exec = promisify(execFile)
const root = process.argv[2]
if (process.platform !== 'win32' || !root) throw new Error('Pass the Windows FLUX install directory')
const portable = join(resolve(root), 'ComfyUI_windows_portable')
const python = join(portable, 'python_embeded', 'python.exe')
const main = join(portable, 'ComfyUI', 'main.py')
await Promise.all([python, main, join(portable, '.phoenix-verified-release')].map(p => access(p, constants.R_OK)))
const gpu = await exec('nvidia-smi.exe', ['--query-gpu=memory.free', '--format=csv,noheader,nounits', '--id=0'], { timeout: 5_000 })
const free = Number(gpu.stdout.trim())
if (!Number.isInteger(free) || free < 9_000) throw new Error('Prueba GPU aplazada: se requieren 9000 MiB libres; no se detuvo el chat ni se intentó inferencia CPU.')

const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const address = socket.address()
if (!address || typeof address === 'string') throw new Error('No local port')
const { port } = address
await new Promise((ok, fail) => socket.close(error => error ? fail(error) : ok()))
const runs = join(resolve(root), 'runs')
await mkdir(runs, { recursive: true })
const run = await mkdtemp(join(runs, 'smoke-'))
const controller = new AbortController()
const abort = () => controller.abort()
process.on('SIGINT', abort)
process.on('SIGTERM', abort)
const child = spawn(python, [
  '-s', main, '--listen', '127.0.0.1', '--port', String(port), '--disable-all-custom-nodes', '--offline', '--disable-metadata',
  '--input-directory', join(run, 'input'), '--output-directory', join(run, 'output'), '--temp-directory', join(run, 'temp'),
  '--lowvram',
], { cwd: dirname(main), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
const exited = new Promise(ok => { child.once('exit', ok); child.once('error', ok) })
let log = ''
for (const stream of [child.stdout, child.stderr]) stream.on('data', part => { log = (log + String(part)).slice(-24_000) })
try {
  const ready = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)])
  for (;;) {
    ready.throwIfAborted()
    if (child.exitCode !== null || child.pid === undefined) throw new Error('ComfyUI exited before becoming ready')
    const r = await fetch('http://127.0.0.1:' + port + '/system_stats', { signal: ready, redirect: 'error' }).catch(() => undefined)
    if (r?.ok) {
      const stats = await r.json()
      if (!stats.devices?.some(d => d.type === 'cuda' && /RTX 3060/i.test(d.name))) throw new Error('ComfyUI did not confirm CUDA on the RTX 3060')
      break
    }
    await wait(700, undefined, { signal: ready })
  }
  const start = performance.now()
  const fixture = { prompt: 'Editorial photograph: a tiny copper phoenix sculpture by a matte ceramic cup on a walnut desk, soft morning light', width: 1024, height: 1024, seed: 145 }
  const first = await generateFluxPng(fixture, { port, signal: controller.signal })
  const createdMs = Math.round(performance.now() - start)
  await writeFile(join(run, 'first.png'), first, { flag: 'wx' })
  const edit = performance.now()
  const second = await generateFluxPng({ ...fixture, prompt: 'Keep the pottery, sculpture and composition fixed. Change the lighting to late afternoon.', reference: new Blob([first], { type: 'image/png' }) }, { port, signal: controller.signal })
  await writeFile(join(run, 'edit.png'), second, { flag: 'wx' })
  if (first.equals(second)) throw new Error('The edit did not change the output')
  console.log(JSON.stringify({ createdMs, editedMs: Math.round(performance.now() - edit), run }))
} finally {
  child.kill()
  await exited
  await writeFile(join(run, 'runtime.log'), log, { flag: 'wx' })
  process.off('SIGINT', abort)
  process.off('SIGTERM', abort)
}
