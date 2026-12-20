/** CPU-only PyAV assembly of an exact, bounded scene plan. */
export const assembleLocalH3Scenes = String.raw`import json, sys
from fractions import Fraction
import av
import numpy as np

FPS = 24
SR = 48000
clips = json.load(open(sys.argv[1], encoding="utf-8-sig"))
assert 1 <= len(clips) <= 240
with av.open(clips[0]["path"]) as first:
    stream = first.streams.video[0]
    WIDTH, HEIGHT = stream.width, stream.height
    assert (WIDTH, HEIGHT) in ((864, 480), (1344, 768))
wanted = sum(x["keepFrames"] for x in clips)
assert 120 <= wanted <= 86400
with av.open(sys.argv[2], "w", options={"movflags":"+faststart"}) as output:
    video = output.add_stream("libx264", rate=FPS)
    video.width, video.height, video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
    video.options = {"preset":"veryfast", "crf":"17", "maxrate":"8000k", "bufsize":"16000k"}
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
    for clip in clips:
        keep = clip["keepFrames"]
        assert isinstance(keep, int) and 0 < keep <= 362
        audio_end = audio_pts + keep * SR // FPS
        remaining = keep
        resampler = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
        def feed(frame):
            for block in resampler.resample(frame):
                count = min(audio_end - audio_pts, block.samples)
                if count > 0:
                    write_audio(np.ascontiguousarray(block.to_ndarray()[:, :count]))
        with av.open(clip["path"]) as source:
            if not source.streams.audio:
                raise ValueError("Missing native MiniMax audio: " + clip["path"])
            tracks = [source.streams.video[0], source.streams.audio[0]]
            for packet in source.demux(*tracks):
                for frame in packet.decode():
                    if isinstance(frame, av.VideoFrame) and remaining > 0:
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
with av.open(sys.argv[2]) as verified:
    assert sum(1 for _ in verified.decode(video=0)) == wanted
with av.open(sys.argv[2]) as verified:
    assert verified.streams.audio[0].codec_context.name == "aac"
`
