"""Candidate-only localized removal of unrequested speech in a verified no-dialogue interval.

Trusted host receipts authorize source, extra-utterance evidence and same-scene donor;
generation or ASR predictions alone never grant permission or approve a candidate.
"""
from pathlib import Path
import argparse, hashlib, json, math, subprocess
import numpy as np
import imageio_ffmpeg
FF=imageio_ffmpeg.get_ffmpeg_exe()

def sha(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1<<20),b''):h.update(b)
    return h.hexdigest()

def owned(root,value,exists=True):
    p=Path(value)
    if p.is_absolute() or p.drive or '..' in p.parts or not value:raise ValueError('unowned path')
    p=root/p
    if p.resolve()!=p or root not in p.parents:raise ValueError('unowned path')
    if exists and (not p.is_file() or p.stat().st_size>256*(1<<20)):raise ValueError('missing or oversized file')
    return p

def ff(args,data=None):
    q=subprocess.run([FF,'-hide_banner','-loglevel','error','-nostdin','-xerror','-threads','1',*args],input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120)
    if q.returncode:raise ValueError(q.stderr.decode('utf-8','replace')[-600:])
    return q.stdout

def media(p):return ['-protocol_whitelist','file,pipe','-i',str(p)]
def pcm(p):
    return np.frombuffer(ff([*media(p),'-map','0:a:0','-vn','-c:a','pcm_s32le','-f','s32le','pipe:1']),dtype='<i4').reshape(-1,2).copy()
def framehash(p,kind,limit=None):
    opts=['-map','0:v:0','-an','-c:v','copy'] if kind=='video-packets' else (['-map','0:v:0','-an','-c:v','rawvideo','-pix_fmt','rgb24','-fps_mode','passthrough'] if kind=='video-decoded' else ['-map','0:a:0','-vn','-c:a','copy'])
    if limit is not None:opts+=['-frames:v',str(limit)]
    return [x for x in ff([*media(p),*opts,'-f','framehash','-hash','sha256','pipe:1']).decode('ascii').splitlines() if not x.startswith('#software')]

def validate(plan):
    if plan.get('version')!=1 or plan.get('fps')!=24 or plan.get('status')!='host-authorized-speechless-repair':
        raise ValueError('host authorization missing')
    rate=plan['sampleRate'];frames=plan['frames'];total=plan['samples']
    if any(type(n)!=int for n in (rate,frames,total)) or rate not in (32000,44100,48000) or not 1<=frames<=4320 or total!=round(frames*rate/24):
        raise ValueError('invalid media clock')
    a,b=plan['editSamples']; da,db=plan['donorSamples']; pa,pb=plan['plannedSpeechlessSamples']; fault_a,fault_b=plan['faultSamples']
    if any(type(v)!=int for v in (a,b,da,db,pa,pb,fault_a,fault_b)) or not (0<=da<db<=a<b<=total and a<=fault_a<fault_b<=b and pa<=fault_a<fault_b<=pb and b<=pb<=total):
        raise ValueError('unbounded or inconsistent timeline')
    if b-a>rate*15 or db-da>rate*12:raise ValueError('repair and donor windows too large')
    speech_end=plan['latestProtectedSpeechEndSample']
    if type(speech_end)!=int or not 0<=speech_end<=a-round(.30*rate):raise ValueError('edit too close to protected speech')
    if a<pa and plan.get('preRollCorroboratedNonSpeech') is not True:raise ValueError('lead-in lacks verified nonspeech')
    if plan.get('sameSceneDonor') is not True or plan.get('plannedDialogueInFault') is not False:raise ValueError('donor/premise unverified')
    source_sha=plan.get('source',{}).get('sha256')
    if not isinstance(source_sha,str) or len(source_sha)!=64:raise ValueError('source identity missing')
    bad=plan.get('extraSpeechEvidence',[])
    engines={x.get('engine') for x in bad if x.get('sourceSha256')==source_sha and x.get('extraSpeech') is True and x.get('text','').strip()}
    if len(engines-{None,''})<2 or not any(x.get('timedFaultSamples')==[fault_a,fault_b] for x in bad if x.get('engine') in engines):raise ValueError('two independent extra-speech checks required, one timed')
    donor=plan.get('donorSpeechEvidence',[])
    donor_engines={x.get('engine') for x in donor if x.get('sourceSha256')==source_sha and x.get('sampleWindow')==[da,db] and x.get('text')=='' and x.get('nonDialogueVerified') is True}
    if len(donor_engines-{None,''})<2:raise ValueError('two independent donor checks required')
    fade=plan.get('crossfadeSamples')
    if type(fade)!=int or not round(.03*rate)<=fade<=round(.20*rate) or a+fade>fault_a or (b<total and b-fade<fault_b) or db-da<2*fade:
        raise ValueError('crossfade not safely outside fault')
    return rate,frames,total,a,b,da,db,fade

