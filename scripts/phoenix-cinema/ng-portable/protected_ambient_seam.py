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