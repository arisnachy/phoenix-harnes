"""CPU seeded tracker: location proposal only, never semantic approval."""
import numpy as np

def box_valid(box,w,h):
    x,y,x2,y2=box
    return 0<=x<x2<=w and 0<=y<y2<=h
def intersects(a,b): return max(a[0],b[0])<min(a[2],b[2]) and max(a[1],b[1])<min(a[3],b[3])
def gray(frames): return frames.astype(np.float32).mean(axis=-1)
def norm(v):
    v=v-v.mean()
    s=float(np.linalg.norm(v))
    if s<.001: raise ValueError('no texture for tracking')
    return v/s
def correlate(frame,template,last,radius):
    x,y,x2,y2=last; tw=x2-x; th=y2-y; h,w=frame.shape
    sx=max(0,x-radius); sy=max(0,y-radius)
    ex=min(w-tw,x+radius); ey=min(h-th,y+radius)
    area=frame[sy:ey+th,sx:ex+tw]
    sw=np.lib.stride_tricks.sliding_window_view(area,(th,tw))
    flat=sw.reshape(sw.shape[0],sw.shape[1],-1).copy()
    flat-=flat.mean(axis=-1,keepdims=True)
    norms=np.linalg.norm(flat,axis=-1)
    sim=np.einsum('ijk,k->ij',flat,template.reshape(-1),optimize=True)/np.maximum(norms,.001)
    iy,ix=np.unravel_index(np.argmax(sim),sim.shape)
    score=float(sim[iy,ix])
    nearby=sim.copy()
    # Distinguish competing, spatially-separated lookalikes from the same
    # local peak and one-pixel subpixel variations.
    sep_x=max(4,tw//3); sep_y=max(4,th//3)
    nearby[max(0,iy-sep_y):iy+sep_y+1,max(0,ix-sep_x):ix+sep_x+1]=-2
    gap=score-float(nearby.max())
    return [int(sx+ix),int(sy+iy),int(sx+ix+tw),int(sy+iy+th)],score,gap

def propose(frames,seed_box,protected=None,search_radius=16,minimum=.60,min_gap=.025):
    if frames.ndim!=4 or frames.shape[-1]!=3 or len(frames)>124: raise ValueError('bounded RGB frame batch required')
    n,h,w,_=frames.shape
    if not box_valid(seed_box,w,h) or search_radius>24 or search_radius<1: raise ValueError('invalid seed/search')
    xp,yp,x2,y2=seed_box
    if (x2-xp)*(y2-yp)>w*h*.06: raise ValueError('seed too large')
    g=gray(frames); initial=norm(g[0,yp:y2,xp:x2]); last=list(seed_box)
    if protected is not None and len(protected)!=n: raise ValueError('one protection list per frame')
    result=[]
    for i,frame in enumerate(g):
        if i:
            box,score,gap=correlate(frame,initial,last,search_radius)
        else: box,score,gap=last,1.,2.
        reasons=[]
        if score<minimum: reasons.append('template drift or occlusion')
        if gap<min_gap: reasons.append('competing similar region')
        if protected is None: reasons.append('independent semantic protection not provided')
        elif any(intersects(box,b) for b in protected[i]): reasons.append('protected object overlap')
        if score>=minimum and gap>=min_gap: last=box
        result.append({'frameOffset':i,'bbox':box,'score':score,'separation':gap,'warnings':reasons})
    # Even perfectly tracked geometry requires independent semantic approval.
    return {'status':'proposal-needs-semantic-review','approved':False,'rows':result}
