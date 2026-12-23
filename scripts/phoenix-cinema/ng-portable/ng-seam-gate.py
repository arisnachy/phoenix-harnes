import sys,json,math,hashlib
from pathlib import Path
from fractions import Fraction
import av,numpy as np
from PIL import Image,ImageDraw
def digest(path):
 h=hashlib.sha256()
 with open(path,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
def load(path,seams):
 needed=set(i for s in seams for i in range(s-2,s+5))
 frames={}
 with av.open(str(path)) as c:
  for i,f in enumerate(c.decode(c.streams.video[0])):
   if i in needed:frames[i]=f.to_ndarray(format='rgb24')
 return frames
def measure(frames,s):
 lo=frames[s-1][::4,::4].astype(np.float32)/255.;hi=frames[s+3][::4,::4].astype(np.float32)/255.;d=hi-lo
 rms=lambda v:float(np.sqrt(np.mean(v*v)))
 endpoint=rms(d);den=float(np.mean(d*d));rows=[]
 for i in range(s,s+4):
  x=frames[i][::4,::4].astype(np.float32)/255.;w=float(np.mean((x-lo)*d)/den) if den else 0.;best=min(rms(x-lo),rms(x-hi));res=rms(x-(lo+min(1,max(0,w))*d));ratio=res/max(best,1e-8)
  rows.append(dict(frame=i,weight=round(w,5),ratio=round(ratio,5),best=round(best,5),mixed=endpoint>=.12 and .20<=w<=.82 and ratio<=.84 and best>=.035))
 n=0
 for r in rows:
  if r['mixed']:n+=1
  else:break
 accepted=n in (1,2) and rows[n]['weight']>=.82 and rows[n]['ratio']>=.90 and all(rows[i]['weight']<rows[i+1]['weight'] for i in range(n))
 return dict(seam=s,endpointRms=endpoint,frames=rows,mixedFrames=list(range(s,s+n)) if accepted else [])
def sheet(frames,seams,out):
 w,h=216,120;canvas=Image.new('RGB',(w*6,(h+22)*len(seams)),(20,20,20));draw=ImageDraw.Draw(canvas)
 for row,s in enumerate(seams):
  for j,i in enumerate(range(s-2,s+4)):
   p=Image.fromarray(frames[i]).resize((w,h));canvas.paste(p,(j*w,row*(h+22)));draw.text((j*w+4,row*(h+22)+h+3),f'frame {i} | {i/24:.3f}s',fill='white')
 canvas.save(out)
def repair(src,target,drop,total,gap):
 if target.exists() or src.resolve()==target.resolve():raise ValueError('unsafe target')
 if not drop or any(b-a!=1 for a,b in zip(drop,drop[1:])) or not (1<=len(drop)<=2):raise ValueError('only one contiguous 1-2-frame mixed seam supported')
 start,end=drop[0]/24,(drop[-1]+1)/24
 if not (gap[0]+.025<=start and end<=gap[1]-.025):raise ValueError('no evidenced speech-free margin')
 with av.open(str(src)) as vc,av.open(str(src)) as ac,av.open(str(target),'w') as o:
  vs=vc.streams.video[0];ast=ac.streams.audio[0];rate=int(ast.rate)
  v=o.add_stream('libx264',rate=24);v.width=vs.width;v.height=vs.height;v.pix_fmt='yuv420p';v.options={'crf':'12','preset':'veryfast'}
  a=o.add_stream('aac',rate=rate);a.layout=ast.layout.name;a.bit_rate=320000
  count=0
  for i,f in enumerate(vc.decode(vs)):
   if i in drop:continue
   if count>=total:break
   f=f.reformat(format='yuv420p');f.pts=count;f.time_base=Fraction(1,24)
   for pkt in v.encode(f):o.mux(pkt)
   count+=1
  if count!=total:raise ValueError('not enough source frames')
  for pkt in v.encode():o.mux(pkt)
  rs=av.AudioResampler(format='fltp',layout=ast.layout.name,rate=rate);blocks=[]
  for f in ac.decode(ast):
   blocks.extend(x.to_ndarray() for x in rs.resample(f))
  sound=np.concatenate(blocks,axis=1)
  a0=round(start*rate);a1=round(end*rate)
  sound=np.concatenate([sound[:,:a0],sound[:,a1:]],axis=1)
  wanted=round(total*rate/24)
  if sound.shape[1]<wanted:raise ValueError('not enough source audio')
  sound=sound[:,:wanted].copy()
  # 5ms de-click each side, no extra samples removed, no speech in verified gap.
  n=round(.005*rate);sound[:,a0-n:a0]*=np.linspace(1,0,n,dtype=np.float32);sound[:,a0:a0+n]*=np.linspace(0,1,n,dtype=np.float32)
  for pos in range(0,wanted,1024):
   f=av.AudioFrame.from_ndarray(np.ascontiguousarray(sound[:,pos:min(wanted,pos+1024)]),format='fltp',layout=ast.layout.name);f.sample_rate=rate;f.pts=pos;f.time_base=Fraction(1,rate)
   for pkt in a.encode(f):o.mux(pkt)
  for pkt in a.encode():o.mux(pkt)
 return dict(removedFrames=drop,removedAudioSamples=a1-a0,sourceAudioRange=[a0,a1],speechFreeGap=gap,declickMsPerSide=5,sha256=digest(target))

def validate_source(path):
 path=Path(path).resolve(strict=True)
 if not path.is_file() or path.stat().st_size<=0 or path.stat().st_size>128*1024*1024:raise ValueError('invalid candidate file')
 with av.open(str(path)) as c:
  if len(c.streams.video)!=1 or len(c.streams.audio)!=1:raise ValueError('expected one video and one audio stream')
  v=c.streams.video[0]
  if float(v.average_rate or 0)!=24 or v.width>1920 or v.height>1080:raise ValueError('unsupported video shape or fps')
  frame_count=sum(1 for _ in c.decode(v))
 if frame_count not in (192,288,294):raise ValueError('unsupported candidate frame count')
 return path,frame_count
def inspect(path,seams):
 path,count=validate_source(path)
 if not isinstance(seams,list) or not 1<=len(seams)<=2 or any(type(s)!=int or s<2 or s+4>=count for s in seams) or sorted(set(seams))!=seams or any(b-a<8 for a,b in zip(seams,seams[1:])):raise ValueError('invalid bounded seam list')
 frames=load(path,seams)
 return {'sourceSha256':digest(path),'videoFrames':count,'seams':[measure(frames,s) for s in seams]}
def verify_target(path,total):
 with av.open(str(path)) as c:
  if len(c.streams.video)!=1 or float(c.streams.video[0].average_rate or 0)!=24:raise ValueError('invalid repaired video stream')
  n=sum(1 for _ in c.decode(c.streams.video[0]))
 with av.open(str(path)) as c:
  if len(c.streams.audio)!=1:raise ValueError('invalid repaired audio stream')
  audio=c.streams.audio[0];rate=audio.rate
  count=sum(f.samples for f in c.decode(audio))
 if n!=total or count!=round(total*rate/24):raise ValueError('invalid exact-frame or audio sample count')
 return {'videoFrames':n,'fps':24,'audioSamples':count,'sampleRate':rate,'seconds':total/24}
def main(argv):
 if len(argv)==4 and argv[1]=='--inspect':
  return inspect(argv[2],json.loads(argv[3]))
 if len(argv)==5 and argv[1]=='--repair':
  source=Path(argv[2]).resolve(strict=True); target=Path(argv[3]);q=json.loads(argv[4])
  if not isinstance(q,dict):raise ValueError('invalid request')
  expected=q.get('desiredFrames');seam=q.get('hardEditFrame');mixed=q.get('mixedFrames');gap=q.get('gapSeconds');seams=q.get('seams',[seam])
  if type(expected)!=int or expected not in (192,288) or type(seam)!=int or not isinstance(mixed,list) or len(mixed) not in (1,2) or any(type(x)!=int for x in mixed) or mixed!=list(range(seam,seam+len(mixed))):raise ValueError('invalid declared hard-edit or mixed frame list')
  if not isinstance(q.get('sourceSha256'),str) or q.get('verifiedSpeechFree') is not True or not isinstance(gap,list) or len(gap)!=2 or any(type(v) not in (int,float) or not math.isfinite(v) for v in gap) or not 0<=gap[0]<gap[1]:raise ValueError('missing verified speech proof')
  if not isinstance(q.get('speechEvidence'),str) or not q['speechEvidence'].strip() or q.get('declaredHardEdit') is not True:raise ValueError('missing hard-edit or speech evidence')
  evidence=inspect(source,seams)
  if evidence['sourceSha256']!=q['sourceSha256'].lower():raise ValueError('source digest mismatch')
  if evidence['videoFrames']-len(mixed)<expected or evidence['videoFrames']-expected>6 or gap[1]>evidence['videoFrames']/24:raise ValueError('unsafe duration or speech gap')
  match=[s for s in evidence['seams'] if s['seam']==seam and s['mixedFrames']==mixed]
  if len(match)!=1 or any(s['mixedFrames'] for s in evidence['seams'] if s['seam']!=seam):raise ValueError('mixed frames not independently detected or other unresolved seam')
  result=repair(source,target,mixed,expected,gap)
  technical=verify_target(target,expected)
  shifted=[s-len(mixed) if s>seam else s for s in seams]
  post=inspect(target,shifted)
  if any(s['mixedFrames'] for s in post['seams']):raise ValueError('mixed frames survive repair')
  return {'sourceSha256':evidence['sourceSha256'],'candidateSha256':result['sha256'],'master':str(target.resolve()),'technical':technical,'repair':result,'inspection':evidence,'postInspection':post,'requiresFinalSpeechCheck':True,'speechEvidence':q['speechEvidence']}
 raise ValueError('usage: --inspect <rawMp4> <seams JSON> | --repair <rawMp4> <target> <request JSON>')
if __name__=='__main__':
 try: print(json.dumps(main(sys.argv),ensure_ascii=True))
 except Exception as e:
  print(json.dumps({'ok':False,'error':str(e)},ensure_ascii=True));sys.exit(1)
