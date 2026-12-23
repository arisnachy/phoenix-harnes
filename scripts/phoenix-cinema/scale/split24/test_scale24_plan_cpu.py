import os,sys,pathlib,importlib.util,json,tempfile
root=pathlib.Path(__file__).resolve().parents[2]
os.environ['CUDA_VISIBLE_DEVICES']=''
sys.path[:0]=[str(root/'deps'),str(root/'comfy'),str(root/'upstream/tests/ng')]
sys.argv=['probe','--cpu']
from _pack import load_full_pack,module
import nodes,folder_paths
pack=load_full_pack()
for n in ('NGProjectRender','NGResumeChunk','NGChunkConditioning'):nodes.NODE_CLASS_MAPPINGS[n]=pack.NODE_CLASS_MAPPINGS[n]
p=pathlib.Path(__file__).resolve().parent/'__init__.py';spec=importlib.util.spec_from_file_location('phoenix_scale24_test',p,submodule_search_locations=[str(p.parent)]);m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
node=importlib.import_module(spec.name+'.scale24_plan_node').Scale24PlanKeys
f=json.loads((root/'ng-scale-lab'/'synthetic-cpu-plan-fixtures.json').read_text())['24'];ctx=module('ng.core.context').DirectorContext.from_dict(f['preview']['director_context']);continuity=module('ng.core.chunks').ContinuityPlan(mode='video_audio',video_frames=22,audio_frames=module('ng.core.limits').PIN_AUDIO_DEFAULT);proj=module('ng.core.project').plan_project(ctx,4.,continuity,module('ng.adapters.probe').image_size);pk=module('ng.adapters.director_packets');result=pk.DirectorResult(pk.DirectorInputs(['clip',0],['video',0],['audio',0],model_ref2va=['ref',0]),proj,pk.RenderSettings(seed=42,steps=8,sampler_name='euler',scheduler='simple',resume=True,resume_delete_done=False))
with tempfile.TemporaryDirectory(prefix='phoenix-scale24-cpu-') as tmp:
    folder_paths.set_output_directory(tmp);os.environ['PHOENIX_NG_WINDOW_OUTPUT']=tmp;os.environ['PHOENIX_NG_WINDOW_ENABLE']='qualification-only'
    out=json.loads(node.execute(result).args[0]);assert out['state']=='planned-only';records=out['records'];assert len(records)==6
    assert [x['sampledFrames'] for x in records]==[107,124,107,124,107,124]
    assert [x['storyEndFrame'] for x in records]==[107,209,294,396,481,583]
    assert all(x['prompt']==p['prompt'] for x,p in zip(records,f['preview']['chunks']))
    assert all(len(x['upstreamKey'])==32 for x in records)
    assert json.loads((pathlib.Path(tmp)/'plan-keys.json').read_text())==out
print('Actual native planner six global keys, exact prompt/frames and no model load; CPU only.')
