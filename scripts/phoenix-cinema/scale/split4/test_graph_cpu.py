import os,sys,pathlib,importlib.util,copy
root=pathlib.Path(__file__).resolve().parent.parent
os.environ['CUDA_VISIBLE_DEVICES']=''
sys.path[:0]=[str(root/'deps'),str(root/'comfy'),str(root/'upstream/tests/ng'),str(root/'ng-split-process-lab')]
sys.argv=['probe','--cpu']
from _pack import load_full_pack
from window_graph import window_graph,final_graph,one
pack=load_full_pack()
o=pack.NODE_CLASS_MAPPINGS['NGRenderSequence'].execute(chunks=['plan',0],clip=['clip',0],vae=['video',0],audio_vae=['audio',0],model_ref2va=['ref',0],seed=42,steps=8,sampler_name='euler',scheduler='simple',shift_video=12.,shift_audio=3.)
original=copy.deepcopy(o.expand)
witness={'index':3,'upstreamKey':'a'*32,'latentSha256':'b'*64,'bytes':1024,'sampledFrames':124}
g,out=window_graph(o.expand,4,5,witness)
sid,start=one(g,'StartLoop')
assert start['inputs']['initial_iteration_value']==[one(g,'PHOENIXNGCacheLoad')[0],0]
assert start['inputs']['mode.list']==[one(g,'PHOENIXNGWindowSlice')[0],0]
assert one(g,'NGChunkConditioning')[1]['inputs']['previous']==[sid,4]
assert one(g,'NGChunkNoise')[1]['inputs']==one(original,'NGChunkNoise')[1]['inputs']
assert one(g,'PHOENIXNGFreshCache')[1]['inputs']==one(original,'NGResumeChunk')[1]['inputs']
assert o.expand==original
f,output=final_graph(original,[{'index':i} for i in range(6)])
assert [v['class_type'] for v in f.values()]==['PHOENIXNGCacheLoad','NGCollectVideo']
assert f[output[0]]['inputs']['vae']==['video',0] and f[output[0]]['inputs']['audio_vae']==['audio',0]
p=root/'ng-split-process-lab/__init__.py';spec=importlib.util.spec_from_file_location('phoenix_window_test',p,submodule_search_locations=[str(p.parent)]);m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
for c in (m.WindowSlice,m.CacheLoad,m.FreshCache,m.WindowResult,m.RenderWindow,m.FinalCollect):print(c.GET_SCHEMA().node_id)
print('Actual qualified NG expansion transformed and validated in CPU-only mode; no render')
