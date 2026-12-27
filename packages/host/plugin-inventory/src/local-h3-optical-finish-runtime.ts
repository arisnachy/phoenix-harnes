const opticalAssets = String.raw`
import hashlib
from pathlib import Path
vendor_commit='6ab53ee54ffe59871e6d4c868ae55dc05af44279'
vendor_sources={
    'motion_context_disk.py':(277074,'835210d19692e47ebcf40651cb6ae68607e5bc131f23fcbde7fdc484fd72b4fd'),
    'motion_context_ram.py':(22424,'9f71896eefd85a7824be06560b9e009098b4723e17c996cc24ce3e1ea1d3e65c'),
    'seam_light.py':(4911,'67a8716d5e2f2fa68b86319d4982fc8aeb0dd8aec0c3af3478d118daca0da3bb'),
    'LICENSE':(11357,'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'),
    'THIRD_PARTY_NOTICE.md':(2865,'46a77b0eafafb3606ccd63aa9267b8ad6f962713ed460dd6b8734f984f56a106')
}
opencv_wheel=('opencv_python_headless-5.1.0.95-cp37-abi3-win_amd64.whl',47789463,
    '2fd11ce2e88feb28869ad5762a31546ce0062e7c55c130c425ccd3918a19e4fa',
    'https://files.pythonhosted.org/packages/26/d1/a52c8d8e1cecf86725930170dfba1c7c1f59674ac8f131e96583aa41433d/opencv_python_headless-5.1.0.95-cp37-abi3-win_amd64.whl')
def verified_sources(vendor):
    for name,(size,sha) in vendor_sources.items():
        f=vendor/name
        if not f.is_file() or f.is_symlink():raise ValueError('Missing verified H3 Extender source')
        raw=f.read_bytes().replace(bytes((13,10)),bytes((10,)))
        if len(raw)!=size or hashlib.sha256(raw).hexdigest()!=sha:
            raise ValueError('Changed verified H3 Extender source')
`

/** Download pinned upstream source assets and the wheel into a separate local
 * postproduction runtime. No third-party implementation is committed to PHOENIX. */
