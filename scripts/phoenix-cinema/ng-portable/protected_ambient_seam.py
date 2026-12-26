"""Continuous room-tone seam inspection, independent of voice fidelity.

Apply ONLY when the production plan and independent speech verification say
that both adjoining 250 ms windows contain continuous, speech-free ambience.
A declared creative audio change requires a different gate, not a false pass.
"""
import math
import numpy as np

RATE = 32000
WINDOW = RATE // 4


def compare_ambient_seam(preceding, following):
    for x in (preceding, following):
        if (x.ndim != 2 or x.shape[0] != 2 or x.shape[1] < WINDOW
                or not np.isfinite(x).all() or np.max(np.abs(x)) > 1):
            raise ValueError("Invalid continuous ambience evidence")
    before, after = preceding[:, -WINDOW:], following[:, :WINDOW]
    rms = lambda x: float(np.sqrt(np.mean(x*x)))
    old, new = rms(before), rms(after)
    delta = 20*math.log10(max(new, .0001)/max(old, .0001))
    # At a near-silent boundary, avoid treating microscopic codec noise as a
    # perceptible level jump. A transition out of that floor is still measured.
    quiet = old < .001 and new < .001
    jump = float(np.max(np.abs(before[:, -1] - after[:, 0])))
    passed = (quiet or abs(delta) <= 3) and jump <= max(.004, 4*max(old, new))
    return {"passed": bool(passed), "windowSamples": WINDOW,
            "previousRms": old, "nextRms": new, "deltaDb": delta,
            "boundaryStep": jump}

def compare_retained_ambient_seam(preceding, following, *, previous_end_frame, next_start_frame):
    """Measure the actual editorial boundary, not discarded native handles.

    Both PCM arrays are decoded at 32 kHz, frame zero based, 24 fps. The
    preceding end frame is EXCLUSIVE; the following start is INCLUSIVE.
    Callers must obtain these frame positions from the verified edit clock.
    """
    for frame in (previous_end_frame, next_start_frame):
        if type(frame) is not int or frame < 0:
            raise ValueError("Invalid retained editorial frame")
    if preceding.ndim != 2 or following.ndim != 2:
        raise ValueError("Invalid retained audio arrays")
    previous_end = (previous_end_frame * RATE + 12) // 24
    next_start = (next_start_frame * RATE + 12) // 24
    if (previous_end < WINDOW or previous_end > preceding.shape[1]
            or next_start + WINDOW > following.shape[1]):
        raise ValueError("Retained boundary outside decoded audio")
    result = compare_ambient_seam(preceding[:, :previous_end], following[:, next_start:])
    return {**result, "previousEndFrame": previous_end_frame, "nextStartFrame": next_start_frame,
            "previousEndSample": previous_end, "nextStartSample": next_start}

def match_ambient_lead(preceding, ambient):
    """Plan a bounded gain ramp on the isolated ambience track before mixing.
    Caller must separately establish speech-free adjacent windows and that
    the ambience is an independent source, not a mixed dialogue recording.
    """
    measured = compare_ambient_seam(preceding, ambient)
    if ambient.shape[1] < RATE:
        raise ValueError("Insufficient ambience for one-second recovery")
    if measured["passed"]:
        return ambient.copy()
    target, incoming = measured["previousRms"], measured["nextRms"]
    if incoming < .0001:
        raise ValueError("Cannot recover audible ambience by amplifying silence")
    gain = max(target, .0001) / incoming
    if not .03 <= gain <= 2:
        raise ValueError("Ambience gain exceeds safe repair bounds; regenerate source")
    repaired = ambient.astype(np.float64).copy()
    repaired[:, :WINDOW] *= gain
    # Stay matched over the inspected quarter second, then a smooth
    # one-second lead-in with zero slope at both interior endpoints.
    t = np.linspace(0, 1, RATE-WINDOW, endpoint=False)
    smooth = t*t*(3-2*t)
    repaired[:, WINDOW:RATE] *= gain+(1-gain)*smooth
    n = RATE//200
    t = np.linspace(0, 1, n)
    repaired[:, :n] = preceding[:, -1:]*(1-t) + repaired[:, :n]*t
    if not compare_ambient_seam(preceding, repaired)["passed"]:
        raise ValueError("Continuous ambience seam remains outside tolerance")
    return repaired
