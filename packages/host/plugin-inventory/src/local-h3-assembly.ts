/** Shared PR #2743 exposure and color equalization; only actual matching textures qualify. */
export const localH3ContinuityGrade=String.raw`
# Shot-local CPU finishing: fail closed on intentional edits or unmatched geometry.
def surface(frame):
    return frame.reformat(width=96, height=54, format="yuv420p").to_ndarray().reshape(-1).copy()

def planes(data):
    return (data[:5184].reshape(54, 96), data[5184:6480].reshape(27, 48),
            data[6480:].reshape(27, 48))

def matching_tables(previous, current, limited):
    p, c = planes(previous), planes(current)
    a, b = p[0].astype(np.float32), c[0].astype(np.float32)
    good = []
    for y in range(0, 54, 6):
        for x in range(0, 96, 8):
            u, v = a[y:y+6, x:x+8], b[y:y+6, x:x+8]
            u0, v0 = u - u.mean(), v - v.mean()
            # Insist on similar texture, not just similar overall brightness.
            if u0.std() >= 2 and v0.std() >= 2 and np.mean(np.abs(u0-v0)) < 3.5:
                good.append((y, x))
    displacement = np.abs(a-b)
    if len(good) < 20 or np.median(displacement) > 12 or np.mean(displacement) > 15:
        return None
    tables = []
    for i, (old, new) in enumerate(zip(p, c)):
        height, width = (6, 8) if i == 0 else (3, 4)
        offsets = np.array([np.median(old[y*height//6:y*height//6+height, x*width//8:x*width//8+width].astype(np.int16)
                                     - new[y*height//6:y*height//6+height, x*width//8:x*width//8+width])
                            for y, x in good])
        offset = float(np.median(offsets))
        limit = 9 if i == 0 else 4
        if abs(offset) < 1 or abs(offset) > limit or np.mean(np.abs(offsets-offset) <= limit / 2) < .7:
            tables.append(None)
            continue
        lo, hi = (16, 235 if i == 0 else 240) if limited else (0, 255)
        tables.append(np.rint(np.interp(np.arange(256), [0, lo+.01, lo+16, hi-24, hi-.01, 255],
                                        [0, lo+.01, lo+16+offset, hi-24+offset, hi-.01, 255])).astype(np.uint8))
    return tables

def median_surface(batch):
    return np.rint(np.median(batch, axis=0)).astype(np.uint8)

def opening_grade(previous, opening, limited, edge=None):
    if not opening:
        return None, {}
    first = matching_tables(edge if edge is not None else previous, opening[0], limited)
    if first is None or len(opening) < 7:
        return first, {}
    rest = opening[3:7]
    # A steady plateau is required. A continuing light change is not a flash.
    levels = [float(np.mean(planes(frame)[0])) for frame in rest]
    if max(levels) - min(levels) > 1.25:
        return first, {}
    settled = median_surface(rest)
    base = matching_tables(previous, settled, limited)
    if base is None:
        return first, {}
    identity = np.arange(256, dtype=np.uint8)
    transient = {}
    for i, frame in enumerate(opening[:3]):
        pulse = matching_tables(settled, frame, limited)
        if pulse is None or pulse[0] is None:
            continue
        change = pulse[0].astype(np.int16) - identity
        if np.max(np.abs(change)) <= 4:
            # Compose the two lookups once; don't encode or blur a second time.
            y = base[0] if base[0] is not None else identity
            transient[i] = [y[pulse[0]], base[1], base[2]]
    if edge is None:
        return base, transient
    prior_level = float(np.mean(planes(edge)[0]))
    def level(frame, lookup):
        y = planes(frame)[0]
        return float(np.mean(y if lookup is None else lookup[y]))
    legacy = [prior_level] + [level(frame, first[0]) for frame in opening]
    def measurements():
        return [prior_level] + [level(frame, transient.get(i, base)[0]) for i, frame in enumerate(opening)]
    candidate = measurements()
    if max(np.abs(np.diff(candidate))) > min(1.15, max(np.abs(np.diff(legacy))) + .10):
        # Fit only the light trajectory between actual retained frames. Do not
        # synthesize motion, smear edges, or edit the duration of the shot.
        lo, hi = (16, 235) if limited else (0, 255)
        for i in range(3):
            target = prior_level + (candidate[4] - prior_level) * (i + 1) / 4
            correction = np.clip(target - candidate[i + 1], -2.5, 2.5)
            if abs(correction) < .5:
                continue
            lookup = transient.get(i, base)[0]
            current = identity if lookup is None else lookup
            curve = np.rint(np.interp(np.arange(256), [0, lo+.01, lo+16, hi-24, hi-.01, 255],
                                     [0, lo+.01, lo+16+correction, hi-24+correction, hi-.01, 255])).astype(np.uint8)
            transient[i] = [curve[current], base[1], base[2]]
        if max(np.abs(np.diff(measurements()))) > max(np.abs(np.diff(legacy))) + .10:
            return first, {}
    return base, transient

def apply_tables(frame, tables):
    if not any(lookup is not None for lookup in tables):
        return frame
    # Decoder buffers can be referenced by later interframes. Never grade them in place.
    graded = av.VideoFrame(frame.width, frame.height, "yuv420p")
    for source, target, lookup in zip(frame.planes, graded.planes, tables):
        old = np.frombuffer(source, dtype=np.uint8).reshape(source.height, source.line_size)[:, :source.width]
        data = np.zeros((target.height, target.line_size), dtype=np.uint8)
        data[:, :target.width] = old if lookup is None else lookup[old]
        target.update(data)
    return graded

`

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
bed = clips[0].get("bed")
if bed not in (None, "rain", "wind") or any(clip.get("bed") != bed for clip in clips):
    raise ValueError("Invalid continuous sound bed")
