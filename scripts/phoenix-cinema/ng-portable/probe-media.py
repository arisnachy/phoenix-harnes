import av,numpy as np,json,sys,math
path=sys.argv[1]
expected=int(sys.argv[2]) if len(sys.argv)>2 else 192
if expected not in (192,288,294):raise ValueError("unsupported frame count")
with av.open(path) as c:
    vs=c.streams.video
    if len(vs)!=1:raise ValueError('expected exactly one video stream')
    rate=float(vs[0].average_rate or 0)
    frames=sum(1 for _ in c.decode(vs[0]))
with av.open(path) as c:
    streams=c.streams.audio
    if len(streams)!=1:raise ValueError('expected exactly one audio stream')
    samples=0; energy=0.0; count=0
    sample_rate=int(streams[0].rate or 0)
    for f in c.decode(streams[0]):
        a=f.to_ndarray()
        if np.issubdtype(a.dtype,np.integer): a=a.astype(np.float64)/max(abs(np.iinfo(a.dtype).min),np.iinfo(a.dtype).max)
        else: a=a.astype(np.float64)
        energy+=float(np.square(a).sum());count+=a.size;samples+=f.samples
    rms=math.sqrt(energy/max(1,count))
if frames!=expected or rate!=24 or samples<=0 or sample_rate<=0 or not math.isfinite(rms) or rms<=1e-8:raise ValueError('invalid exact-frame video or nonempty native audio')
if expected==288 and samples!=12*sample_rate:raise ValueError("final 12s audio sample count is not exact")
print(json.dumps(dict(videoFrames=frames,fps=rate,videoSeconds=frames/rate,audioSamples=samples,sampleRate=sample_rate,audioSeconds=samples/sample_rate,audioRms=rms)))
