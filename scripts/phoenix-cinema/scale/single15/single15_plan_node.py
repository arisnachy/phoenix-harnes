"""Model-free global key admission for a single 362-frame native NG sequence."""
import json,importlib
from comfy_api.latest import io
from . import owned,adapter
from .window_graph import one,final_graph
from .condition_graph import encoder_graph,sampler_graph
RESULT=io.Custom('NG_DIRECTOR_RESULT')
class Single15PlanKeys(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG15Single15PlanKeys',display_name='PHOENIX 15s native keys',category='PHOENIX',is_output_node=True,
            inputs=[RESULT.Input('sequence')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,sequence):
        import nodes
        base=owned();project=sequence.project
        if project.places or sequence.settings.turbo or sequence.settings.spectrum or sequence.inputs.model_patch is not None:raise ValueError('Unsupported scale qualification mode')
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        _,resume_node=one(original.expand,'NGResumeChunk');settings=resume_node['inputs']['settings']
        resume,part_settings,_=adapter()
        module=importlib.import_module(resume.__package__.rsplit('.',1)[0]+'.core.project')
        jobs=module.jobs(project)
        if len(jobs)!=1 or [j.index for j in jobs]!=list(range(1)):raise ValueError('Expected one global native job')
        records=[]
        for j in jobs:
            if j.chunk.sampled_frames!=362 or j.chunk.head_frames!=0 or j.chunk.story_start_f!=0 or j.chunk.story_end_f!=362 or j.compiled.mode!='ref2va' or j.compiled.of_kind('lock') or j.chunk.continuation_id:raise ValueError('Unsupported audio/control continuity')
            records.append({'index':j.index,'upstreamKey':resume.part_key(j,part_settings(j.compiled.mode,json.loads(settings))),'sampledFrames':j.chunk.sampled_frames,'storyStartFrame':j.chunk.story_start_f,'storyEndFrame':j.chunk.story_end_f,'headFrames':j.chunk.head_frames,'prompt':j.compiled.prompt})
        # Structural expansion only: placeholder digests are deliberately not a receipt or model evidence.
        r=records[0]; provisional={'profileSha':'0'*64,'assetProofSha':'1'*64,'graphSha':'2'*64,'index':0,'upstreamKey':r['upstreamKey'],'previousLatentSha':None,'sampledFrames':362}
        path=r['upstreamKey']+'.safetensors'
        e,_=encoder_graph(original.expand,0,None,provisional,path)
        s,_=sampler_graph(original.expand,0,None,provisional,path,{'binding':provisional,'sha256':'3'*64,'bytes':1})
        c,_=final_graph(original.expand,[{'index':0,'upstreamKey':r['upstreamKey'],'latentSha256':'4'*64,'bytes':1,'sampledFrames':362}])
        result=json.dumps({'state':'planned-only','records':records,'settings':json.loads(settings),'graphProof':{'encoderClasses':sorted(n['class_type'] for n in e.values()),'samplerClasses':sorted(n['class_type'] for n in s.values()),'collectorClasses':sorted(n['class_type'] for n in c.values())}})
        with (base/'plan-keys.json').open('x',encoding='utf-8') as f:f.write(result)
        return io.NodeOutput(result,ui={'text':[result]})