def repair_retained_pcm_mix(preceding, mix, ambience, *, previous_end_frame, cue):
    """Match independently supplied PCM ambience, preserving dialogue bit-exactly.

    Caller must verify the preceding retained tail is speech-free. The existing
    mix must equal the isolated ambience outside the approved speech cue.
    """
    if (mix.dtype != np.int16 or ambience.dtype != np.int16
            or mix.shape != ambience.shape or mix.ndim != 2 or mix.shape[0] != 2
            or mix.shape[1] < RATE or len(cue) != 2
            or any(type(v) is not int for v in cue)
            or not WINDOW <= cue[0] < cue[1] <= mix.shape[1]):
        raise ValueError("Invalid protected PCM mix or cue")
    scale = 32768.0
    source = ambience.astype(np.float64) / scale
    clock = compare_retained_ambient_seam(
        preceding, source, previous_end_frame=previous_end_frame, next_start_frame=0)
    actor = mix.astype(np.int32) - ambience.astype(np.int32)
    if np.any(actor[:, :cue[0]]) or np.any(actor[:, cue[1]:]):
        raise ValueError("Unexpected dialogue outside the approved cue")
    adjusted = match_ambient_lead(preceding[:, :clock["previousEndSample"]], source)
    corrected_ambience = np.rint(adjusted * scale).astype(np.int32)
    corrected_mix = actor + corrected_ambience
    if any(np.any(x < -32768) or np.any(x > 32767) for x in (corrected_ambience, corrected_mix)):
        raise ValueError("Protected ambience repair would clip")
    corrected_ambience = corrected_ambience.astype(np.int16)
    corrected_mix = corrected_mix.astype(np.int16)
    proof = compare_retained_ambient_seam(
        preceding, corrected_mix.astype(np.float64) / scale,
        previous_end_frame=previous_end_frame, next_start_frame=0)
    if not proof["passed"]:
        raise ValueError("Quantized protected mix fails retained seam")
    return corrected_mix, corrected_ambience, proof


def decode_native_seam_audio(path, frames):
    # Keep the separately qualified 158-frame protected probe byte-identical.
    # The normal native seam measurement has its own strict physical clock.
    import av
    from fractions import Fraction
    if type(frames) is not int or not 1 <= frames <= 384:
        raise ValueError("Invalid native video clock")
    expected = (frames * RATE + 12) // 24
    chunks = []
    offset = 0
    with av.open(str(path)) as media:
        if len(media.streams.video) != 1 or len(media.streams.audio) != 1:
            raise ValueError("Expected one native video and audio stream")
        v, a = media.streams.video[0], media.streams.audio[0]
        if v.frames != frames or v.average_rate != Fraction(24, 1) or a.codec_context.name != "aac" or a.rate != RATE or a.layout.name != "stereo" or a.start_time != 0 or a.duration * a.time_base != Fraction(expected, RATE):
            raise ValueError("Invalid native media clock")
        for f in media.decode(a):
            if f.sample_rate != RATE or f.layout.name != "stereo" or f.format.name != "fltp" or f.pts is None or f.pts * f.time_base != Fraction(offset, RATE) or offset + f.samples > expected:
                raise ValueError("Discontinuous native decoded audio")
            chunks.append(f.to_ndarray())
            offset += f.samples
    if offset != expected:
        raise ValueError("Incomplete native decoded audio")
    return np.concatenate(chunks, axis=1)

def measure_native_retained_seam(previous, following, *, previous_sha, following_sha,
                                 previous_frames, following_frames, previous_end_frame, next_start_frame):
    """Measure the exact source AV boundary. The caller must verify that the
    authored transition has continuous ambience and speech-free adjacent windows.
    """
    from protected_audio_probe import digest
    if digest(previous) != previous_sha or digest(following) != following_sha:
        raise ValueError("Native retained evidence changed")
    a = decode_native_seam_audio(previous, previous_frames)
    b = decode_native_seam_audio(following, following_frames)
    result = compare_retained_ambient_seam(a, b, previous_end_frame=previous_end_frame,
                                           next_start_frame=next_start_frame)
    if digest(previous) != previous_sha or digest(following) != following_sha:
        raise ValueError("Native retained evidence changed during measurement")
    return {"version": 1, "previousVideoSha": previous_sha, "followingVideoSha": following_sha,
            "previousFrames": previous_frames, "followingFrames": following_frames,
            "speechFreeCertification": "caller-required", **result}
