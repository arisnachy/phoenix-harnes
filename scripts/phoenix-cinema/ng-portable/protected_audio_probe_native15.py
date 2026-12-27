"""Candidate-only 15-second audio evidence. Keep the prior six-second probe hash intact."""
import hashlib
import importlib.util
import json
import sys
import wave
from pathlib import Path

RATE = 32000
SAMPLES = round(362 * RATE / 24)
RETAINED_SAMPLES = 360 * RATE // 24
LEGACY_SHA = "d8c81448859b63be4385a1c9f2188905d8821877f582bf0ba84f9b1f0e4aaecc"


def _long_comparator():
    # A private module instance selects the exact long clock; no shared legacy
    # module is mutated and old candidate receipts remain verifiable.
    path = Path(__file__).with_name("protected_audio_probe.py")
    if hashlib.sha256(path.read_bytes()).hexdigest() != LEGACY_SHA:
        raise ValueError("Protected comparator changed")
    spec = importlib.util.spec_from_file_location("_protected_audio_native15", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.SAMPLES = SAMPLES
    return module


def compare_long_audio(expected, actual, cue):
    if not 0 <= cue[0] < cue[1] <= RETAINED_SAMPLES - round(.08 * RATE):
        raise ValueError("Speech exceeds retained native clock")
    return _long_comparator().compare_audio(expected, actual, cue)


def read_long_guide_clock(path, voice_start_frame):
    if type(voice_start_frame) is not int or not 0 <= voice_start_frame < 360:
        raise ValueError("Invalid native15 guide frame")
    with wave.open(str(path), "rb") as f:
        channels, width, rate, samples = (f.getnchannels(), f.getsampwidth(),
                                          f.getframerate(), f.getnframes())
        if channels not in (1, 2) or width != 2 or not 8000 <= rate <= 96000 or samples <= 0:
            raise ValueError("Invalid native15 guide PCM")
        if len(f.readframes(samples)) != samples * channels * width:
            raise ValueError("Incomplete native15 guide PCM")
    cue = int(voice_start_frame * RATE / 24 + .5)
    duration = int(samples * RATE / rate + .5)
    if duration <= 0 or cue + duration > RETAINED_SAMPLES - round(.08 * RATE):
        raise ValueError("Protected guide exceeds retained clock")
    return cue, duration


def main():
    video, timeline, guide = map(Path, sys.argv[1:4])
    voice_start_frame = int(sys.argv[4])
    legacy = _long_comparator()
    video_sha, timeline_sha, guide_sha = (legacy.digest(p) for p in (video, timeline, guide))
    cue, duration = read_long_guide_clock(guide, voice_start_frame)
    result = legacy.compare_audio(legacy.read_pcm(timeline), legacy.decode_native_audio(video),
                                  (cue, cue + duration))
    if (legacy.digest(video), legacy.digest(timeline), legacy.digest(guide)) != (video_sha, timeline_sha, guide_sha):
        raise ValueError("Native15 audio evidence changed during inspection")
    print(json.dumps({"version": 1, "nativeSeconds": 15, "audioSamples": SAMPLES, "sampleRate": RATE,
                      "videoSha": video_sha, "timelineSha": timeline_sha, "voiceGuideSha": guide_sha,
                      "voiceStartFrame": voice_start_frame, "cueStart": cue, "cueSamples": duration,
                      **result}, allow_nan=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
