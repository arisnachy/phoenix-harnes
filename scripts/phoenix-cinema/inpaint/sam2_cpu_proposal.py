"""Offline SAM2.1 qualification worker; DO NOT RUN without explicit host approval."""
from pathlib import Path
import os, sys, argparse, json, hashlib, time
import numpy as np
from sam2_gate import masks_evidence

def filehash(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1<<20),b''):h.update(b)
    return h.hexdigest()

def model_verify(root):
    expected={'config.json':'860aff9751b139d83a4ad7df1e5535416fded533e0ead02625edbefcb9953cce',
      'preprocessor_config.json':'6ebf229ee259368ce4a8d4f2fe893a72b053023710853e257253939e601f583d',
      'processor_config.json':'f8a68e865cfad115c1c2763f3d93eca7b1c622da06da2a9273eb437fb2389b6d',
      'video_preprocessor_config.json':'9fccfe5f464ec38c2f236d0e6a68e95511c80c22132fc2fa4b9f7b65f24fad95',
      'model.safetensors':'48c14467e5cf9e51870511feb72c89688e82dd74523142c0538b663e193ac2a7'}
    for n,h in expected.items():
        p=root/n
        if p.resolve()!=p or not p.is_file() or filehash(p)!=h:raise ValueError('pinned asset invalid: '+n)
    if (root/'model.safetensors').stat().st_size!=155908064: raise ValueError('weight size mismatch')
    return expected

def read_plan(path):
    p=json.loads(path.read_text(encoding='utf-8-sig'))
    if p.get('version')!=1 or p.get('fps')!=24 or type(p.get('startFrame'))!=int or type(p.get('endFrame'))!=int or not 0<=p['startFrame']<p['endFrame'] or p['endFrame']-p['startFrame']>42: raise ValueError('bounded qualification plan')
    roles=[o.get('role') for o in p['objects']]
    if roles.count('target')!=1 or roles.count('protected')<1 or len(roles)>4: raise ValueError('explicit target and protection identities needed')
    if [o.get('id') for o in p['objects']]!=list(range(1,len(roles)+1)): raise ValueError('stable ordered object IDs required')
    w,h=p['width'],p['height']
    if type(w)!=int or type(h)!=int or not 1<=w<=864 or not 1<=h<=480: raise ValueError('bounded geometry')
    for obj in p['objects']:
        for anchor in ['firstAnchor','lastAnchor']:
            data=obj[anchor]; points=data['points']; labels=data['labels']
            if len(points)!=len(labels) or not 1<=len(points)<=8 or 1 not in labels or not all(type(l)==int and l in (0,1) for l in labels): raise ValueError('anchor labels missing')
            for point in points:
                if len(point)!=2 or not all(type(v)==int for v in point) or not 0<=point[0]<w or not 0<=point[1]<h: raise ValueError('anchor outside frame')
    return p

