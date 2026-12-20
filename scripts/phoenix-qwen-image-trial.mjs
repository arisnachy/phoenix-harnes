import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'

const exec = promisify(execFile)
const files = {
  exe: ['cuda12', 'sd-cli.exe', '2d4db0dc25ce334192af65abeddc0b3982a5d6e4a0b64b8dd61eb93484299c9a'],
  diffusion: ['verified-models', 'qwen-image-2.1-turbo-Q5_K_S.gguf', '72d93eb6f5d7be1a619c34f525393d001bc2fb9485d087f63c8462932b40177d'],
  encoder: ['verified-models', 'Qwen3-VL-8B-Instruct-UD-Q4_K_XL.gguf', 'e3d1a6e87c5cb31e054f2c3bc0dd82ffde052f613de5eef3665b7bd33c9b703e'],
  vision: ['verified-models', 'mmproj-F16.gguf', 'd406d03ebabefdef86a2c86bf0c1b65f9e046f7a81c218f25de4931b46a07fc4'],
  vae: ['verified-models', 'qwen_image_2.1_vae_bf16.safetensors', '71879ffd5321e6d10c3c87513e2b474b1252efa7f3dec2969214a9bf06a6dd5c'],
}
const verified = new Map()
const imageRequire = createRequire(new URL('../packages/attachment/attachment-local/package.json', import.meta.url))

/** Restrained edge enhancement; no upscaling, face reconstruction, or JPEG loss. */
export async function sharpenQwenPng(data) {
  const sharp = imageRequire('sharp')
  return await sharp(data, { limitInputPixels: 1536 * 1024 })
    .sharpen({ sigma: 0.85, m1: 0, m2: 1.1, x1: 2, y2: 3, y3: 3 })
    .png({ compressionLevel: 6, palette: false }).toBuffer()
}
export async function verifyQwenTrial(root, signal, needsVision = false) {
  if (!isAbsolute(root)) throw new Error('Qwen-Image trial requires an absolute install path.')
  const paths = {}
  for (const [key, [dir, name, expected]] of Object.entries(files)) {
    if (key === 'vision' && !needsVision) continue
    signal.throwIfAborted()
    const path = join(root, dir, name)
    const before = await stat(path)
    const fingerprint = s => [s.size, s.ctimeMs, s.mtimeMs, s.ino].join(':')
    const signature = fingerprint(before)
    if (!before.isFile()) throw new Error('Missing Qwen-Image file: ' + name)
    if (verified.get(path) !== signature) {
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(path, { signal })) hash.update(bytes)
      if (hash.digest('hex') !== expected || fingerprint(await stat(path)) !== signature) {
        throw new Error('Qwen-Image file verification failed: ' + name)
      }
      verified.set(path, signature)
    }
    paths[key] = path
  }
  return paths
}

export async function runQwenTrial(root, files, args, signal) {
  if (!['1024x1024', '1536x1024', '1024x1536'].includes(args.width + 'x' + args.height)) throw new Error('Tamaño no admitido para Qwen-Image.')
  if (args.reference && (!files.vision || args.reference.size > 16 * 1024 * 1024)) throw new Error('Referencia de imagen no admitida.')
  const probe = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  for (;;) {
    const { stdout } = await exec('nvidia-smi.exe', [
      '--query-gpu=memory.free', '--format=csv,noheader,nounits', '--id=0',
    ], { signal: probe, timeout: 5000, windowsHide: true })
    if (Number(stdout.trim()) >= 9000) break
    await wait(500, undefined, { signal: probe })
  }
  const run = await mkdtemp(join(root, 'phoenix-qwen-'))
  const output = join(run, 'output.png')
  const refFile = join(run, 'reference.png')
  const renderSignal = AbortSignal.any([signal, AbortSignal.timeout(args.reference ? 360_000 : 240_000)])
  try {
    renderSignal.throwIfAborted()
    if (args.reference) {
      const sharp = imageRequire('sharp')
      const pixels = await sharp(Buffer.from(await args.reference.arrayBuffer()), { limitInputPixels: 4096 * 4096 })
        .rotate().resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
        .png().toBuffer()
      await writeFile(refFile, pixels, { flag: 'wx', signal: renderSignal })
    }
    await new Promise((resolve, reject) => {
      const child = spawn(files.exe, [
        '--diffusion-model', files.diffusion, '--vae', files.vae, '--llm', files.encoder,
        '--sigmas', 'qwen-image-2.1-turbo', '--steps', '8', '--cfg-scale', '1.0', '--sampling-method', 'euler',
        '-W', String(args.width), '-H', String(args.height), '-s', String(args.seed), '--offload-to-cpu', '--diffusion-fa',
        ...(args.reference ? ['-r', refFile, '--llm_vision', files.vision] : []),
        '-p', args.prompt, '-o', output,
      ], { cwd: join(root, 'cuda12'), windowsHide: true, stdio: 'ignore' })
      let spawnError
      const abort = () => child.kill()
      renderSignal.addEventListener('abort', abort, { once: true })
      if (renderSignal.aborted) abort()
      child.once('error', error => { spawnError = error })
      child.once('close', code => {
        renderSignal.removeEventListener('abort', abort)
        if (renderSignal.aborted) reject(renderSignal.reason)
        else if (spawnError) reject(spawnError)
        else if (code !== 0) reject(new Error('Qwen-Image exited without a verified render: ' + code))
        else resolve()
      })
    })
    const result = await stat(output)
    if (result.size < 33 || result.size > 16 * 1024 * 1024) throw new Error('Invalid Qwen-Image PNG size.')
    const png = await readFile(output, { signal: renderSignal })
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || png.readUInt32BE(16) !== args.width || png.readUInt32BE(20) !== args.height) {
      throw new Error('Qwen-Image did not return a 1024x1024 PNG.')
    }
    return await sharpenQwenPng(png)
  } finally {
    await rm(output, { force: true }).catch(() => {})
    await rm(refFile, { force: true }).catch(() => {})
    await rmdir(run).catch(() => {})
  }
}
