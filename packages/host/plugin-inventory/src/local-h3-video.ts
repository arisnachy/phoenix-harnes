import { configuredLocalMedia } from './local-media-install.js'
import { spawn, execFile } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { freemem } from 'node:os'
import { promisify } from 'node:util'

function mediaContext() {
  const installed = configuredLocalMedia()
  if (installed === undefined) return undefined
  return { root: installed.h3Root, executable: join(installed.qwenRoot,'cuda12','sd-cli.exe'), python: installed.converter }
}
const assets = [
  ['minimax_h3_fl2va_pruned_int8_convrot.safetensors',20970379616,'e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a'],
  ['qwen3vl_32b_minimax_h3-Q4_K_M.gguf',18218065024,'11e6efe70a57ce7f4838c47bdbd1a1c4b8ce10e2b7747f1b065990b70f4b05fc'],
  ['minimax_h3_video_vae_int8_convrot.safetensors',2811065184,'52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e'],
  ['minimax_h3_audio_vae_fp32.safetensors',605254808,'8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48'],
] as const
const known = new Map<string,string>()
export function localH3Configured(): boolean {
  const media = mediaContext()
  return media !== undefined && existsSync(media.executable) && existsSync(media.python)
    && assets.every(([name]) => existsSync(join(media.root,'models',name)))
}
async function check(file: string, hash: string, signal: AbortSignal, bytes?: number): Promise<string> {
  signal.throwIfAborted()
  const s = await stat(file)
  if (!s.isFile() || (bytes !== undefined && s.size !== bytes)) throw new Error('Archivo incompleto de MiniMax H3.')
  const key = [s.size,s.mtimeMs,s.ctimeMs,s.ino].join(':')
  if (known.get(file) === key) return file
  const sha = createHash('sha256')
  for await (const block of createReadStream(file, { highWaterMark: 8 * 1024 * 1024, signal })) {
    if (!Buffer.isBuffer(block)) throw new Error('No se pudo leer el archivo binario.')
    sha.update(block)
  }
  const end = await stat(file)
  if (sha.digest('hex') !== hash || end.mtimeMs !== s.mtimeMs || end.ctimeMs !== s.ctimeMs || end.size !== s.size || end.ino !== s.ino) {
    throw new Error('No se pudo verificar la integridad de MiniMax H3.')
  }
  known.set(file,key)
  return file
}
export async function verifyLocalH3(signal: AbortSignal) {
  const media = mediaContext()
  if (!media || !localH3Configured()) throw new Error('MiniMax H3 no está disponible en este equipo.')
  await check(media.executable,'2d4db0dc25ce334192af65abeddc0b3982a5d6e4a0b64b8dd61eb93484299c9a',signal)
  const paths: string[] = []
  for (const [name,bytes,hash] of assets) paths.push(await check(join(media.root,'models',name),hash,signal,bytes))
  return { ...media, paths }
}
function run(exe: string, args: string[], cwd: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve,reject) => {
    const child=spawn(exe,args,{ cwd,windowsHide:true,shell:false,stdio:['ignore','ignore','ignore'] })
    const abort=()=>{ child.kill() }
    let failure: Error | undefined
    signal.addEventListener('abort',abort,{ once:true })
    if(signal.aborted) abort()
    child.once('error',(error)=>{ failure=error })
    child.once('close',(code)=>{
      signal.removeEventListener('abort',abort)
      if(signal.aborted) reject(new Error('Generación cancelada.', { cause: signal.reason }))
      else if(failure !== undefined) reject(failure)
      else if(code!==0) reject(new Error('MiniMax H3 no terminó (código ' + String(code) + ').'))
      else resolve()
    })
  })
}
const convert = String.raw`import av, sys, fractions, json
from pathlib import Path
src=Path(sys.argv[1]); dst=src.with_name('MiniMax-H3-prueba.mp4')
with av.open(str(src)) as i, av.open(str(dst), 'w', options={'movflags':'+faststart'}) as o:
 v=i.streams.video[0]; a=i.streams.audio[0]
 rate=v.average_rate or fractions.Fraction(24)
 ov=o.add_stream('libx264',rate=rate); ov.width=v.width; ov.height=v.height; ov.pix_fmt='yuv420p'; ov.options={'preset':'fast','crf':'19'}
 oa=o.add_stream('aac',rate=48000); oa.layout='stereo' if a.codec_context.channels == 2 else 'mono'; oa.bit_rate=128000
 resamp=av.AudioResampler(format='fltp',layout=oa.layout.name,rate=48000)
 vf=0
 for packet in i.demux(v,a):
  for f in packet.decode():
   if isinstance(f,av.VideoFrame):
    f=f.reformat(format='yuv420p'); f.pts=vf; f.time_base=1/rate; vf+=1
    for p in ov.encode(f): o.mux(p)
   else:
    f.pts=None
    for af in resamp.resample(f):
     for p in oa.encode(af): o.mux(p)
 for af in resamp.resample(None):
  for p in oa.encode(af): o.mux(p)
 for st in (ov,oa):
  for p in st.encode(): o.mux(p)
with av.open(str(dst)) as verified:
  assert sum(1 for _ in verified.decode(video=0)) == 124
with av.open(str(dst)) as verified:
  assert any(frame.samples > 0 and frame.to_ndarray().any() for frame in verified.decode(audio=0))`
export async function renderLocalH3(
  media: Awaited<ReturnType<typeof verifyLocalH3>>,
  reference: Buffer,
  prompt: string,
  signal: AbortSignal,
): Promise<Buffer> {
  const { root, executable, python, paths } = media
  const probe=await promisify(execFile)('nvidia-smi.exe',['--query-gpu=name,memory.free','--format=csv,noheader,nounits','--id=0'],{ signal,timeout:10000,windowsHide:true })
  const gpu=/RTX 3060,\s*(\d+)/u.exec(probe.stdout)
  if (!gpu || Number(gpu[1]) < 9000 || freemem() < 27 * 1024 ** 3) throw new Error('No hay suficiente VRAM o RAM libre para probar MiniMax H3.')
  const job = await mkdtemp(join(root,'desktop-'))
  const png=join(job,'first-frame.png'), avi=join(job,'video.avi')
  await writeFile(png,reference,{ flag:'wx',signal })
  const [diffusion, encoder, videoVae, audioVae] = paths
  if (!diffusion || !encoder || !videoVae || !audioVae) throw new Error('Faltan archivos de MiniMax H3.')
  await run(executable,[
    '-M','vid_gen','--diffusion-model',diffusion,'--llm',encoder,'--vae',videoVae,'--audio-vae',audioVae,
    '--sampling-method','euler','--cfg-scale','1','-W','864','-H','480','--video-frames','124','--fps','24',
    '--rng','cpu','--init-img',png,'-s','42','-p',prompt,'-o',avi,
  ],dirname(executable),AbortSignal.any([signal,AbortSignal.timeout(24*60_000)]))
  await run(python,['-c',convert,avi],job,AbortSignal.any([signal,AbortSignal.timeout(60_000)]))
  const output=join(job,'MiniMax-H3-prueba.mp4')
  const info=await stat(output)
  if (!info.isFile() || info.size < 100 || info.size > 30_000_000) throw new Error('MiniMax H3 no produjo un video de tamaño válido.')
  return await readFile(output,{ signal })
}