def main():
    a=argparse.ArgumentParser();a.add_argument('--model',required=True);a.add_argument('--source',required=True);a.add_argument('--plan',required=True);a.add_argument('--out',required=True)
    args=a.parse_args()
    if not all(os.environ.get(k)=='1' for k in ['HF_HUB_OFFLINE','TRANSFORMERS_OFFLINE','HF_HUB_DISABLE_TELEMETRY']) or os.environ.get('CUDA_VISIBLE_DEVICES')!='': raise RuntimeError('CPU-only offline environment must be established before imports')
    root=Path(args.model).resolve(strict=True); source=Path(args.source).resolve(strict=True); out=Path(args.out)
    if out.exists():raise ValueError('output exists')
    hashes=model_verify(root); p=read_plan(Path(args.plan)); source_sha=filehash(source)
    if source_sha!=p['sourceSha256'] or source.stat().st_size>200*1024*1024: raise ValueError('source hash or size invalid')
    # Only now import local installed inference stack; no remote code or fallback.
    import torch, av
    from PIL import Image
    from transformers import Sam2VideoModel, Sam2VideoProcessor
    torch.set_num_threads(2); torch.set_num_interop_threads(1)
    frames=[]; a,b=p['startFrame'],p['endFrame']
    with av.open(str(source),mode='r') as container:
        stream=container.streams.video[0]
        if float(stream.average_rate)!=24:raise ValueError('video cadence')
        for i,frame in enumerate(container.decode(stream)):
            if i>=b:break
            if i>=a:
                if (frame.width,frame.height)!=(p['width'],p['height']):raise ValueError('source geometry')
                if frame.pts is None or abs(float(frame.pts*stream.time_base)-i/24)>.001:raise ValueError('source frame PTS mismatch')
                frames.append(Image.fromarray(frame.to_ndarray(format='rgb24')))
    if len(frames)!=b-a:raise ValueError('source interval incomplete')
    start=time.perf_counter()
    model=Sam2VideoModel.from_pretrained(str(root),local_files_only=True,use_safetensors=True,trust_remote_code=False,dtype=torch.float32,attn_implementation='eager').to('cpu').eval()
    processor=Sam2VideoProcessor.from_pretrained(str(root),local_files_only=True,trust_remote_code=False)
    def run(reverse):
        session=processor.init_video_session(video=frames,inference_device='cpu',inference_state_device='cpu',processing_device='cpu',video_storage_device='cpu',max_vision_features_cache_size=1,dtype=torch.float32)
        idx=len(frames)-1 if reverse else 0; tag='lastAnchor' if reverse else 'firstAnchor'
        ids=[o['id'] for o in p['objects']]
        for obj in p['objects']:
            anchor=obj[tag]
            processor.add_inputs_to_inference_session(inference_session=session,frame_idx=idx,obj_ids=obj['id'],input_points=[[anchor['points']]],input_labels=[[anchor['labels']]])
        masks=np.zeros((len(frames),len(ids),p['height'],p['width']),dtype=bool); seen=set()
        with torch.inference_mode():
            for result in model.propagate_in_video_iterator(session,start_frame_idx=idx,max_frame_num_to_track=len(frames),reverse=reverse,show_progress_bar=False):
                k=result.frame_idx
                if k in seen or not 0<=k<len(frames):raise ValueError('unexpected propagation frame')
                if list(session.obj_ids)!=ids:raise ValueError('object identity order mismatch')
                v=processor.post_process_masks([result.pred_masks],original_sizes=[[p['height'],p['width']]],binarize=False)[0].detach().cpu()
                if tuple(v.shape)!=(len(ids),1,p['height'],p['width']): raise ValueError('mask shape differs')
                masks[k]=v[:,0].numpy()>0; seen.add(k)
                print(json.dumps({'direction':'reverse' if reverse else 'forward','frameOffset':k}),flush=True)
        if len(seen)!=len(frames):raise ValueError('incomplete propagation')
        return masks
    forward=run(False); reverse=run(True)
    evidence,matte=masks_evidence(forward,reverse,[o['role'] for o in p['objects']])
    if filehash(source)!=source_sha:raise ValueError('source changed')
    out.mkdir(parents=False,exist_ok=False)
    np.savez_compressed(out/'candidate-masks.npz',forward=forward,reverse=reverse,matte=matte)
    (out/'candidate-matte.raw').write_bytes(matte.tobytes())
    evidence.update({'modelHashes':hashes,'sourceSha256':source_sha,'planSha256':filehash(Path(args.plan)),'elapsedSeconds':time.perf_counter()-start,'maskFileSha256':filehash(out/'candidate-matte.raw'),'candidateMasksSha256':filehash(out/'candidate-masks.npz')})
    (out/'proposal.json').write_text(json.dumps(evidence,indent=2),encoding='utf-8')
    print(json.dumps({'approved':False,'usableFrames':evidence['usableFrames'],'elapsedSeconds':evidence['elapsedSeconds']}))
if __name__=='__main__':main()
