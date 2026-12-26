"""Independent PCM comparison of the native decoded soundtrack against its locked mix.
Audio similarity is evidence, not transcription or lip-sync certification.
"""
import hashlib
import json
import sys
import wave
from fractions import Fraction
from pathlib import Path

import numpy as np

RATE = 32000
SAMPLES = round(158 * RATE / 24)
MAX_LAG = RATE // 100


def compare_audio(expected, actual, cue):
    if (expected.shape != (2, SAMPLES) or actual.shape != expected.shape
            or not np.isfinite(expected).all() or not np.isfinite(actual).all()
            or not 0 <= cue[0] < cue[1] <= SAMPLES):
        raise ValueError("Invalid protected audio clock")
    expected = expected.astype(np.float64)
    actual = actual.astype(np.float64)
    # Cross correlation over a bounded, common interior so every lag has
    # the same support. The shared alignment applies to both channels.
    size = 1 << (2 * SAMPLES - 1).bit_length()
    reference = expected.copy()
    reference[:, :MAX_LAG] = 0
    reference[:, -MAX_LAG:] = 0
    corr = np.fft.irfft(
        (np.fft.rfft(actual, size) * np.conj(np.fft.rfft(reference, size))).sum(axis=0),
        size,
    )
    lags = np.arange(-MAX_LAG, MAX_LAG + 1)
    lag = int(lags[np.argmax(corr[lags % size])])

    def metrics(lo, hi):
        lo, hi = max(lo, -lag), min(hi, SAMPLES - lag)
        if hi <= lo:
            raise ValueError("Empty protected audio comparison")
        x = expected[:, lo:hi]
        y = actual[:, lo + lag:hi + lag]
        xx, yy, xy = (float(np.sum(v)) for v in (x*x, y*y, x*y))
        rms, out_rms = np.sqrt(xx/x.size), np.sqrt(yy/y.size)
        return {"correlation": xy / np.sqrt(xx*yy) if xx and yy else 0.0,
                "gain": xy / xx if xx else 0.0,
                "referenceRms": float(rms), "outputRms": float(out_rms)}

    def acceptable(m, threshold, gain_min=.4, gain_max=1.6):
        if m["referenceRms"] < .001:
            return m["outputRms"] <= .003
        return (m["correlation"] >= threshold
                and gain_min <= m["gain"] <= gain_max)

    full = metrics(0, SAMPLES)
    speech = metrics(*cue)
    regions = []
    for name, start, end in [("lead", 0, cue[0]),
                             ("voice", *cue),
                             ("tail", cue[1], SAMPLES)]:
        for lo in range(start, end, RATE//2):
            hi = min(lo + RATE//2, end)
            if hi-lo < MAX_LAG*2:
                continue
            m = metrics(lo, hi)
            result = acceptable(m, .8 if name == "voice" else .7)
            regions.append({"region": name, "start": lo, "end": hi,
                            **m, "passed": bool(result)})
    peak = float(np.max(np.abs(actual)))
    passed = (peak < .999 and acceptable(full, .9, .5, 1.5)
              and acceptable(speech, .9, .5, 1.5)
              and speech["referenceRms"] >= .001
              and all(r["passed"] for r in regions))
    return {"passed": bool(passed), "lagSamples": lag, "peak": peak,
            "full": full, "speech": speech, "regions": regions}


def decode_native_audio(path):
    import av
    chunks, offset = [], 0
    with av.open(str(path)) as media:
        if len(media.streams.audio) != 1 or len(media.streams.video) != 1:
            raise ValueError("Expected one native video and one audio stream")
        stream = media.streams.audio[0]
        if (stream.codec_context.name != "aac" or stream.rate != RATE
                or stream.layout.name != "stereo" or stream.start_time != 0
                or stream.duration * stream.time_base != Fraction(SAMPLES, RATE)):
            raise ValueError("Invalid native audio stream clock")
        for frame in media.decode(stream):
            if (frame.sample_rate != RATE or frame.layout.name != "stereo"
                    or frame.format.name != "fltp" or frame.pts is None
                    or frame.pts * frame.time_base != Fraction(offset, RATE)
                    or offset + frame.samples > SAMPLES):
                raise ValueError("Discontinuous native decoded audio")
            chunks.append(frame.to_ndarray())
            offset += frame.samples
    if offset != SAMPLES:
        raise ValueError("Incomplete native decoded audio")
    return np.concatenate(chunks, axis=1)


def read_pcm(path):
    with wave.open(str(path), "rb") as f:
        if (f.getnchannels(), f.getsampwidth(), f.getframerate(), f.getnframes()) != (2, 2, RATE, SAMPLES):
            raise ValueError("Invalid protected mix")
        return np.frombuffer(f.readframes(SAMPLES), dtype="<i2").reshape(-1, 2).T / 32768.


def digest(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def read_guide_clock(path, voice_start_frame):
    if type(voice_start_frame) is not int or not 0 <= voice_start_frame < 158:
        raise ValueError("Invalid guide frame")
    with wave.open(str(path), "rb") as guide:
        channels, width, rate, samples = (guide.getnchannels(), guide.getsampwidth(),
                                         guide.getframerate(), guide.getnframes())
        if channels not in (1, 2) or width != 2 or not 8000 <= rate <= 96000 or samples <= 0:
            raise ValueError("Invalid protected guide PCM")
        if len(guide.readframes(samples)) != samples * channels * width:
            raise ValueError("Incomplete protected guide PCM")
    cue = int(voice_start_frame * RATE / 24 + .5)
    duration = int(samples * RATE / rate + .5)
    if duration <= 0 or cue + duration > SAMPLES - round(.08 * RATE):
        raise ValueError("Protected guide exceeds available time")
    return cue, duration


def main():
    video, timeline, guide = map(Path, sys.argv[1:4])
    voice_start_frame = int(sys.argv[4])
    video_sha, timeline_sha, guide_sha = (digest(path) for path in (video, timeline, guide))
    cue, duration = read_guide_clock(guide, voice_start_frame)
    result = compare_audio(read_pcm(timeline), decode_native_audio(video),
                           (cue, cue + duration))
    if (digest(video), digest(timeline), digest(guide)) != (video_sha, timeline_sha, guide_sha):
        raise ValueError("Audio evidence changed during inspection")
    print(json.dumps({"version": 1, "videoSha": video_sha, "timelineSha": timeline_sha,
                      "voiceGuideSha": guide_sha, "voiceStartFrame": voice_start_frame,
                      "audioSamples": SAMPLES, "sampleRate": RATE,
                      "cueStart": cue, "cueSamples": duration, **result},
                     allow_nan=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())