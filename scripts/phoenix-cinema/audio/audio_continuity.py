"""Candidate-only acoustic continuity analysis, from trusted SHA-bound host receipts.

Local NumPy and FFmpeg. No inference, network, audio alteration, or approval.
"""
from pathlib import Path
import argparse
import hashlib
import json
import math
import re
import subprocess

import numpy as np

FPS = 24
SHA = re.compile(r"^[a-f0-9]{64}$")


def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def valid_sha(s):
    return isinstance(s, str) and SHA.fullmatch(s) is not None


def owned(root, value, must_exist=True):
    p = Path(value)
    if p.is_absolute() or p.drive or not p.parts or ".." in p.parts:
        raise ValueError("unowned path")
    p = root / p
    if p.resolve() != p or root not in p.parents:
        raise ValueError("unowned path")
    if must_exist and (not p.is_file() or p.stat().st_size > (256 << 20)):
        raise ValueError("missing or oversized input")
    return p


def validate(plan):
    if plan.get("version") != 1 or plan.get("status") != "trusted-host-continuity-analysis":
        raise ValueError("trusted host receipt required")
    if plan.get("fps") != FPS or type(plan.get("frames")) is not int or not 1 <= plan["frames"] <= 4320:
        raise ValueError("invalid physical video clock")
    rate = plan.get("sampleRate")
    if rate not in (32000, 44100, 48000) or not valid_sha(plan.get("source", {}).get("sha256")):
        raise ValueError("invalid source/audio clock")
    samples = round(plan["frames"] * rate / FPS)
    sha = plan["source"]["sha256"]
    speech = plan.get("speech", {})
    # Host owns exact artifact and two independent full-range ASR+VAD receipts.
    # Missing evidence is never a silent recording.
    if (speech.get("sourceSha256") != sha or speech.get("status") != "corroborated-full-track"
            or speech.get("checkedSamples") != [0, samples]
            or len({x.get("engine") for x in speech.get("recognizers", [])
                    if x.get("sourceSha256") == sha and x.get("fullTrack") is True
                    and valid_sha(x.get("receiptSha256")) and x.get("engine")}) < 2
            or speech.get("vad", {}).get("sourceSha256") != sha
            or not valid_sha(speech.get("vad", {}).get("receiptSha256"))
            or speech.get("vad", {}).get("checkedSamples") != [0, samples]):
        raise ValueError("missing full-track independent speech evidence")
    def ranges(rows):
        if not isinstance(rows, list) or len(rows) > 512:
            raise ValueError("invalid protected masks")
        out = []
        for r in rows:
            if (not isinstance(r, list) or len(r) != 2 or any(type(v) is not int for v in r)
                    or not 0 <= r[0] < r[1] <= samples):
                raise ValueError("invalid protected mask")
            out.append(tuple(r))
        return out
    # Conservative union of both ASR lexical bounds and VAD intervals, with
    # 200ms padding. A blank but affirmative speech receipt is legitimate.
    masks = ranges(speech.get("asrSpeechSamples")) + ranges(speech.get("vad", {}).get("voiceSamples"))
    pad = round(.2 * rate)
    masks = [(max(0, a-pad), min(samples, b+pad)) for a, b in masks]
    seams = plan.get("seams")
    if not isinstance(seams, list) or len(seams) > 239:
        raise ValueError("invalid seam count")
    last = 0
    for seam in seams:
        n = seam.get("physicalFrame")
        if type(n) is not int or not last < n < plan["frames"]:
            raise ValueError("nonmonotonic physical seam")
        last = n
        if seam.get("acousticIntent") not in ("same-environment", "intentional-transition", "unknown"):
            raise ValueError("explicit acoustic intent required")
        # A camera change alone cannot establish acoustic intent; trusted
        # storyboard must identify both exact environment states.
        if seam["acousticIntent"] == "same-environment":
            if not seam.get("beforeEnvironmentId") or seam.get("beforeEnvironmentId") != seam.get("afterEnvironmentId"):
                raise ValueError("same acoustic environment not established")
    return rate, samples, masks, seams


def db(power):
    return float(10 * np.log10(max(float(power), 1e-15)))


