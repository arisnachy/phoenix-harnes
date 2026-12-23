"""Independent exact-frame AV QA extraction. Input must be an owned candidate.
Uses only already-installed PyAV and never modifies the original.
"""
from pathlib import Path
from fractions import Fraction
import argparse,json,hashlib
import av,numpy as np

def digest(p):
    with open(p,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def extract(source,target,start,end,expected_source_frames):
    source,target=Path(source).resolve(strict=True),Path(target)
    if target.exists() or target.is_symlink() or target.parent.resolve()!=source.parent or not 0<=start<end<=expected_source_frames<=583 or end-start>384:raise ValueError('Unsafe QA window')
    sha=digest(source);tmp=target.with_name(target.name+'.partial.mp4')
    if tmp.exists() or tmp.is_symlink():raise ValueError('Unsafe temporary file')
    try:
        with av.open(str(source)) as vc,av.open(str(source)) as ac,av.open(str(tmp),'w',options={'movflags':'+faststart'}) as out:
            if len(vc.streams.video)!=1 or len(ac.streams.audio)!=1:raise ValueError('Expected AV stream pair')
            vs=vc.streams.video[0];ast=ac.streams.audio[0]
            if vs.average_rate!=24:raise ValueError('Expected 24fps')
            v=out.add_stream('libx264',rate=24);v.width=vs.width;v.height=vs.height;v.pix_fmt='yuv420p';v.options={'crf':'16','preset':'veryfast'}
            a=out.add_stream('aac',rate=ast.rate);a.layout=ast.layout.name;a.bit_rate=320000
            seen=0
            for i,f in enumerate(vc.decode(video=0)):
                seen=i+1
                if start<=i<end:
                    f=f.reformat(format='yuv420p');f.pts=i-start;f.time_base=Fraction(1,24)
                    out.mux(v.encode(f))
            if seen!=expected_source_frames:raise ValueError('Unexpected source frame count')
            out.mux(v.encode(None))
            sourceStart=round(start*ast.rate/24);sourceEnd=round(end*ast.rate/24)
            cursor=0;written=0;rs=av.AudioResampler(format='fltp',layout=ast.layout.name,rate=ast.rate)
            for af in ac.decode(audio=0):
                for b in rs.resample(af):
                    i=max(0,sourceStart-cursor);j=min(b.samples,sourceEnd-cursor)
                    if j>i:
                        wave=np.ascontiguousarray(b.to_ndarray()[:,i:j]);f=av.AudioFrame.from_ndarray(wave,format='fltp',layout=ast.layout.name)
                        f.sample_rate=ast.rate;f.pts=written;f.time_base=Fraction(1,ast.rate);written+=f.samples;out.mux(a.encode(f))
                    cursor+=b.samples
            if written!=sourceEnd-sourceStart:raise ValueError('Short QA audio')
            out.mux(a.encode(None))
        with av.open(str(tmp)) as c: count=sum(1 for _ in c.decode(video=0))
        with av.open(str(tmp)) as c: samples=sum(x.samples for x in c.decode(audio=0))
        if count!=end-start or samples!=written or digest(source)!=sha or target.exists():raise ValueError('QA extraction validation failed')
        tmp.rename(target)
        return {'masterSha':sha,'extractionSha':digest(target),'extractionStartFrame':start,'extractionEndFrame':end,'exactFrames':count,'audioSamples':samples,'sampleRate':ast.rate}
    finally:
        if tmp.is_file():tmp.unlink()
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('target');p.add_argument('start',type=int);p.add_argument('end',type=int);p.add_argument('source_frames',type=int)
    a=p.parse_args();print(json.dumps(extract(a.source,a.target,a.start,a.end,a.source_frames)))
