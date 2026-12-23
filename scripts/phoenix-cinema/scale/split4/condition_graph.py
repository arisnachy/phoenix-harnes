"""Structural split of exact native graph. Does not execute any models."""
import copy,json
from .window_graph import one,window_graph

def encoder_graph(source,index,prior,binding,path):
    original=copy.deepcopy(source)
    sid,start=one(original,'StartLoop');_,resume=one(original,'NGResumeChunk');_,cond=one(original,'NGChunkConditioning')
    global_jobs=start['inputs']['mode.list']; settings=resume['inputs']['settings']
    if cond['inputs']['chunk']!=[sid,3] or cond['inputs']['previous']!=[sid,4]:raise ValueError('Unexpected native conditioning')
    graph={k:v for k,v in original.items() if v.get('class_type')=='NGProjectChunks'}
    sid='phoenix_encode_slice';graph[sid]={'class_type':'PHOENIXNGWindowSlice','inputs':{'chunks':global_jobs,'first':index,'last':index+1}}
    eid='phoenix_encode_packet';inputs={k:cond['inputs'][k] for k in ('clip','vae','audio_vae','ref_image_size','resize_method')};inputs.update(chunk=[sid,0],settings=settings,binding=json.dumps(binding),path=path)
    if index:
        if prior.get('index')!=index-1 or prior['latentSha256']!=binding['previousLatentSha']:raise ValueError('Wrong predecessor')
        lid='phoenix_encode_previous';graph[lid]={'class_type':'PHOENIXNGCacheLoad','inputs':{'chunks':global_jobs,'settings':settings,'witness':json.dumps(prior),'first':index-1,'last':index}}
        inputs['previous']=[lid,0]
    graph[eid]={'class_type':'PHOENIXNGConditionExport','inputs':inputs}
    return graph,[eid,0]

def sampler_graph(source,index,prior,binding,path,witness):
    g,result=window_graph(source,index,index+1,prior)
    sid,start=one(g,'StartLoop');cid,cond=one(g,'NGChunkConditioning');pid,place=one(g,'NGPlaceStill');eid,end=one(g,'EndLoop')
    _,cache=one(g,'PHOENIXNGFreshCache')
    if end['inputs']['output_value']!=[pid,0] or end['inputs']['next_iteration_value']!=[pid,0] or place['inputs']['sampled']!=[one(g,'PHOENIXNGFreshCache')[0],0]:raise ValueError('Unexpected native post sampler graph')
    inputs={k:cond['inputs'][k] for k in ('chunk','model_ref2va','shift_video','shift_audio')};inputs.update(settings=cache['inputs']['settings'],binding=json.dumps(binding),path=path,witness=json.dumps(witness))
    g[cid]={'class_type':'PHOENIXNGConditionImport','inputs':inputs}
    # Place indices and audio locks are forbidden by the stage admission. The
    # original NGPlaceStill otherwise is a no-op yet would force a VAE load.
    end['inputs']['output_value']=place['inputs']['sampled'];end['inputs']['next_iteration_value']=place['inputs']['sampled'];del g[pid]
    if index:
        lid,_=one(g,'PHOENIXNGCacheLoad');del g[lid];del start['inputs']['initial_iteration_value']
    for node in g.values():
        if node.get('class_type') in ('NGH3Preview','NGControlChunk','NGTurboLora'):raise ValueError('Unsupported non-baseline graph')
    from comfy_execution.validation import validate_loops
    validate_loops(g,[result[0]],g.keys(),[sid],[eid]);return g,result