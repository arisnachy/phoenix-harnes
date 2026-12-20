/** CPU-only PyAV assembly of an exact, bounded scene plan. */
export const assembleLocalH3Scenes = String.raw`import json, sys
from fractions import Fraction
import av
import numpy as np

FPS = 24
SR = 48000
WIDTH, HEIGHT = 864, 480
clips = json.load(open(sys.argv[1], encoding="utf-8-sig"))
assert 1 <= len(clips) <= 240
wanted = sum(x["keepFrames"] for x in clips)
assert 120 <= wanted <= 86400
with av.open(sys.argv[2], "w", options={"movflags":"+faststart"}) as output:
    video = output.add_stream("libx264", rate=FPS)
    video.width, video.height, video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
    video.bit_rate = 3600000
    video.options = {"preset":"veryfast", "maxrate":"4200k", "bufsize":"4200k"}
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
            tracks = [source.streams.video[0]]
            if "voicePath" not in clip and source.streams.audio:
                tracks.append(source.streams.audio[0])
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
        if clip.get("voicePath"):
            with av.open(clip["voicePath"]) as voice:
                for frame in voice.decode(audio=0):
                    if frame.pts is not None and frame.pts * frame.time_base + Fraction(frame.samples, frame.sample_rate) > Fraction(keep, FPS):
                        raise ValueError("Acorta el diálogo de la toma " + str(clips.index(clip) + 1))
                    frame.pts = None
                    feed(frame)
        if audio_pts < audio_end and (len(tracks) > 1 or clip.get("voicePath")):
            feed(None)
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
