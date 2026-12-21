import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanLocalH3Shot, upscaleLocalH3Master } from '../packages/host/plugin-inventory/src/local-h3-finish-runtime.ts'

const python = process.env.PHOENIX_H3_TEST_PYTHON || 'python'
const run = (code, ...args) => execFileSync(python, ['-I', '-c', code, ...args], { encoding: 'utf8', timeout: 60_000, stdio: 'pipe' })
const generate = `
import av,numpy as np,sys
from fractions import Fraction
path,case=sys.argv[1:3]; rng=np.random.default_rng(42)
with av.open(path,'w') as c:
 v=c.add_stream('libx264', rate=24); v.width=320; v.height=180; v.pix_fmt='yuv420p'; v.options={'crf':'6'}
 a=c.add_stream('aac',rate=48000); a.layout='stereo'
 for i in range(32):
  y=np.full((180,320),78,dtype=np.int16);y[:,170:]=123
  if case=='noise': y[:,20:130]+=rng.integers(-4,5,size=(180,110))
  if case=='cut' and i>=16:y+=50
  f=av.VideoFrame.from_ndarray(np.repeat(y.astype(np.uint8)[:,:,None],3,axis=2),format='rgb24')
  f.pts=i; f.time_base=Fraction(1,24)
  for p in v.encode(f):c.mux(p)
  af=av.AudioFrame.from_ndarray(np.repeat((np.sin(np.arange(i*2000,(i+1)*2000)*.04)*.11)[None,:].astype(np.float32),2,axis=0),format='fltp',layout='stereo')
  af.sample_rate=48000; af.pts=i*2000; af.time_base=Fraction(1,48000)
  for p in a.encode(af):c.mux(p)
 for p in v.encode(None):c.mux(p)
 for p in a.encode(None):c.mux(p)
`
const facts = `
import av,sys
def facts(path):
 with av.open(path) as c:
  video=[f.pts*f.time_base for f in c.decode(video=0)]
 with av.open(path) as c:
  audio=[(p.pts*p.time_base,p.dts*p.time_base,bytes(p)) for p in c.demux(audio=0) if p.size and p.pts is not None]
 return video,audio
assert facts(sys.argv[1])==facts(sys.argv[2])
`
test('protected shot denoise accepts noisy edges without changing the timeline or original AAC', () => {
 const tmp = mkdtempSync(join(tmpdir(), 'phoenix-finish-test-'))
 try {
  const source = join(tmp, 'noise.mp4'), candidate = join(tmp, 'candidate.mp4')
  run(generate, source, 'noise')
  assert.equal(run(cleanLocalH3Shot, source, candidate).trim(), 'accepted')
  run(facts, source, candidate)
 } finally { rmSync(tmp, { recursive: true, force: true }) }
})
test('shot denoise refuses to filter across a visible cut', () => {
 const tmp = mkdtempSync(join(tmpdir(), 'phoenix-finish-test-'))
 try {
  const source = join(tmp, 'cut.mp4'), candidate = join(tmp, 'candidate.mp4')
  run(generate, source, 'cut')
  assert.equal(run(cleanLocalH3Shot, source, candidate).trim(), 'unchanged')
 } finally { rmSync(tmp, { recursive: true, force: true }) }
})
test('the frame-based Anime4K runtime does not publish media if the provisioned runtime is missing', () => {
 const tmp = mkdtempSync(join(tmpdir(), 'phoenix-finish-test-'))
 try {
  const source = join(tmp, 'base.mp4'), candidate = join(tmp, 'candidate.mp4')
  run(generate, source, 'cut')
  assert.throws(() => run(upscaleLocalH3Master, source, candidate, tmp), /Command failed/u)
  assert.equal(existsSync(candidate), false)
 } finally { rmSync(tmp, { recursive: true, force: true }) }
})


const profile = process.env.PHOENIX_H3_TEST_PROFILE
test('provisioned CPU Anime4K enlarges 480p without changing audio or frame timestamps', { skip: !profile }, () => {
 const tmp = mkdtempSync(join(tmpdir(), 'phoenix-finish-test-'))
 try {
  const source = join(tmp, 'master480.mp4'), candidate = join(tmp, 'master768.mp4')
  // Reuse the existing approved source format, including the continuous AAC track.
  run(generate.replaceAll('320', '864').replaceAll('180', '480'), source, 'cut')
  assert.equal(run(upscaleLocalH3Master, source, candidate, profile).trim(), 'upscaled')
  run(facts, source, candidate)
  assert.equal(run("import av,sys; c=av.open(sys.argv[1]); s=c.streams.video[0]; print(s.height)", candidate).trim(), '768')
 } finally { rmSync(tmp, { recursive: true, force: true }) }
})
