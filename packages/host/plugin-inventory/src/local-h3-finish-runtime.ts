import { encodedSeamAudit,verifySeamAudit,type SeamAudit } from './local-h3-encoded-seams.js'
import type { ContinuityContractReceipt } from './local-h3-continuity-contract.js'
import { deflateSync } from 'node:zlib'
import { localH3ContinuityGrade } from './local-h3-assembly.js'
import { localH3OpticalFinish,provisionH3OpticalFinishProfile } from './local-h3-optical-finish-runtime.js'
import { lstat, readFile, writeFile, realpath, copyFile, unlink } from 'node:fs/promises'
import { constants, createReadStream } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname, isAbsolute, relative, sep } from 'node:path'

/** Locate the isolated finish runtime; its pinned assets are checked before native code is loaded. */
export async function resolveLocalH3FinishProfile(mediaRoot: string): Promise<string | undefined> {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined
  const root = join(mediaRoot, 'phoenix-h3-finish-v1')
  try {
    const info = await lstat(root)
    if (!info.isDirectory() || info.isSymbolicLink()) return undefined
    const assets = await Promise.all(['vapoursynth.whl', 'bestsource.whl', 'anime4k.zip'].map(name => lstat(join(root, name))))
    return assets.every(file => file.isFile() && !file.isSymbolicLink()) ? root : undefined
  } catch { return undefined }
}

const videoOnlyLocalH3 = String.raw`
import sys, av, numpy as np, hashlib
from math import isfinite
from pathlib import Path
from fractions import Fraction

src, dst = Path(sys.argv[1]), Path(sys.argv[2])
if dst.exists() or src.resolve() == dst.resolve(): raise FileExistsError(dst)
step = Fraction(1,24)
color = ('color_range','colorspace','color_primaries','color_trc')

def audio_signature(path):
    h=hashlib.sha256()
    n=0
    with av.open(str(path)) as c:
        if len(c.streams.audio)!=1: raise ValueError('Expected one audio stream')
        a=c.streams.audio[0]
        h.update(a.codec_context.name.encode())
        h.update(a.codec_context.extradata or b'')
        for p in c.demux(a):
            if p.size:
                if p.pts is None or p.dts is None: raise ValueError('Audio packet has no timestamps')
                stamp=(p.size,p.pts*p.time_base,p.dts*p.time_base,p.duration*p.time_base)
                h.update(repr(stamp).encode())
                h.update(bytes(p))
                n+=1
    if not n: raise ValueError('Missing audio packets')
    return n,h.hexdigest()

def verify_video(path,width,height,n):
    with av.open(str(path)) as c:
        v=c.streams.video[0]
        if (v.width,v.height,v.average_rate)!=(width,height,24): raise ValueError('Incorrect export format')
        i=-1
        for i,f in enumerate(c.decode(v)):
            if f.pts is None or f.pts*f.time_base!=i*step: raise ValueError('Incorrect export timestamps')
        if i+1!=n: raise ValueError('Incorrect frame count')

def write_video(frames,width,height,encode_options=None,color_override=None):
    signature=audio_signature(src)
    count=0
    with av.open(str(src)) as ci, av.open(str(dst),'w',options={'movflags':'+faststart'}) as co:
        image=ci.streams.video[0]; audio=ci.streams.audio[0]
        vo=co.add_stream('libx264',rate=24,options=encode_options or {'crf':'12','preset':'veryfast'})
        vo.width,vo.height,vo.pix_fmt=width,height,'yuv420p'
        for key in color: setattr(vo.codec_context,key,getattr(image.codec_context,key))
        if color_override:
            for key,value in color_override.items(): setattr(vo.codec_context,key,value)
            vo.codec_context.thread_count=4
        ao=co.add_stream_from_template(audio)
        incoming=iter(p for p in ci.demux(audio) if p.dts is not None and p.size)
        upcoming=[next(incoming,None)]
        def mux(pkt):
            when=pkt.dts*pkt.time_base if pkt is not None else float('inf')
            while upcoming[0] is not None and upcoming[0].dts*upcoming[0].time_base<=when:
                upcoming[0].stream=ao
                co.mux(upcoming[0])
                upcoming[0]=next(incoming,None)
            if pkt is not None: co.mux(pkt)
        for frame in frames:
            frame.pts=count
            frame.time_base=step
            count+=1
            for p in vo.encode(frame): mux(p)
        for p in vo.encode(None): mux(p)
        mux(None)
    verify_video(dst,width,height,count)
    if audio_signature(dst)!=signature: raise ValueError('Audio packets or timing changed')
    return count

def plane_y(frame):
    p=frame.planes[0]
    return np.frombuffer(bytes(p),np.uint8).reshape(p.height,p.line_size)[:,:frame.width]
`

