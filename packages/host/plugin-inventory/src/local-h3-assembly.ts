/** CPU-only PyAV assembly of an exact, bounded scene plan. */
export const assembleLocalH3Scenes = String.raw`import json, sys
from fractions import Fraction
import av
import numpy as np
from PIL import Image

FPS = 24
SR = 48000
clips = json.load(open(sys.argv[1], encoding="utf-8-sig"))
assert 1 <= len(clips) <= 240
with av.open(clips[0]["path"]) as first:
    stream = first.streams.video[0]
    WIDTH, HEIGHT = stream.width, stream.height
    assert (WIDTH, HEIGHT) in ((864, 480), (1344, 768))
wanted = sum(x["keepFrames"] for x in clips)
anchor = None
if len(sys.argv) == 4:
    with Image.open(sys.argv[3]) as im:
        anchor = np.asarray(im.convert('RGB').resize((96, 54)), dtype=np.float32)

def small(frame):
    return np.asarray(frame.to_image().resize((96, 54)), dtype=np.float32)

def delta(a, b):
    return float(np.abs(a - b).mean())

def anchor_prefix(path, prior):
    # A deliberately held opening, or a proper continuation, is not a cast flash.
    if anchor is None or prior is None or delta(anchor, prior) < 12:
        return 0
    with av.open(path) as source:
        for i, frame in enumerate(source.decode(video=0)):
            if i > 12:
                return 0
            distance = delta(small(frame), anchor)
            if distance > 7:
                if i < 2 or distance < 16:
                    return 0
                break
        else:
            return 0
    # Fail closed when the prefix is audible: never clip uncertain speech.
    with av.open(path) as source:
        rs = av.AudioResampler(format='fltp', layout='stereo', rate=SR)
        left = i * SR // FPS
        for frame in source.decode(audio=0):
            frame.pts = None
            for block in rs.resample(frame):
                count = min(left, block.samples)
                values = block.to_ndarray()[:, :count]
                if count and (not np.isfinite(values).all() or float(np.max(np.abs(values))) > .02):
                    return 0
                left -= count
                if left == 0:
                    return i
    return 0
assert 120 <= wanted <= 86400
with av.open(sys.argv[2], "w", options={"movflags":"+faststart"}) as output:
    video = output.add_stream("libx264", rate=FPS)
    video.width, video.height, video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
    video.options = {"preset":"veryfast", "crf":"7", "maxrate":"8000k", "bufsize":"16000k"}
    audio = output.add_stream("aac", rate=SR)
    audio.layout, audio.bit_rate = "stereo", 128000
    video_pts = 0
    audio_pts = 0
    def write_audio(samples):
        global audio_pts
        frame = av.AudioFrame.from_ndarray(samples, format="fltp", layout="stereo")
        frame.sample_rate, frame.pts, frame.time_base = SR, audio_pts, Fraction(1, SR)
        audio_pts += frame.samples
        for packet in audio.encode(frame):
            output.mux(packet)
    prior = None
    trims = []
    for clip in clips:
        keep = clip["keepFrames"]
        assert isinstance(keep, int) and 0 < keep <= 362
        skip = anchor_prefix(clip['path'], prior)
        trims.append(skip)
        # Use extra already-generated frames when possible; never freeze a shot to pad a cut.
        with av.open(clip['path']) as source:
            available = source.streams.video[0].frames
        short = max(0, keep + skip - available) if available and skip else skip
        keep -= short
        wanted -= short
        audio_start = audio_pts
        audio_end = audio_pts + keep * SR // FPS
        audio_skip = skip * SR // FPS
        video_skip = skip
        remaining = keep
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
        def feed(frame):
            global audio_skip
            for block in resampler.resample(frame):
                offset = min(audio_skip, block.samples)
                audio_skip -= offset
                count = min(audio_end - audio_pts, block.samples - offset)
                if count > 0:
                    values = block.to_ndarray()[:, offset:offset + count].copy()
                    # Short edge ramp prevents a click without moving dialogue against the picture.
                    if anchor is not None:
                        pts = np.arange(audio_pts, audio_pts + count)
                        ramp = np.minimum(1., np.minimum((pts - audio_start) / 240, (audio_end - 1 - pts) / 240))
                        values *= ramp
                    write_audio(np.ascontiguousarray(values))
        with av.open(clip["path"]) as source:
            if not source.streams.audio:
                raise ValueError("Missing native MiniMax audio: " + clip["path"])
            tracks = [source.streams.video[0], source.streams.audio[0]]
            for packet in source.demux(*tracks):
                for frame in packet.decode():
                    if isinstance(frame, av.VideoFrame) and remaining > 0:
                        if video_skip:
                            video_skip -= 1
                            continue
                        if remaining == 1 and anchor is not None:
                            prior = small(frame)
                        assert frame.width == WIDTH and frame.height == HEIGHT
                        frame = frame.reformat(format="yuv420p")
                        frame.pts, frame.time_base = video_pts, Fraction(1, FPS)
                        video_pts += 1
                        remaining -= 1
                        for encoded in video.encode(frame):
                            output.mux(encoded)
                    elif isinstance(frame, av.AudioFrame) and audio_pts < audio_end:
                        frame.pts = None
                        feed(frame)
                if remaining == 0 and audio_pts == audio_end:
                    break
        assert remaining == 0, "Incomplete video scene"
        if audio_pts < audio_end:
            feed(None)
        if audio_pts == audio_end - keep * SR // FPS:
            raise ValueError("Empty native MiniMax audio: " + clip["path"])
        while audio_pts < audio_end:
            write_audio(np.zeros((2, min(1024, audio_end - audio_pts)), dtype=np.float32))
    for stream in (video, audio):
        for packet in stream.encode():
            output.mux(packet)
if anchor is not None:
    print('anchor trims: ' + ','.join(map(str, trims)))
with av.open(sys.argv[2]) as verified:
    assert sum(1 for _ in verified.decode(video=0)) == wanted
with av.open(sys.argv[2]) as verified:
    assert verified.streams.audio[0].codec_context.name == "aac"
`
