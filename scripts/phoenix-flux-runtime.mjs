import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { generateFluxPng, validateFluxRequest } from './phoenix-flux-client.mjs'

const exec = promisify(execFile)
export async function verifyFluxInstall(root) {
  const portable = join(resolve(root), 'ComfyUI_windows_portable')
  const python = join(portable, 'python_embeded', 'python.exe')
  const main = join(portable, 'ComfyUI', 'main.py')
  const profile = await readFile(join(resolve(root), 'flux-profile.txt'), 'utf8')
    .then(text => text.trim(), error => { if (error.code === 'ENOENT') return 'flux2-klein-4b'; throw error })
  if (!['flux2-klein-4b', 'flux3-klein-int8'].includes(profile)) throw new Error('Unknown FLUX profile')
  const modelRoot = profile === 'flux3-klein-int8' ? join(resolve(root), 'flux3-klein-int8-trial') : dirname(main)
  const files = profile === 'flux3-klein-int8'
    ? ['diffusion_models/flux3-image-klein-int8-convrot.safetensors', 'vae/flux2-vae.safetensors', 'text_encoders/qwen3vl_4b_int8_convrot.safetensors']
    : ['diffusion_models/flux-2-klein-4b-fp8.safetensors', 'vae/flux2-vae.safetensors', 'text_encoders/qwen_3_4b.safetensors']
  await Promise.all([python, main, join(portable, '.phoenix-verified-release'),
    ...files.map(file => join(modelRoot, 'models', file))].map(p => access(p)))
  return { python, main, profile, modelRoot }
}

/** Host calls this before reserving VRAM; repeat admission inside the lease so
 * a changed owner-selected profile cannot silently select new weights. */
export async function preflightFluxGpuRequest(root, args, signal, expectedProfile) {
  signal.throwIfAborted()
  const installation = await verifyFluxInstall(root)
  signal.throwIfAborted()
  if (expectedProfile !== undefined && expectedProfile !== installation.profile) throw new Error('FLUX profile changed before render')
  validateFluxRequest({ ...args, profile: installation.profile })
  return installation
}

export async function runFluxGpu(root, args, signal, followup, expectedProfile) {
  const { python, main, profile, modelRoot } = await preflightFluxGpuRequest(root, args, signal, expectedProfile)
  const probe = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  for (;;) {
    probe.throwIfAborted()
    const gpu = await exec('nvidia-smi.exe', ['--query-gpu=memory.free', '--format=csv,noheader,nounits', '--id=0'], { timeout: 5_000, signal: probe })
    const free = Number(gpu.stdout.trim())
    if (!Number.isInteger(free)) throw new Error('No se pudo verificar la VRAM libre.')
    if (free >= 9_000) break
    await wait(500, undefined, { signal: probe })
  }
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  if (!address || typeof address === 'string') throw new Error('No local FLUX port')
  const { port } = address
  await new Promise((ok, fail) => socket.close(error => error ? fail(error) : ok()))
  const runs = join(resolve(root), 'runs')
  await mkdir(runs, { recursive: true })
  const run = await mkdtemp(join(runs, 'flux-'))
  await Promise.all(['input', 'output', 'temp', 'user'].map(name => mkdir(join(run, name))))
  signal.throwIfAborted()
  const child = spawn(python, [
    '-s', main, '--listen', '127.0.0.1', '--port', String(port), '--cuda-device', '0',
    '--disable-all-custom-nodes', '--offline', '--disable-metadata', '--lowvram',
    ...(profile === 'flux3-klein-int8' ? ['--disable-auto-launch', '--base-directory', modelRoot, '--user-directory', join(run, 'user'), '--database-url', 'sqlite:///:memory:'] : []),
    '--input-directory', join(run, 'input'), '--output-directory', join(run, 'output'), '--temp-directory', join(run, 'temp'),
  ], { cwd: dirname(main), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const exited = new Promise(ok => { child.once('exit', ok); child.once('error', ok) })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', part => { log = (log + String(part)).slice(-24_000) })
  try {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
    for (;;) {
      ready.throwIfAborted()
      if (child.exitCode !== null || child.pid === undefined) throw new Error('ComfyUI se cerró antes de iniciar.')
      const r = await fetch('http://127.0.0.1:' + port + '/system_stats', { signal: ready, redirect: 'error' }).catch(() => undefined)
      if (r?.ok) {
        const stats = await r.json()
        if (!stats.devices?.some(d => d.type === 'cuda')) throw new Error('ComfyUI no confirmó CUDA.')
        break
      }
      await wait(700, undefined, { signal: ready })
    }
    const first = await generateFluxPng({ ...args, profile }, { port, signal })
    if (followup) return await followup(first, next => generateFluxPng({ ...next, profile }, { port, signal }))
    return first
  } catch (error) {
    // The run directory is owner-local and outside published artifacts.
    await writeFile(join(run, 'runtime.log'), log, { flag: 'wx' }).catch(() => {})
    throw error
  } finally {
    child.kill()
    await exited
  }
}