/** Per-shot CPU cleanup with native audio remux and objective grain, edge and temporal gates. */
export const cleanLocalH3Shot = videoOnlyLocalH3 + String.raw`
def inspect(path):
    frames=[]; proxy=[]; prev=None; max_jump=0.; count=0
    with av.open(str(path)) as c:
        v=c.streams.video[0]
        if v.average_rate!=24 or v.width>1920 or v.height>1080:
            raise ValueError('Shot requires 24 fps and up to 1080p')
        dims=(v.width,v.height)
        for f in c.decode(v):
            if count>=384 or f.pts is None or f.pts*f.time_base!=count*step:
                raise ValueError('Invalid shot frame bounds or timing')
            low=f.reformat(width=96,height=54,format='gray').to_ndarray().astype(np.float32)
            if prev is not None: max_jump=max(max_jump,float(abs(low-prev).mean()))
            prev=low
            if count%4==0: frames.append(plane_y(f.reformat(format='yuv420p')).copy())
            if count<72: proxy.append(f.reformat(width=288,height=160,format='gray').to_ndarray())
            count+=1
    if count<24: raise ValueError('Shot must have at least 24 frames')
    return np.stack(frames),np.stack(proxy).astype(np.float32),count,dims,max_jump

def parts(values):
    y=values[:,1:-1,1:-1]
    l,r,u,d=values[:,1:-1,:-2],values[:,1:-1,2:],values[:,:-2,1:-1],values[:,2:,1:-1]
    return y,abs(y-(l+r+u+d)*.25),abs(l-r),abs(u-d)

def edge_protect(frame,source):
    p=frame.planes[0]
    data=np.frombuffer(bytes(p),np.uint8).reshape(p.height,p.line_size).copy()
    y=data[:,:frame.width].astype(np.int16)
    u,d,l,r=y[2:,1:-1],y[:-2,1:-1],y[1:-1,:-2],y[1:-1,2:]
    cur=y[1:-1,1:-1]
    avg=(u+d+l+r+2)//4
    coherent=(np.maximum(np.maximum(u,d),np.maximum(l,r))-np.minimum(np.minimum(u,d),np.minimum(l,r))<=8)
    raw=avg-cur
    flat=coherent & (abs(raw)<=5) & (cur>=23) & (cur<=188)
    delta=np.clip(np.rint(raw*.67),-3,3).astype(np.int16)*flat
    orig=plane_y(source).astype(np.int16)
    grad=abs(orig[1:-1,:-2]-orig[1:-1,2:])+abs(orig[:-2,1:-1]-orig[2:,1:-1])
    weight=np.clip((grad-10)/16,0,1)
    new=np.clip(cur+delta,0,255)
    data[1:-1,1:frame.width-1]=np.rint(new*(1-weight)+orig[1:-1,1:-1]*weight)
    p.update(data.tobytes())
    return frame

def filtered(radius,lo,hi):
    with av.open(str(src)) as c:
        v=c.streams.video[0]
        graph=av.filter.Graph()
        g=[graph.add_buffer(template=v),
           graph.add('deblock','filter=weak:block=8:alpha=0.057:beta=0.042:gamma=0.035:delta=0.03'),
           graph.add('atadenoise',f'0a={lo}:0b={hi}:1a={lo}:1b={hi}:2a={lo}:2b={hi}:s={radius}:a=p'),
           graph.add('buffersink')]
        graph.link_nodes(*g)
        graph.configure()
        original={}
        n=0
        def drain():
            nonlocal n
            while True:
                try: f=graph.pull()
                except (av.error.BlockingIOError,av.error.EOFError): return
                yield edge_protect(f,original.pop(n))
                n+=1
        for i,f in enumerate(c.decode(v)):
            original[i]=f.reformat(format='yuv420p')
            graph.push(f)
            yield from drain()
        graph.push(None)
        yield from drain()
        if original: raise ValueError('Filter discarded video frames')

created=False
try:
    sample,proxy,n,dims,cut=inspect(src)
    y,h,hg,vg=parts(sample.astype(np.float32))
    g=hg+vg
    flat=(g<=6)&(y>=23)&(y<=188)
    strong=g>=22
    stable=abs(y[2:]-y[:-2])<=3
    if cut>15 or flat.mean()<.02 or strong.mean()<.002 or not stable.any():
        print('unchanged')
        sys.exit(0)
    def score(arr):
        yy,hh,a,b=parts(arr.astype(np.float32))
        return (float(hh[flat].mean()),float((a+b)[strong].mean()),float(abs(np.diff(yy[1:],axis=0))[stable].mean()))
    base=score(sample)
    yy,hh,a,b=parts(proxy)
    middle=yy[1:-1]
    mask=(abs(yy[:-2]-yy[2:])<=2)&(a[1:-1]<=6)&(b[1:-1]<=6)&(middle>=22)&(middle<=180)
    signed=middle-(proxy[1:-1,1:-1,:-2]+proxy[1:-1,1:-1,2:]+proxy[1:-1,:-2,1:-1]+proxy[1:-1,2:,1:-1])*.25
    inner=proxy[:,1:-1,1:-1]-(proxy[:,1:-1,:-2]+proxy[:,1:-1,2:]+proxy[:,:-2,1:-1]+proxy[:,2:,1:-1])*.25
    residual=abs(signed-np.clip(signed,np.minimum(inner[:-2],inner[2:]),np.maximum(inner[:-2],inner[2:])))
    grain=float(residual[mask].mean()) if mask.any() else 0.
    config=(7,.016,.034) if grain>=.025 else (5,.010,.020)
    del sample,proxy,y,h,hg,vg,g,yy,hh,a,b,middle,mask,signed,inner,residual
    created=True
    if write_video(filtered(*config),*dims)!=n: raise ValueError('Filter changed shot length')
    candidate,_,nn,d2,cut2=inspect(dst)
    result=score(candidate)
    accepted=(n==nn and dims==d2 and cut2<=15 and all(isfinite(f) for f in (*base,*result))
        and base[0]>0 and result[0]<=base[0]*.90 and result[1]>=base[1]*.985 and result[2]<=base[2]*1.05)
    if not accepted: dst.unlink()
    print('accepted' if accepted else 'unchanged')
except BaseException:
    if created: dst.unlink(missing_ok=True)
    raise
`


const approvedAssets = String.raw`
import hashlib, os, platform, stat, sysconfig, zipfile, shutil, struct
from contextlib import ExitStack
from pathlib import Path

# Official PyPI and GitHub release metadata; pin the exact Windows x64 builds.
assets=(
 ('vapoursynth.whl',23726629,'8de011b9d372ca1593ccbe6ea164c5d093ef44905a69597fa3d8099d38ce381c','https://files.pythonhosted.org/packages/6c/c1/d1448dd3a34ac2d3f439496167b3ffe14d6c0b7f9647d468c2292a06e4c2/vapoursynth-81-cp312-abi3-win_amd64.whl'),
 ('bestsource.whl',16086999,'b9fe5a88aa0e6501e45320049f9cf8d2d6978e77d8e75ee84ea6090e9ecca2fa','https://files.pythonhosted.org/packages/dd/c1/878c1b873c25b1ca6da2ff66fc0968a0fb795f0778446142b4bc0b3ef0bb/vapoursynth_bestsource-23-py3-none-win_amd64.whl'),
 ('anime4k.zip',9816541,'61aa13b238688a482d5d6e2cde38e86a4c223e75f54ac9a411b65540d03abae2','https://github.com/TianZerL/Anime4KCPP/releases/download/v3.2.0/Anime4KCPP-Filter-AVS-VS-v3.2.0-x86-x64-MSVC.zip'),
)
vs_files=(
 'vapoursynth/__init__.py','vapoursynth/_utils.py','vapoursynth/_shell.py',
 'vapoursynth/vapoursynth.pyd','vapoursynth/libvapoursynth.dll',
 'vapoursynth/libvapoursynthfilters.dll','vapoursynth/libvapoursynthfilters_avx2.dll',
 'vapoursynth/libvapoursynthfilters_zn4.dll',
)
source_file='vapoursynth/plugins/libbestsource.dll'
filter_file='ac_filter_avs_vs.dll'

def is_reparse(p):
    return bool(p.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)

def platform_check():
    if (sys.platform!='win32' or platform.machine().lower() not in ('amd64','x86_64')
        or struct.calcsize('P')!=8 or sys.implementation.name!='cpython' or sys.version_info<(3,12)
        or sysconfig.get_config_var('Py_GIL_DISABLED')):
        raise RuntimeError('El acabado Anime4K requiere Python Windows x64 3.12 o posterior.')

def safe_file(p):
    if not p.is_file() or is_reparse(p): raise ValueError('Archivo de acabado no válido: '+p.name)

def digest(f):
    return hashlib.file_digest(f,'sha256').hexdigest()

def verified_payload(root, extract=False):
    if not root.is_dir() or is_reparse(root): raise ValueError('Carpeta de acabado no válida.')
    payload=root/'payload'
    if extract:
        payload.mkdir()
    if not payload.is_dir() or is_reparse(payload): raise ValueError('Contenido de acabado no válido.')
    with ExitStack() as stack:
        archives=[]
        for name, size, expected, _ in assets:
            archive=root/name
            safe_file(archive)
            handle=stack.enter_context(archive.open('rb'))
            if os.fstat(handle.fileno()).st_size!=size or digest(handle)!=expected:
                raise ValueError('Paquete de acabado no verificado: '+name)
            handle.seek(0)
            archives.append(stack.enter_context(zipfile.ZipFile(handle)))
        allowed=set()
        dirs={payload/'vapoursynth',payload/'vapoursynth'/'plugins'}
        entries=[(archives[0],name,name) for name in vs_files]+[
            (archives[1],source_file,source_file),(archives[2],'x64/'+filter_file,filter_file)]
        for archive, member, name in entries:
            target=payload/name
            allowed.add(target)
            if extract:
                target.parent.mkdir(parents=True,exist_ok=True)
                with archive.open(member) as reader, target.open('xb') as writer:
                    shutil.copyfileobj(reader,writer,1024*1024)
            else:
                if any(not d.is_dir() or is_reparse(d) for d in dirs): raise ValueError('Ruta de acabado no válida.')
                safe_file(target)
                with archive.open(member) as reader, target.open('rb') as actual:
                    if digest(reader)!=digest(actual): raise ValueError('Archivo de acabado modificado: '+name)
        # Reject extra modules and native libraries under the isolated import directory.
        for d in dirs|{payload}:
            if any(item not in allowed and item not in dirs for item in d.iterdir()):
                raise ValueError('La carpeta del acabado contiene archivos ajenos.')
    return payload
`

