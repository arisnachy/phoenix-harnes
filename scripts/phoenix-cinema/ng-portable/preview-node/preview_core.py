"""PHOENIX-owned candidate playback; no dependency implementation copied."""
import hashlib, json, os, uuid
from pathlib import Path
from fractions import Fraction
import av
import numpy as np
from PIL import Image

FPS=24

def digest(path):
    with open(path,'rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def insert_preview(graph):
    """Bind only to the explicit completed AV latent dependency validated by NG."""
    def one(name):
        found=[(k,v) for k,v in graph.items() if v.get('class_type')==name]
        if len(found)!=1: raise ValueError('Unexpected graph '+name)
        return found[0]
    eid,end=one('EndLoop')
    _,collect=one('NGCollect')
    pid,place=one('NGPlaceStill')
    _,resume=one('NGResumeChunk')
    if end['inputs']['output_value'] != [pid,0] or end['inputs']['next_iteration_value'] != [pid,0] or end['inputs'].get('accumulate') is not True:
        raise ValueError('Unexpected loop ownership')
    if place['inputs']['sampled'] != [one('NGResumeChunk')[0],0] or place['inputs']['chunk'] != resume['inputs']['chunk']:
        raise ValueError('Unexpected resume ownership')
    node_id=pid+'_phoenix_take_preview'
    if node_id in graph: raise ValueError('Duplicate preview node')
    import copy
    result=copy.deepcopy(graph)
    result[node_id]={'class_type':'PHOENIXNGTakePreview','inputs':{
        'chunk':place['inputs']['chunk'],'sampled':[pid,0],
        'vae':collect['inputs']['vae'],'audio_vae':collect['inputs']['audio_vae']}}
    result[eid]['inputs']['output_value']=[node_id,0]
    result[eid]['inputs']['next_iteration_value']=[node_id,0]
    return result

def publish_candidate(directory,ordinal,total,head,story_start,story_end,frames,wave,rate):
    """Accept already-decoded real AV only. Atomic manifest is the commit marker."""
    directory=Path(directory).resolve(strict=True)
    if not (1<=ordinal<=total<=1000 and 0<=head<=240 and 0<=story_start<story_end and story_end-story_start<=158):
        raise ValueError('Invalid chunk geometry')
    count=story_end-story_start
    if frames.ndim!=4 or len(frames)!=count or frames.shape[-1]!=3 or frames.dtype!=np.uint8:
        raise ValueError('Invalid real video')
    if wave.ndim!=2 or wave.shape[0] not in (1,2) or wave.dtype!=np.float32 or not 8000<=rate<=48000 or not np.isfinite(wave).all():
        raise ValueError('Invalid real audio')
    if wave.shape[1] != round(story_end*rate/FPS)-round(story_start*rate/FPS):
        raise ValueError('Unverified AV length')
    h,w=frames.shape[1:3]
    if h%2 or w%2 or not (16<=h<=2160 and 16<=w<=3840): raise ValueError('Invalid video resolution')
    target=directory/'phoenix-take-previews'
    target.mkdir(exist_ok=True)
    if target.resolve().parent!=directory: raise ValueError('Preview directory escaped job')
    stem=f'take-{ordinal:04d}-{uuid.uuid4().hex}'
    video=target/(stem+'.mp4'); thumb=target/(stem+'.jpg'); manifest=target/(stem+'.json')
    temporary=target/(stem+'.partial.mp4')
    layout='mono' if wave.shape[0]==1 else 'stereo'
    with av.open(str(temporary),'w',format='mp4',options={'movflags':'+faststart'}) as out:
        vs=out.add_stream('libx264',rate=FPS);vs.width=w;vs.height=h;vs.pix_fmt='yuv420p';vs.options={'crf':'23','preset':'veryfast'}
        # Explicit HD color matrix, no color equalization or generated frame.
        vs.codec_context.colorspace=1;vs.codec_context.color_primaries=1;vs.codec_context.color_trc=1
        aus=out.add_stream('aac',rate=rate,layout=layout)
        for index,image in enumerate(frames):
            frame=av.VideoFrame.from_ndarray(image,format='rgb24')
            frame=frame.reformat(format='yuv420p',dst_colorspace='ITU709')
            frame.pts=index;frame.time_base=Fraction(1,FPS)
            out.mux(vs.encode(frame))
        out.mux(vs.encode(None))
        for offset in range(0,wave.shape[1],1024):
            afr=av.AudioFrame.from_ndarray(np.ascontiguousarray(wave[:,offset:offset+1024]),format='fltp',layout=layout)
            afr.sample_rate=rate;afr.pts=offset;afr.time_base=Fraction(1,rate)
            out.mux(aus.encode(afr))
        out.mux(aus.encode(None))
    # Confirm the playable container has both streams and actual decoded picture count.
    with av.open(str(temporary),'r') as inp:
        if len(inp.streams.video)!=1 or len(inp.streams.audio)!=1 or sum(1 for _ in inp.decode(video=0))!=count:
            raise ValueError('Preview validation failed')
    im=Image.fromarray(frames[count//2]); im.thumbnail((320,180))
    temp_thumb=target/(stem+'.partial.jpg');im.save(temp_thumb,format='JPEG',quality=85)
    os.replace(temporary,video);os.replace(temp_thumb,thumb)
    result={'type':'ng-take-preview','ordinal':ordinal,'total':total,'state':'candidate',
            'previewPath':video.name,'thumbnailPath':thumb.name,'sha256':digest(video),
            'thumbnailSha256':digest(thumb),'bytes':video.stat().st_size,'frames':count,
            'fps':FPS,'headFrames':head,'storyStartFrame':story_start,'storyEndFrame':story_end,
            'decoder':'full-vae-local','seamFinalized':False}
    temp_manifest=target/(stem+'.partial.json')
    temp_manifest.write_text(json.dumps(result),encoding='utf8')
    os.replace(temp_manifest,manifest)
    return result
