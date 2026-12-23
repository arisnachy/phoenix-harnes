"""Candidate-only cross-check for SAM2 masks; no model import."""
import numpy as np

def masks_evidence(forward,reverse,roles,min_iou=.60):
    if forward.shape!=reverse.shape or forward.ndim!=4 or forward.shape[1]!=len(roles) or roles.count('target')!=1 or 'protected' not in roles:
        raise ValueError('missing role or shape evidence')
    n,_,h,w=forward.shape; target=roles.index('target'); rows=[]; matte=np.zeros((n,h,w),np.uint8)
    for k in range(n):
        warnings=[]; overlaps=[]; f=forward[k].astype(bool); r=reverse[k].astype(bool)
        for i,role in enumerate(roles):
            union=int(np.count_nonzero(f[i]|r[i])); inter=int(np.count_nonzero(f[i]&r[i]))
            score=inter/union if union else 0.
            overlaps.append(score)
            if score<min_iou: warnings.append(f'role {i}: missing/unstable forward-reverse mask')
        edit=f[target]&r[target]
        npx=int(np.count_nonzero(edit))
        if not npx or npx>h*w*.015: warnings.append('target empty or too large')
        protected=np.any(f[[i for i,v in enumerate(roles) if v=='protected']]|r[[i for i,v in enumerate(roles) if v=='protected']],axis=0)
        if np.any(edit&protected): warnings.append('target intersects protected identity')
        if npx:
            ys,xs=np.nonzero(edit)
            box=[int(xs.min()),int(ys.min()),int(xs.max()+1),int(ys.max()+1)]
        else: box=None
        # Unresolved frames deliberately emit zero proposal matte; cannot be
        # passed to compositor as an approved repair receipt.
        if not warnings: matte[k]=edit.astype(np.uint8)*255
        rows.append({'frameOffset':k,'iou':overlaps,'bbox':box,'targetPixels':npx,'warnings':warnings})
    return {'status':'proposal-needs-semantic-review','approved':False,'frameRows':rows,'usableFrames':sum(not r['warnings'] for r in rows)},matte
