"""Independent explicit streaming qualification adapter, never installed automatically."""
import os,json,hashlib,io as bytesio,importlib
from pathlib import Path
from comfy_api.latest import io,ComfyExtension
from .stream_graph import stream_graph,cached_stream_graph

class StreamProject(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGStreamingProjectRender',display_name='PHOENIX Streaming NG Qualification',category='PHOENIX',enable_expand=True,
                         inputs=[io.Custom('NG_DIRECTOR_RESULT').Input('sequence')],outputs=[io.Video.Output()])
    @classmethod
    def execute(cls,sequence):
        import folder_paths,nodes
        output=Path(os.environ['PHOENIX_NG_STREAM_OUTPUT']).resolve(strict=True)
        if os.environ.get('PHOENIX_NG_STREAM_ENABLE')!='qualification-only' or output!=Path(folder_paths.get_output_directory()).resolve(strict=True):
            raise ValueError('Streaming qualification not enabled')
        # Reuse the separately qualified per-take preview wrapper.
        original=nodes.NODE_CLASS_MAPPINGS['PHOENIXNGProjectRender'].execute(sequence)
        graph,video=stream_graph(original.expand)
        return io.NodeOutput(video,expand=graph)
def owned_cache():
    import folder_paths
    output=Path(os.environ['PHOENIX_NG_STREAM_OUTPUT']).resolve(strict=True)
    if os.environ.get('PHOENIX_NG_STREAM_ENABLE')!='qualification-only' or output!=Path(folder_paths.get_output_directory()).resolve(strict=True):
        raise ValueError('Streaming qualification not enabled')
    return output

class CachedLatents16(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGCacheLoad16',display_name='PHOENIX Exact 16s AV Cache',category='PHOENIX',is_input_list=True,
            inputs=[io.Custom('NG_CHUNK').Input('chunks'),io.String.Input('settings'),io.String.Input('witnesses')],
            outputs=[io.Latent.Output(is_output_list=True)])
    @classmethod
    def execute(cls,chunks,settings,witnesses):
        import torch,nodes
        from comfy.nested_tensor import NestedTensor
        output=owned_cache()
        mod=importlib.import_module(nodes.NODE_CLASS_MAPPINGS['NGResumeChunk'].__module__)
        latents=importlib.import_module(mod.__package__.rsplit('.',1)[0]+'.adapters.latents')
        witnesses=json.loads(witnesses[0]);settings=json.loads(settings[0])
        if len(chunks)!=4 or [x.index for x in chunks]!=list(range(4)) or len(witnesses)!=4:raise ValueError('Wrong global 16s plan')
        all_latents=[]
        for job,w in zip(chunks,witnesses):
            key=mod.resume.part_key(job,mod.part_settings(job.compiled.mode,settings))
            p=output/'h3-director-resume'/(key+'.pt')
            if not p.is_file() or p.is_symlink() or p.resolve()!=p or p.stat().st_size>128*1024**2:raise ValueError('Cache not owned')
            blob=p.read_bytes()
            if w.get('index')!=job.index or w.get('upstreamKey')!=key or w.get('latentSha256')!=hashlib.sha256(blob).hexdigest() or w.get('bytes')!=len(blob) or w.get('sampledFrames')!=job.chunk.sampled_frames:
                raise ValueError('Exact AV cache identity changed')
            src=torch.load(bytesio.BytesIO(blob),weights_only=True,map_location='cpu')
            latent={'samples':NestedTensor((src['video'],src['audio']))}
            v,a=latents.validate_chunk(latent,job.chunk.sampled_frames,'cached AV')
            if not torch.isfinite(v).all() or not torch.isfinite(a).all():raise ValueError('Non-finite cached AV')
            all_latents.append(latent)
        return io.NodeOutput(all_latents)

class CachedStream16(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGCachedStream16',display_name='PHOENIX Cached 16s Streaming Proof',category='PHOENIX',enable_expand=True,
            inputs=[io.Custom('NG_DIRECTOR_RESULT').Input('sequence'),io.String.Input('witnesses')],outputs=[io.Video.Output()])
    @classmethod
    def execute(cls,sequence,witnesses):
        import nodes
        owned_cache()
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,video=cached_stream_graph(original.expand,json.loads(witnesses))
        return io.NodeOutput(video,expand=graph)

class Extension(ComfyExtension):
    async def get_node_list(self):return [StreamProject,CachedLatents16,CachedStream16]
async def comfy_entrypoint():return Extension()
