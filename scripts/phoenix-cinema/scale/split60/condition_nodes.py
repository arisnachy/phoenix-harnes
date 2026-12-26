"""Model-free packet boundary around exact upstream build_chunk and model shift.
Lab only; host must pin physical assets and own sequential process execution.
"""
import json,importlib,os,re
from pathlib import Path
from comfy_api.latest import io
from . import owned,adapter
from .condition_packet import store,load,binding_valid
from .condition_graph import encoder_graph,sampler_graph
CHUNK=io.Custom('NG_CHUNK');RESULT=io.Custom('NG_DIRECTOR_RESULT')
def admitted(job,settings,binding,path):
    binding_valid(binding);root=owned();p=root/'conditions'
    if not p.is_dir() or p.resolve()!=p:raise ValueError('Unowned condition directory')
    if path!=binding['upstreamKey']+'.safetensors':raise ValueError('Condition path not bound')
    resume,part_settings,_=adapter();k=resume.part_key(job,part_settings(job.compiled.mode,json.loads(settings)))
    if k!=binding['upstreamKey'] or job.index!=binding['index'] or job.chunk.sampled_frames!=binding['sampledFrames'] or job.compiled.mode!='ref2va' or job.project.places or job.compiled.of_kind('lock') or job.chunk.continuation_id:raise ValueError('Unsupported or changed native plan')
    if os.environ.get('PHOENIX_NG_CONDITION_PROFILE_SHA')!=binding['profileSha'] or os.environ.get('PHOENIX_NG_CONDITION_GRAPH_SHA')!=binding['graphSha'] or os.environ.get('PHOENIX_NG_CONDITION_ASSET_SHA')!=binding['assetProofSha']:raise ValueError('Physical source witness missing')
    return p/path

def upstream():
    import nodes
    return importlib.import_module(nodes.NODE_CLASS_MAPPINGS['NGChunkConditioning'].__module__)

class ConditionExport(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG60ConditionExport',display_name='PHOENIX Exact Encoder Packet',category='PHOENIX',is_output_node=True,
            inputs=[CHUNK.Input('chunk'),io.Clip.Input('clip'),io.Vae.Input('vae'),io.Vae.Input('audio_vae'),io.String.Input('ref_image_size'),io.String.Input('resize_method'),io.String.Input('settings'),io.String.Input('binding'),io.String.Input('path'),io.Latent.Input('previous',optional=True)],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,chunk,clip,vae,audio_vae,ref_image_size,resize_method,settings,binding,path,previous=None):
        job=chunk[0] if isinstance(chunk,list) else chunk;b=json.loads(binding);target=admitted(job,settings,b,path)
        if target.exists():raise ValueError('Existing encoder packet; inspect rather than overwrite')
        mod=upstream()
        if job.chunk.head_frames:
            if previous is None:raise ValueError('Missing previous AV latent')
            mod.latents.validate_chunk(previous,job.project.plan.chunks[job.index-1].sampled_frames,'Previous chunk')
        built=mod.chunk_builder.build_chunk(job,clip,vae,audio_vae=audio_vae,previous=previous,ref_image_size=ref_image_size,mm=mod.core(),resize_method=resize_method)
        result=store(target,built.positive,built.latent,b);s=json.dumps(result)
        with target.with_suffix('.json').open('x',encoding='utf-8') as f:f.write(s)
        return io.NodeOutput(s,ui={'text':[s]})

class ConditionImport(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG60ConditionImport',display_name='PHOENIX Exact DiT Conditioning',category='PHOENIX',
            inputs=[CHUNK.Input('chunk'),io.Model.Input('model_ref2va'),io.Float.Input('shift_video'),io.Float.Input('shift_audio'),io.String.Input('settings'),io.String.Input('binding'),io.String.Input('path'),io.String.Input('witness')],outputs=[io.Model.Output(),io.Conditioning.Output(),io.Latent.Output(),io.String.Output()])
    @classmethod
    def execute(cls,chunk,model_ref2va,shift_video,shift_audio,settings,binding,path,witness):
        job=chunk[0] if isinstance(chunk,list) else chunk;b=json.loads(binding);target=admitted(job,settings,b,path)
        positive,latent=load(target,json.loads(witness),b,restore_cuda=True)
        mod=upstream();mod.latents.validate_chunk(latent,job.chunk.sampled_frames,'Imported AV')
        shifted=mod.core().MiniMaxH3SigmaShift.execute(model=model_ref2va,shift_video=float(shift_video),shift_audio=float(shift_audio))
        model=getattr(shifted,'args',shifted)[0]
        return io.NodeOutput(model,positive,latent,job.compiled.prompt)

class EncoderPhase(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG60EncoderPhase',display_name='PHOENIX Independent Encoder',category='PHOENIX',enable_expand=True,is_output_node=True,
            inputs=[RESULT.Input('sequence'),io.Int.Input('index'),io.String.Input('prior'),io.String.Input('binding'),io.String.Input('path')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,sequence,index,prior,binding,path):
        owned();import nodes
        if sequence.project.places:raise ValueError('Place reference unsupported across processes')
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,out=encoder_graph(original.expand,index,json.loads(prior) if prior else None,json.loads(binding),path)
        return io.NodeOutput(out,expand=graph)
class SamplerPhase(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNG60SamplerPhase',display_name='PHOENIX Independent DiT',category='PHOENIX',enable_expand=True,is_output_node=True,
            inputs=[RESULT.Input('sequence'),io.Int.Input('index'),io.String.Input('prior'),io.String.Input('binding'),io.String.Input('path'),io.String.Input('witness')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,sequence,index,prior,binding,path,witness):
        owned();import nodes
        if sequence.project.places:raise ValueError('Place reference unsupported across processes')
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,out=sampler_graph(original.expand,index,json.loads(prior) if prior else None,json.loads(binding),path,json.loads(witness))
        return io.NodeOutput(out,expand=graph)
