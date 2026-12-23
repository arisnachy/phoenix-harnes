"""Optional fixed-picture sound split edits using real decoded source handles.

This independent implementation is inspired by the editorial technique in
CineForge tools/film/continuity.py, not its gain, limiter, padding or code.
No I/O, model, normalization, render, automatic publication or approval.
"""
import hashlib
import re
import numpy as np

HEX = re.compile(r"^[a-f0-9]{64}$")
FPS = 24


def valid_sha(value):
    return isinstance(value, str) and HEX.fullmatch(value) is not None


def frame_sample(frame, rate):
    """Round absolute 24fps positions once, never per-shot duration."""
    if type(frame) is not int or frame < 0 or type(rate) is not int or rate not in (32000, 44100, 48000):
        raise ValueError("invalid frame clock")
    return (frame * rate + FPS // 2) // FPS


def _pcm(x, limit):
    if (not isinstance(x, np.ndarray) or x.dtype != np.dtype("<f4")
            or x.ndim != 2 or x.shape[1] != 2 or not 0 < len(x) <= limit
            or not np.all(np.isfinite(x)) or np.max(np.abs(x)) > 1):
        raise ValueError("exact native float32 stereo PCM required")
    return x


def pcm_sha(x):
    return hashlib.sha256(np.ascontiguousarray(x, dtype="<f4").tobytes()).hexdigest()


def _ranges(rows, n):
    if (not isinstance(rows, list) or len(rows) > 512 or
        any(not isinstance(r, list) or len(r) != 2 or any(type(v) is not int for v in r)
            or not 0 <= r[0] < r[1] <= n for r in rows)):
        raise ValueError("bad verified quiet-range evidence")
    return rows


def _covers(rows, a, b):
    # Require one physically verified continuous range, not inferred gaps.
    return any(x <= a < b <= y for x, y in rows)


def propose_handle_mix(native, sources, plan):
    """Return (new PCM, candidate receipt), without changing input or picture.

    The trusted local host owns the source/media SHA and independent
    speech/event receipts; this function checks exact PCM bindings and
    timeline geometry, not the provenance of generated metadata.
    """
    if (plan.get("version") != 1 or plan.get("status") != "host-authorized-audio-handle-candidate"
            or plan.get("fps") != FPS or not valid_sha(plan.get("nativePcmSha256"))
            or not valid_sha(plan.get("nativeMasterSha256"))):
        raise ValueError("missing exact host authorization")
    rate, frames = plan.get("sampleRate"), plan.get("frames")
    if type(frames) is not int or not 1 <= frames <= 4320:
        raise ValueError("bounded film clock required")
    samples = frame_sample(frames, rate)
    native = _pcm(native, samples)
    if len(native) != samples or pcm_sha(native) != plan["nativePcmSha256"]:
        raise ValueError("native master PCM differs")
    shots, joins, evidence = plan.get("shots"), plan.get("joins"), plan.get("sourceEvidence")
    if (not isinstance(shots, list) or not 1 <= len(shots) <= 240
            or not isinstance(joins, list) or len(joins) >= len(shots)
            or not isinstance(evidence, dict) or not isinstance(sources, dict)):
        raise ValueError("invalid source timeline")
    by_start, timeline, source_ranges = {}, [], {}
    last = 0
    for s in shots:
        ident, first, end, start = (s.get(k) for k in ("id", "firstFrame", "endFrameExclusive", "sourceInSample"))
        if (not isinstance(ident, str) or not ident or ident in source_ranges
            or any(type(v) is not int for v in (first, end, start))
            or first != last or not first < end <= frames or start < 0):
            raise ValueError("physical shots must be contiguous with exact source offsets")
        e = evidence.get(ident, {})
        if (e.get("nativeRate") != rate or e.get("nativeChannels") != 2
                or e.get("commercialSourceVerified") is not True
                or not all(valid_sha(e.get(k)) for k in ("pcmSha256", "evidenceSha256", "sourceMediaSha256"))):
            raise ValueError("unverified source handle provenance")
        x = _pcm(sources.get(ident), samples + 2 * rate)
        if pcm_sha(x) != e["pcmSha256"]:
            raise ValueError("source PCM changed")
        left, right = frame_sample(first, rate), frame_sample(end, rate)
        if start + right-left > len(x) or not np.array_equal(x[start:start+right-left], native[left:right]):
            raise ValueError("native PCM must already match exact source core samples")
        source_ranges[ident] = _ranges(e.get("speechFreeAndEventFree"), len(x))
        by_start[first] = len(timeline)
        timeline.append((ident, left, right, start, x))
        last = end
    if last != frames or set(sources) != set(source_ranges) or set(evidence) != set(source_ranges):
        raise ValueError("incomplete or ambiguous input timeline")
    result = native.copy()
    reports = []
    prior_end = 0
    for j in joins:
        f, mode, offset, half = (j.get(k) for k in ("physicalFrame", "mode", "centerOffsetFrames", "halfWidthFrames"))
        if (any(type(v) is not int for v in (f, offset, half)) or f not in by_start or f == 0
                or not 1 <= half <= 6 or abs(offset) > half
                or mode not in ("j", "l", "center")
                or (mode == "j" and offset >= 0) or (mode == "l" and offset <= 0)
                or (mode == "center" and offset != 0)):
            raise ValueError("invalid split-edit geometry")
        if (j.get("intent") != "same-environment" or not j.get("beforeEnvironmentId")
                or j["beforeEnvironmentId"] != j.get("afterEnvironmentId")
                or not valid_sha(j.get("masterEvidenceSha256"))):
            raise ValueError("acoustic intent or protected events unresolved")
        ci = by_start[f]
        left_id, left_begin, _, left_in, left = timeline[ci-1]
        right_id, right_begin, right_end, right_in, right = timeline[ci]
        a, b = frame_sample(f+offset-half, rate), frame_sample(f+offset+half, rate)
        if not left_begin <= a < b <= right_end or a < prior_end:
            raise ValueError("edit crosses neighboring or overlapping cuts")
        if not _covers(_ranges(j.get("masterSpeechFreeAndEventFree"), samples), a, b):
            raise ValueError("master dialogue, action or protected sound could be altered")
        la, lb = left_in+a-left_begin, left_in+b-left_begin
        ra, rb = right_in+a-right_begin, right_in+b-right_begin
        if (not 0 <= la < lb <= len(left) or not 0 <= ra < rb <= len(right)
                or not _covers(source_ranges[left_id],la,lb)
                or not _covers(source_ranges[right_id],ra,rb)):
            raise ValueError("actual quiet source handles unavailable; never pad or repeat")
        # Complementary raised-cosine gains are unity-sum, no peak boost,
        # no timing shift of either source, and no global normalization.
        w = (.5 - .5*np.cos(np.linspace(0, np.pi, b-a)))[:, None]
        mix = (left[la:lb].astype(np.float64)*(1-w)+right[ra:rb].astype(np.float64)*w).astype("<f4")
        if not np.all(np.isfinite(mix)) or np.max(np.abs(mix)) > 1:
            raise ValueError("mixed sample outside native range")
        result[a:b] = mix
        prior_end = b
        reports.append({"physicalFrame":f,"pictureCutSample":frame_sample(f,rate),
                        "audioCenterSample":frame_sample(f+offset,rate),"editSamples":[a,b],
                        "outgoingSource":{"id":left_id,"samples":[la,lb]},
                        "incomingSource":{"id":right_id,"samples":[ra,rb]},
                        "nativeMasterUnchangedOutsideEdit":True})
    # Enforce rather than merely state exact sample protection.
    last = 0
    for row in reports:
        a,b=row["editSamples"]
        if not np.array_equal(result[last:a],native[last:a]):
            raise AssertionError("changed outside authorized seam")
        last=b
    if not np.array_equal(result[last:],native[last:]):
        raise AssertionError("changed outside authorized seam")
    return result, {"status":"unapproved-source-handle-audio-candidate","approved":False,
        "nativeMasterSha256":plan["nativeMasterSha256"],"nativePcmSha256":pcm_sha(native),
        "candidatePcmSha256":pcm_sha(result),"nativeSamples":len(native),"sampleRate":rate,
        "frames":frames,"fps":FPS,"joins":reports,"pictureTimelineChanged":False,
        "nativeOutsideEditExact":True,
        "requiresIndependentSpeechEventAndVisualReview":True,
        "limitation":"Source and master quiet-event receipts are host attested; no subjective listening, speech recognition or visual lip-sync certification."}
