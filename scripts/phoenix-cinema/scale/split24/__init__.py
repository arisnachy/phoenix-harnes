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
        if len(chunks) not in (4,6) or [x.index for x in chunks]!=list(range(len(chunks))) or not 0<=first<last<=len(chunks) or last-first!=1:raise ValueError('Not exact global project')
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
        if len(chunks) not in (4,6) or [x.index for x in chunks]!=list(range(len(chunks))) or not 0<=first<last<=len(chunks) or len(w)!=last-first:raise ValueError('Invalid anchored cache window')
        return io.NodeOutput([cache(j,settings[0],e)[0] for j,e in zip(chunks[first:last],w)])

class FreshCache(io.ComfyNode):
    """Never allow an unsealed part from a previous interrupted process to pass."""
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGFreshCache',display_name='PHOENIX New Owned AV Part',category='PHOENIX',
            inputs=[CHUNK.Input('chunk'),io.String.Input('settings'),io.Latent.Input('sampled',lazy=True,optional=True)],outputs=[io.Latent.Output()])
    @classmethod
    def check_lazy_status(cls,chunk,settings,sampled=None):
        job=chunk[0] if isinstance(chunk,list) else chunk
        resume,part_settings,_=adapter();key=resume.part_key(job,part_settings(job.compiled.mode,json.loads(settings)))
        path=owned()/'h3-director-resume'/(key+'.pt')
        if path.exists() or path.with_suffix('.part').exists():raise ValueError('Existing unsealed part; inspect rather than resample')
        return ['sampled'] if sampled is None else []
    @classmethod
    def execute(cls,chunk,settings,sampled=None):
        if sampled is None:raise ValueError('Missing current native AV')
        job=chunk[0] if isinstance(chunk,list) else chunk
        base=owned();resume,part_settings,latents=adapter();key=resume.part_key(job,part_settings(job.compiled.mode,json.loads(settings)))
        v,a=latents.validate_chunk(sampled,job.chunk.sampled_frames,'fresh native AV')
        if not torch.isfinite(v).all() or not torch.isfinite(a).all():raise ValueError('Non-finite fresh native AV')
        folder=base/'h3-director-resume';folder.mkdir(exist_ok=True)
        if folder.resolve()!=folder or folder.is_symlink():raise ValueError('Unowned cache directory')
        path=folder/(key+'.pt');tmp=path.with_suffix('.part')
        if path.exists() or tmp.exists():raise ValueError('Existing unsealed part; inspect rather than overwrite')
        with tmp.open('xb') as f:torch.save({'video':v.detach().cpu(),'audio':a.detach().cpu()},f)
        if path.exists():raise ValueError('Existing cache; refusing overwrite')
        tmp.rename(path)
        return io.NodeOutput(sampled)
class WindowResult(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGWindowResult',display_name='PHOENIX Window Candidate',category='PHOENIX',is_input_list=True,
            inputs=[io.Latent.Input('latents'),CHUNK.Input('chunks'),io.String.Input('settings')],outputs=[io.String.Output()])
    @classmethod
    def execute(cls,latents,chunks,settings):
        owned()
        if len(chunks)!=1 or len(latents)!=len(chunks):raise ValueError('Missing window outputs')
        out=[]
        for job,produced in zip(chunks,latents):
            persisted,record=cache(job,settings[0])
            v,a=produced['samples'].unbind();pv,pa=persisted['samples'].unbind()
            if not torch.equal(v.cpu(),pv) or not torch.equal(a.cpu(),pa):raise ValueError('Cache differs from exact sampler output')
            out.append({**record,'tensorVerified':True})
        result=json.dumps({'state':'candidate-cache','records':out})
        with (owned()/('window-receipt-'+str(chunks[0].index)+'.json')).open('x',encoding='utf-8') as f:f.write(result)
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
        if sequence.project.places:raise ValueError('Place memory is not yet qualified across process boundaries')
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
        if sequence.project.places:raise ValueError('Place memory is not yet qualified across process boundaries')
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph,output=final_graph(original.expand,json.loads(witnesses))
        return io.NodeOutput(output,expand=graph)

class Extension(ComfyExtension):
    async def get_node_list(self):
        from .condition_nodes import ConditionExport,ConditionImport,EncoderPhase,SamplerPhase
        from .scale24_plan_node import Scale24PlanKeys
        return [WindowSlice,CacheLoad,FreshCache,WindowResult,RenderWindow,FinalCollect,ConditionExport,ConditionImport,EncoderPhase,SamplerPhase,Scale24PlanKeys]
async def comfy_entrypoint():return Extension()
