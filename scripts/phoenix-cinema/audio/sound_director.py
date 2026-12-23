
"""Local-only, candidate-only cinematic soundtrack finishing.

The trusted Host supplies plan, rights attestations and independently measured
speech evidence. Creative prompts never authorize source assets or review.
No model invocation, network access, GPU or original-media overwrite.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import math
import re
import subprocess
from pathlib import Path
import numpy as np
import imageio_ffmpeg

RATE = 48000
FPS = 24
SAMPLES_PER_FRAME = RATE // FPS
MAX_FRAMES = 180 * FPS
PEAK_LIMIT = .90
HEX = re.compile(r'^[0-9a-f]{64}$')
LICENSES = {'own-original', 'CC0-1.0', 'CC-BY-4.0', 'MIT-generated', 'Apache-2.0-generated', 'commercial-license-verified'}
ROLES = {'music', 'ambience', 'effect'}
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()

def sha(path: Path) -> str:
    h=hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''):
            h.update(chunk)
    return h.hexdigest()

def stable_hash(obj) -> str:
    return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode('utf-8')).hexdigest()

def integer(v):
    return isinstance(v,int) and not isinstance(v,bool)

def text(v):
    return isinstance(v,str) and bool(v.strip()) and len(v)<=4096

def inside(root: Path, value: str, *, exists=True) -> Path:
    if not text(value) or len(value)>512:
        raise ValueError('unsafe path')
    p=Path(value)
    if p.is_absolute() or p.drive or any(x in ('..','.') for x in p.parts):
        raise ValueError('unsafe path')
    c=root/p
    # resolve catches junctions and symlink ancestors; do not trust declared basename.
    if c.resolve(strict=False)!=c or root not in c.parents:
        raise ValueError('unsafe path')
    if exists and (not c.is_file() or c.is_symlink()):
        raise ValueError('missing path')
    return c

def source(root, row):
    p=inside(root,row.get('path'))
    expected=row.get('sha256')
    if not isinstance(expected,str) or not HEX.fullmatch(expected) or sha(p)!=expected:
        raise ValueError('source hash mismatch')
    return p

def ffmpeg(args, *, data=None, timeout=120):
    # Whitelist local file and pipe protocols before each input. Caller never supplies
    # filter strings or flags. Use ordinary CPU codec, not hardware acceleration.
    proc=subprocess.run([FFMPEG,'-hide_banner','-loglevel','error','-nostdin','-xerror',
            '-threads','2','-filter_threads','2','-filter_complex_threads','2',*args],
            input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout,check=False)
    if proc.returncode:
        raise ValueError('local FFmpeg failed: '+proc.stderr.decode('utf-8','replace')[-400:])
    return proc.stdout

def decode_audio(path: Path, max_seconds: float):
    if not math.isfinite(max_seconds) or max_seconds<=0 or max_seconds>600:
        raise ValueError('audio decode bound')
    raw=ffmpeg(['-protocol_whitelist','file,pipe','-i',str(path),'-t',f'{max_seconds:.6f}',
                '-map','0:a:0','-vn','-ac','2','-ar',str(RATE),'-c:a','pcm_f32le','-f','f32le','pipe:1'])
    if not raw or len(raw)%8 or len(raw)>round(max_seconds*RATE+2048)*8:
        raise ValueError('invalid decoded audio')
    pcm=np.frombuffer(raw,dtype='<f4').reshape(-1,2).copy()
    if not np.isfinite(pcm).all():
        raise ValueError('non-finite decoded audio')
    return pcm

def encode_wav(path:Path,pcm):
    ffmpeg(['-n','-protocol_whitelist','file,pipe','-f','f32le','-ar',str(RATE),'-ac','2','-i','pipe:0',
            '-map','0:a:0','-c:a','pcm_f32le',str(path)],data=pcm.astype('<f4',copy=False).tobytes())

def interval(row,start_name,end_name,total):
    start,end=row.get(start_name),row.get(end_name)
    if not integer(start) or not integer(end) or not 0<=start<end<=total:
        raise ValueError('invalid timeline interval')
    return start,end

def validate_timeline(plan):
    if plan.get('version')!=1 or plan.get('fps')!=FPS:
        raise ValueError('timeline version or fps unsupported')
    total=plan.get('totalFrames')
    if not integer(total) or not 1<=total<=MAX_FRAMES:
        raise ValueError('timeline duration outside 180-second qualification')
    shots=plan.get('shots')
    if not isinstance(shots,list) or not 1<=len(shots)<=240:
        raise ValueError('timeline shots missing')
    previous=0; shot_ids=set(); line_ids=set(); expected={}
    for shot in shots:
        a,b=interval(shot,'firstFrame','lastExclusive',total)
        if a!=previous:
            raise ValueError('shots must be contiguous')
        previous=b
        if not text(shot.get('id')) or shot['id'] in shot_ids:
            raise ValueError('duplicate shot id')
        shot_ids.add(shot['id'])
        lines=shot.get('expectedLines',[])
        if not isinstance(lines,list):
            raise ValueError('invalid dialogue expectations')
        for line in lines:
            if not all(text(line.get(k)) for k in ('id','speaker','text')) or line['id'] in line_ids:
                raise ValueError('invalid expected speech identity')
            line_ids.add(line['id'])
            expected[line['id']]={**line,'shotStart':a,'shotEnd':b}
    if previous!=total:
        raise ValueError('shots must be contiguous to exact total')
    layers=plan.get('layers',[])
    silence=plan.get('addedSilence',[])
    if not isinstance(layers,list) or len(layers)>64 or not isinstance(silence,list) or len(silence)>240:
        raise ValueError('invalid audio layers')
    layer_ids=set()
    for row in layers:
        interval(row,'startFrame','endFrame',total)
        gain=row.get('gainDb')
        if not all(text(row.get(k)) for k in ('id','assetId')) or row['id'] in layer_ids or row.get('role') not in ROLES:
            raise ValueError('invalid audio layer identity')
        if isinstance(gain,bool) or not isinstance(gain,(int,float)) or not math.isfinite(gain) or not -48<=gain<=0:
            raise ValueError('invalid layer gain')
        if not integer(row.get('sourceStartFrame',0)) or not 0<=row.get('sourceStartFrame',0)<=MAX_FRAMES:
            raise ValueError('invalid layer source start')
        if not isinstance(row.get('loop',False),bool):
            raise ValueError('invalid loop setting')
        layer_ids.add(row['id'])
    for row in silence:
        interval(row,'startFrame','endFrame',total)
    return {'samples':total*SAMPLES_PER_FRAME,'totalFrames':total,'expected':expected,'cuts':[s['lastExclusive'] for s in shots[:-1]]}

def validate_rights(root,rights,native_sha,layers):
    if rights.get('version')!=1 or rights.get('nativeSha256')!=native_sha:
        raise ValueError('rights receipt not bound to original audio hash')
    assets=rights.get('assets',{})
    selected={}
    for row in layers:
        ident=row['assetId']
        if ident in selected:
            continue
        asset=assets.get(ident)
        if not isinstance(asset,dict) or asset.get('commercialUse')!='cleared' or asset.get('license') not in LICENSES:
            raise ValueError('asset license not commercially cleared')
        if not text(asset.get('source')) or (asset['license']=='CC-BY-4.0' and not text(asset.get('attribution'))):
            raise ValueError('asset license provenance or attribution missing')
        selected[ident]=(source(root,asset),asset)
    for row in layers:
        if row.get('loop',False) and selected[row['assetId']][1].get('loopSafe') is not True:
            raise ValueError('asset not cleared for seamless loop')
    return selected

def verify_speech(review,native_sha,timeline):
    expected=timeline['expected']
    if not expected:
        return []
    if not isinstance(review,dict) or review.get('version')!=1 or review.get('nativeSha256')!=native_sha or review.get('method')!='dual-local-asr' or review.get('status')!='corroborated':
        raise ValueError('speech requires a corroborated local timing receipt bound to native hash')
    rows=review.get('lines')
    if not isinstance(rows,list) or len(rows)!=len(expected):
        raise ValueError('speech evidence incomplete')
    seen=set(); windows=[]
    for row in rows:
        ident=row.get('id'); target=expected.get(ident)
        if not target or ident in seen or row.get('speaker')!=target['speaker'] or row.get('text')!=target['text']:
            raise ValueError('speech evidence identities do not agree with exact dialogue')
        a,b,c=row.get('startFrame'),row.get('endFrame'),row.get('latestEndFrame')
        if not all(integer(x) for x in (a,b,c)) or not target['shotStart']<=a<b<=c<=target['shotEnd']:
            raise ValueError('speech timing outside verified shot')
        seen.add(ident);windows.append((a*SAMPLES_PER_FRAME,c*SAMPLES_PER_FRAME))
    return windows

def envelope_interval(env, first, last, attenuation, before, after, offset=0):
    # First and last are timeline sample indexes; env can be a partial layer.
    e0=max(offset,first-before);e1=min(offset+len(env),last+after)
    if e1<=e0:return
    pos=np.arange(e0,e1,dtype=np.int64)
    # Ramps, not discontinuous gates. Speech bounds are protected in their entirety.
    values=np.full(len(pos),attenuation,dtype=np.float32)
    if before:
        left=pos<first
        values[left]=1-(1-attenuation)*(pos[left]-(first-before))/before
    if after:
        right=pos>=last
        values[right]=attenuation+(1-attenuation)*(pos[right]-last)/after
    sl=env[e0-offset:e1-offset]
    np.minimum(sl,values,out=sl)

def looped(samples,length,allow_loop):
    if len(samples)>=length:
        return samples[:length].copy()
    if not allow_loop:
        raise ValueError('audio source too short; no automatic stretching')
    fade=min(round(.120*RATE),len(samples)//4)
    if fade<round(.025*RATE) or len(samples)<=2*fade:
        raise ValueError('loop too short for crossfade')
    out=np.empty((length,2),dtype=np.float32)
    n=min(len(samples),length);out[:n]=samples[:n]
    while n<length:
        start=n-fade
        take=min(len(samples),length-start)
        cross=min(fade,take)
        w=np.linspace(0,1,cross,dtype=np.float32)[:,None]
        out[start:start+cross]=(1-w)*out[start:start+cross]+w*samples[:cross]
        out[start+cross:start+take]=samples[cross:take]
        n=start+take
    return out

def match_native_duration(native,n,windows):
    delta=len(native)-n
    if abs(delta)>SAMPLES_PER_FRAME:
        raise ValueError('native decoded duration does not agree with timeline')
    if delta>0:
        if max((last for _,last in windows),default=0)>n-round(.03*RATE) or float(np.max(np.abs(native[n:])))>.002:
            raise ValueError('native duration mismatch; trailing audible samples cannot be discarded')
        return native[:n].copy(),{'silentEncoderPaddingTrimmed':delta,'zeroPadSamples':0}
    if delta<0:
        if max((last for _,last in windows),default=0)>len(native):
            raise ValueError('native duration ends before verified dialogue')
        return np.pad(native,((0,-delta),(0,0))),{'silentEncoderPaddingTrimmed':0,'zeroPadSamples':-delta}
    return native,{'silentEncoderPaddingTrimmed':0,'zeroPadSamples':0}

def peak(m):
    return float(np.max(np.abs(m))) if m.size else 0.

def added_headroom(native,added):
    # Find exact common admissible gain, preserving native samples gain=1.0.
    # Never use compressor/limiter on the native dialogue.
    if peak(native)>PEAK_LIMIT+1e-6:
        raise ValueError('native track has insufficient headroom for automatic overlay; preserve it unchanged')
    if not np.isfinite(added).all():
        raise ValueError('non-finite mix')
    scale=1.
    pos=added>1e-8; neg=added<-1e-8
    if np.any(pos):
        scale=min(scale,float(np.min((PEAK_LIMIT-native[pos])/added[pos])))
    if np.any(neg):
        scale=min(scale,float(np.min((-PEAK_LIMIT-native[neg])/added[neg])))
    return max(0., min(1.,scale))*.99999 if scale<1 else 1.

def mix_layer(track,row,source_samples,windows,silence):
    first,last=[row[k]*SAMPLES_PER_FRAME for k in ('startFrame','endFrame')]
    length=last-first
    start=row.get('sourceStartFrame',0)*SAMPLES_PER_FRAME
    if start>=len(source_samples):
        raise ValueError('audio source starting offset unavailable')
    material=looped(source_samples[start:],length,row.get('loop',False))
    gain=10**(row['gainDb']/20)
    env=np.ones(length,dtype=np.float32)
    for a,b in windows:
        envelope_interval(env,a,b,10**(-18/20),round(.15*RATE),round(.22*RATE),first)
    for a,b in silence:
        envelope_interval(env,a*SAMPLES_PER_FRAME,b*SAMPLES_PER_FRAME,0.,round(.08*RATE),round(.08*RATE),first)
    # Gentle asset-end ramps only, never per shot.
    fade=min(round(.035*RATE),length//2)
    if fade>1:
        env[:fade]*=np.linspace(0,1,fade,dtype=np.float32)
        env[-fade:]*=np.linspace(1,0,fade,dtype=np.float32)
    track[first:last]+=material*env[:,None]*gain

def seam_metrics(native,mix,cuts):
    rows=[]
    def rms(a): return float(np.sqrt(np.mean(np.square(a)))) if a.size else 0.
    for k in cuts:
        i=k*SAMPLES_PER_FRAME; w=round(.12*RATE)
        row={'frame':k}
        for label,pcm in [('native',native),('candidate',mix)]:
            before,after=rms(pcm[max(0,i-w):i]),rms(pcm[i:i+w])
            jump=abs(20*math.log10(max(before,1e-6)/max(after,1e-6)))
            row[label]={'beforeRms':before,'afterRms':after,'levelJumpDb':jump,
                        'reviewLevelJump':min(before,after)>.005 and jump>6}
        rows.append(row)
    return rows

def video_sha(path):
    # Decoded video stream hash, no GPU. This is stronger than metadata equality.
    out=ffmpeg(['-protocol_whitelist','file,pipe','-i',str(path),'-map','0:v:0','-an','-c:v','rawvideo',
                '-f','streamhash','-hash','sha256','pipe:1'],timeout=180)
    line=out.decode('ascii','strict').strip().split('SHA256=')[-1]
    if not HEX.fullmatch(line):
        raise ValueError('video hash unavailable')
    return line

def mux_candidate(native,wav,out,expected_samples):
    before=video_sha(native)
    ffmpeg(['-n','-protocol_whitelist','file,pipe','-i',str(native),'-protocol_whitelist','file,pipe','-i',str(wav),
            '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','256k','-movflags','+faststart',str(out)],timeout=180)
    after=video_sha(out)
    if before!=after:
        raise ValueError('mux changed decoded video')
    decoded=decode_audio(out,expected_samples/RATE+.10)
    if abs(len(decoded)-expected_samples)>SAMPLES_PER_FRAME or peak(decoded)>1.:
        raise ValueError('muxed audio duration or peak unsafe')
    return {'videoDecodedSha256':before,'audioSamplesDecoded':len(decoded),'peakDecoded':peak(decoded),'sha256':sha(out)}

def mix(root,plan,rights,speech,output_name,*,mux_video=False):
    root=Path(root).resolve(strict=True)
    timeline=validate_timeline(plan)
    native=source(root,plan.get('native',{}))
    native_sha=plan['native']['sha256']
    native_status=rights.get('nativeCommercialStatus')
    commercial='native-rights-cleared' if native_status=='cleared' else 'native-rights-unreviewed'
    selected=validate_rights(root,rights,native_sha,plan.get('layers',[]))
    base={'version':1,'nativeSha256':native_sha,'nativePath':str(native),'commercialReadiness':commercial,
          'approved':False,'planSha256':stable_hash(plan),'rightsReceiptSha256':stable_hash(rights)}
    layers=plan.get('layers',[])
    if not layers:
        # The original native stream is an asset to conserve, not silently repair.
        return {**base,'status':'preserved-native','reason':'No approved additional layers requested; original bytes unchanged.'}
    windows=verify_speech(speech,native_sha,timeline)
    output=inside(root,output_name,exists=False)
    if output.exists():
        raise ValueError('output exists; do not overwrite')
    n=timeline['samples'];seconds=n/RATE
    before=decode_audio(native,seconds+.10)
    before,alignment=match_native_duration(before,n,windows)
    added=np.zeros_like(before)
    assets_used=[]
    # Each licensed file decoded once, no network. Cache at most one per asset in
    # sequence; layer arrays disposed, limiting RAM on long chapters.
    for ident,(path,asset) in selected.items():
        related=[row for row in layers if row['assetId']==ident]
        needed=max((row.get('sourceStartFrame',0)+row['endFrame']-row['startFrame'])/FPS for row in related)
        samples=decode_audio(path,min(180.,max(needed,.2)))
        for row in related:
            mix_layer(added,row,samples,windows,[(s['startFrame'],s['endFrame']) for s in plan.get('addedSilence',[])])
        assets_used.append({'assetId':ident,'sha256':asset['sha256'],'license':asset['license'],'commercialUse':asset['commercialUse'],
                            'source':asset['source'],'attribution':asset.get('attribution','')})
    scale=added_headroom(before,added)
    candidate=before+added*np.float32(scale)
    if not np.isfinite(candidate).all() or peak(candidate)>PEAK_LIMIT+1e-5:
        raise ValueError('candidate clipping or invalid values')
    if sha(native)!=native_sha or any(sha(path)!=asset['sha256'] for path,asset in selected.values()):
        raise ValueError('input hash changed during mix')
    # Create only the dedicated output directory, never source modification.
    output.mkdir(parents=False,exist_ok=False)
    wav=output/'candidate.wav'
    encode_wav(wav,candidate)
    decoded=decode_audio(wav,seconds+.10)
    if decoded.shape!=candidate.shape or not np.array_equal(candidate,decoded):
        raise ValueError('PCM output did not preserve exact mixed samples')
    video_result=mux_candidate(native,wav,output/'candidate.mp4',n) if mux_video else None
    record={**base,'status':'candidate-needs-audio-review','speechReceiptSha256':stable_hash(speech) if speech is not None else None,
            'assets':assets_used,'candidateSha256':sha(wav),'candidatePath':str(wav),
            'technical':{'samples':n,'rate':RATE,'durationSeconds':seconds,'nativeGain':1.,'addedGainScale':scale,
                         'nativePeak':peak(before),'candidatePeak':peak(candidate),'alignment':alignment,
                         'speechDuckedWindows':len(windows),'seams':seam_metrics(before,candidate,timeline['cuts'])},
            'video':video_result,
            'requiresReview':['independent postmix ASR exact dialogue','listen for scene ambience and music continuity','AV lip-sync remains separate'],
            'notice':'A candidate is not approved; audio layers never confer rights to native AI video or cloned voices.'}
    with (output/'sound-director-evidence.json').open('x',encoding='utf-8') as out:
        json.dump(record,out,ensure_ascii=False,indent=2,allow_nan=False)
    return record

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',required=True)
    p.add_argument('--plan',required=True)
    p.add_argument('--rights',required=True)
    p.add_argument('--speech')
    p.add_argument('--output',required=True)
    p.add_argument('--mux',action='store_true')
    a=p.parse_args();root=Path(a.root).resolve(strict=True)
    load=lambda name:json.loads(inside(root,name).read_text(encoding='utf-8-sig'))
    result=mix(root,load(a.plan),load(a.rights),load(a.speech) if a.speech else None,a.output,mux_video=a.mux)
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))

if __name__=='__main__':
    main()
