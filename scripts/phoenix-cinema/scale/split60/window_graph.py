"""Independent graph transformer using public NG/Comfy node interfaces."""
import copy,json

def one(graph,name):
    matches=[(k,v) for k,v in graph.items() if v.get('class_type')==name]
    if len(matches)!=1:raise ValueError('Ambiguous expected graph node: '+name)
    return matches[0]

def window_graph(graph,first,last,prior):
    """Global project jobs are sliced; global ChunkJob.index never resets."""
    if type(first)!=int or type(last)!=int or not 0<=first<last<=15 or last-first!=1:raise ValueError('Window range')
    if (first==0 and prior is not None) or (first>0 and not isinstance(prior,dict)):raise ValueError('Previous witness missing')
    g=copy.deepcopy(graph)
    sid,start=one(g,'StartLoop');eid,end=one(g,'EndLoop');rid,resume=one(g,'NGResumeChunk')
    cid,collect=one(g,'NGCollect');vid,video=one(g,'CreateVideo')
    global_jobs=start['inputs']['mode.list']
    if collect['inputs']['chunks']!=global_jobs or resume['inputs']['chunk']!=[sid,3]:raise ValueError('Project identity changed')
    settings=resume['inputs']['settings']
    sliceid=sid+'_phoenix_window'
    g[sliceid]={'class_type':'PHOENIXNG60WindowSlice','inputs':{'chunks':global_jobs,'first':first,'last':last}}
    start['inputs']['mode.list']=[sliceid,0]
    if first:
        if prior.get('index')!=first-1:raise ValueError('Wrong previous native index')
        lid=sid+'_phoenix_previous'
        g[lid]={'class_type':'PHOENIXNG60CacheLoad','inputs':{'chunks':global_jobs,'settings':settings,'witness':json.dumps(prior),'first':first-1,'last':first}}
        start['inputs']['initial_iteration_value']=[lid,0]
    # Preserve native sampler and EndLoop. Fresh cache must not auto-reuse an unsealed part.
    resume['class_type']='PHOENIXNG60FreshCache'
    del g[cid],g[vid]
    oid=eid+'_phoenix_window_result'
    g[oid]={'class_type':'PHOENIXNG60WindowResult','inputs':{'latents':[eid,0],'chunks':[sliceid,0],'settings':settings}}
    from comfy_execution.validation import validate_loops
    validate_loops(g,[oid],g.keys(),[sid],[eid])
    return g,[oid,0]

def final_graph(graph,witnesses):
    """All exact cached global parts are jointly decoded by official streaming collector."""
    g=copy.deepcopy(graph)
    sid,start=one(g,'StartLoop');_,resume=one(g,'NGResumeChunk')
    cid,collect=one(g,'NGCollect');_,video=one(g,'CreateVideo')
    global_jobs=start['inputs']['mode.list']
    if collect['inputs']['chunks']!=global_jobs or not isinstance(witnesses,list) or len(witnesses)!=15 or [x.get('index') for x in witnesses]!=list(range(len(witnesses))):raise ValueError('Whole verified native window cache required')
    # Retain only external/global project chunk planner node if graph owns it.
    out={k:v for k,v in g.items() if v.get('class_type')=='NGProjectChunks'}
    lid=cid+'_phoenix_all_latents';oid=cid+'_phoenix_streaming'
    out[lid]={'class_type':'PHOENIXNG60CacheLoad','inputs':{'chunks':global_jobs,'settings':resume['inputs']['settings'],'witness':json.dumps(witnesses),'first':0,'last':len(witnesses)}}
    out[oid]={'class_type':'NGCollectVideo','inputs':{'latents':[lid,0],'chunks':global_jobs,'vae':collect['inputs']['vae'],'audio_vae':collect['inputs']['audio_vae']}}
    return out,[oid,0]