/** Install only the checksum-pinned Windows finish dependencies in a new isolated directory. */
export const provisionLocalH3FinishProfile = String.raw`
import sys
` + approvedAssets + String.raw`
import tempfile, urllib.request, urllib.parse, time
platform_check()
dest=Path(sys.argv[1])
if dest.name!='phoenix-h3-finish-v1' or not dest.is_absolute(): raise ValueError('Ruta de acabado no válida.')
if dest.exists():
    verified_payload(dest)
    print('ready')
    sys.exit()
hosts={'files.pythonhosted.org','github.com','release-assets.githubusercontent.com',
       'objects.githubusercontent.com','github-releases.githubusercontent.com'}

def require_https(url):
    parsed=urllib.parse.urlsplit(url)
    if parsed.scheme!='https' or parsed.hostname not in hosts or parsed.port not in (None,443) or parsed.username:
        raise ValueError('Origen del paquete de acabado no autorizado.')

class HTTPSOnly(urllib.request.HTTPRedirectHandler):
    max_redirections=4
    max_repeats=1
    def redirect_request(self, req, fp, code, msg, headers, url):
        require_https(url)
        return super().redirect_request(req,fp,code,msg,headers,url)

opener=urllib.request.build_opener(HTTPSOnly())
deadline=time.monotonic()+90
stage=Path(tempfile.mkdtemp(prefix='.h3-finish-',dir=dest.parent))
try:
    # Verify exact expected size and SHA-256 before anything is extracted.
    for name,size,expected,url in assets:
        require_https(url)
        remaining=deadline-time.monotonic()
        if remaining<=0: raise TimeoutError('Se agotó el plazo de preparación del acabado.')
        with opener.open(url,timeout=min(15,remaining)) as res,(stage/name).open('xb') as out:
            require_https(res.geturl())
            claimed=res.headers.get('Content-Length')
            if claimed is not None and int(claimed)!=size: raise ValueError('Tamaño de paquete inesperado.')
            h=hashlib.sha256()
            n=0
            while True:
                if time.monotonic()>deadline: raise TimeoutError('Se agotó el plazo de preparación del acabado.')
                chunk=res.read1(1024*1024)
                if not chunk: break
                n+=len(chunk)
                if n>size: raise ValueError('El paquete excede el tamaño verificado.')
                h.update(chunk)
                out.write(chunk)
            if n!=size or h.hexdigest()!=expected: raise ValueError('Descarga de acabado no verificada.')
    verified_payload(stage,extract=True)
    try: stage.rename(dest)
    except OSError:
        if not dest.exists(): raise
        verified_payload(dest)
    print('ready')
finally:
    if (stage.exists() and stage.name.startswith('.h3-finish-') and not is_reparse(stage)
        and stage.resolve().parent==dest.parent.resolve()): shutil.rmtree(stage)
`

/** Frame-by-frame 480p → 768p, with no interpolation, no frame dropping and no audio transcode. */
export const upscaleLocalH3Master = videoOnlyLocalH3 + approvedAssets + String.raw`
platform_check()
profile=Path(sys.argv[3])
payload=verified_payload(profile)
sys.dont_write_bytecode=True
sys.path.insert(0,str(payload))
import vapoursynth as vs

# Use only the pinned plugins, never a machine's registered VapourSynth plugins.
class IsolatedPolicy(vs.EnvironmentPolicy):
    def on_policy_registered(self, api):
        self.api=api
        self.current=api.create_environment(int(vs.DISABLE_AUTO_LOADING))
    def get_current_environment(self): return self.current
    def set_environment(self, env):
        old=self.current
        self.current=env
        return old
    def is_alive(self, env): return env is self.current
    def close(self):
        self.api.destroy_environment(self.current)
        self.current=None
        self.api.unregister_policy()

policy=IsolatedPolicy()
vs.register_policy(policy)
try:
    core=vs.core
    core.num_threads=4
    core.max_cache_size=300
    core.std.LoadPlugin(path=str(payload/source_file))
    core.std.LoadPlugin(path=str(payload/filter_file))

    with av.open(str(src)) as c:
        video=c.streams.video[0]
        if video.height!=480 or video.average_rate!=24: raise ValueError('El escalado requiere 480p y 24 fps.')
        # Disallow variable-rate, shifted, or missing input frames, not just a plausible FPS tag.
        expected=video.frames
        if not 1<=expected<=86400: raise ValueError('Límite de cuadros no válido.')
    verify_video(src,video.width,480,expected)
    source=core.bs.VideoSource(source=str(src),cachemode=0)
    if source.num_frames!=expected or Fraction(source.fps_num,source.fps_den)!=24:
        raise ValueError('El decodificador no conservó los cuadros de la fuente.')
    result=core.anime4kcpp.ACUpscale(source,factor=1.6,processor='cpu',model='acnet-f8b4-hdn')
    if result.height!=768 or result.format.id!=vs.YUV420P8 or result.num_frames!=expected:
        raise ValueError('El escalado no produjo el formato esperado.')

    def frames():
        for frame in result.frames(prefetch=3,backlog=6):
            out=av.VideoFrame(result.width,result.height,'yuv420p')
            for index,plane in enumerate(out.planes):
                raw=np.zeros((plane.height,plane.line_size),np.uint8)
                raw[:,:plane.width]=np.asarray(frame[index],dtype=np.uint8)
                plane.update(raw.tobytes())
            yield out

    try:
        if write_video(frames(),result.width,result.height)!=expected:
            raise ValueError('El escalado cambió el número de cuadros.')
        print('upscaled')
    except BaseException:
        dst.unlink(missing_ok=True)
        raise
finally:
    policy.close()
`

/** Original H3 lab-verified HD finish: each frame remains in its original time and audio is remuxed bit-identically. */

