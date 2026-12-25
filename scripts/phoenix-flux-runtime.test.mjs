import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { verifyFluxInstall } from './phoenix-flux-runtime.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-flux-profile-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const portable = join(root, 'ComfyUI_windows_portable')
  const base = join(root, 'flux3-klein-int8-trial')
  for (const name of [
    'python_embeded/python.exe', 'ComfyUI/main.py', '.phoenix-verified-release',
  ]) {
    const p = join(portable, name)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, 'fixture')
  }
  return { root, portable, base }
}
test('explicit FLUX3 profile locates only its own verified model directory', async t => {
  const { root, base } = await fixture(t)
  await writeFile(join(root, 'flux-profile.txt'), 'flux3-klein-int8')
  for (const name of [
    'diffusion_models/flux3-image-klein-int8-convrot.safetensors',
    'text_encoders/qwen3vl_4b_int8_convrot.safetensors', 'vae/flux2-vae.safetensors',
  ]) {
    const p = join(base, 'models', name)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, 'fixture')
  }
  const checked = await verifyFluxInstall(root)
  assert.equal(checked.profile, 'flux3-klein-int8')
  assert.equal(checked.modelRoot, base)
})
test('unknown selected profile fails closed even if legacy weights exist', async t => {
  const { root, portable } = await fixture(t)
  await writeFile(join(root, 'flux-profile.txt'), 'bad-profile')
  for (const name of [
    'diffusion_models/flux-2-klein-4b-fp8.safetensors',
    'text_encoders/qwen_3_4b.safetensors', 'vae/flux2-vae.safetensors',
  ]) {
    const p = join(portable, 'ComfyUI', 'models', name)
    await mkdir(dirname(p), { recursive: true })
    await writeFile(p, 'fixture')
  }
  await assert.rejects(verifyFluxInstall(root), /profile/i)
})
