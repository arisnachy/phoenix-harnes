
"""Read-only bounded CPU media evidence. No model, GPU, package installation or network."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

import av
import numpy as np

MAX_FRAMES = 10800
MAX_BYTES = 1024 * 1024 * 1024
def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1<<20),b""):
            h.update(chunk)
    return h.hexdigest()

def checked_path(root, path):
    root=Path(root).resolve(strict=True)
    candidate=Path(path)
    if not candidate.is_absolute() or candidate.suffix.lower()!=".mp4":
        raise ValueError("Only absolute local MP4 candidate")
    actual=candidate.resolve(strict=True)
    if actual==root or root not in actual.parents or actual!=candidate or candidate.is_symlink():
        raise ValueError("Not a canonical owned candidate")
    if not actual.is_file() or not (0<actual.stat().st_size<=MAX_BYTES):
        raise ValueError("Invalid media size")
    return actual

def rgb_histogram(a):
    # Per-channel marginals reduce sensitivity to a moving object, while still
    # noticing palette discontinuities. This is NOT object tracking or depth.
    channels = [np.bincount((a[:,:,i]//16).reshape(-1),minlength=16).astype(np.float32) for i in range(3)]
    return np.stack([x/x.sum() for x in channels])

def read_metrics(previous,current):
    diff=float(np.abs(previous.astype(np.float32)-current.astype(np.float32)).mean()/255.)
    hist=float(np.abs(rgb_histogram(previous)-rgb_histogram(current)).sum(axis=1).mean()/2.)
    pa=np.median(previous.reshape(-1,3),axis=0)
    ca=np.median(current.reshape(-1,3),axis=0)
    shift=float(np.abs(pa-ca).mean()/255.)
    return {"pixelDifference":round(diff,6),"histogramDifference":round(hist,6),"colorShift":round(shift,6)}

def probe(root,path,expected_sha,frame_count,expected_boundaries,fps=24):
    src=checked_path(root,path)
    if not isinstance(frame_count,int) or not 2<=frame_count<=MAX_FRAMES:
        raise ValueError("Frame bound invalid")
    if not isinstance(fps,(int,float)) or not math.isfinite(fps) or not 0<fps<=60:
        raise ValueError("Invalid frame rate")
    if not isinstance(expected_boundaries,list) or any(type(n)!=int or n<1 or n>=frame_count for n in expected_boundaries) or sorted(set(expected_boundaries))!=expected_boundaries:
        raise ValueError("Invalid boundary list")
    if not isinstance(expected_sha,str) or len(expected_sha)!=64 or any(c not in '0123456789abcdef' for c in expected_sha) or digest(src)!=expected_sha:
        raise ValueError("Media SHA mismatch")
    cuts=[]; at_boundary=[]; prev=None; index=-1; origin_pts=None
    with av.open(str(src),mode="r") as container:
        if len(container.streams.video)!=1:
            raise ValueError("Expected one video stream")
        video=container.streams.video[0]
        if not video.average_rate or abs(float(video.average_rate)-fps)>.05:
            raise ValueError("Frame rate mismatch")
        video.thread_count=1
        for index, frame in enumerate(container.decode(video=0)):
            if index>=frame_count:
                raise ValueError("Decoded more than declared")
            if frame.pts is None or frame.time_base is None:
                raise ValueError('Missing presentation timestamp')
            current_pts=float(frame.pts*frame.time_base)
            if origin_pts is None: origin_pts=current_pts
            if abs((current_pts-origin_pts)*fps-index)>.25:
                raise ValueError('Candidate presentation timing is not constant-frame-rate')
            rgb=frame.reformat(width=96,height=54,format='rgb24').to_ndarray()
            if prev is not None:
                m=read_metrics(prev,rgb)
                if index in expected_boundaries:
                    at_boundary.append({"frame":index,**m})
                # Conservative candidate only. Fast motion or flashing may also
                # exceed these thresholds; quiet matched cuts may not.
                if m["pixelDifference"]>=.20 and m["histogramDifference"]>=.22:
                    cuts.append({"frame":index,**m})
            prev=rgb
    if index+1!=frame_count or digest(src)!=expected_sha:
        raise ValueError("Candidate changed or frame count differs")
    return {"schema":1,"candidateSha":expected_sha,"totalFrames":frame_count,"fps":fps,
            "expectedBoundaries":expected_boundaries,"cuts":cuts,"boundaryMetrics":at_boundary,
            "certification":"candidate-only","notes":"RGB pixel/histogram evidence only; misses subtle cuts, transitions or same-color edits; not proof of spatial continuity, speech or color grading quality"}
def main():
    p=argparse.ArgumentParser()
    p.add_argument("--root",required=True)
    p.add_argument("--path",required=True)
    p.add_argument("--sha",required=True)
    p.add_argument("--frames",required=True,type=int)
    p.add_argument("--fps",type=float,default=24)
    p.add_argument("--boundaries",required=True)
    a=p.parse_args()
    print(json.dumps(probe(a.root,a.path,a.sha,a.frames,json.loads(a.boundaries),a.fps),ensure_ascii=False))
if __name__=="__main__":
    main()
