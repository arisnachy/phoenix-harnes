/** Independent measurements on decoded source and delivery, at a common 640x360 scale. */
const visualMetrics=String.raw`
import sys,json,av,numpy as np,hashlib
from pathlib import Path
deps=Path(sys.executable).parent/'phoenix-h3-finish-tools-v1'/'deps'
if deps.is_symlink() or not deps.is_dir():raise ValueError('Missing isolated optical dependency')
sys.path.insert(0,str(deps))
import cv2 as cv
cv.setNumThreads(2)
def capture(path,plan):
    keys=set(k for p in plan for k in range(p['frame']-3,p['frame']+3))
    images={};metrics={};ends={p["frame"]+2 for p in plan};digest=hashlib.sha256();packets=0
    with av.open(path) as c:
        video=c.streams.video[0]
        if video.average_rate!=24:raise ValueError('Expected qualified 24 fps clock')
        n=0
        for f in c.decode(video=0):
            if n in keys:images[n]=cv.resize(f.to_ndarray(format='rgb24'),(640,360),interpolation=cv.INTER_AREA)
            if n in ends:
                metrics[n-2]=measure(images,n-2)
                images.clear()
            n+=1
    with av.open(path) as c:
        for p in c.demux(audio=0):
            if p.size:digest.update(bytes(p));packets+=1
    if not packets or len(metrics)!=len(plan):raise ValueError('Incomplete seam or audio')
    return n,digest.hexdigest(),metrics

def estimate(x,y):
    if len(x)<10:return None
    M,mask=cv.estimateAffine2D(x,y,ransacReprojThreshold=2)
    if M is None or mask.sum()<10 or mask.mean()<.40:return None
    dx,dy=M@np.array([320,180,1])-[320,180]
    return dict(support=int(mask.sum()),scaleX=M[0,0],scaleY=M[1,1],dx=dx,dy=dy,shear=max(abs(M[0,1]),abs(M[1,0])))

def measure(images,b):
    a,z=images[b-1],images[b]
    lab=lambda f:cv.cvtColor(f.astype(np.float32)/255,cv.COLOR_RGB2LAB)
    gray=lambda f:cv.cvtColor(f,cv.COLOR_RGB2GRAY)
    sift=cv.SIFT_create()
    l,u=sift.detectAndCompute(gray(a),None);r,v=sift.detectAndCompute(gray(z),None)
    pairs=[] if u is None or v is None or len(v)<2 else [(l[i.queryIdx].pt,r[i.trainIdx].pt) for i,j in cv.BFMatcher().knnMatch(u,v,k=2) if i.distance<.73*j.distance]
    geom=mid=None
    if len(pairs)>=20:
        x,y=np.float32(pairs).transpose(1,0,2).copy()
        outer=abs(x[:,0]-320)>158
        if sum(x[:,0]<162)>=6 and sum(x[:,0]>478)>=6:geom=estimate(x[outer],y[outer])
        mid=estimate(x[~outer],y[~outer])
    A,B=lab(a),lab(z)
    sharp=lambda f:float(cv.Laplacian(gray(f),cv.CV_32F).var())
    delta=cv.resize(A-B,(16,9),interpolation=cv.INTER_AREA)
    exposure=[float(gray(images[i]).mean()) for i in range(b-3,b+3)]
    return dict(background=geom,center=mid,luminance=float(B[:,:,0].mean()-A[:,:,0].mean()),
        deltaE=float(np.median(np.linalg.norm(delta,axis=2))),
        chroma=float(np.linalg.norm(B[:,:,1:],axis=2).mean()-np.linalg.norm(A[:,:,1:],axis=2).mean()),
        sharpness=[sharp(a),sharp(z)],flicker=float(np.max(np.abs(np.diff(exposure)))))
`
export const openingGeometry=visualMetrics+String.raw`
def png(path):
    pixels=cv.imdecode(np.fromfile(path,dtype=np.uint8),cv.IMREAD_COLOR)
    return cv.resize(pixels[:,:,::-1],(640,360),interpolation=cv.INTER_AREA)
a,b=png(sys.argv[1]),png(sys.argv[2])
print(json.dumps(measure({i:a if i<3 else b for i in range(6)},3),allow_nan=False))
`

export const encodedSeamAudit=visualMetrics+String.raw`
def audit(src,dst,plan):
    n,s,A=capture(src,plan);m,t,B=capture(dst,plan)
    if s!=t or n!=m:raise ValueError('Clock or audio mismatch')
    results=[]
    for p in plan:
        b=p['frame'];before=A[b];after=B[b]
        results.append(dict(frame=b,before=before,after=after))
    print(json.dumps(dict(frames=n,audio=s,results=results),allow_nan=False))
audit(sys.argv[1],sys.argv[2],json.loads(sys.argv[3]))

`

type Region={ support:number;scaleX:number;scaleY:number;dx:number;dy:number;shear:number }
type Appearance={ background:Region|null;center:Region|null;luminance:number;deltaE:number;chroma:number;sharpness:number[];flicker:number }
export interface SeamAudit {
  frames:number
  audio:string
  results:{ frame:number;before:Appearance;after:Appearance }[]
}
export function verifySeamAudit(report:SeamAudit,frames:number,plan:readonly { frame:number;match:boolean;probe?:boolean }[]):void{
  if(report.frames!==frames||!/^[a-f0-9]{64}$/u.test(report.audio)||report.results.length!==plan.length)throw Error('Incomplete seam audit')
  for(const [i,p] of plan.entries()){
    const entry=report.results[i]
    if(!entry||entry.frame!==p.frame)throw Error('Wrong seam frame')
    for(const sample of [entry.before,entry.after]){
      if(sample.sharpness.length!==2
        ||![sample.deltaE,sample.luminance,sample.chroma,sample.flicker,...sample.sharpness].every(Number.isFinite))
        throw Error('Missing appearance metrics')
    }
    if(!p.match&&!p.probe)continue
    const a=entry.after
    const low=Math.min(...a.sharpness),high=Math.max(...a.sharpness)
    if(low<=0||high>low*1.35||Math.abs(a.luminance)>3||a.deltaE>5||Math.abs(a.chroma)>3||a.flicker>6)
      throw Error('Exposure or detail discontinuity at frame '+String(p.frame))
    for(const zone of [a.background,a.center]){
      if(!zone||![zone.support,zone.scaleX,zone.scaleY,zone.dx,zone.dy,zone.shear].every(Number.isFinite)
        ||zone.support<10||Math.max(Math.abs(zone.scaleX-1),Math.abs(zone.scaleY-1))>.02
        ||Math.hypot(zone.dx,zone.dy)>4||zone.shear>.025)throw Error('Unverified spatial continuity at frame '+String(p.frame))
    }
  }
}

export function openingMismatch(sample:Appearance):string|undefined{
  const zones=[sample.background,sample.center]
  if(zones.some(z=>z&&z.support>=15&&(Math.max(Math.abs(z.scaleX-1),Math.abs(z.scaleY-1))>.025
    ||Math.hypot(z.dx,z.dy)>5||z.shear>.025)))
    return 'Preserve the full retained camera framing, horizon and subject size. Begin the camera movement after the opening.'
  if(sample.background&&Math.abs(sample.luminance)>4||sample.background&&Math.abs(sample.chroma)>4)
    return 'Keep the same white balance, exposure and saturation as the previous retained frame.'
  return undefined
}