/** Only shot boundaries verified against a real native master may enter finishing. */
export type H3SeamFinishBoundary={ frame:number;match:boolean;probe?:true }
export type H3SeamMeasuredMetric={ frame:number;pixelDifference:number;histogramDifference:number;colorShift:number }
export function planH3SeamFinish(
  shots:readonly { keepFrames:number;continuation:boolean;scene:string;anchor:string }[],
  verifiedBoundaries:readonly number[],
  measured:readonly H3SeamMeasuredMetric[]=[],
  contract?:ContinuityContractReceipt,
):H3SeamFinishBoundary[]{
  let frame=0
  return shots.slice(1).map((shot,i)=>{
    frame+=shots[i]?.keepFrames??0
    const direction=shot.scene+' '+shot.anchor
    const explicitSame=
      /\b(?:same|mism[oa])\s+(?:location|place|scene|setting|room|platform|light|lighting|lugar|escenario|luz|iluminacion)\b/iu
    const sameAxis=/\b(?:same side of (?:the )?axis|mismo lado del eje)\b/iu.test(direction)
    const stableLight=/\b(?:light|lighting|exposure|palette|luz|iluminacion)\b[^.!?;]{0,40}\b(?:unchanged|sin cambios|estable)\b/iu
    const deliberate=new RegExp(String.raw`\b(?:flashback|time jump|next morning|next day|different room|new location|elipsis|`
      +String.raw`dia siguiente|otra habitacion|cambio de lugar|lights? (?:go|turn|switch) (?:out|off|on)|`
      +String.raw`light(?:ing)? (?:changes?|darkens?|brightens?)|se apagan? las luces|cambia la luz|relampago|lightning)\b`, 'iu')
    // Actual adjacent pixels can establish a stable opening even when Qwen
    // describes a novel location or camera with different vocabulary. Optical
    // flow still checks the geometry and rejects unsafe transforms afterwards.
    const sameMeasured=measured.some(m=>m?.frame===frame&&[m.pixelDifference,m.histogramDifference,m.colorShift]
      .every(v=>Number.isFinite(v)&&v>=0)&&m.pixelDifference<=.04&&m.histogramDifference<=.16&&m.colorShift<=.06)
    const edge=contract?.boundaries[i+1]
    const physical=edge?.from===i&&edge.to===i+1&&(edge.kind==='continuous'||edge.kind==='camera-cut')
    const verified=verifiedBoundaries.includes(frame)&&!deliberate.test(direction)&&(!contract||physical)
    const jump=measured.some(m=>m.frame===frame&&m.pixelDifference>.04&&m.pixelDifference<=.14
        &&m.histogramDifference>=0&&m.histogramDifference<=.16&&m.colorShift>=0&&m.colorShift<=.06)
    const intentional=/\b(?:hard cut|smash cut|jump cut|corte brusco|corte seco|whip pan|contraplano|reverse angle)\b/iu.test(direction)
    const probe=verified&&!intentional&&jump
    const match=verified&&!intentional&&!probe&&(shot.continuation||explicitSame.test(direction)
      ||stableLight.test(direction)||sameAxis||sameMeasured||edge?.kind==='continuous')
    return { frame,match,...(probe?{ probe:true as const }:{}) }
  })
}

// Uses actual pixels only. Small, well-supported camera registration is safe;
// true perspective changes and unrelated backgrounds are never warped.
export const localH3SeamGeometry=String.raw`
def geometry_proxy(frame):
    return np.asarray(frame.to_image().convert('L').resize((432,240)),dtype=np.float32)

def geometry_cost(first,second,scale=1.,dx=0.,dy=0.):
    from PIL import Image
    h,w=first.shape
    im=Image.fromarray(np.rint(second).astype(np.uint8)).transform((w,h),Image.Transform.AFFINE,
        (scale,0,(1-scale)*w/2+dx,0,scale,(1-scale)*h/2+dy),resample=Image.Resampling.BILINEAR)
    b=np.asarray(im,dtype=np.float32)
    yy,xx=np.indices(first.shape)
    left=(yy>12)&(yy<h-16)&(xx>12)&(xx<w*.26)
    right=(yy>12)&(yy<h-16)&(xx>w*.72)&(xx<w-14)
    def gradient(a):
        return np.abs(a[:,1:]-a[:,:-1]),np.abs(a[1:,:]-a[:-1,:])
    ga,ha=gradient(first);gb,hb=gradient(b)
    return tuple(float(np.mean(np.abs(ga-gb)[m[:,:-1]])+np.mean(np.abs(ha-hb)[m[:-1,:]])) for m in (left,right))

def estimate_geometry(first,second):
    original=geometry_cost(first,second)
    baseline=sum(original)
    if min(original)<.8 or baseline<3.:return None
    best=(baseline,1.,0.,0.)
    for scale in (.96,.98,1.,1.02,1.04):
        for dx in range(-10,11,2):
            for dy in range(-10,11,2):
                score=sum(geometry_cost(first,second,scale,dx,dy))
                if score<best[0]:best=(score,scale,dx,dy)
    _,s,x,y=best
    for scale in np.arange(s-.008,s+.009,.004):
        for dx in np.arange(x-1,x+1.1,.5):
            for dy in np.arange(y-1,y+1.1,.5):
                score=sum(geometry_cost(first,second,float(scale),float(dx),float(dy)))
                if score<best[0]:best=(score,float(scale),float(dx),float(dy))
    score,s,x,y=best
    zones=geometry_cost(first,second,s,x,y)
    # Both independent side regions must corroborate the same translation/scale.
    if score>baseline*.70 or any(b>a*.85 for a,b in zip(original,zones)):
        return None
    # Strong changes of perspective/size are editorial events; detect, don't warp.
    if abs(s-1)>.018 or max(abs(x),abs(y))>8.5 or (abs(x)+abs(y)<.75 and abs(s-1)<.004):
        return None
    return (s,x*2,y*2)

def grade_surface(data,tables):
    if tables is None:return data
    return np.concatenate([(p if t is None else t[p]).reshape(-1) for p,t in zip(planes(data),tables)])

def seam_prepare(path,plan,expected):
    if not plan:return {},{},None
    if len(plan)>239 or any(not isinstance(item,dict) or set(item) not in ({'frame','match'},{'frame','match','probe'})
        or type(item['frame']) is not int or type(item['match']) is not bool for item in plan):
        raise ValueError('Invalid seam plan')
    boundaries=[p['frame'] for p in plan]
    if boundaries!=sorted(set(boundaries)) or not all(0<i<expected for i in boundaries):
        raise ValueError('Invalid seam frames')
    needed={j for p in plan if p['match'] for j in range(p['frame']-7,p['frame']+7) if 0<=j<expected}
    geo={j for p in plan if p['match'] for j in (p['frame']-1,p['frame'])}
    samples,geometries={},{}
    with av.open(str(path)) as c:
        limited=c.streams.video[0].codec_context.color_range!=2
        for i,f in enumerate(c.decode(video=0)):
            if i in needed:samples[i]=surface(f)
            if i in geo:geometries[i]=geometry_proxy(f)
    grades,transforms={},{}
    current_grade=None
    current_transform=(1.,0.,0.)
    matches=[]
    for index,p in enumerate(plan):
        b=p['frame']
        previous=boundaries[index-1] if index else 0
        following=boundaries[index+1] if index+1<len(boundaries) else expected
        if not p['match'] or b-previous<7 or following-b<7:
            current_grade=None;current_transform=(1.,0.,0.)
            grades[b]=(None,{})
            transforms[b]=current_transform
            continue
        tail=[grade_surface(samples[j],current_grade) for j in range(b-7,b)]
        opening=[samples[j] for j in range(b,b+7)]
        current_grade,pulses=opening_grade(median_surface(tail),opening,limited,tail[-1])
        grades[b]=(current_grade,pulses)
        geometry=estimate_geometry(geometries[b-1],geometries[b])
        if geometry is not None:
            s,dx,dy=geometry
            prior_s,px,py=current_transform
            proposed=(s*prior_s,s*px+(1-s)*432+dx,s*py+(1-s)*240+dy)
            # Keep the cumulative crop bounded even across many shots.
            if abs(proposed[0]-1)<=.025 and max(abs(proposed[1]),abs(proposed[2]))<=32:
                current_transform=proposed
        transforms[b]=current_transform
        matches.append(b)
    # Find one common, safe 16:9 aperture. No black borders or invented pixels.
    active=[(1.,0.,0.),*transforms.values()]
    x0=max(-tx/s for s,tx,ty in active);x1=min((864-tx)/s for s,tx,ty in active)
    y0=max(-ty/s for s,tx,ty in active);y1=min((480-ty)/s for s,tx,ty in active)
    h=min(y1-y0,(x1-x0)*9/16);w=h*16/9
    if h<456 or w<810 or not any(t!=(1.,0.,0.) for t in active):
        transforms={b:(1.,0.,0.) for b in boundaries}
        aperture=None
    else:
        aperture=((x0+x1-w)/2,(y0+y1-h)/2,w,h)
    return grades,transforms,aperture

def seam_pixels(path,boundaries):
    wanted={n for b in boundaries for n in (b-1,b)}
    result={}
    if not wanted:return result
    with av.open(str(path)) as c:
        for i,f in enumerate(c.decode(video=0)):
            if i in wanted:result[i]=geometry_proxy(f)
            if i>=max(wanted):break
    if set(result)!=wanted:raise ValueError('Incomplete measured seam')
    return result

def verify_seam_finish(source,output,plan,grades,transforms):
    changed=[p['frame'] for p in plan if p['match'] and
        (any(t is not None for t in grades.get(p['frame'],(None,{}))[0] or [])
         or transforms.get(p['frame'],(1.,0.,0.))!=(1.,0.,0.))]
    original=seam_pixels(source,changed)
    finished=seam_pixels(output,changed)
    previous=(1.,0.,0.)
    for p in plan:
        b=p['frame'];transform=transforms.get(b,(1.,0.,0.))
        if b in changed:
            a,z=original[b-1],original[b];c,d=finished[b-1],finished[b]
            if transform!=previous and sum(geometry_cost(c,d))>sum(geometry_cost(a,z))*.90:
                raise ValueError('Alignment did not measurably improve the real seam')
            if any(t is not None for t in grades.get(b,(None,{}))[0] or []):
                before=abs(float(a.mean()-z.mean()));after=abs(float(c.mean()-d.mean()))
                if after>max(2.,before+.5):raise ValueError('Color equalization worsened the real seam')
        previous=transform

def seam_apply(frame,i,grade,pulses,offset,transform,aperture):
    if grade is not None:
        original=frame
        frame=apply_tables(frame.reformat(format='yuv420p'),pulses.get(offset,grade))
        if frame is not original:
            for k in ('colorspace','color_range','color_primaries','color_trc'):
                if hasattr(original,k) and hasattr(frame,k):setattr(frame,k,getattr(original,k))
    im=frame.to_image()
    if aperture is None:
        return im.resize((1296,720),Image.Resampling.LANCZOS).crop((8,0,1288,720))
    x,y,w,h=aperture;s,tx,ty=transform
    box=(max(0,s*x+tx),max(0,s*y+ty),min(864,s*(x+w)+tx),min(480,s*(y+h)+ty))
    return im.resize((1280,720),Image.Resampling.LANCZOS,box=box)
`

