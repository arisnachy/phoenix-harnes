"""Replace all-frame NG collector with upstream streaming collector in an owned graph.
No upstream implementation source copied."""
import copy

def one(g,name):
    matches=[(k,v) for k,v in g.items() if v.get('class_type')==name]
    if len(matches)!=1:raise ValueError('Expected single graph node '+name)
    return matches[0]

def stream_graph(source):
    g=copy.deepcopy(source)
    sid,start=one(g,'StartLoop');eid,end=one(g,'EndLoop')
    cid,collect=one(g,'NGCollect');vid,video=one(g,'CreateVideo')
    if collect['inputs']['latents']!=[eid,0] or video['inputs']['images']!=[cid,0] or video['inputs']['audio']!=[cid,1] or start['inputs']['mode.list']!=collect['inputs']['chunks']:
        raise ValueError('Unexpected graph identity')
    if collect['inputs'].get('resume_settings'):raise ValueError('Cannot discard retained cache')
    g[cid]={'class_type':'NGCollectVideo','inputs':{k:collect['inputs'][k] for k in ('latents','chunks','vae','audio_vae')}}
    if 'smooth_source_join' in collect['inputs']:g[cid]['inputs']['smooth_source_join']=collect['inputs']['smooth_source_join']
    del g[vid]
    from comfy_execution.validation import validate_loops
    validate_loops(g,[cid],g.keys(),[sid],[eid])
    return g,[cid,0]

def cached_stream_graph(source,witnesses):
    """Re-collect exactly four cached parts; graph contains no sampler or DiT."""
    import json
    g=copy.deepcopy(source)
    sid,start=one(g,'StartLoop');_,resume=one(g,'NGResumeChunk');cid,collect=one(g,'NGCollect')
    jobs=start['inputs']['mode.list']
    if collect['inputs']['chunks']!=jobs or not isinstance(witnesses,list) or len(witnesses)!=4 or [x.get('index') for x in witnesses]!=list(range(4)):raise ValueError('Missing exact 16s cache witnesses')
    out={k:v for k,v in g.items() if v.get('class_type')=='NGProjectChunks'}
    lid=cid+'_phoenix_cached_16';oid=cid+'_phoenix_stream_16'
    out[lid]={'class_type':'PHOENIXNGCacheLoad16','inputs':{'chunks':jobs,'settings':resume['inputs']['settings'],'witnesses':json.dumps(witnesses)}}
    out[oid]={'class_type':'NGCollectVideo','inputs':{'latents':[lid,0],'chunks':jobs,'vae':collect['inputs']['vae'],'audio_vae':collect['inputs']['audio_vae']}}
    if 'smooth_source_join' in collect['inputs']:out[oid]['inputs']['smooth_source_join']=collect['inputs']['smooth_source_join']
    return out,[oid,0]
