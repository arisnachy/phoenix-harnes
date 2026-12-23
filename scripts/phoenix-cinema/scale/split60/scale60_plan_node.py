"""Model-free global key admission for a 15-part native NG sequence."""
import json,importlib
from comfy_api.latest import io
from . import owned,adapter
from .window_graph import one
RESULT=io.Custom('NG_DIRECTOR_RESULT')
class Scale60PlanKeys(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG60Scale60PlanKeys',display_name='PHOENIX 60s native keys',category='PHOENIX',is_output_node=True,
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
        if len(jobs)!=15 or [j.index for j in jobs]!=list(range(15)):raise ValueError('Expected 15 global native jobs')
        records=[]
        for j in jobs:
            if j.compiled.mode!='ref2va' or j.compiled.of_kind('lock') or j.chunk.continuation_id:raise ValueError('Unsupported audio/control continuity')
            records.append({'index':j.index,'upstreamKey':resume.part_key(j,part_settings(j.compiled.mode,json.loads(settings))),'sampledFrames':j.chunk.sampled_frames,'storyStartFrame':j.chunk.story_start_f,'storyEndFrame':j.chunk.story_end_f,'headFrames':j.chunk.head_frames,'prompt':j.compiled.prompt})
        result=json.dumps({'state':'planned-only','records':records,'settings':json.loads(settings)})
        with (base/'plan-keys.json').open('x',encoding='utf-8') as f:f.write(result)
        return io.NodeOutput(result,ui={'text':[result]})
