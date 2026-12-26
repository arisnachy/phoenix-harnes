import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'

const maxBytes=4*1024*1024
function dimensions(png:Buffer){
  if(!Buffer.isBuffer(png)||png.length<24||png.length>maxBytes||png.toString('hex',0,8)!=='89504e470d0a1a0a')return undefined
  const width=png.readUInt32BE(16),height=png.readUInt32BE(20)
  return width>=48&&height>=48&&width<=4096&&height<=4096?{ width,height }:undefined
}
// Location is proven entirely in the original raster. No image generation, resize, padding, or guessed offset.
const script=String.raw`import sys,io,json,base64
import numpy as np
from PIL import Image
data=json.loads(sys.stdin.read())
def image(k):
    im=Image.open(io.BytesIO(base64.b64decode(data[k])))
    if im.format!='PNG' or not (48<=im.width<=4096 and 48<=im.height<=4096):raise ValueError('invalid input')
    return im.convert('RGBA')
source=image('source'); portrait=image('portrait')
g=np.asarray(source); p=np.asarray(portrait)
h,w=p.shape[:2]; H,W=g.shape[:2]
if h>H or w>=W:sys.exit(0)
ny,nx=H-h+1,W-w+1
mask=np.ones((ny,nx),dtype=np.bool_)
# Every known sample is only a filter. Only full RGBA equality can authorize a location.
for y in (0,h//4,h//2,3*h//4,h-1):
    for x in (0,w//4,w//2,3*w//4,w-1):
        mask &= np.all(g[y:y+ny,x:x+nx] == p[y,x],axis=2)
        if not mask.any():sys.exit(0)
if np.count_nonzero(mask)>128:sys.exit(0)
found=[]
for y,x in np.argwhere(mask):
    if np.array_equal(g[y:y+h,x:x+w],p):
        found.append((int(x),int(y)))
        if len(found)>1:sys.exit(0)
if len(found)!=1:sys.exit(0)
x,y=found[0]
reframe=source.crop((x,0,x+w,H))
if not np.array_equal(np.asarray(reframe),g[:,x:x+w]):raise ValueError('pixels changed')
out=io.BytesIO(); reframe.save(out,format='PNG')
if len(out.getvalue())>4*1024*1024:sys.exit(0)
sys.stdout.buffer.write(out.getvalue())
`
/** Return a uniquely located original native portrait-width frame, or undefined. Must still pass scene/cast QA. */
export async function reframeH3ApprovedPortrait(python:string,group:Buffer,portrait:Buffer,signal:AbortSignal):Promise<Buffer|undefined>{
  signal.throwIfAborted()
  const source=dimensions(group),crop=dimensions(portrait)
  if(!isAbsolute(python)||!source||!crop||crop.width>=source.width||crop.height>source.height)return undefined
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(20_000)])
  return await new Promise<Buffer|undefined>((resolve,reject)=>{
    const child=spawn(python,['-I','-c',script],{ windowsHide:true,signal:deadline,stdio:['pipe','pipe','ignore'] })
    const chunks:Buffer[]=[];let count=0
    const fail=()=>{if(signal.aborted)reject(signal.reason);else resolve(undefined)}
    child.stdout.on('data',(chunk:Buffer)=>{count+=chunk.length;if(count>maxBytes)child.kill();else chunks.push(chunk)})
    child.once('error',fail);child.stdin.on('error',fail)
    child.once('close',(code)=>{
      if(code!==0||deadline.aborted||count>maxBytes){fail();return}
      const png=Buffer.concat(chunks),size=dimensions(png)
      resolve(size?.width===crop.width&&size.height===source.height?png:undefined)
    })
    child.stdin.end(JSON.stringify({ source:group.toString('base64'),portrait:portrait.toString('base64') }))
  })
}