// A residual grade is admitted only when matching textured background on both
// sides agrees. Foreground changes and unrelated backgrounds are not targets.
export const localH3SeamBackground=String.raw`
def background_stats(a,b,spatial=False):
    coef=np.array([.2126,.7152,.0722],dtype=np.float32)
    offsets,ratios,detail_counts=[],[],[]
    for lo,hi in ((6,54),(156,210)):
        ds,old_edges,new_edges=[],[],[]
        for y in range(6,108,6):
            for x in range(lo,hi-5,6):
                p,q=a[y:y+6,x:x+6],b[y:y+6,x:x+6]
                u,v=p@coef,q@coef
                if min(u.std(),v.std())<1.5 or np.mean(abs((u-u.mean())-(v-v.mean())))>3.5:continue
                d=np.median((p-q).reshape(-1,3),axis=0)
                if max(abs(d))>15:continue
                ds.append(d)
                def energy(z):
                    lap=4*z[1:-1,1:-1]-z[:-2,1:-1]-z[2:,1:-1]-z[1:-1,:-2]-z[1:-1,2:]
                    return float(np.mean(lap**2))
                e1,e2=energy(u),energy(v)
                if min(e1,e2)>4:old_edges.append(e1);new_edges.append(e2)
        if len(ds)<(40 if spatial else 20) or len(old_edges)<15:return None
        median=np.median(ds,axis=0)
        if max(np.median(abs(ds-median),axis=0))>(4.5 if spatial else 3.5):return None
        offsets.append(median)
        # One high-contrast edge can dominate summed energy as the camera moves.
        # Each matched texture gets one vote; insufficient support cannot justify blur.
        ratios.append(float(np.median(np.sqrt(np.asarray(new_edges)/np.asarray(old_edges)))))
        detail_counts.append(len(old_edges))
    disagreement=float(np.max(abs(offsets[0]-offsets[1])))
    if disagreement>(8 if spatial else 2.5):return None
    delta=np.stack(offsets) if spatial else np.mean(offsets,axis=0)
    return (delta,ratios,detail_counts) if np.max(abs(delta))<=12 else None

def background_grade(im,delta,detail):
    if np.max(abs(delta))>=.5:
        rgb=np.asarray(im,dtype=np.float32)
        w=np.minimum(np.clip(rgb/20.,0,1),np.clip((255-rgb)/20.,0,1))
        if delta.ndim==2:
            # Smoothly interpolate between two independently matched background regions.
            # No hard mask, no new pixels, no local flicker or geometry changes.
            x=np.clip((np.linspace(0,1,rgb.shape[1])-.14)/.70,0,1).astype(np.float32)
            correction=delta[0][None,:]*(1-x[:,None])+delta[1][None,:]*x[:,None]
            correction=correction[None,:,:]
        else:correction=delta[None,None,:]
        im=Image.fromarray(np.clip(np.rint(rgb+w*correction),0,255).astype(np.uint8))
    if detail>0:im=Image.blend(im,im.filter(ImageFilter.GaussianBlur(radius=.65)),detail)
    elif detail<0:im=im.filter(ImageFilter.UnsharpMask(radius=.8,percent=round(-detail*100),threshold=4))
    return im

def prepare_background(path,plan,expected,grades,transforms,aperture):
    needed={j for p in plan if p['match'] for j in (p['frame']-1,p['frame'],p['frame']+3,p['frame']+6) if 0<=j<expected}
    if not needed:return {}
    stills={}
    with av.open(str(path)) as c:
        grade,pulses=None,{};transform=(1.,0.,0.);start=0
        for i,f in enumerate(c.decode(video=0)):
            if i in grades:grade,pulses=grades[i];transform=transforms[i];start=i
            if i in needed:stills[i]=tone_image(seam_apply(f,i,grade,pulses,i-start,transform,aperture)).resize((216,120),Image.Resampling.LANCZOS)
            if i>=max(needed):break
    result={};previous=np.zeros(3,np.float32);prior_detail=0.
    for i,p in enumerate(plan):
        b=p['frame'];following=plan[i+1]['frame'] if i+1<len(plan) else expected
        if not p['match'] or following-b<7 or not all(j in stills for j in (b-1,b,b+3,b+6)):
            previous=np.zeros(3,np.float32);prior_detail=0.;continue
        a=np.asarray(background_grade(stills[b-1],previous,prior_detail),dtype=np.float32)
        scores=[background_stats(a,np.asarray(stills[j],dtype=np.float32)) for j in (b,b+3,b+6)]
        spatial=False
        if any(s is None for s in scores):
            scores=[background_stats(a,np.asarray(stills[j],dtype=np.float32),True) for j in (b,b+3,b+6)]
            spatial=True
        if any(s is None for s in scores):
            previous=np.zeros(3,np.float32);prior_detail=0.;continue
        entry=scores[0][0];settled=np.median([s[0] for s in scores[1:]],axis=0)
        if np.max(abs(entry-settled))>(4 if spatial else 3):
            previous=np.zeros(3,np.float32);prior_detail=0.;continue
        confident=[s for s in scores if min(s[2])>=60]
        ratio=np.median([s[1] for s in confident],axis=0) if len(confident)>=2 else np.ones(2)
        detail=0.
        if min(ratio)>1.045 and max(ratio)/min(ratio)<1.15:detail=min(.35,float((np.mean(ratio)-1)*2.5))
        elif max(ratio)<.955 and max(ratio)/min(ratio)<1.15:detail=-min(.20,float((1-np.mean(ratio))*2.))
        if np.max(abs(entry))>=.5 or np.max(abs(settled))>=.5 or abs(detail)>.01:result[b]=(entry,settled,detail)
        previous=settled;prior_detail=detail
    return result

def verify_background(output,corrections):
    needed={j for b in corrections for j in (b-1,b,b+3,b+6)}
    if not needed:return
    samples={}
    with av.open(str(output)) as c:
        for i,f in enumerate(c.decode(video=0)):
            if i in needed:samples[i]=np.asarray(f.to_image().convert('RGB').resize((216,120),Image.Resampling.LANCZOS),dtype=np.float32)
            if i>=max(needed):break
    for b,(entry,settled,detail) in corrections.items():
        spatial=entry.ndim==2
        checks=[background_stats(samples[b-1],samples[j],spatial) for j in (b,b+3,b+6)]
        if any(s is None for s in checks):raise ValueError('Background continuity measurement lost')
        after=max(float(np.max(abs(s[0]))) for s in checks)
        before=max(float(np.max(abs(entry))),float(np.max(abs(settled))))
        if before>=2.5 and after>max(2.5,before*(.55 if spatial else .8)):raise ValueError('Background color mismatch after finish')
        # Reject a corroborated sharpness discontinuity at the seam. Low tile
        # support during evolving camera motion is not evidence for global blur.
        seam=checks[0]
        if min(seam[2])>=60 and (min(seam[1])>1.10 or max(seam[1])<.90):
            raise ValueError('Background sharpness mismatch after finish')
`
export const localH3JumpRegistration=String.raw`
def register_jump(a,b,check=False):
    # Cross-correlate independent textured tiles. Fit uniform scale + translation.
    h,w=a.shape
    pts=[]
    for x in (w//6,w//2,5*w//6):
        for y in (h//4,h//2,3*h//4):
            r=36
            u=a[y-r:y+r,x-r:x+r];v=b[y-r:y+r,x-r:x+r]
            if min(u.std(),v.std())<6:continue
            f=np.fft.rfft2(u-u.mean());g=np.fft.rfft2(v-v.mean())
            z=g*f.conjugate()
            corr=np.fft.irfft2(z/(np.abs(z)+1.e-6))
            j,i=np.unravel_index(corr.argmax(),corr.shape)
            if corr[j,i]<max(.075,5*corr.std()):continue
            pts.append((x-w/2,y-h/2,(i+r)%(2*r)-r,(j+r)%(2*r)-r))
    if len(pts)<5:return
    p=np.array(pts,float)
    p=p[np.linalg.norm(p[:,2:]-np.median(p[:,2:],axis=0),axis=1)<6]
    if len(p)<5 or min(sum(p[:,0]<0),sum(p[:,0]>0))<2:return
    m=p.mean(0);q=p-m
    ds=np.sum(q[:,:2]*q[:,2:])/np.sum(q[:,:2]**2)
    d=m[2:]-ds*m[:2]
    if abs(ds)>.025 or np.max(np.abs(p[:,2:]-p[:,:2]*ds-d))>2:return
    if max(abs(d[0])/w,abs(d[1])/h)>.118 or (not check and np.linalg.norm(d)<2 and abs(ds)<.008):return
    return 1+ds,d

def jump_pairs(path,keys):
    wanted={i for b in keys for i in (b-1,b)}
    if not wanted:return {}
    samples={}
    with av.open(str(path)) as c:
        for i,f in enumerate(c.decode(video=0)):
            if i in wanted:
                samples[i]=np.asarray(f.to_image().convert('L').resize((432,240)),np.float32)
                if len(samples)==len(wanted):break
    return {b:(samples[b-1],samples[b]) for b in keys}

def jump_plan(path,items,count):
    edges=[0]+[p['frame'] for p in items]+[count]
    radii={p['frame']:min(43,(edges[i+1]-edges[i])//2,(edges[i+2]-edges[i+1])//2)
        for i,p in enumerate(items) if p.get('probe') and not p['match']}
    boxes={};proof=[]
    dims=np.array([432.,240.])
    for b,(a,z) in jump_pairs(path,radii).items():
        fit=register_jump(a,z);r=radii[b]
        if fit is None or r<12:continue
        s,d=fit;off=(1-s)*dims/2+d
        lo=np.maximum(0,-off/s);hi=np.minimum(dims,(dims-off)/s)
        size=min((hi-lo)/dims)-.003
        if size<.875:continue
        start=(hi+lo-size*dims)/2
        for i in range(b-r,b+r):
            t=1-abs(i-b+.5)/r;t=t*t*(3-2*t)
            pos=start if i<b else s*start+off
            zoom=size if i<b else size*s
            boxes[i]=np.r_[t*pos/dims,t*pos/dims+1+t*(zoom-1)]
        proof.append(dict(frame=b,scale=float(s),dx=float(d[0]),dy=float(d[1]),radius=r))
    return boxes,proof

def jump_apply(im,boxes,i):
    if i not in boxes:return im
    from PIL import Image
    return im.resize(im.size,Image.Resampling.LANCZOS,box=tuple(boxes[i]*np.array(im.size*2)))

class JumpLight:
    # Estimate a bounded RGB offset on aligned tiles, never a dissolve between shots.
    def __init__(self,proof):
        self.cuts={p['frame']:p for p in proof}
        self.last=None;self.bias=None
    def apply(self,im,i):
        from PIL import Image
        def tiles(im):return np.array(im.resize((24,14),Image.Resampling.BOX),np.float32)
        if i in self.cuts:
            self.bias=None
            if self.last is not None:
                diff=self.last-tiles(im)
                good=np.max(np.abs(diff),axis=2)<23
                if good.mean()>.65:
                    mean=np.mean(diff[good],axis=0)
                    if np.max(np.abs(mean))<=14:
                        self.bias=np.clip(mean,-12,12)
                        self.start=i;self.span=self.cuts[i]['radius']
        if self.bias is not None:
            u=min(1.,(i-self.start)/self.span)
            if u>=1:self.bias=None
            else:
                lut=np.arange(256)[None,:]+self.bias[:,None]*(1-u*u*(3-2*u))
                im=im.point(np.clip(np.rint(lut),0,255).astype(int).ravel().tolist())
        from PIL import ImageFilter
        def detail(im):
            x=np.asarray(im.convert('L').resize((640,360),Image.Resampling.BOX),np.float32)
            return float((x[1:-1,:-2]+x[1:-1,2:]+x[:-2,1:-1]+x[2:,1:-1]-4*x[1:-1,1:-1]).var())
        if i in self.cuts and self.last is not None:
            self.radius=0.
            if self.target>12 and detail(im)>1.2*self.target:
                options=[.2,.35,.5,.65,.8]
                self.radius=min(options,key=lambda r:abs(detail(im.filter(ImageFilter.GaussianBlur(r)))-self.target))
            self.edge=i
        if getattr(self,'radius',0)>0:
            t=min(1.,(i-self.edge)/self.cuts[self.edge]['radius'])
            if t<1:im=im.filter(ImageFilter.GaussianBlur(self.radius*(1-t*t*(3-2*t))))
        if i+1 in self.cuts:self.last=tiles(im);self.target=detail(im)
        return im

def check_jumps(path,proof):
    for b,(a,z) in jump_pairs(path,[p['frame'] for p in proof]).items():
        fit=register_jump(a,z,True)
        if fit is None or abs(fit[0]-1)>.006 or np.linalg.norm(fit[1])>1.5:raise ValueError('Residual reframe jump at '+str(b))
`
export const finishLocalH3Original720p=videoOnlyLocalH3+localH3JumpRegistration+localH3ContinuityGrade+localH3SeamGeometry+localH3SeamBackground+String.raw`
from PIL import Image,ImageFilter
from av.video.reformatter import VideoReformatter
import json
rf=VideoReformatter()
with av.open(str(src)) as c:
    v=c.streams.video[0]
    expected=v.frames
    if (v.width,v.height,v.average_rate)!=(864,480,24) or not 1<=expected<=172800:
        raise ValueError('Expected a qualified 864x480 24fps native master')
verify_video(src,864,480,expected)
seam_plan=json.loads(sys.argv[3]) if len(sys.argv)>3 else []
grades,transforms,aperture=seam_prepare(src,seam_plan,expected)
boxes,reframes=jump_plan(src,seam_plan,expected)
jump_light=JumpLight(reframes)
coef=np.array([.2126,.7152,.0722],dtype=np.float32)
knots=[0,.047,.07,.242,.812,.96,1]
vals=[0,.047,.07,.249,.823,.963,1]
def tone_image(im):
    x=np.asarray(im,dtype=np.float32)/255.0
    l=x@coef
    tone=np.interp(l,knots,vals).astype(np.float32)
    rgb=tone[...,None]+1.05*(x-l[...,None])
    return Image.fromarray(np.clip(np.rint(rgb*255),0,255).astype(np.uint8)).filter(ImageFilter.UnsharpMask(radius=1.0,percent=65,threshold=4))
background=prepare_background(src,seam_plan,expected,grades,transforms,aperture)
def frames():
    with av.open(str(src)) as c:
        grade,pulses=None,{}
        transform=(1.,0.,0.);correction=None;start=0
        for i,f in enumerate(c.decode(video=0)):
            if i in grades:
                grade,pulses=grades[i];transform=transforms[i];start=i
                correction=background.get(i)
            im=jump_apply(tone_image(seam_apply(f,i,grade,pulses,i-start,transform,aperture)),boxes,i)
            if correction:
                entry,settled,detail=correction
                alpha=min(1.,(i-start)/4.)
                im=background_grade(im,entry*(1-alpha)+settled*alpha,detail)
            im=jump_light.apply(im,i)
            yield rf.reformat(av.VideoFrame.from_image(im),format='yuv420p',dst_colorspace='ITU709',dst_color_range='MPEG',dst_color_trc=13,dst_color_primaries=1)
try:
    count=write_video(frames(),1280,720,{'crf':'16','preset':'fast','tune':'animation'},
        {'colorspace':1,'color_primaries':1,'color_trc':13,'color_range':1})
    if count!=expected: raise ValueError('HD finish changed the editorial frame clock')
    verify_seam_finish(src,dst,seam_plan,grades,transforms)
    verify_background(dst,background)
    check_jumps(dst,reframes)
    proof={'frames':count,'fps':24,'width':1280,'height':720,'audioPacketsIdentical':True,'native720p':False}
    if reframes:proof['reframes']=reframes
    if seam_plan:
        proof['seams']=[{'frame':p['frame'],'match':p['match'],
            'color':any(t is not None for t in grades.get(p['frame'],(None,{}))[0] or []) or p['frame'] in background,
            'scale':round(transforms.get(p['frame'],(1.,0.,0.))[0],5),
            'dx':round(transforms.get(p['frame'],(1.,0.,0.))[1],3),
            'dy':round(transforms.get(p['frame'],(1.,0.,0.))[2],3)} for p in seam_plan]
    print(json.dumps(proof))
except BaseException:
    dst.unlink(missing_ok=True)
    raise
`

