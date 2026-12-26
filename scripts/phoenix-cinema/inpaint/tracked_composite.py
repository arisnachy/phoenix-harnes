"""CPU qualification for localized video repair: candidate only, no model calls."""
from pathlib import Path
import argparse, hashlib, json, re, subprocess
import numpy as np
import imageio_ffmpeg

FFMPEG=imageio_ffmpeg.get_ffmpeg_exe()
def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1<<20),b''): h.update(b)
    return h.hexdigest()
def datahash(b): return hashlib.sha256(b).hexdigest()
def run(args, data=None):
    p=subprocess.run([FFMPEG,'-hide_banner','-loglevel','error','-nostdin','-xerror','-threads','2','-filter_threads','2',*args],input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120)
    if p.returncode: raise ValueError(p.stderr.decode('utf-8','replace')[-600:])
    return p.stdout
def path(root,s,exists=True):
    p=Path(s)
    if p.is_absolute() or p.drive or '..' in p.parts or not s: raise ValueError('unsafe path')
    p=root/p
    if root not in p.parents or p.resolve()!=p: raise ValueError('path escapes root')
    if exists and (not p.is_file() or p.is_symlink()): raise ValueError('missing source')
    return p
def verified(root,entry):
    p=path(root,entry['path'])
    if p.stat().st_size>256*(1<<20): raise ValueError('input exceeds qualification byte bound')
    if digest(p)!=entry['sha256']: raise ValueError('input SHA mismatch')
    return p
def inp(p): return ['-protocol_whitelist','file,pipe','-i',str(p)]
def framehash(p,kind,frame_limit=None):
    opts=['-map','0:v:0','-an','-c:v','rawvideo','-pix_fmt','rgb24','-fps_mode','passthrough'] if kind=='video' else ['-map','0:a:0','-vn','-c:a','copy']
    if frame_limit is not None: opts += ['-frames:v',str(frame_limit)]
    s=run([*inp(p),*opts,'-f','framehash','-hash','sha256','pipe:1']).decode('ascii')
    return [x.strip() for x in s.splitlines() if not x.startswith('#software') and x.strip()]
def validate_video(p,w,h,num):
    lines=framehash(p,'video',num+1)
    if f'#dimensions 0: {w}x{h}' not in lines or '#tb 0: 1/24' not in lines: raise ValueError('video geometry or cadence mismatch')
    rows=[x.split(',') for x in lines if not x.startswith('#')]
    if len(rows)!=num or any(int(x[2])!=i or int(x[3])!=1 or int(x[4])!=w*h*3 for i,x in enumerate(rows)):
        raise ValueError('video temporal alignment mismatch')
    return rows
def pixels(p,w,h,n):
    raw=run([*inp(p),'-map','0:v:0','-an','-pix_fmt','rgb24','-fps_mode','passthrough','-frames:v',str(n+1),'-f','rawvideo','pipe:1'])
    if len(raw)!=n*w*h*3: raise ValueError('decoded video length mismatch')
    return np.frombuffer(raw,dtype=np.uint8).reshape(n,h,w,3).copy()
def audio_decoded_hash(p):
    # Preserve rate and channel order; no resampling or level changes.
    return datahash(run([*inp(p),'-map','0:a:0','-vn','-c:a','pcm_s32le','-f','s32le','pipe:1']))
