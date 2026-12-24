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
export const finishLocalH3Original720p=videoOnlyLocalH3+String.raw`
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
coef=np.array([.2126,.7152,.0722],dtype=np.float32)
knots=[0,.047,.07,.242,.812,.96,1]
vals=[0,.047,.07,.249,.823,.963,1]
def frames():
    with av.open(str(src)) as c:
        for f in c.decode(video=0):
            im=f.to_image().resize((1296,720),Image.Resampling.LANCZOS).crop((8,0,1288,720))
            x=np.asarray(im,dtype=np.float32)/255.0
            l=x@coef
            tone=np.interp(l,knots,vals).astype(np.float32)
            rgb=tone[...,None]+1.05*(x-l[...,None])
            im=Image.fromarray(np.clip(np.rint(rgb*255),0,255).astype(np.uint8)).filter(ImageFilter.UnsharpMask(radius=1.0,percent=65,threshold=4))
            yield rf.reformat(av.VideoFrame.from_image(im),format='yuv420p',dst_colorspace='ITU709',dst_color_range='MPEG',dst_color_trc=13,dst_color_primaries=1)
try:
    count=write_video(frames(),1280,720,{'crf':'16','preset':'fast','tune':'animation'},
        {'colorspace':1,'color_primaries':1,'color_trc':13,'color_range':1})
    if count!=expected: raise ValueError('HD finish changed the editorial frame clock')
    print(json.dumps({'frames':count,'fps':24,'width':1280,'height':720,'audioPacketsIdentical':True,'native720p':False}))
except BaseException:
    dst.unlink(missing_ok=True)
    raise
`

export type H3Original720pProof={ frames:number;fps:24;width:1280;height:720;audioPacketsIdentical:true;native720p:false }
export function h3Original720pProof(value:unknown):H3Original720pProof|undefined{
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined
  const v=value as Record<string,unknown>
  if(Object.keys(v).length!==6||!Number.isSafeInteger(v.frames)||Number(v.frames)<1||Number(v.frames)>172800||
    v.fps!==24||v.width!==1280||v.height!==720||v.audioPacketsIdentical!==true||v.native720p!==false)return undefined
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
/** Creates a separate HD delivery copy after native QA. Never overwrites either source or a previous finish. */
export async function finishApprovedH3Original720p(python:string,root:string,source:string,signal:AbortSignal):Promise<string>{
  signal.throwIfAborted()
  if(!isAbsolute(python)||!isAbsolute(root)||!isAbsolute(source)||!source.toLowerCase().endsWith('.mp4'))throw Error('Ruta de acabado invalida.')
  const base=await realpath(root),file=await realpath(source),rel=relative(base,file)
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||file.toLowerCase()!==source.toLowerCase()||!await existsFile(source))
    throw Error('Master fuera del espacio de produccion autorizado.')
  const sourceSha=await digestFile(source,signal),folder=dirname(source)
  const output=join(folder,'master-hd720-color-v1-'+sourceSha.slice(0,16)+'.mp4'),receipt=output+'.json'
  const readExisting=async()=>{
    if(!await existsFile(output)||!await existsFile(receipt))throw Error('Acabado sin recibo completo; se conserva el master nativo.')
    const st=await lstat(receipt);if(st.size>4096)throw Error('Recibo HD invalido.')
    const r=JSON.parse(await readFile(receipt,'utf8')) as Record<string,unknown>
    if(Object.keys(r).length!==4||r.version!==1||r.sourceSha!==sourceSha||!h3Original720pProof(r.proof)||
      r.outputSha!==await digestFile(output,signal))throw Error('Recibo HD o contenido alterado.')
    return output
  }
  if(await existsFile(output)||await existsFile(receipt))return readExisting()
  const temp=join(folder,'hd720-'+randomUUID()+'.pending.mp4')
  try{
    const result=await promisify(execFile)(python,['-I','-c',finishLocalH3Original720p,source,temp],
      { signal,windowsHide:true,timeout:60*60_000,maxBuffer:64*1024,encoding:'utf8' })
    const proof=h3Original720pProof(JSON.parse(result.stdout.trim()))
    if(!proof||!await existsFile(temp)||await digestFile(source,signal)!==sourceSha)throw Error('El acabado no conservo la fuente.')
    const outputSha=await digestFile(temp,signal)
    await copyFile(temp,output,constants.COPYFILE_EXCL)
    await writeFile(receipt,JSON.stringify({ version:1,sourceSha,outputSha,proof }),{ flag:'wx',signal })
    return await readExisting()
  }finally{await unlink(temp).catch(()=>{})}
}