export type H3SeamFinishProof=H3SeamFinishBoundary & { color:boolean;scale:number;dx:number;dy:number }
export type H3OpticalSeamProof={
  frame:number
  scaleX:number
  scaleY:number
  velocityX:number
  velocityY:number
  residualX:number
  residualY:number
  displacement:number
  support:number
}
export type H3Original720pProof={
  frames:number
  fps:24
  width:1280
  height:720
  audioPacketsIdentical:true
  native720p:false
  seams?:H3SeamFinishProof[]
  reframes?:{ frame:number;scale:number;dx:number;dy:number;radius:number }[]
  optical?:H3OpticalSeamProof[]
}
export function h3Original720pProof(value:unknown):H3Original720pProof|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const v=value as Record<string,unknown>
  if(Object.keys(v).length!==6+Number(v.reframes!==undefined)+Number(v.seams!==undefined)+Number(v.optical!==undefined)
    ||!Number.isSafeInteger(v.frames)||Number(v.frames)<1||Number(v.frames)>172800||
    v.fps!==24||v.width!==1280||v.height!==720||v.audioPacketsIdentical!==true||v.native720p!==false)return undefined
  if(v.seams!==undefined){
    const seams=v.seams
    if(!Array.isArray(seams)||seams.length>239||seams.some((p,i)=>!p||Object.keys(p).length!==6
      ||!Number.isSafeInteger(p.frame)||p.frame<=0||p.frame>=Number(v.frames)||i>0&&p.frame<=seams[i-1].frame
      ||typeof p.match!=='boolean'||typeof p.color!=='boolean'||!Number.isFinite(p.scale)||Math.abs(p.scale-1)>.025
      ||!Number.isFinite(p.dx)||Math.abs(p.dx)>32||!Number.isFinite(p.dy)||Math.abs(p.dy)>32
      ||!p.match&&(p.color||p.scale!==1||p.dx!==0||p.dy!==0)))return undefined
  }
  if(v.reframes!==undefined){
    const seams=v.seams
    if(!Array.isArray(seams)||!Array.isArray(v.reframes)||v.reframes.length>seams.length)return undefined
    const verifiedSeams=seams as H3SeamFinishProof[]
    if(v.reframes.some((raw:unknown)=>{
      if(!raw||typeof raw!=='object'||Array.isArray(raw))return true
      const p=raw as Record<string,unknown>
      return !verifiedSeams.some(s=>s.frame===p.frame&&!s.match)
        ||typeof p.radius!=='number'||!Number.isInteger(p.radius)||p.radius<12||p.radius>43
        ||typeof p.scale!=='number'||!Number.isFinite(p.scale)||Math.abs(p.scale-1)>.025
        ||typeof p.dx!=='number'||typeof p.dy!=='number'||!Number.isFinite(p.dx)||!Number.isFinite(p.dy)
        ||Math.abs(p.dx)>51||Math.abs(p.dy)>29
    }))return undefined
  }
  if(v.optical!==undefined){
    if(!Array.isArray(v.optical)||!Array.isArray(v.seams))return undefined
    const matches=v.seams.filter(p=>p.match)
    if(v.optical.length!==matches.length||v.optical.some((p,i)=>!p||Object.keys(p).length!==9
      ||p.frame!==matches[i]?.frame||!Number.isFinite(p.scaleX)||Math.abs(p.scaleX-1)>.035
      ||!Number.isFinite(p.scaleY)||Math.abs(p.scaleY-1)>.035
      ||!Number.isFinite(p.velocityX)||Math.abs(p.velocityX)>.03||!Number.isFinite(p.velocityY)||Math.abs(p.velocityY)>.03
      ||!Number.isFinite(p.residualX)||p.residualX<0||p.residualX>.006
      ||!Number.isFinite(p.residualY)||p.residualY<0||p.residualY>.006
      ||!Number.isFinite(p.displacement)||p.displacement<0||p.displacement>1.5
      ||!Number.isSafeInteger(p.support)||p.support<50))return undefined
  }
  return v as H3Original720pProof
}
const digestFile=async(path:string,signal:AbortSignal)=>{
  const h=createHash('sha256')
  for await(const bytes of createReadStream(path,{ signal }))h.update(bytes as Buffer)
  return h.digest('hex')
}
const existsFile=async(path:string)=>{
  try{const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink())throw Error('Artefacto de acabado invalido.');return true}
  catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e}
}
export async function ensureSeamTools(python:string,signal:AbortSignal):Promise<void>{
  const opticalRoot=join(dirname(python),'phoenix-h3-finish-tools-v1')

  const opticalStat=()=>lstat(opticalRoot).catch((e:unknown)=>{if(e&&typeof e==='object'&&'code' in e&&e.code==='ENOENT')return undefined;throw e})
  let opticalInfo=await opticalStat()
  if(process.platform==='win32'&&process.arch==='x64'&&!opticalInfo){
    // One-time dependency acquisition; actual video, audio and inference remain local.
    await promisify(execFile)(python,['-I','-c',provisionH3OpticalFinishProfile,opticalRoot],
      { signal,windowsHide:true,timeout:190_000,maxBuffer:64*1024,encoding:'utf8' })
    opticalInfo=await opticalStat()
  }
  const usable=!!opticalInfo?.isDirectory()&&!opticalInfo.isSymbolicLink()
  if(!usable)throw Error('El perfil optico verificado no esta disponible; se conserva el master nativo.')
}