bed_rng = np.random.default_rng(24103)
kernel = np.hanning(35 if bed == "wind" else 11).astype(np.float32)
kernel /= np.linalg.norm(kernel)
bed_history = np.zeros(len(kernel)-1, dtype=np.float32)

def room_bed(count):
    global bed_history
    raw = bed_rng.standard_normal(count, dtype=np.float32)
    stitched = np.concatenate((bed_history, raw))
    bed_history = stitched[-(len(kernel)-1):]
    return np.convolve(stitched, kernel, mode="valid") * .008
anchor = None
if len(sys.argv) >= 4:
    with Image.open(sys.argv[3]) as im:
        anchor = np.asarray(im.convert('RGB').resize((96, 54)), dtype=np.float32)

def small(frame):
    return np.asarray(frame.to_image().resize((96, 54)), dtype=np.float32)

def delta(a, b):
    return float(np.abs(a - b).mean())

def choose_join_offset(tail, incoming, maximum):
    # A verified ambient-only continuation may discard a replayed action prefix.
    # Compare both appearance and signed motion; no overlap proof, no automatic trim.
    if maximum < 1 or len(tail) < 4 or len(incoming) < 5:
        return 0
    target = tail[-1]
    prefix = incoming[0]
    if delta(target, prefix) > 26:
        return 0
    velocity = (target - tail[0]) / (len(tail) - 1)
    difference = np.abs(target - prefix).mean(axis=2)
    moving = (difference >= 5) | (np.abs(velocity).mean(axis=2) >= 1.5)
    fraction = float(moving.mean())
    if fraction < .004 or fraction > .65:
        return 0
    def score(frame, after):
        visual = delta(target[moving], frame[moving])
        change = (after - frame) / 2
        effort = delta(velocity[moving], change[moving])
        return visual + .25 * effort
    baseline = score(prefix, incoming[2])
    if baseline < 2.5:
        return 0
    options = []
    for i in range(1, min(maximum, len(incoming)-3) + 1):
        frame = incoming[i]
        distance = delta(target, frame)
        if distance <= 10:
            options.append((score(frame, incoming[i+2]), i))
    if not options:
        return 0
    best, i = min(options)
    return i if best <= baseline * .73 and baseline - best >= 2.5 else 0

