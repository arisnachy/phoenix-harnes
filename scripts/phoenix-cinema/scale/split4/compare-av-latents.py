"""CPU exact latent parity witness for owned native cache files; not an audiovisual approval."""
import os,sys,json,hashlib
from pathlib import Path
os.environ['CUDA_VISIBLE_DEVICES']=''
import torch

def digest(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for x in iter(lambda:f.read(2**20),b''):h.update(x)
    return h.hexdigest()
def load(p,expected):
    p=Path(p)
    if p.resolve()!=p or p.is_symlink() or not p.is_file() or p.stat().st_size>128*2**20 or digest(p)!=expected:raise ValueError('Unowned or changed native cache')
    d=torch.load(p,map_location='cpu',weights_only=True)
    if type(d)!=dict or set(d)!={'video','audio'} or any(type(x)!=torch.Tensor or not torch.isfinite(x).all() for x in d.values()):raise ValueError('Unexpected AV cache')
    return d

def compare(a,b):
    out={}
    for k in ('video','audio'):
        x,y=a[k],b[k];same_shape=x.shape==y.shape;same_dtype=x.dtype==y.dtype
        exact=same_shape and same_dtype and torch.equal(x,y)
        d={'shape':list(x.shape),'candidateShape':list(y.shape),'dtype':str(x.dtype),'candidateDtype':str(y.dtype),'exactTensorEquality':bool(exact)}
        if same_shape and same_dtype:
            delta=x.double()-y.double();d.update(maxAbsoluteDelta=float(delta.abs().max()),rmse=float(delta.square().mean().sqrt()))
        out[k]=d
    return {'state':'native-latent-parity','video':out['video'],'audio':out['audio'],'exactTensorEquality':all(v['exactTensorEquality'] for v in out.values()),'requiresIndependentVisualAudioQA':True}
if __name__=='__main__':
    base,base_sha,candidate,candidate_sha=sys.argv[1:]
    out=compare(load(base,base_sha),load(candidate,candidate_sha));out.update(baselineSha=base_sha,candidateSha=candidate_sha)
    print(json.dumps(out,allow_nan=False))