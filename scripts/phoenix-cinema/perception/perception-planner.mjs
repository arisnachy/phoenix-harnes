
const HASH=/^[a-f0-9]{64}$/;
const S= new Set(['match','mismatch','unknown']);
const R = new Set(['pose','tracking','depth','lip-sync','color','cuts','audio']);
const providerState = new Set(['verified','missing','unverified']);
const validNum=(n)=>typeof n==='number'&&Number.isFinite(n);
const int=n=>Number.isSafeInteger(n);
const checked=(input)=>{
 if(!input||!HASH.test(input.candidateSha??'')||!int(input.totalFrames)||input.totalFrames<2||input.totalFrames>10800||
    !validNum(input.fps)||input.fps<=0||input.fps>60||!Array.isArray(input.shots)||input.shots.length===0||input.shots.length>300)
  throw Error('Invalid candidate timing or identity');
 let end=0;
 for(const [index,s] of input.shots.entries()){
  if(s.ordinal!==index+1||s.startFrame!==end||!int(s.endFrame)||s.endFrame<=s.startFrame||s.endFrame>input.totalFrames||typeof s.dialogue!=='boolean')
   throw Error('Shot ranges must cover exact candidate once');
  end=s.endFrame;
 }
 if(end!==input.totalFrames)throw Error('Incomplete shot coverage');
 const boundaries=input.expectedBoundaries;
 if(!Array.isArray(boundaries)||boundaries.some((x,i)=>!int(x)||x<1||x>=end||(i>0&&x<=boundaries[i-1])))
  throw Error('Invalid approved physical boundaries');
 if(!input.existing||Object.values(input.existing).some(s=>!S.has(s))||
    !input.providers||Object.values(input.providers).some(s=>!providerState.has(s))||
    (input.reasons!==undefined&&(!Array.isArray(input.reasons)||input.reasons.some(r=>!R.has(r.kind)||!int(r.ordinal)||r.ordinal<1||r.ordinal>input.shots.length))))
  throw Error('Invalid evidence state');
 return input;
};
export function planPerceptionEvidence(raw){
 const i=checked(raw), tasks=[];
 const p=(name)=>i.providers[name]??'missing';
 const all=i.shots.map(({ordinal,startFrame,endFrame})=>({ordinal,startFrame,endFrame}));
 const speaking=all.filter((s)=>i.shots[s.ordinal-1].dialogue);
 const targeted=(kind)=>all.filter(s=>i.reasons?.some(r=>r.kind===kind&&r.ordinal===s.ordinal));
 const add=(kind,action,reason,windows=all)=>tasks.push({kind,action,reason,windows});
 const capable=(name)=>p(name)==='verified'?'run':'unavailable';
 const supplemental=(name,kind,reason,windows,gpu=false)=>{
  const state=p(name);
  add(kind,windows.length===0?'skip':state!=='verified'?'unavailable':gpu?'defer-gpu':'run',reason,windows);
 };
 add('cuts-color',i.existing.cuts==='match'&&i.existing.color==='match'?'reuse':capable('cpuProbe'),
  'CPU measurements only: candidates for timing and global color changes, not semantic scene approval');
 add('asr',speaking.length===0?'skip':i.existing.audio==='match'?'reuse':capable('offlineASR'),
  'Use existing local corroborated ASR; do not start independent cloud or reinstall models',speaking);
 const needLip=speaking.filter(s=>i.existing.lipSync!=='match'||targeted('lip-sync').some(t=>t.ordinal===s.ordinal));
 add('lip-sync',!speaking.length?'skip':i.existing.lipSync==='match'&&needLip.length===0?'reuse':needLip.length===0?'skip':capable('syncNet'),
  'Only a licensed qualified CPU sync checkpoint may assess audiovisual lag. Mouth appearance or ASR alone is insufficient.',needLip);
 supplemental('mediaPipe','pose','Only targeted local face/pose/hand measurements; animation domains may be unknown',targeted('pose'));
 supplemental('sam2','sam2-mask-track','Segmentation is not identity proof across camera cuts; only after GPU lease release and qualified VRAM',targeted('tracking'),true);
 if(targeted('tracking').length)add('co-tracker','blocked-license','Main CoTracker implementation is noncommercial; do not route monetized production here',targeted('tracking'));
 supplemental('depthSmall','relative-depth','Only Apache-2.0 Small weights; relative monocular depth is not metric scene geometry',targeted('depth'),true);
 return {schema:1,candidateSha:i.candidateSha,approval:'not-issued',policy:'cpu-first-local-no-model-download',tasks};
}
export function bindCpuEvidence(raw,probe){
 const i=checked(raw);
 if(!probe||probe.schema!==1||probe.candidateSha!==i.candidateSha||probe.totalFrames!==i.totalFrames||
    probe.fps!==i.fps||probe.certification!=='candidate-only'||JSON.stringify(probe.expectedBoundaries)!==JSON.stringify(i.expectedBoundaries)||!Array.isArray(probe.cuts)||probe.cuts.length>=i.totalFrames||!Array.isArray(probe.boundaryMetrics)||probe.boundaryMetrics.length!==i.expectedBoundaries.length)
  throw Error('Evidence does not match exact candidate');
 const metricsValid=c=> c&&[c.pixelDifference,c.histogramDifference,c.colorShift].every(x=>validNum(x)&&x>=0&&x<=1);
 if(probe.boundaryMetrics.some((m,index)=>m.frame!==i.expectedBoundaries[index]||!metricsValid(m)))throw Error('Boundary evidence missing or invalid');
 const radius=Math.max(2,Math.round(i.fps*.25));
 const seen=new Set();
 const cuts=probe.cuts.map(c=>{
   if(!int(c.frame)||c.frame<1||c.frame>=i.totalFrames||seen.has(c.frame)||
      !metricsValid(c))
     throw Error('Invalid candidate cut evidence');
   seen.add(c.frame);
   const distances=i.expectedBoundaries.map(b=>Math.abs(b-c.frame));
   const distance=distances.length?Math.min(...distances):null;
   return {...c,reviewWindow:{startFrame:Math.max(0,c.frame-radius),endFrame:Math.min(i.totalFrames,c.frame+radius+1)},distanceToPlannedFrames:distance,relation:distance!==null&&distance<=Math.max(2,Math.round(i.fps*.125))?'near-planned-boundary':'unexpected-candidate'};
 });
 return {schema:1,candidateSha:i.candidateSha,certification:'candidate-only',approval:'not-issued',cuts,boundaryMetrics:probe.boundaryMetrics};
}
