import os,sys,pathlib,importlib.util,copy,json
root=pathlib.Path(__file__).resolve().parent.parent
os.environ['CUDA_VISIBLE_DEVICES']=''
sys.path[:0]=[str(root/'deps'),str(root/'comfy'),str(root/'upstream/tests/ng')]
sys.argv=['probe','--cpu']
from _pack import load_full_pack,module
pack=load_full_pack();p=pathlib.Path(__file__).resolve().parent/'__init__.py';spec=importlib.util.spec_from_file_location('phoenix_condition_test',p,submodule_search_locations=[str(p.parent)]);m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
graphmod=importlib.import_module(spec.name+'.condition_graph');nodemod=importlib.import_module(spec.name+'.condition_nodes')
original,_=module('ng.adapters.render_graph').render_sequence({'chunks':['plan',0],'clip':['clip',0],'vae':['video',0],'audio_vae':['audio',0],'model_ref2va':['ref',0],'preview':True}, {'seed':42,'steps':8,'sampler_name':'euler','scheduler':'simple','shift_video':12.,'shift_audio':3.,'resume':True,'resume_delete_done':False})
snapshot=copy.deepcopy(original);H='a'*64;K='b'*32
binding={'profileSha':H,'graphSha':H,'assetProofSha':H,'index':3,'upstreamKey':K,'previousLatentSha':H,'sampledFrames':124};prior={'index':2,'upstreamKey':'c'*32,'latentSha256':H,'bytes':1024,'sampledFrames':107};witness={'sha256':H,'bytes':100,'binding':binding}
encoder,out=graphmod.encoder_graph(original,3,prior,binding,K+'.safetensors')
assert encoder[out[0]]['class_type']=='PHOENIXNGConditionExport'
assert encoder[out[0]]['inputs']['clip']==['clip',0] and encoder[out[0]]['inputs']['vae']==['video',0]
assert encoder[out[0]]['inputs']['previous'][0] in encoder
assert not any(v['class_type'] in ('NGChunkConditioning','SamplerCustomAdvanced','NGCollectVideo') for v in encoder.values())
sampler,out=graphmod.sampler_graph(original,3,prior,binding,K+'.safetensors',witness)
one=graphmod.one;imp=one(sampler,'PHOENIXNGConditionImport')[1]
assert imp['inputs']['model_ref2va']==['ref',0]
assert not any(k in imp['inputs'] for k in ('clip','vae','audio_vae','previous'))
assert one(sampler,'NGH3Preview')[1]==one(original,'NGH3Preview')[1]
assert one(sampler,'NGChunkNoise')[1]['inputs']==one(original,'NGChunkNoise')[1]['inputs']
assert one(sampler,'NGChunkSampling')[1]['inputs']==one(original,'NGChunkSampling')[1]['inputs']
assert one(sampler,'SamplerCustomAdvanced')[1]['inputs']==one(original,'SamplerCustomAdvanced')[1]['inputs']
assert not any(v['class_type'] in ('NGPlaceStill','NGCollect','NGCollectVideo','NGChunkConditioning') for v in sampler.values())
assert not any(v in (['clip',0],['video',0],['audio',0]) for n in sampler.values() for v in n['inputs'].values())
# Production expansion includes an inert NGH3Preview; a real decoder must fail closed.
import folder_paths
from unittest.mock import patch
with patch.object(folder_paths,'get_filename_list',return_value=['taeh3-test.safetensors']):
    try:graphmod.sampler_graph(original,3,prior,binding,K+'.safetensors',witness)
    except ValueError as e:assert 'Active preview VAE' in str(e)
    else:raise AssertionError('Active preview decoder incorrectly accepted')
assert original==snapshot
for node in (nodemod.ConditionExport,nodemod.ConditionImport,nodemod.EncoderPhase,nodemod.SamplerPhase):print(node.GET_SCHEMA().node_id)
print('CPU graph proof: exact native seed/scheduler/sampler wires unchanged, encoder no diffusion, sampler no clip/VAEs; runtime model execution not yet verified')