def repair(root,plan):
    root=Path(root).resolve(strict=True)
    if plan.get('version')!=1 or plan.get('fps')!=24 or plan.get('trackingStatus')!='approved-tracked-matte':
        raise ValueError('trusted tracked mask receipt missing')
    w,h=plan['width'],plan['height']; n=plan['sourceFrames']; a,b=plan['startFrame'],plan['endFrame']
    if not all(type(v)==int for v in [w,h,n,a,b]) or not(2<=w<=1280 and 2<=h<=720 and 1<=n<=288 and 0<=a<b<=n and b-a<=124):
        raise ValueError('qualification dimensions/time bounds')
    orig=verified(root,plan['original']); edit=verified(root,plan['edited']); mask=verified(root,plan['mask'])
    out=path(root,plan['output'],False)
    if out.exists() or out.suffix.lower()!='.mp4': raise ValueError('output reserved or invalid')
    bounds=plan['frameBounds']
    if len(bounds)!=b-a: raise ValueError('one tracked bound per edit frame required')
    validate_video(orig,w,h,n); validate_video(edit,w,h,b-a)
    source_audio=framehash(orig,'audio'); source_pcm=audio_decoded_hash(orig)
    native=pixels(orig,w,h,n); edited=pixels(edit,w,h,b-a)
    raw=mask.read_bytes()
    if len(raw)!=(b-a)*w*h: raise ValueError('tracked matte shape mismatch')
    mattes=np.frombuffer(raw,dtype=np.uint8).reshape(b-a,h,w)
    result=native.copy(); counts=[]
    for i,(m,box) in enumerate(zip(mattes,bounds)):
        if not isinstance(box,list) or len(box)!=4 or not all(type(v)==int for v in box): raise ValueError('invalid tracked bound')
        x,y,x2,y2=box
        if not 0<=x<x2<=w or not 0<=y<y2<=h or (x2-x)*(y2-y)>w*h*.12:
            raise ValueError('tracked bound too large')
        nz=int(np.count_nonzero(m))
        if nz==0 or nz!=int(np.count_nonzero(m[y:y2,x:x2])): raise ValueError('matte exceeds approved tracked region')
        roi=m[y:y2,x:x2].astype(np.uint16)[...,None]
        p=native[a+i,y:y2,x:x2].astype(np.uint16); q=edited[i,y:y2,x:x2].astype(np.uint16)
        result[a+i,y:y2,x:x2]=((p*(255-roi)+q*roi+127)//255).astype(np.uint8)
        counts.append(nz)
    changed=int(np.count_nonzero(np.any(result[a:b]!=native[a:b],axis=-1)))
    if changed==0: raise ValueError('no changed pixels in intended edit')
    run(['-n','-f','rawvideo','-pixel_format','rgb24','-video_size',f'{w}x{h}','-framerate','24','-i','pipe:0',*inp(orig),'-map','0:v:0','-map','1:a:0','-c:v','libx264rgb','-crf','0','-preset','ultrafast','-pix_fmt','rgb24','-threads','2','-c:a','copy','-map_metadata','-1','-movflags','+faststart',str(out)],result.tobytes())
    validate_video(out,w,h,n)
    decoded=pixels(out,w,h,n)
    if not np.array_equal(decoded,result): raise ValueError('lossless RGB roundtrip failed; candidate rejected')
    for i in range(n):
        keep=mattes[i-a]==0 if a<=i<b else np.ones((h,w),dtype=bool)
        if not np.array_equal(decoded[i][keep],native[i][keep]): raise ValueError('pixels outside authorized mask changed')
    if framehash(out,'audio')!=source_audio or audio_decoded_hash(out)!=source_pcm: raise ValueError('source audio packet/sample timing or content altered')
    if any(digest(p)!=plan[k]['sha256'] for p,k in [(orig,'original'),(edit,'edited'),(mask,'mask')]): raise ValueError('source changed')
    evidence={'status':'candidate-needs-independent-review','approved':False,'originalSha256':plan['original']['sha256'],'editedSha256':plan['edited']['sha256'],'maskSha256':plan['mask']['sha256'],'candidateSha256':digest(out),'audioPacketsAndTimingExact':True,'decodedAudioExact':True,'decodedOutsideMaskExact':True,'frames':n,'fps':24,'startFrame':a,'endFrameExclusive':b,'perFrameMattePixels':counts,'changedPixels':changed,'decodedAudioSha256':source_pcm,'pixelFormat':'lossless RGB master; verify playback before publication'}
    receipt=out.with_suffix('.evidence.json')
    with receipt.open('x',encoding='utf-8') as f: json.dump(evidence,f,indent=2)
    return evidence
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--plan',required=True);a=p.parse_args();root=Path(a.root).resolve(strict=True)
    print(json.dumps(repair(root,json.loads(path(root,a.plan).read_text(encoding='utf-8-sig')))))
