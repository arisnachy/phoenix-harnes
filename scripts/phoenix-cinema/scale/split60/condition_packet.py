"""Safe native H3 condition transport. No pickle or arbitrary object reconstruction."""
import hashlib,json,math,os,re
from pathlib import Path
import torch
from safetensors import safe_open
from safetensors.torch import save_file
from comfy.nested_tensor import NestedTensor
LIMIT=512*1024**2
DTYPES={str(x):x for x in (torch.float16,torch.bfloat16,torch.float32,torch.float64,torch.int64,torch.int32,torch.int16,torch.int8,torch.uint8,torch.bool)}
HEX=re.compile(r'^[0-9a-f]{64}$'); KEY=re.compile(r'^[0-9a-f]{32}$')
META={'pooled_output','minimax_token_tags','minimax_refs','minimax_keyframes','attention_mask','clip_start_percent','clip_end_percent'}
def binding_valid(b):
    if not isinstance(b,dict) or set(b)!={'profileSha','graphSha','assetProofSha','index','upstreamKey','previousLatentSha','sampledFrames'}:raise ValueError('Missing exact conditioning identity')
    if any(not isinstance(b[k],str) or not HEX.fullmatch(b[k]) for k in ('profileSha','graphSha','assetProofSha')) or not isinstance(b['upstreamKey'],str) or not KEY.fullmatch(b['upstreamKey']):raise ValueError('Invalid identity hash')
    if type(b['index'])!=int or not 0<=b['index']<15 or type(b['sampledFrames'])!=int or b['sampledFrames'] not in (107,124):raise ValueError('Invalid native part range')
    if b['index']==0 and b['previousLatentSha'] is not None or b['index']>0 and (not isinstance(b['previousLatentSha'],str) or not HEX.fullmatch(b['previousLatentSha'])):raise ValueError('Missing exact AV predecessor')
def shape_ok(positive,latent):
    if type(positive)!=list or not 1<=len(positive)<=8 or any(type(x)!=list or len(x)!=2 or type(x[0])!=torch.Tensor or type(x[1])!=dict or not set(x[1])<=META for x in positive):raise ValueError('Unknown or unsupported conditioning objects')
    if type(latent)!=dict or not {'samples'}<=set(latent) or not set(latent)<={'samples','noise_mask','batch_index'} or type(latent['samples'])!=NestedTensor or len(latent['samples'].unbind())!=2:raise ValueError('Invalid AV latent')
    for _,extra in positive:
        if 'minimax_token_tags' not in extra or type(extra['minimax_token_tags'])!=torch.Tensor:raise ValueError('Missing MiniMax token tags')
        for r in extra.get('minimax_refs',[]):
            if type(r)!=dict or not set(r)<={'kind','latent_h','latent_w','latent_t','ref_audio_t','latent','audio_latent'}:raise ValueError('Unknown ref metadata')
        for k in extra.get('minimax_keyframes',[]):
            if type(k)!=dict or not set(k)<={'resolved_frame_index','latent','audio_latent'}:raise ValueError('Unknown keyframe metadata')