def spectrum(v, rate):
    if len(v) < 2048:
        return None
    n = 2048
    frames = np.lib.stride_tricks.sliding_window_view(v, n, axis=0)[::n//2]
    power = (np.abs(np.fft.rfft(frames * np.hanning(n), axis=-1)) ** 2).mean(axis=(0, 1))
    hz = np.fft.rfftfreq(n, 1 / rate)
    valid = hz >= 80
    total = float(power[valid].sum())
    chunks = v[:len(v)//round(.01*rate)*round(.01*rate)].reshape(-1, round(.01*rate), 2)
    block = np.mean(chunks**2, axis=(1, 2))
    return {
        "rmsDBFS": db(np.mean(v*v)), "peakDBFS": db(np.max(v*v)),
        "centroidHz": float((hz[valid]*power[valid]).sum()/max(total, 1e-15)),
        "high4kPct": float(100*power[hz>=4000].sum()/max(total, 1e-15)),
        "high8kPct": float(100*power[hz>=8000].sum()/max(total, 1e-15)),
        "clipSamples": int(np.count_nonzero(np.abs(v)>=.999)),
        "blockSpreadDB": db(np.quantile(block, .95))-db(np.quantile(block, .05)),
    }


def clear(a, b, masks):
    return not any(a < y and b > x for x, y in masks)


def blocks(x, rate, a, b, masks, width=.25):
    size = round(rate * width)
    # Non-contiguous clean windows stay separate: never join across speech.
    return [(start, start+size, spectrum(x[start:start+size], rate))
            for start in range(a, b-size+1, size) if clear(start, start+size, masks)]


def median(rows):
    if not rows:
        return None
    keys = ("rmsDBFS", "peakDBFS", "centroidHz", "high4kPct", "high8kPct", "blockSpreadDB")
    return {**{k: float(np.median([r[2][k] for r in rows])) for k in keys},
            "clipSamples": sum(r[2]["clipSamples"] for r in rows), "windows": len(rows)}


def shift(a, b):
    return {"levelDB": b["rmsDBFS"]-a["rmsDBFS"],
            "centroidRatio": b["centroidHz"]/max(a["centroidHz"], 1.),
            "high4kRatio": b["high4kPct"]/max(a["high4kPct"], .01),
            "high4kDeltaPctPoints": b["high4kPct"]-a["high4kPct"]}


def dulling(s):
    return s["centroidRatio"] <= .55 and s["high4kRatio"] <= .55 and s["high4kDeltaPctPoints"] <= -3.


def brightening(s):
    return s["centroidRatio"] >= 1/.55 and s["high4kRatio"] >= 1/.55 and s["high4kDeltaPctPoints"] >= 3.


def assess(x, plan):
    rate, samples, masks, seams = validate(plan)
    x = np.asarray(x, dtype=np.float64)
    if x.shape != (samples, 2) or not np.all(np.isfinite(x)) or np.max(np.abs(x)) > 4:
        raise ValueError("invalid native stereo PCM")
    reports = []
    edges = [0] + [round(s["physicalFrame"]*rate/FPS) for s in seams] + [samples]
    width = round(.25*rate)
    for i, seam in enumerate(seams, 1):
        at = edges[i]; left = max(edges[i-1], at-round(3*rate)); right = min(edges[i+1], at+round(3*rate))
        pre = spectrum(x[at-width:at],rate) if at-width >= left and clear(at-width,at,masks) else None
        post = spectrum(x[at:at+width],rate) if at+width <= right and clear(at,at+width,masks) else None
        # Compare nearby ambience medians independently of immediate 250ms.
        # Count multiple windows on both sides for persistent evidence; do not
        # borrow future scenes or skip beyond the next physical seam.
        pre_rows = blocks(x,rate,left,at,masks)
        post_rows = blocks(x,rate,at,right,masks)
        m1,m2 = median(pre_rows),median(post_rows)
        direct = shift(pre,post) if pre and post else None
        persistent = shift(m1,m2) if m1 and m2 and m1["windows"]>=3 and m2["windows"]>=3 else None
        intent=seam["acousticIntent"]
        # Spectral support requires quiet nonzero evidence. Dull silence or a
        # transient cannot be interpreted as missing rain. A high-spread block
        # is uncertain and is not eligible for an additive suggestion.
        stationary=bool(m1 and m2 and max(m1["blockSpreadDB"],m2["blockSpreadDB"])<=16
                        and min(m1["rmsDBFS"],m2["rmsDBFS"])>-70)
        same_direction=bool(direct and persistent and
            ((dulling(direct) and dulling(persistent)) or (brightening(direct) and brightening(persistent))))
        large_level=bool(direct and persistent and abs(direct["levelDB"])>=6
                         and abs(persistent["levelDB"])>=6 and direct["levelDB"]*persistent["levelDB"]>0)
        suspect=bool(direct and (dulling(direct) or brightening(direct) or abs(direct["levelDB"])>=6))
        if not direct and persistent and (dulling(persistent) or brightening(persistent) or abs(persistent["levelDB"])>=6):
            # Speech can hide the exact seam. Persistent shift may warrant
            # inspection, but no proposal to alter the join without a direct
            # quiet-window witness.
            status=("intentional-transition-observed" if intent=="intentional-transition" else
                    "review-acoustic-perspective-unknown" if intent=="unknown" else
                    "review-persistent-acoustic-shift-seam-obscured")
        elif not direct or not persistent:
            status="uncertain-insufficient-speech-free-evidence"
        elif not suspect:
            status="no-large-immediate-acoustic-shift"
        elif intent=="intentional-transition":
            status="intentional-transition-observed"
        elif intent!="same-environment":
            status="review-acoustic-perspective-unknown"
        elif stationary and (same_direction or large_level):
            status="review-corroborated-acoustic-shift"
        else:
            status="review-transient-or-unconfirmed-shift"
        reports.append({"physicalFrame":seam["physicalFrame"],"timeSeconds":at/rate,"acousticIntent":intent,
            "status":status,"immediateBefore":pre,"immediateAfter":post,"immediateShift":direct,
            "ambientBefore":m1,"ambientAfter":m2,"persistentShift":persistent,
            "ambientBeforeWindowsSamples":[[a,b] for a,b,_ in pre_rows],
            "ambientAfterWindowsSamples":[[a,b] for a,b,_ in post_rows],
            "stationarySignalEvidence":stationary,
            "candidatePlanningEligible":bool(status=="review-corroborated-acoustic-shift" and same_direction
                and direct and dulling(direct) and abs(direct["levelDB"])<6)})
    return {"version":1,"sourceSha256":plan["source"]["sha256"],"nativeSamples":len(x),"sampleRate":rate,
        "pcmFloat32Sha256":hashlib.sha256(x.astype("<f4").tobytes()).hexdigest(),
        "speechProtectedSamples":[list(v) for v in sorted(masks)],
        "clippedSamples":int(np.count_nonzero(np.abs(x)>=.999)),
        "seams":reports,"approved":False,"audioModified":False,
        "method":"Stereo native PCM, speech-free 250ms Hann 2048/50% overlap; >=80Hz centroid and power percentages; 3s within-physical-shot median support; conservative dual-ASR+VAD union and 200ms padding.",
        "limitation":"No source separation, acoustic perspective inference, subjective listening, phoneme or artistic approval. Eligible means review an additive candidate only, not permission to edit."}


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--root", required=True);ap.add_argument("--receipt", required=True);ap.add_argument("--output", required=True)
    args=ap.parse_args()
    root=Path(args.root).resolve(strict=True)
    receipt=owned(root,args.receipt)
    if receipt.stat().st_size>2*(1<<20):raise ValueError("oversized receipt")
    plan=json.loads(receipt.read_text(encoding="utf-8"))
    rate,samples,_,_=validate(plan)
    source=owned(root,plan["source"]["path"])
    output=owned(root,args.output,False)
    if output.exists() or output.suffix.lower()!=".json":raise ValueError("fresh JSON output required")
    if digest(source)!=plan["source"]["sha256"]:raise ValueError("source hash mismatch")
    import imageio_ffmpeg
    ff=imageio_ffmpeg.get_ffmpeg_exe()
    # No implicit resampling or channel conversion: require native stereo and
    # exact trusted clock. FFmpeg stderr verifies source stream header.
    proc=subprocess.run([ff,"-hide_banner","-nostdin","-xerror","-threads","1","-filter_threads","1",
        "-protocol_whitelist","file,pipe","-i",str(source),"-map","0:a:0","-vn",
        "-c:a","pcm_f32le","-f","f32le","pipe:1"],capture_output=True,check=True,timeout=120)
    streams=[s for s in proc.stderr.decode("utf-8","replace").splitlines() if "Audio:" in s]
    if not streams or f"{rate} Hz, stereo" not in streams[0] or len(proc.stdout)!=samples*2*4:
        raise ValueError("native audio format or duration mismatch")
    result=assess(np.frombuffer(proc.stdout,dtype="<f4").reshape(-1,2),plan)
    if digest(source)!=plan["source"]["sha256"]:raise ValueError("source changed")
    result["inputReceiptSha256"]=digest(receipt)
    with output.open("x",encoding="utf-8") as f:json.dump(result,f,indent=2)


if __name__=="__main__":
    main()