export const provisionH3OpticalFinishProfile=opticalAssets+String.raw`
import sys,platform,tempfile,urllib.request,urllib.parse,zipfile,stat,shutil,time,subprocess
if sys.platform!='win32' or platform.machine().lower() not in ('amd64','x86_64'):
    raise ValueError('Unsupported optical runtime platform')
dest=Path(sys.argv[1])
if not dest.is_absolute() or dest.name!='phoenix-h3-finish-tools-v1' or not dest.parent.is_dir():raise ValueError('Invalid optical runtime destination')
if dest.exists():
    if dest.is_symlink() or not dest.is_dir():raise ValueError('Invalid optical runtime')
    verified_sources(dest/'h3-extender')
    sys.exit(0)
hosts={'raw.githubusercontent.com','files.pythonhosted.org'}
def trusted(url):
    p=urllib.parse.urlsplit(url)
    if p.scheme!='https' or p.hostname not in hosts or p.port not in (None,443) or p.username:
        raise ValueError('Untrusted optical resource origin')
class HTTPSOnly(urllib.request.HTTPRedirectHandler):
    max_redirections=3
    max_repeats=1
    def redirect_request(self,req,fp,code,msg,headers,url):
        trusted(url)
        return super().redirect_request(req,fp,code,msg,headers,url)
opener=urllib.request.build_opener(HTTPSOnly())
stage=Path(tempfile.mkdtemp(prefix='.h3-optical-',dir=dest.parent))
deadline=time.monotonic()+150
def download(url,name,size,sha):
    trusted(url)
    h=hashlib.sha256();n=0
    with opener.open(url,timeout=25) as res,name.open('xb') as out:
        trusted(res.geturl())
        length=res.headers.get('Content-Length')
        if length is not None and int(length)!=size:raise ValueError('Unexpected download size')
        while True:
            if time.monotonic()>deadline:raise TimeoutError('Optical provisioning deadline')
            piece=res.read1(1024*1024)
            if not piece:break
            n+=len(piece)
            if n>size:raise ValueError('Download exceeds verified size')
            h.update(piece);out.write(piece)
    if n!=size or h.hexdigest()!=sha:raise ValueError('Optical dependency checksum mismatch')
try:
    vendor=stage/'h3-extender';vendor.mkdir()
    for name,(size,sha) in vendor_sources.items():
        url='https://raw.githubusercontent.com/tritant/ComfyUI_MiniMax_H3_Extender/'+vendor_commit+'/'+name
        download(url,vendor/name,size,sha)
    verified_sources(vendor)
    name,size,sha,url=opencv_wheel
    wheel=stage/name
    download(url,wheel,size,sha)
    deps=stage/'deps';deps.mkdir()
    with zipfile.ZipFile(wheel) as z:
        entries=z.infolist()
        if len(entries)>1500 or sum(x.file_size for x in entries)>280*1024*1024:raise ValueError('Optical wheel extraction limits')
        for x in entries:
            from pathlib import PurePosixPath
            rel=PurePosixPath(x.filename)
            if rel.is_absolute() or '..' in rel.parts or not rel.parts or '\\' in x.filename or ':' in x.filename or stat.S_ISLNK(x.external_attr>>16):
                raise ValueError('Unsafe wheel member')
            if rel.parts[0] not in ('cv2','opencv_python_headless-5.1.0.95.dist-info'):raise ValueError('Unexpected wheel member')
            path=deps.joinpath(*rel.parts)
            if not path.resolve().is_relative_to(deps.resolve()):raise ValueError('Wheel escaped destination')
            if x.is_dir():path.mkdir(parents=True,exist_ok=True)
            else:
                path.parent.mkdir(parents=True,exist_ok=True)
                with z.open(x) as inp,path.open('xb') as out:shutil.copyfileobj(inp,out,1024*1024)
    # Native self-test without loading or changing the calibrated GPU profile.
    subprocess.run([sys.executable,'-I','-c','import sys;sys.path.insert(0,sys.argv[1]);import cv2;assert cv2.__version__=="5.1.0" ',str(deps)],
        check=True,timeout=25)
    wheel.unlink()
    try:stage.rename(dest)
    except OSError:
        if not dest.exists():raise
        verified_sources(dest/'h3-extender')
    print('ready')
finally:
    if stage.exists() and not stage.is_symlink() and stage.name.startswith('.h3-optical-') and stage.resolve().parent==dest.parent.resolve():
        shutil.rmtree(stage)
`
// Independent, bounded optical analysis. Third-party H3 Extender functions run
// from a separately provisioned and hash-verified installation; no vendor code copied.
export const localH3OpticalFinish = opticalAssets+String.raw`
import ast, importlib.util, logging, math, json
tools=Path(sys.executable).parent/'phoenix-h3-finish-tools-v1'
vendor=tools/'h3-extender'
deps=tools/'deps'
verified_sources(vendor)
if not deps.is_dir() or deps.is_symlink():raise ValueError('Missing isolated optical dependency')
sys.path.insert(0,str(deps))
import cv2 as cv
import torch
torch.set_num_threads(4)
ns={'torch':torch,'np':np,'math':math,'_LOG':logging.getLogger('h3-extent')}
for name,functions in [('motion_context_ram.py',['_luma_map','_luma_stats']),
        ('motion_context_disk.py',['_correct_isolated_bright_first_frame','_correct_current_segment','_flatten_seam_transient'])]:
    path=vendor/name
    tree=ast.parse(path.read_text(encoding='utf-8'))
    definitions=[x for x in tree.body if isinstance(x,ast.FunctionDef) and x.name in functions]
    if len(definitions)!=len(functions):raise ValueError('Incomplete vendor source')
    exec(compile(ast.Module(body=definitions,type_ignores=[]),str(path),'exec'),ns)
spec=importlib.util.spec_from_file_location('phoenix_h3_external_seam_light',vendor/'seam_light.py')
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
def gray(f):
    return cv.cvtColor(cv.resize(f,(864,480),interpolation=cv.INTER_AREA),cv.COLOR_RGB2GRAY)
def fit(a,b):
    h,w=a.shape;mask=np.zeros_like(a)
    mask[12:h-12,12:int(.24*w)]=255;mask[12:h-12,int(.75*w):w-12]=255
    pts=cv.goodFeaturesToTrack(a,1000,.006,5,mask=mask)
    if pts is None or len(pts)<50:return None
    new,st,_=cv.calcOpticalFlowPyrLK(a,b,pts,None,winSize=(25,25),maxLevel=3)
    if new is None:return None
    back,st2,_=cv.calcOpticalFlowPyrLK(b,a,new,None,winSize=(25,25),maxLevel=3)
    if back is None:return None
    good=(st[:,0]>0)&(st2[:,0]>0)&(np.linalg.norm(back-pts,axis=2)[:,0]<1)
    x,y=pts[good,0],new[good,0]
    if len(x)<50:return None
    M,ins=cv.estimateAffine2D(x,y,method=cv.RANSAC,ransacReprojThreshold=1.5)
    if M is None:return None
    valid=ins[:,0]>0
    counts=[int(sum(valid&(x[:,0]<w*.25))),int(sum(valid&(x[:,0]>w*.74)))]
    center=np.array([w/2,h/2,1]);scale=np.diag(M[:,:2]);delta=M@center-center[:2]
    if min(counts)<25 or float(valid.mean())<.45 or max(abs(M[0,1]),abs(M[1,0]))>.025:
        return None
    return scale,delta,sum(counts)
def analyze(f,b):
    prior=[fit(f[i-1],f[i]) for i in range(b-6,b)]
    after=[fit(f[i-1],f[i]) for i in range(b+1,b+7)]
    join=fit(f[b-1],f[b]);prior=[x for x in prior if x is not None];after=[x for x in after if x is not None]
    if join is None or len(prior)<4 or len(after)<4:
        raise ValueError('REVISAR: insufficient common geometry at frame '+str(b))
    ps,pd=[np.median([x[k] for x in prior],axis=0) for k in (0,1)]
    qs,qd=[np.median([x[k] for x in after],axis=0) for k in (0,1)]
    scale=ps/join[0];delta=pd-scale*join[1]
    if np.max(abs(scale-1))>.035 or np.max(abs(delta))>12:
        raise ValueError('REVISAR: large physical change at frame '+str(b))
    return scale,delta,np.clip(24*(ps-qs),-.03,.03),np.clip(24*(pd-qd),-2,2),ps,join[2]
def windows(path,boundaries):
    wanted={j for b in boundaries for j in range(b-7,b+7)}
    result={}
    if wanted:
        with av.open(str(path)) as c:
            for i,f in enumerate(c.decode(video=0)):
                if i in wanted:result[i]=gray(f.to_ndarray(format='rgb24'))
                if i>=max(wanted):break
    if set(result)!=wanted:raise ValueError('Incomplete optical measurement')
    return result
with av.open(str(src)) as c:
    v=c.streams.video[0];expected=v.frames
    if (v.width,v.height,v.average_rate)!=(864,480,24) or not 1<=expected<=172800:
        raise ValueError('Expected a verified native master')
verify_video(src,864,480,expected)
plan=json.loads(sys.argv[3])
if not isinstance(plan,list) or len(plan)>239 or any(type(p.get('frame')) is not int or type(p.get('match')) is not bool for p in plan):
    raise ValueError('Invalid optical plan')
boundaries=[p['frame'] for p in plan]
if sorted(set(boundaries))!=boundaries or any(b<=0 or b>=expected for b in boundaries):raise ValueError('Invalid boundaries')
edges=[0,*boundaries,expected]
if any(not 14<=b-a<=384 for a,b in zip(edges,edges[1:])):raise ValueError('Unsupported optical shot duration')
matched=[p['frame'] for p in plan if p['match']]
boxes,reframes=jump_plan(src,plan,expected)
jump_light=JumpLight(reframes)
samples=windows(src,matched)
measured={b:analyze(samples,b) for b in matched}
W,H=1280,720;dims=np.array([W,H],float);center=dims/2;native=np.array([864,480],float)
transforms=[(np.ones(2),np.zeros(2),np.zeros(2),np.zeros(2),0)]
def at(params,i):
    s,d,v,dv,start=params
    u=min(max((i-start)/24/1.25,0),1);t=1.25*(u-u*u+u*u*u/3)
    return s+v*t,d+dv*t
for p in plan:
    b=p['frame']
    if not p['match']:
        transforms.append((np.ones(2),np.zeros(2),np.zeros(2),np.zeros(2),b))
        continue
    s,d,v,dv,_,_=measured[b]
    prev_s,prev_d=at(transforms[-1],b-1)
    transforms.append((prev_s*s,prev_d+prev_s*d*dims/native,prev_s*v,prev_s*dv*dims/native,b))
base=1.
for j,params in enumerate(transforms):
    for i in (edges[j],edges[j+1]-1):
        q,m=at(params,i)
        safe=q-2*np.abs(m)/dims
        if np.min(safe)<=0:raise ValueError('Invalid aperture')
        base=max(base,float(np.max(1/safe)))
base+=.004
if base>1.055:raise ValueError('REVISAR: common aperture exceeds safe crop')
def frames():
    with av.open(str(src)) as c:
        iterator=iter(c.decode(video=0));previous=None
        for j,(a,b) in enumerate(zip(edges,edges[1:])):
            raw=np.stack([next(iterator).to_ndarray(format='rgb24') for _ in range(b-a)])
            if j and plan[j-1]['match']:
                cur=torch.from_numpy(raw).float().div_(255)
                cur=ns['_correct_current_segment'](previous,cur)
                cur=ns['_flatten_seam_transient'](previous,cur)
                cur=mod.stabilize_seam(previous,cur)
                raw=cur.mul(255).round().clamp(0,255).byte().numpy()
                del cur
            previous=torch.from_numpy(raw[-8:].copy()).float().div_(255)
            for k,f in enumerate(raw):
                q,m=at(transforms[j],a+k);z=base*q;m=base*m
                if a+k in boxes:
                    from PIL import Image
                    f=np.asarray(jump_light.apply(jump_apply(Image.fromarray(f),boxes,a+k),a+k))
                rgb=cv.resize(f,(W,H),interpolation=cv.INTER_LANCZOS4)
                matrix=np.array([[z[0],0,(1-z[0])*center[0]+m[0]],[0,z[1],(1-z[1])*center[1]+m[1]]],np.float32)
                yield av.VideoFrame.from_ndarray(cv.warpAffine(rgb,matrix,(W,H),flags=cv.INTER_CUBIC,borderMode=cv.BORDER_REPLICATE),format='rgb24')
try:
    count=write_video(frames(),W,H,{'crf':'16','preset':'fast'})
    if count!=expected:raise ValueError('Optical finish changed clock')
    check_jumps(dst,reframes)
    observed=windows(dst,matched);optical=[];seams=[]
    for p in plan:
        b=p['frame']
        if not p['match']:
            seams.append(dict(frame=b,match=False,color=False,scale=1,dx=0,dy=0));continue
        s,d,v,dv,goal,support=measured[b]
        m=fit(observed[b-1],observed[b])
        if m is None:raise ValueError('Missing final optical evidence')
        residual=abs(m[0]-goal);displacement=float(np.linalg.norm(m[1]))
        if max(residual)>.006 or displacement>1.5:
            raise ValueError('REVISAR: residual optical discontinuity at frame '+str(b))
        # Same exact output geometry, audio and frame clock, after encode.
        optical.append(dict(frame=b,scaleX=float(s[0]),scaleY=float(s[1]),velocityX=float(v[0]),
            velocityY=float(v[1]),residualX=float(residual[0]),residualY=float(residual[1]),
            displacement=displacement,support=m[2]))
        seams.append(dict(frame=b,match=True,color=True,scale=float(s[0]),dx=float(d[0]),dy=float(d[1])))
    print(json.dumps(dict(frames=count,fps=24,width=W,height=H,audioPacketsIdentical=True,native720p=False,seams=seams,optical=optical,reframes=reframes)))
except BaseException:
    dst.unlink(missing_ok=True)
    raise
`
