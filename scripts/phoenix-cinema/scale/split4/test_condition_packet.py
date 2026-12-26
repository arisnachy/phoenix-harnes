import sys,os,tempfile,pathlib,copy
os.environ['CUDA_VISIBLE_DEVICES']=''
root=pathlib.Path(__file__).resolve().parent.parent
sys.path[:0]=[str(pathlib.Path(__file__).resolve().parent),str(root/'comfy'),str(root/'deps'),str(root/'upstream/tests/ng')]
sys.argv=['probe','--cpu']
import torch
from comfy.nested_tensor import NestedTensor
from condition_packet import store,load
from _pack import module
h='a'*64
binding={'profileSha':h,'graphSha':h,'assetProofSha':h,'index':1,'upstreamKey':'b'*32,'previousLatentSha':h,'sampledFrames':124}
# Synthetic encoder output with actual native H3 conditioning and pinning operation.
mm=module('ng.adapters.conditioning');cp=module('ng.core.chunks').ContinuityPlan(mode='video_audio',video_frames=22,audio_frames=24)
v=torch.zeros((1,32,7,4,4),dtype=torch.bfloat16);a=torch.zeros((1,32,2,207),dtype=torch.float32)
v2=torch.zeros((1,32,8,4,4),dtype=torch.bfloat16);a2=torch.zeros((1,32,2,207),dtype=torch.float32)
latent={'samples':NestedTensor((v2,a2))}
prior={'samples':NestedTensor((v,a))}
# shape emulates syntax only; no actual encoder model ever loaded
embedded=torch.arange(24,dtype=torch.bfloat16).reshape(1,4,6).transpose(1,2)
positive=[[embedded,{'pooled_output':None,'minimax_token_tags':torch.ones(6,dtype=torch.long),'minimax_refs':[{'kind':'image','latent_h':4,'latent_w':4,'latent':v[:,:,:1]}]}]]
positive,span,dropped=mm.pin_previous(positive,latent,prior,cp)
assert span==22
with tempfile.TemporaryDirectory(prefix='phoenix-condition-cpu-') as d:
    f=pathlib.Path(d)/'packet.safetensors';w=store(f,positive,latent,binding);pos,lat=load(f,w,binding)
    def check(a,b):
        assert type(a)==type(b)
        if type(a)==torch.Tensor:assert a.dtype==b.dtype and a.stride()==b.stride() and torch.equal(a,b)
        elif type(a)==NestedTensor:
            for x,y in zip(a.unbind(),b.unbind()):check(x,y)
        elif type(a)==dict:
            assert a.keys()==b.keys()
            for k in a:check(a[k],b[k])
        elif type(a) in (tuple,list):
            assert len(a)==len(b)
            for x,y in zip(a,b):check(x,y)
        else:assert a==b
    check(positive,pos);check(latent,lat)
    for bad in [{**w,'sha256':'0'*64},{**w,'bytes':w['bytes']+1},{**w,'binding':{**binding,'index':2}}]:
        try:load(f,bad,binding)
        except ValueError:pass
        else:raise AssertionError('Forged witness accepted')
    p=copy.deepcopy(positive);p[0][1]['hooks']=object()
    try:store(pathlib.Path(d)/'unsafe.safetensors',p,latent,binding)
    except ValueError:pass
    else:raise AssertionError('Unknown executable metadata accepted')
print('CPU only: exact BF16 non-contiguous layout, AV tensors and upstream pinning metadata round trip; forged identity/unknown object rejected.')