def motion_reference(frame):
    return np.asarray(frame.to_image().resize((128, 72)), dtype=np.float32)

def match_opening(path, tail, start, maximum):
    if not tail or maximum < 1:
        return start
    frames = []
    with av.open(path) as source:
        for i, frame in enumerate(source.decode(video=0)):
            if i >= start:
                frames.append(motion_reference(frame))
            if i >= start + maximum + 2:
                break
    return start + choose_join_offset(tail, frames, maximum)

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
`+localH3ContinuityGrade+String.raw`
def read_handle(path, start, count):
    start = max(0, start)
    with av.open(path) as source:
        sampler = av.AudioResampler(format="fltp", layout="stereo", rate=SR)
        position, parts = 0, []
        for audio_frame in source.decode(audio=0):
            audio_frame.pts = None
            for block in sampler.resample(audio_frame):
                end = position + block.samples
                if end > start and position < start + count:
                    parts.append(block.to_ndarray()[:, max(0, start-position):min(block.samples, start+count-position)])
                position = end
            if position >= start + count:
                break
    return np.concatenate(parts, axis=1) if parts else np.empty((2, 0), dtype=np.float32)

def ambient_adjustment(previous, incoming):
    if previous.shape[1] < SR//2 or incoming.shape[1] < SR//2:
        return 1.
    def level(y):
        power = np.mean(y[:, :y.shape[1]//2400*2400].reshape(2, -1, 2400)**2, axis=(0, 2))
        return float(np.median(power))
    a, b = level(previous), level(incoming)
    if not (1.e-8 < a < .0025 and 1.e-8 < b < .0025) or not np.isfinite(a+b):
        return 1.
    db = 10*np.log10(a/b)
    return float(10**(np.clip(db, -8, 4)/20)) if 1.5 < abs(db) < 15 else 1.

flags = [int(flag) for flag in sys.argv[4]] if len(sys.argv) == 5 else [0]*len(clips)
assert len(flags) == len(clips) and all(0 <= flag <= 3 for flag in flags)
color_fields = ("colorspace", "color_range", "color_primaries", "color_trc")
def color_signature(path):
    with av.open(path) as source:
        context = source.streams.video[0].codec_context
        return tuple(getattr(context, key) for key in color_fields)
initial_colors = color_signature(clips[0]["path"])
shared_colors = all(color_signature(clip["path"]) == initial_colors for clip in clips[1:])
assert 120 <= wanted <= 86400
with av.open(sys.argv[2], "w", options={"movflags":"+faststart"}) as output:
    video = output.add_stream("libx264", rate=FPS)
    video.width, video.height, video.pix_fmt = WIDTH, HEIGHT, "yuv420p"
    video.options = {"preset":"veryfast", "crf":"7", "maxrate":"8000k", "bufsize":"16000k"}
    if shared_colors:
        for name, value in zip(color_fields, initial_colors):
            setattr(video.codec_context, name, value)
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
    kept = []
    previous_surface, previous_edge, previous_audio = None, None, None
    previous_motion = []
    finish_log = []
    for i, clip in enumerate(clips):
        keep = clip["keepFrames"]
        assert isinstance(keep, int) and 0 < keep <= 362
        skip = anchor_prefix(clip['path'], prior) if not i or flags[i] & 1 or len(sys.argv) < 5 else 0
        previous_match = previous_motion
        previous_motion = []
        # Use extra already-generated frames when possible; never freeze a shot to pad a cut.
        with av.open(clip['path']) as source:
            available = source.streams.video[0].frames
        if i and (flags[i] & 3) == 3 and clip.get("autoMatch") is True and available:
            skip = match_opening(clip["path"], previous_match, skip, max(0, min(24, available - keep - skip)))
        trims.append(skip)
        short = max(0, keep + skip - available) if available and skip else skip
        keep -= short
        wanted -= short
        kept.append(keep)
        tables = None
        transient = {}
        tail_surfaces = []
        crossfade = None
        gain = 1.
        if (flags[i] & 1) and previous_surface is not None and shared_colors:
            with av.open(clip["path"]) as probe:
                opening = []
                for j, candidate in enumerate(probe.decode(video=0)):
                    if j >= skip:
                        opening.append(surface(candidate))
                    if len(opening) == 7:
                        break
                tables, transient = opening_grade(previous_surface, opening, initial_colors[1] == 1, previous_edge)
        # The visual gate also protects deliberate cuts from level matching.
        if bed is None and tables is not None and flags[i] & 2 and previous_audio is not None:
            path, end, previous_flags, previous_gain = previous_audio
            tail = read_handle(path, end - SR, SR) * previous_gain
            head = read_handle(clip["path"], skip * SR // FPS, SR)
            gain = ambient_adjustment(tail, head)
            width = SR * 32 // 100
            # Don't replay audio from any shot that contained dialogue.
            if previous_flags & 2 and gain != 1. and tail.shape[1] >= width and head.shape[1] >= width:
                crossfade = tail[:, -width:]
        finish_log.append((int(sum(x is not None for x in tables)) if tables else 0, round(20*np.log10(gain), 2),
                           int(crossfade is not None), len(transient)))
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
                    values *= gain
                    if crossfade is not None:
                        k = audio_pts - audio_start
                        n = min(count, crossfade.shape[1] - k)
                        if n > 0:
                            phase = (np.arange(k, k+n, dtype=np.float32) / (crossfade.shape[1]-1)) * (np.pi / 2)
                            values[:, :n] = crossfade[:, k:k+n] * np.cos(phase) + values[:, :n] * np.sin(phase)
                    # Short edge ramp prevents a click without moving dialogue against the picture.
                    if anchor is not None:
                        pts = np.arange(audio_pts, audio_pts + count)
                        ramp = np.minimum(1., np.minimum((pts - audio_start) / 240, (audio_end - 1 - pts) / 240))
                        values *= ramp
                    if bed is not None:
                        voice = clip.get("speech")
                        if voice is None:
                            values.fill(0)
                        else:
                            relative = (audio_pts - audio_start + np.arange(count)) / SR + video_skip / FPS
                            rise = np.clip((relative - (float(voice["start"]) - .18)) / .10, 0, 1)
                            fall = np.clip(((float(voice["end"]) + .22) - relative) / .12, 0, 1)
                            values *= (rise * fall).astype(np.float32)
                        values += room_bed(count)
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
                        if remaining <= 5 and i + 1 < len(clips) and clips[i+1].get("autoMatch") is True:
                            previous_motion.append(motion_reference(frame))
                        frame = frame.reformat(format="yuv420p")
                        if tables is not None:
                            frame = apply_tables(frame, transient.get(keep - remaining, tables))
                        if remaining <= 4 and i + 1 < len(clips) and flags[i+1] & 1:
                            tail_surfaces.append(surface(frame))
                            if remaining == 1:
                                previous_surface = median_surface(tail_surfaces)
                                previous_edge = tail_surfaces[-1]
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
            padding = np.zeros((2, min(1024, audio_end - audio_pts)), dtype=np.float32)
            if bed is not None:
                padding += room_bed(padding.shape[1])
            write_audio(padding)
        previous_audio = (clip["path"], (skip + keep) * SR // FPS, flags[i], gain)
    for stream in (video, audio):
        for packet in stream.encode():
            output.mux(packet)
if len(sys.argv) == 5:
    print('kept frames: ' + ','.join(map(str, kept)))
if anchor is not None:
    print('anchor trims: ' + ','.join(map(str, trims)))
if len(sys.argv) == 5:
    print('finish (planes, dB, crossfade, pulse frames): ' + json.dumps(finish_log))
with av.open(sys.argv[2]) as verified:
    assert sum(1 for _ in verified.decode(video=0)) == wanted
with av.open(sys.argv[2]) as verified:
    assert verified.streams.audio[0].codec_context.name == "aac"
`