/** Creates a separate HD delivery copy after native QA. Never overwrites either source or a previous finish. */
export async function finishApprovedH3Original720p(
  python:string,root:string,source:string,signal:AbortSignal,seamPlan:readonly H3SeamFinishBoundary[]=[],
):Promise<string>{
  signal.throwIfAborted()
  if(!isAbsolute(python)||!isAbsolute(root)||!isAbsolute(source)||!source.toLowerCase().endsWith('.mp4'))throw Error('Ruta de acabado invalida.')
  const base=await realpath(root),file=await realpath(source),rel=relative(base,file)
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||file.toLowerCase()!==source.toLowerCase()||!await existsFile(source))
    throw Error('Master fuera del espacio de produccion autorizado.')
  const sourceSha=await digestFile(source,signal),folder=dirname(source)
  if(seamPlan.length)await ensureSeamTools(python,signal)
  const useOptical=seamPlan.some(p=>p.match)&&process.platform==='win32'&&process.arch==='x64'
  const variant=seamPlan.length?(useOptical?'optical-v11-':'color-v9-')+createHash('sha256').update(JSON.stringify(seamPlan)).digest('hex').slice(0,12):'color-v1'
  const output=join(folder,'master-hd720-'+variant+'-'+sourceSha.slice(0,16)+'.mp4'),receipt=output+'.json'
  const bound=(proof:H3Original720pProof)=>
    JSON.stringify(proof.seams?.map(({ frame,match })=>({ frame,match }))??[])
      ===JSON.stringify(seamPlan.map(({ frame,match })=>({ frame,match })))
    &&(proof.reframes??[]).every(r=>seamPlan.some(p=>p.frame===r.frame&&p.probe))
    &&(!useOptical||proof.optical!==undefined)
  const readExisting=async()=>{
    if(!await existsFile(output)||!await existsFile(receipt))throw Error('Acabado sin recibo completo; se conserva el master nativo.')
    const st=await lstat(receipt);if(st.size>65536)throw Error('Recibo HD invalido.')
    const r=JSON.parse(await readFile(receipt,'utf8')) as Record<string,unknown>
    const proof=h3Original720pProof(r.proof)
    if(Object.keys(r).length!==4||r.version!==1||r.sourceSha!==sourceSha||!proof||!bound(proof)||
      r.outputSha!==await digestFile(output,signal))throw Error('Recibo HD o contenido alterado.')
    if(seamPlan.length){
      const auditPath=output+'.encoded-seams-v1.json'
      const encoded=await promisify(execFile)(python,['-I','-c',encodedSeamAudit,source,output,JSON.stringify(seamPlan.map(({ frame })=>({ frame })))],
        { signal,windowsHide:true,timeout:3600000,maxBuffer:2097152,encoding:'utf8' })
      const report=JSON.parse(encoded.stdout) as SeamAudit
      if(await digestFile(output,signal)!==r.outputSha||await digestFile(source,signal)!==sourceSha)throw Error('Changed during seam audit')
      const evidence=JSON.stringify({ sourceSha,outputSha:r.outputSha,analysisWidth:640,analysisHeight:360,plan:seamPlan,report })
      if(!await existsFile(auditPath))await writeFile(auditPath,evidence,{ flag:'wx',signal })
      verifySeamAudit(report,proof.frames,seamPlan)
    }
    return output
  }
  if(await existsFile(output)||await existsFile(receipt))return readExisting()
  const temp=join(folder,'hd720-'+randomUUID()+'.pending.mp4')
  try{
    const program=useOptical?videoOnlyLocalH3+localH3JumpRegistration+localH3OpticalFinish:finishLocalH3Original720p
    const packed=deflateSync(JSON.stringify([program,seamPlan])).toString('base64')
    const bootstrap='import sys,json,zlib,base64;code,plan=json.loads(zlib.decompress(base64.b64decode(sys.argv.pop())));sys.argv.append(json.dumps(plan));exec(code)'
    const result=await promisify(execFile)(python,['-I','-c',bootstrap,source,temp,packed],
      { signal,windowsHide:true,timeout:60*60_000,maxBuffer:64*1024,encoding:'utf8' })
    const proof=h3Original720pProof(JSON.parse(result.stdout.trim()))
    if(!proof||!bound(proof)||!await existsFile(temp)||await digestFile(source,signal)!==sourceSha)throw Error('El acabado no conservo la fuente.')
    const outputSha=await digestFile(temp,signal)
    await copyFile(temp,output,constants.COPYFILE_EXCL)
    await writeFile(receipt,JSON.stringify({ version:1,sourceSha,outputSha,proof }),{ flag:'wx',signal })
    return await readExisting()
  }finally{await unlink(temp).catch(()=>{})}
}
