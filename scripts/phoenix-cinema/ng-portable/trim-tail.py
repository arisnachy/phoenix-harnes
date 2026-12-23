import av,numpy as np,sys
from fractions import Fraction
from pathlib import Path
source,target=map(Path,sys.argv[1:3])
if source.resolve()==target.resolve() or target.exists():raise ValueError('unsafe trim target')
with av.open(str(source)) as vc,av.open(str(source)) as ac,av.open(str(target),'w') as out:
    vs=vc.streams.video[0]; ast=ac.streams.audio[0]
    v=out.add_stream('libx264',rate=24);v.width=vs.width;v.height=vs.height;v.pix_fmt='yuv420p';v.options={'crf':'12','preset':'veryfast'}
    a=out.add_stream('aac',rate=ast.rate); a.layout=ast.layout.name;a.bit_rate=320000
    for i,f in enumerate(vc.decode(vs)):
        if i>=288:break
        f=f.reformat(format='yuv420p');f.pts=i;f.time_base=Fraction(1,24)
        for packet in v.encode(f):out.mux(packet)
    for packet in v.encode():out.mux(packet)
    remaining=12*ast.rate; total=0
    rs=av.AudioResampler(format='fltp',layout=ast.layout.name,rate=ast.rate)
    for f in ac.decode(ast):
        for block in rs.resample(f):
            if remaining<=0:break
            data=block.to_ndarray()[:,:remaining]; n=data.shape[1]
            f=av.AudioFrame.from_ndarray(data,format='fltp',layout=ast.layout.name)
            f.sample_rate=ast.rate;f.pts=total;f.time_base=Fraction(1,ast.rate)
            for packet in a.encode(f):out.mux(packet)
            total+=n;remaining-=n
        if remaining<=0:break
    if remaining:raise ValueError('source audio shorter than requested duration')
    for packet in a.encode():out.mux(packet)