def hash_file(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for x in iter(lambda:f.read(2**20),b''):h.update(x)
    return h.hexdigest()
def store(path,positive,latent,binding):
    binding_valid(binding);shape_ok(positive,latent)
    path=Path(path)
    if path.exists() or path.is_symlink() or path.parent.resolve()!=path.parent or not path.parent.is_dir():raise ValueError('Unowned or existing packet')
    tensors={};seen={};nbytes=0
    def encode(x,depth=0):
        nonlocal nbytes
        if depth>12:raise ValueError('Condition depth')
        t=type(x)
        if t==torch.Tensor:
            if x.layout!=torch.strided or x.device.type not in ('cpu','cuda') or x.device.type=='cuda' and x.device.index!=0 or str(x.dtype) not in DTYPES or x.requires_grad or x.is_conj() or x.is_neg() or x.numel()==0 or x.ndim>8:raise ValueError('Unsupported tensor')
            if not torch.isfinite(x).all():raise ValueError('Non-finite tensor')
            if id(x) in seen:return {'t':seen[id(x)]}
            name='tensor_'+str(len(tensors));seen[id(x)]=name
            nbytes+=x.numel()*x.element_size()
            if nbytes>LIMIT or len(tensors)>=256:raise ValueError('Condition size')
            tensors[name]=x.detach().to('cpu').contiguous().clone()
            # Original layout and placement are explicitly restored. Reject exotic strides/overlap.
            strides=list(x.stride());dims=list(x.shape);span=1+sum((d-1)*s for d,s in zip(dims,strides))
            if any(s<0 for s in strides) or span*x.element_size()>LIMIT or torch._debug_has_internal_overlap(x)==1:raise ValueError('Unsupported tensor stride')
            descriptors[name]={'shape':dims,'strides':strides,'dtype':str(x.dtype),'device':str(x.device),'bytes':x.numel()*x.element_size()}
            return {'t':name}
        if t==NestedTensor:return {'n':[encode(v,depth+1) for v in x.unbind()]}
        if t==dict:
            if len(x)>256 or any(type(k)!=str or len(k)>128 for k in x):raise ValueError('Unknown dictionary key')
            return {'d':[[k,encode(v,depth+1)] for k,v in x.items()]}
        if t in (list,tuple):
            if len(x)>4096:raise ValueError('Condition array too long')
            return {('l' if t==list else 'u'):[encode(v,depth+1) for v in x]}
        if x is None or t in (bool,int,str) or t==float and math.isfinite(x):
            if t==str and len(x)>65536:raise ValueError('String too long')
            return {'v':x}
        raise ValueError('Refusing arbitrary model object: '+t.__name__)
    descriptors={};tree=encode([positive,latent]);meta=json.dumps({'version':1,'binding':binding,'descriptors':descriptors,'tree':tree},ensure_ascii=False,separators=(',',':'),allow_nan=False)
    if len(meta.encode())>2**20:raise ValueError('Condition metadata too large')
    tmp=path.with_suffix('.part');fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600);os.close(fd)
    save_file(tensors,str(tmp),metadata={'phoenix':meta})
    if path.exists() or tmp.stat().st_size>LIMIT:raise ValueError('Unexpected packet')
    tmp.rename(path)
    return {'sha256':hash_file(path),'bytes':path.stat().st_size,'binding':binding}
def load(path,witness,binding,restore_cuda=False):
    binding_valid(binding);path=Path(path)
    if path.is_symlink() or path.resolve()!=path or not path.is_file() or path.stat().st_size>LIMIT or path.stat().st_size!=witness.get('bytes') or hash_file(path)!=witness.get('sha256') or witness.get('binding')!=binding:raise ValueError('Condition packet identity mismatch')
    result={};restored_bytes=0
    with safe_open(str(path),framework='pt',device='cpu') as file:
        raw=(file.metadata() or {}).get('phoenix','')
        if len(raw.encode())>2**20:raise ValueError('Metadata too large')
        meta=json.loads(raw)
        if meta.get('version')!=1 or meta.get('binding')!=binding or set(meta['descriptors'])!=set(file.keys()) or len(file.keys())>256:raise ValueError('Condition packet invalid')
        for name,desc in meta['descriptors'].items():
            x=file.get_tensor(name);shape=desc['shape'];stride=desc['strides'];device=desc['device'];dtype=desc['dtype']
            if dtype not in DTYPES or str(x.dtype)!=dtype or list(x.shape)!=shape or len(stride)!=len(shape) or any(type(s)!=int or s<0 for s in stride) or device not in ('cpu','cuda:0') or x.numel()*x.element_size()!=desc['bytes']:raise ValueError('Tensor descriptor mismatch')
            span=(1+sum((d-1)*s for d,s in zip(shape,stride)))*x.element_size();restored_bytes+=span
            if restored_bytes>LIMIT or not torch.isfinite(x).all():raise ValueError('Unsafe tensor data')
            if device!='cpu' and not restore_cuda:raise ValueError('CUDA restore not authorized')
            y=torch.empty_strided(shape,stride,dtype=x.dtype,device=device);y.copy_(x);result[name]=y
        def decode(x,depth=0):
            if depth>12 or type(x)!=dict or len(x)!=1:raise ValueError('Malformed condition tree')
            tag,value=next(iter(x.items()))
            if tag=='t':return result[value]
            if tag=='n':return NestedTensor([decode(v,depth+1) for v in value])
            if tag in ('l','u'):return (list if tag=='l' else tuple)(decode(v,depth+1) for v in value)
            if tag=='d':
                if len({k for k,_ in value})!=len(value):raise ValueError('Duplicate metadata field')
                return {k:decode(v,depth+1) for k,v in value}
            if tag=='v' and (value is None or type(value) in (str,bool,int) or type(value)==float and math.isfinite(value)):return value
            raise ValueError('Unknown type')
        positive,latent=decode(meta['tree']);shape_ok(positive,latent);return positive,latent
