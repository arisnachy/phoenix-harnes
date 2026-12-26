"""CPU-only, non-destructive media inspection and frame-accurate tail trim.
Host MUST prove both sides of trimmed dialogue before approving output.
"""
import argparse, json, math
from fractions import Fraction
from pathlib import Path
import av,numpy as np

FPS=24
MAX=583

def inspect(path,expected):
    if not 1<=expected<=MAX:raise ValueError('Media qualification frame cap')
    with av.open(str(path)) as c:
        if len(c.streams.video)!=1 or len(c.streams.audio)!=1:raise ValueError('Expected one AV stream pair')
        rate=c.streams.video[0].average_rate
        if rate!=FPS:raise ValueError('Not 24 FPS')
        frames=sum(1 for _ in c.decode(video=0))
    samples=0;energy=0.;count=0
    with av.open(str(path)) as c:
        rate=int(c.streams.audio[0].rate)
        for f in c.decode(audio=0):
            a=f.to_ndarray()
            if np.issubdtype(a.dtype,np.integer):a=a.astype(np.float64)/max(abs(np.iinfo(a.dtype).min),np.iinfo(a.dtype).max)
            else:a=a.astype(np.float64)
            energy+=float(np.square(a).sum());count+=a.size;samples+=f.samples
    wanted=round(expected*rate/FPS)
    rms=math.sqrt(energy/max(1,count))
    if frames!=expected or samples!=wanted or not math.isfinite(rms) or rms<=1e-8:raise ValueError(f'Media evidence mismatch: frames={frames}, samples={samples}/{wanted}')
    return dict(videoFrames=frames,fps=FPS,videoSeconds=frames/FPS,audioSamples=samples,sampleRate=rate,audioSeconds=samples/rate,audioRms=rms)

def trim(source,target,raw,editorial):
    source,target=Path(source),Path(target)
    if source.resolve()==target.resolve() or target.exists() or target.is_symlink() or target.parent.resolve()!=source.parent.resolve():raise ValueError('Unsafe trim target')
    if editorial not in (384,480,576) or not 0<raw-editorial<17 or raw!=5+17*math.ceil((editorial-5)/17):raise ValueError('Unexpected raw grid')
    before=inspect(source,raw)
    tmp=target.with_name(target.name+'.partial.mp4')
    if tmp.exists() or tmp.is_symlink():raise ValueError('Temporary target exists')
    try:
        with av.open(str(source)) as vc,av.open(str(source)) as ac,av.open(str(tmp),'w',options={'movflags':'+faststart'}) as out:
            vs=vc.streams.video[0];ast=ac.streams.audio[0]
            v=out.add_stream('libx264',rate=FPS);v.width=vs.width;v.height=vs.height;v.pix_fmt='yuv420p';v.options={'crf':'12','preset':'veryfast'}
            a=out.add_stream('aac',rate=ast.rate);a.layout=ast.layout.name;a.bit_rate=320000
            for i,f in enumerate(vc.decode(video=0)):
                if i>=editorial:break
                f=f.reformat(format='yuv420p');f.pts=i;f.time_base=Fraction(1,FPS)
                for packet in v.encode(f):out.mux(packet)
            for packet in v.encode():out.mux(packet)
            remaining=round(editorial*ast.rate/FPS);total=0
            rs=av.AudioResampler(format='fltp',layout=ast.layout.name,rate=ast.rate)
            for block0 in ac.decode(audio=0):
                for block in rs.resample(block0):
                    if remaining<=0:break
                    data=np.ascontiguousarray(block.to_ndarray()[:,:remaining]);n=data.shape[1]
                    f=av.AudioFrame.from_ndarray(data,format='fltp',layout=ast.layout.name)
                    f.sample_rate=ast.rate;f.pts=total;f.time_base=Fraction(1,ast.rate)
                    for packet in a.encode(f):out.mux(packet)
                    total+=n;remaining-=n
                if remaining<=0:break
            if remaining:raise ValueError('Missing source audio')
            for packet in a.encode():out.mux(packet)
        after=inspect(tmp,editorial)
        # Exclusive publication: never overwrite any pre-existing take.
        if target.exists():raise ValueError('Target changed')
        tmp.rename(target)
        return {'before':before,'after':after,'trimmedFrames':raw-editorial,'requiresIndependentSpeechProof':True}
    finally:
        if tmp.is_file():tmp.unlink()
if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['inspect','trim'])
    p.add_argument('source');p.add_argument('raw',type=int)
    p.add_argument('--target');p.add_argument('--editorial',type=int)
    a=p.parse_args()
    r=inspect(a.source,a.raw) if a.action=='inspect' else trim(a.source,a.target,a.raw,a.editorial)
    print(json.dumps(r))