def repair(root,plan):
    root=Path(root).resolve(strict=True)
    rate,frames,total,a,b,da,db,fade=validate(plan)
    source=owned(root,plan['source']['path']); source_sha=sha(source)
    if source_sha!=plan['source']['sha256']:raise ValueError('source hash mismatch')
    target=owned(root,plan['output'],False)
    if target.exists() or target.suffix.lower()!='.mov':raise ValueError('new lossless MOV target required')
    native=pcm(source)
    if native.shape!=(total,2):raise ValueError('stereo duration mismatch')
    audio_header=framehash(source,'audio-packets')
    if f'#sample_rate 0: {rate}' not in audio_header or '#channel_layout_name 0: stereo' not in audio_header:raise ValueError('source audio metadata mismatch')
    source_packets=framehash(source,'video-packets',frames+1);source_decoded=framehash(source,'video-decoded',frames+1)
    if '#tb 0: 1/24' not in source_decoded or len([x for x in source_decoded if not x.startswith('#')])!=frames:raise ValueError('source frame count/cadence mismatch')
    n=b-a; donor=native[da:db].astype(np.float64); room=donor.copy()
    ramp=np.linspace(0,1,fade,endpoint=True)[:,None]
    while len(room)<n:
        room=np.concatenate((room[:-fade],room[-fade:]*(1-ramp)+donor[:fade]*ramp,donor[fade:]),axis=0)
    room=room[:n]
    room[:fade]=native[a:a+fade].astype(np.float64)*(1-ramp)+room[:fade]*ramp
    if b<total:room[-fade:]=room[-fade:]*(1-ramp)+native[b-fade:b].astype(np.float64)*ramp
    out=native.copy();out[a:b]=np.rint(room).clip(-(2**31),2**31-1).astype('<i4')
    if np.array_equal(out[a:b],native[a:b]):raise ValueError('edit made no change')
    ff(['-n',*media(source),'-f','s32le','-ar',str(rate),'-ac','2','-i','pipe:0','-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','pcm_s32le','-map_metadata','-1','-movflags','+faststart',str(target)],out.tobytes())
    checked=pcm(target)
    if not np.array_equal(out,checked) or not np.array_equal(checked[:a],native[:a]) or not np.array_equal(checked[b:],native[b:]):
        raise ValueError('lossless PCM verification failed')
    if framehash(target,'video-packets',frames+1)!=source_packets or framehash(target,'video-decoded',frames+1)!=source_decoded:raise ValueError('video packet/decoded frames altered')
    if sha(source)!=source_sha:raise ValueError('source changed')
    receipt={'approved':False,'status':'candidate-needs-independent-post-repair-asr-and-visual-review','sourceSha256':source_sha,'candidateSha256':sha(target),
             'sampleRate':rate,'samples':total,'frames':frames,'editSamples':[a,b],'donorSamples':[da,db],'fadeSamples':fade,
             'outsideEditPcmExact':True,'videoPacketsExact':True,'videoFramesExact':True,
             'visualSpeechMotionUnresolved':plan.get('visualSpeechMotion') is not False,
             'requiresReview':['dual independent post-repair ASR exact dialogue and no extras','same-scene ambience and intended effects','visual silent-mouth motion/synchrony','playback compatibility']}
    with target.with_suffix('.evidence.json').open('x',encoding='utf-8') as f:json.dump(receipt,f,indent=2)
    return receipt

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--root',required=True);p.add_argument('--plan',required=True);a=p.parse_args();r=Path(a.root).resolve(strict=True)
    print(json.dumps(repair(r,json.loads(owned(r,a.plan).read_text(encoding='utf-8-sig')))))
