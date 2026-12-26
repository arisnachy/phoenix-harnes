"""Own exact-key lazy guard for final native-part repair. No upstream source copied."""
import os,json,hashlib,io as bytesio,importlib,copy
from pathlib import Path
import torch
from comfy_api.latest import io,ComfyExtension

def owned():
    import folder_paths
    path=Path(os.environ['PHOENIX_NG_RETAKE_OUTPUT']).resolve(strict=True)
    if os.environ.get('PHOENIX_NG_RETAKE_ENABLE')!='qualification-only' or path!=Path(folder_paths.get_output_directory()).resolve(strict=True):
        raise ValueError('Retake qualification not enabled')
    return path

def upstream():
    import nodes
    mod=importlib.import_module(nodes.NODE_CLASS_MAPPINGS['NGResumeChunk'].__module__)
    latents=importlib.import_module(mod.__package__.rsplit('.',1)[0]+'.adapters.latents')
    return mod,latents

def exact_key(job,settings):
    mod,_=upstream()
    return mod.resume.part_key(job,mod.part_settings(job.compiled.mode,json.loads(settings)))

def read_exact(job,key,witness):
    root=owned()
    path=root/'h3-director-resume'/(key+'.pt')
    if not path.is_file() or path.is_symlink() or path.resolve()!=path or path.stat().st_size>128*1024**2:raise ValueError('Original prefix cache missing')
    blob=path.read_bytes()
    if witness.get('index')!=job.index or witness.get('upstreamKey')!=key or witness.get('latentSha256')!=hashlib.sha256(blob).hexdigest() or witness.get('bytes')!=len(blob) or witness.get('sampledFrames')!=job.chunk.sampled_frames:raise ValueError('Prefix cache identity mismatch')
    from comfy.nested_tensor import NestedTensor
    d=torch.load(bytesio.BytesIO(blob),weights_only=True,map_location='cpu')
    latent={'samples':NestedTensor((d['video'],d['audio']))}
    _,latents=upstream()
    v,a=latents.validate_chunk(latent,job.chunk.sampled_frames,'exact original AV prefix')
    if not torch.isfinite(v).all() or not torch.isfinite(a).all():raise ValueError('Invalid preserved AV')
    return latent

def check_job(chunk,settings,proof):
    job=chunk[0] if isinstance(chunk,list) else chunk
    p=json.loads(proof)
    if len(job.project.plan.chunks)!=4 or not 0<=job.index<4 or len(p['keys'])!=4 or len(p['witnesses'])!=4:raise ValueError('Wrong global project')
    key=exact_key(job,settings)
    if key!=p['keys'][job.index]:raise ValueError('Actual plan/cache key differs from proof')
    if job.index<3:
        # Check all three prefix entries before admitting the sole sampler, so a
        # changed prefix hash cannot silently regenerate.
        expected=p['witnesses'][job.index]
        if key!=expected['upstreamKey']:raise ValueError('Prefix identity changed')
        return job,key,expected
    if key==p['witnesses'][3]['upstreamKey']:raise ValueError('Correction did not produce distinct fourth key')
    if (owned()/'h3-director-resume'/(key+'.pt')).exists():raise ValueError('New fourth candidate already exists; review rather than rerender')
    return job,key,None

class PrefixGuard(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGRetakePrefixGuard',display_name='PHOENIX Exact Native Prefix Guard',category='PHOENIX',
                         inputs=[io.Custom('NG_CHUNK').Input('chunk'),io.String.Input('settings'),io.String.Input('proof'),
                                 io.Latent.Input('sampled',lazy=True,optional=True)],outputs=[io.Latent.Output()])
    @classmethod
    def check_lazy_status(cls,chunk,settings,proof,sampled=None):
        job,key,w=check_job(chunk,settings,proof)
        if w is not None:
            read_exact(job,key,w)
            return []  # Never request SamplerCustomAdvanced for prefix.
        return ['sampled'] if sampled is None else []
    @classmethod
    def execute(cls,chunk,settings,proof,sampled=None):
        job,key,w=check_job(chunk,settings,proof)
        if w is not None:
            print(f'[PHOENIX retake] reused native part {job.index+1}/4: {key}',flush=True)
            return io.NodeOutput(read_exact(job,key,w))
        if sampled is None:raise ValueError('Missing new fourth AV latent')
        _,latents=upstream()
        v,a=latents.validate_chunk(sampled,job.chunk.sampled_frames,'new fourth AV')
        if not torch.isfinite(v).all() or not torch.isfinite(a).all():raise ValueError('Invalid new AV')
        path=owned()/'h3-director-resume'/(key+'.pt')
        # Exclusive write. Never replace original files, never prune.
        tmp=path.with_suffix('.part')
        if tmp.exists() or path.exists():raise ValueError('Retake cache exists')
        with tmp.open('xb') as f:torch.save({'video':v.detach().cpu(),'audio':a.detach().cpu()},f)
        if path.exists():raise ValueError('Retake cache changed')
        tmp.rename(path)
        print(f'[PHOENIX retake] sampled native part 4/4: {key}',flush=True)
        return io.NodeOutput(sampled)

def guard_graph(graph,proof):
    g=copy.deepcopy(graph)
    nodes=[(k,v) for k,v in g.items() if v.get('class_type')=='NGResumeChunk']
    if len(nodes)!=1:raise ValueError('Unexpected native resume graph')
    _,node=nodes[0];node['class_type']='PHOENIXNGRetakePrefixGuard';node['inputs']['proof']=json.dumps(proof)
    return g

class RetakeProject(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(node_id='PHOENIXNGRetakeProject',display_name='PHOENIX Selective Final Native Part',category='PHOENIX',enable_expand=True,
                         inputs=[io.Custom('NG_DIRECTOR_RESULT').Input('sequence'),io.String.Input('proof')],outputs=[io.Video.Output()])
    @classmethod
    def execute(cls,sequence,proof):
        owned()
        import nodes
        original=nodes.NODE_CLASS_MAPPINGS['NGProjectRender'].execute(sequence)
        graph=guard_graph(original.expand,json.loads(proof))
        # The independently staged streaming adapter measures collection memory.
        adapter=nodes.NODE_CLASS_MAPPINGS['PHOENIXNGStreamingProjectRender']
        stream=importlib.import_module(adapter.__module__).stream_graph
        graph,video=stream(graph)
        return io.NodeOutput(video,expand=graph)

class Extension(ComfyExtension):
    async def get_node_list(self):return [PrefixGuard,RetakeProject]
async def comfy_entrypoint():return Extension()
