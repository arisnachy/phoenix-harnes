"""Opt-in Comfy nodes for native windows, not installed by this lab."""
import hashlib,io as bytesio,json,os
from pathlib import Path
import importlib,torch,folder_paths
from comfy_api.latest import io,ComfyExtension
from .window_graph import window_graph,final_graph

CHUNK=io.Custom('NG_CHUNK')
RESULT=io.Custom('NG_DIRECTOR_RESULT')

def adapter():
    import nodes
    # Use upstream's own cache identity function and frame validation, never
    # recalculate foreign key formats or guess a previous chunk.
    owner=nodes.NODE_CLASS_MAPPINGS['NGResumeChunk']
    mod=importlib.import_module(owner.__module__)
    return mod.resume,mod.part_settings,importlib.import_module(mod.__package__.rsplit('.',1)[0]+'.adapters.latents')

def owned():
    x=Path(os.environ['PHOENIX_NG_WINDOW_OUTPUT']).resolve(strict=True)
    if os.environ.get('PHOENIX_NG_WINDOW_ENABLE')!='qualification-only' or x!=Path(folder_paths.get_output_directory()).resolve(strict=True):raise ValueError('Window runtime not qualified')
    return x

def cache(job,settings,expected=None):
    base=owned()
    resume,part_settings,latents=adapter()
    key=resume.part_key(job,part_settings(job.compiled.mode,json.loads(settings)))
    path=base/'h3-director-resume'/(key+'.pt')
    if not path.is_file() or path.is_symlink() or path.resolve()!=path or path.stat().st_size>128*1024**2:raise ValueError('Cache not owned or invalid')
    blob=path.read_bytes();sha=hashlib.sha256(blob).hexdigest()
    record={'index':job.index,'upstreamKey':key,'latentSha256':sha,'bytes':len(blob),'sampledFrames':job.chunk.sampled_frames}
    if expected is not None and any(record[k]!=expected.get(k) for k in record):raise ValueError('Cached AV identity changed')
    source=torch.load(bytesio.BytesIO(blob),weights_only=True,map_location='cpu')
    from comfy.nested_tensor import NestedTensor
    latent={'samples':NestedTensor((source['video'],source['audio']))}
    v,a=latents.validate_chunk(latent,job.chunk.sampled_frames,'owned cached AV')
    if not torch.isfinite(v).all() or not torch.isfinite(a).all():raise ValueError('Cached AV not finite')
    return latent,record

class WindowSlice(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGWindowSlice',display_name='PHOENIX Native Window',category='PHOENIX',is_input_list=True,
            inputs=[CHUNK.Input('chunks'),io.Int.Input('first'),io.Int.Input('last')],outputs=[CHUNK.Output(is_output_list=True)])
    @classmethod
    def execute(cls,chunks,first,last):
        first,last=first[0],last[0];owned()
        if len(chunks)!=15 or [x.index for x in chunks]!=list(range(15)) or not 0<=first<last<=15 or last-first>4:raise ValueError('Not exact global project')
        return io.NodeOutput(chunks[first:last])

class CacheLoad(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGCacheLoad',display_name='PHOENIX Verified AV Cache',category='PHOENIX',is_input_list=True,
            inputs=[CHUNK.Input('chunks'),io.String.Input('settings'),io.String.Input('witness'),io.Int.Input('first'),io.Int.Input('last')],outputs=[io.Latent.Output(is_output_list=True)])
    @classmethod
    def execute(cls,chunks,settings,witness,first,last):
        owned();first,last=first[0],last[0]
        w=json.loads(witness[0]) if isinstance(witness[0],str) else witness[0];w=[w] if isinstance(w,dict) else w
        if len(chunks)!=15 or [x.index for x in chunks]!=list(range(15)) or not 0<=first<last<=15 or len(w)!=last-first:raise ValueError('Invalid anchored cache window')
        return io.NodeOutput([cache(j,settings[0],e)[0] for j,e in zip(chunks[first:last],w)])

class WindowResult(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGWindowResult',display_name='PHOENIX Window Candidate',category='PHOENIX',is_input_list=True,
            inputs=[io.Latent.Input('latents'),CHUNK.Input('chunks'),io.String.Input('settings')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,latents,chunks,settings):
        owned()
        if not 1<=len(chunks)<=4 or len(latents)!=len(chunks):raise ValueError('Missing window outputs')
        out=[]
        for job,produced in zip(chunks,latents):
            persisted,record=cache(job,settings[0])
            v,a=produced['samples'].unbind();pv,pa=persisted['samples'].unbind()
            if not torch.equal(v.cpu(),pv) or not torch.equal(a.cpu(),pa):raise ValueError('Cache differs from exact sampler output')
            out.append({**record,'tensorVerified':True})
        result=json.dumps({'state':'candidate-cache','records':out})
        return io.NodeOutput(result,ui={'text':[result]})

class RenderWindow(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGRenderWindow',display_name='PHOENIX Window Render',category='PHOENIX',enable_expand=True,is_output_node=True,
            inputs=[RESULT.Input('sequence'),io.Int.Input('first'),io.Int.Input('last'),io.String.Input('prior')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,sequence,first,last,prior):
        owned()
        import nodes
        prior=json.loads(prior) if prior else None
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,output=window_graph(original.expand,first,last,prior)
        return io.NodeOutput(output,expand=graph)

class FinalCollect(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGFinalCollect',display_name='PHOENIX Stream Final AV',category='PHOENIX',enable_expand=True,
            inputs=[RESULT.Input('sequence'),io.String.Input('witnesses')],outputs=[io.Video.Output()])
    @classmethod
    def execute(cls,sequence,witnesses):
        owned()
        import nodes
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,output=final_graph(original.expand,json.loads(witnesses))
        return io.NodeOutput(output,expand=graph)

class Extension(ComfyExtension):
    async def get_node_list(self):return [WindowSlice,CacheLoad,WindowResult,RenderWindow,FinalCollect]
async def comfy_entrypoint():return Extension()
