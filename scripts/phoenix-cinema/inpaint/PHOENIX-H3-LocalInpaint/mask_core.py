"""Independent bounded mask pooling for H3 inpainting (CPU-testable).
Based on public H3 shapes and the audited MIT node, not imported from upstream.
"""
import torch
import torch.nn.functional as F

def temporal_shape(n):
    if type(n)!=int or n<5 or n>124 or n%17!=5: raise ValueError("H3 plate must be 17k+5, 5..124 frames")
    return 2 if n<=5 else (n-5)//17*5+2, round(n/24*40)

def pooled_matte(mask_frames, video_shape):
    b,c,t,h,w=video_shape
    if b!=1 or c!=24: raise ValueError("unexpected video latent shape")
    if mask_frames.ndim!=4 or mask_frames.shape[-1] not in (1,3,4): raise ValueError("mask frames must be [F,H,W,C]")
    f,mh,mw,mc=mask_frames.shape
    if temporal_shape(f)[0]!=t or (mh,mw)!=(h*16,w*16): raise ValueError("mask and latent dimensions differ")
    mask=mask_frames[...,0].float()
    if not torch.isfinite(mask).all() or torch.amin(mask)<0 or torch.amax(mask)>1.0001: raise ValueError("bad mask range")
    if mc>=3 and torch.amax(torch.abs(mask_frames[...,:3]-mask[...,None]))>.06: raise ValueError("mask not grayscale")
    binary=(mask>.10).float()
    if torch.amax(binary)==0 or torch.mean(binary)>.12: raise ValueError("empty or excessive mask")
    # Max-pooling conservatively preserves any activated pixel, including brief
    # one-frame repair targets. Unlike nearest-point sampling, none disappear.
    return F.adaptive_max_pool3d(binary[None,None],(t,h,w)).contiguous()
