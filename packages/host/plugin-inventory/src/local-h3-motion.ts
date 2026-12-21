/** CPU-only correction of short, speech-safe joins in an already verified master. */
export const smoothLocalH3Motion = String.raw`import sys, av, numpy as np
from fractions import Fraction
FPS = 24
def smooth_motion(window):
    # Window goes from ten frames before to ten after the join. Never change timing.
    if len(window) != 21 or "minterpolate" not in av.filter.filters_available:
        return {}
    def luma(frame):
        return frame.reformat(width=216, height=120, format="yuv420p").to_ndarray()[:120].astype(np.float32)
    base = [luma(frame) for frame in window[8:13]]
    a, b = base[0], base[-1]
    if np.mean(np.abs(b-a)) > 8 or np.mean(np.abs((b-np.median(b))-(a-np.median(a)))) > 5.5:
        return {}
    def peak(frames):
        return max(float(np.mean(np.abs(b-a))) for a,b in zip(frames, frames[1:]))
    reference_peak = peak(base)
    if reference_peak < 1.1:
        return {}
    graph = av.filter.Graph()
    def timestamp(frame, i):
        frame.pts, frame.time_base = i, Fraction(1, 6)
        return frame
    result = {}
    def collect():
        while True:
            try:
                frame = graph.pull()
            except (av.error.BlockingIOError, av.error.EOFError):
                return
            if frame.pts is not None:
                index = round(frame.pts * frame.time_base * FPS)
                if 9 <= index <= 11:
                    result[index] = frame
    try:
        src = graph.add_buffer(template=timestamp(window[0], 0))
        flow = graph.add("minterpolate", "fps=24:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:scd=none")
        graph.link_nodes(src, flow, graph.add("buffersink"))
        graph.configure()
        for i in range(6):
            graph.push(timestamp(window[4*i], i))
            collect()
        graph.push(None)
        collect()
    except (ValueError, RuntimeError, av.error.FFmpegError):
        return {}
    if len(result) != 3:
        return {}
    blend = [luma(result[i]) for i in range(9, 12)]
    if peak([a, *blend, b]) > .82 * reference_peak:
        return {}
    def edges(images):
        return np.mean([np.mean(np.abs(np.diff(x, axis=1))) + np.mean(np.abs(np.diff(x, axis=0))) for x in images])
    original_edges = edges(base[1:4])
    if not .90 * original_edges <= edges(blend) <= 1.10 * original_edges:
        return {}
    # Also veto unusually large local changes hidden by a whole-frame average.
    for generated, original in zip(blend, base[1:4]):
        changed = np.abs(generated-original)
        if np.quantile(changed, .99) > 17:
            return {}
    return result


import hashlib
def signature(path):
    with av.open(path) as source:
        v = source.streams.video[0]
        h = hashlib.sha256()
        for packet in source.demux(audio=0):
            if packet.size:
                h.update(str((packet.pts, packet.duration)).encode("ascii"))
                h.update(bytes(packet))
        return (v.frames, v.duration, v.time_base, h.digest())

src, dst = sys.argv[1:3]
junctions = [int(p) for p in sys.argv[3].split(",") if p]
assert junctions and junctions == sorted(set(junctions)) and len(junctions) < 240
with av.open(src) as source, av.open(dst, "w", options={"movflags":"+faststart"}) as output:
    s_v, s_a = source.streams.video[0], source.streams.audio[0]
    assert 120 <= s_v.frames <= 86400
    assert all(10 <= k < s_v.frames-10 for k in junctions)
    assert all(b-a > 20 for a,b in zip(junctions, junctions[1:]))
    v = output.add_stream("libx264", rate=FPS)
    v.width, v.height, v.pix_fmt = s_v.width,s_v.height,"yuv420p"
    v.options = {"crf":"9","preset":"veryfast"}
    for name in ("color_range","colorspace","color_primaries","color_trc"):
        setattr(v.codec_context,name,getattr(s_v.codec_context,name))
    audio = output.add_stream_from_template(s_a)
    i, emitted, corrected = 0, 0, 0
    window = []
    cutiter = iter(junctions)
    center = next(cutiter, None)
    def emit(frame):
        global emitted
        frame.pts, frame.time_base = emitted, Fraction(1,FPS)
        emitted += 1
        for encoded in v.encode(frame):
            output.mux(encoded)
    for packet in source.demux(s_v,s_a):
        if packet.stream.type == "audio":
            if packet.size and packet.dts is not None:
                packet.stream = audio
                output.mux(packet)
            continue
        for frame in packet.decode():
            if center is not None and center-10 <= i <= center+10:
                window.append(frame)
                if i == center+10:
                    edits = smooth_motion(window)
                    corrected += len(edits)
                    for j, picture in enumerate(window):
                        emit(edits.get(j,picture))
                    window = []
                    center = next(cutiter,None)
            else:
                emit(frame)
            i += 1
    assert not window and center is None and emitted == i == s_v.frames
    for packet in v.encode():
        output.mux(packet)
assert signature(src) == signature(dst)
print(corrected)

`
