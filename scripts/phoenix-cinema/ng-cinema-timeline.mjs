/** PHOENIX-owned timeline contract; phase times are observed, not simulated. */
const HASH=/^[a-f0-9]{64}$/u;
const integer=Number.isSafeInteger;
const validHash=v=>typeof v==='string'&&HASH.test(v);
const requireThat=(v,m)=>{if(!v)throw new Error(m);};
const median=vs=>{const a=[...vs].sort((x,y)=>x-y),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2;};
const PHASES=Object.freeze(['planning','references','audio-preparation','rendering','visual-review','audio-review','assembly','final-review']);
const DIMENSIONS=Object.freeze(['visual','dialogue','lip-sync','technical','continuity']);
const phaseKey=(phase,profile,work)=>JSON.stringify([phase,profile.engine,profile.modelSha,profile.hardware,profile.width,profile.height,profile.steps,work]);
const checkProfile=p=>requireThat(p&&typeof p.engine==='string'&&validHash(p.modelSha)&&typeof p.hardware==='string'&&[p.width,p.height,p.steps].every(v=>integer(v)&&v>0),'Invalid profile');
const clone=x=>structuredClone(x);
/** Records are qualified successful phase measurements emitted by the owning host.
 * Sample keys include workload identity, not just runtime/seconds. */
export function createCinemaClock({profile, phases, history=[], startedAt, now=()=>Date.now()}){
  checkProfile(profile);
  requireThat(integer(startedAt)&&Array.isArray(phases)&&phases.length&&phases.every(p=>PHASES.includes(p.phase)&&validHash(p.workSha)),'Invalid phase plan');
  const plan=phases.map((p,i)=>({...p,index:i,key:phaseKey(p.phase,profile,p.workSha)}));
  let position=-1,active=null,last=startedAt,terminal=null;
  const observed=[];
  const elapsedAt=t=>Math.max(0,(t-startedAt)/1000);
  const stamp=()=>{const t=now();requireThat(integer(t)&&t>=last,'Clock moved backwards');last=t;return t;};
  const qualified=key=>{
    const unique=new Map();
    for(const h of history){
      if(h?.key===key&&h.result==='complete'&&validHash(h.receiptSha)&&integer(h.elapsedMs)&&h.elapsedMs>0&&!unique.has(h.receiptSha))unique.set(h.receiptSha,h.elapsedMs/1000);
    }
    return [...unique.values()];
  };
  function start(index) {
    requireThat(!terminal&&!active&&index===position+1&&index<plan.length,'Invalid phase order');
    position=index;
    active={...plan[index],startedAt:stamp()};
  }
  function finish(receiptSha,result='complete'){
    requireThat(active&&validHash(receiptSha)&&['complete','failed','cancelled'].includes(result),'Invalid phase end');
    const endedAt=stamp(); observed.push({key:active.key,phase:active.phase,workSha:active.workSha,receiptSha,result,startedAt:active.startedAt,endedAt,elapsedMs:endedAt-active.startedAt});
    active=null;
    if(result!=='complete'||position===plan.length-1)terminal={result,endedAt};
  }
  function snapshot(){
    const t=stamp();
    const estimateFor=(p,spent=0)=>{
      const samples=qualified(p.key);
      if(!samples.length)return {phase:p.phase,seconds:null,samples:0,reason:'no-compatible-measurement'};
      const midpoint=median(samples);
      // A stage that outlasted its historical median is still running;
      // showing "0s" would claim a finish that did not occur.
      if(spent>=midpoint)return {phase:p.phase,seconds:null,samples:samples.length,reason:'historical-estimate-exceeded'};
      return {phase:p.phase,seconds:Math.ceil(midpoint-spent),samples:samples.length,source:'historical-median'};
    };
    let current=null,pending=[];
    if(!terminal){
      if(active)current=estimateFor(active,(t-active.startedAt)/1000);
      pending=plan.slice(position+1).map(p=>estimateFor(p));
    }
    const all=[...(current?[current]:[]),...pending];
    const remainingSeconds=all.length&&all.every(x=>x.seconds!==null)?all.reduce((a,b)=>a+b.seconds,0):null;
    return {elapsedSeconds:elapsedAt(terminal?.endedAt??t),phase:active?.phase??null,phaseElapsedSeconds:active?(t-active.startedAt)/1000:null,
      activeIndex:active?.index??null,terminal:terminal?.result??null,estimate:{remainingSeconds,current,pending},observed:clone(observed)};
  }
  return {start,finish,snapshot};
}
/** Exact identity binding for each candidate and review. A native preview is not
 * the same artifact as the assembly, even if it depicts the same shot. */
export function createCinemaTimeline({revision,shotCount,required= DIMENSIONS}){
  requireThat(validHash(revision)&&integer(shotCount)&&shotCount>0&&shotCount<=10000&&Array.isArray(required)&&required.length&&new Set(required).size===required.length&&required.every(x=>DIMENSIONS.includes(x)),'Invalid timeline identity');
  const shots=Array.from({length:shotCount},(_,i)=>({ordinal:i+1,status:'pending',attempts:[],finding:null,recovery:false}));
  let assembly=null;
  const get=o=>{requireThat(integer(o)&&o>=1&&o<=shotCount,'Invalid ordinal');return shots[o-1];};
  const current=o=>get(o).attempts.at(-1);
  function candidate({ordinal,sha,artifactId,frames,fps=24,kind='native-preview'}){
    const s=get(ordinal);
    requireThat(validHash(sha)&&typeof artifactId==='string'&&artifactId.length>0&&artifactId.length<=512&&integer(frames)&&frames>0&&fps===24&&['native-preview','editorial-shot'].includes(kind),'Invalid candidate artifact');
    requireThat(!s.attempts.some(a=>a.sha===sha)&&['pending','rendering','needs-improvement'].includes(s.status),'Candidate cannot overwrite active/verified artifact');
    s.attempts.push({sha,artifactId,frames,fps,kind,checks:{},verdict:'candidate'});
    s.recovery=s.recovery||s.finding?.type==='confirmed';
    s.status='candidate';
  }
  function reviewing(ordinal,sha){
    const s=get(ordinal);requireThat(s.status==='candidate'&&current(ordinal)?.sha===sha,'Wrong candidate review');
    s.status='reviewing';
  }
  function retryReview(ordinal,sha){
    const s=get(ordinal),a=current(ordinal);
    requireThat(s.status==='needs-improvement'&&a?.sha===sha&&a.verdict==='inconclusive','Only unconfirmed evidence can be reviewed again without regenerating');
    (a.reviewRounds??=[]).push(clone(a.checks));
    a.checks={};a.verdict='candidate';s.status='reviewing';
  }
  function evidence({ordinal,sha,dimension,result,receiptSha,detail}){
    const s=get(ordinal),a=current(ordinal);
    requireThat(s.status==='reviewing'&&a?.sha===sha&&required.includes(dimension)&&['pass','mismatch','inconclusive'].includes(result)&&validHash(receiptSha)&&typeof detail==='string'&&detail.trim()&&detail.length<=1000,'Invalid review evidence');
    requireThat(!a.checks[dimension],'Duplicate evidence');
    a.checks[dimension]={result,receiptSha,detail};
  }
  function adjudicate(ordinal,sha){
    const s=get(ordinal),a=current(ordinal);
    requireThat(s.status==='reviewing'&&a?.sha===sha&&required.every(x=>Object.hasOwn(a.checks,x)),'Review incomplete');
    const checks=Object.values(a.checks);
    if(checks.every(c=>c.result==='pass')){
      a.verdict='verified';s.status='verified';s.resolved=s.recovery;
      s.finding=null;
    }else{
      a.verdict=checks.some(c=>c.result==='mismatch')?'rejected':'inconclusive';
      s.status='needs-improvement';
      s.finding={type:a.verdict==='rejected'?'confirmed':'unverified',details:Object.entries(a.checks).filter(([,c])=>c.result!=='pass').map(([dimension,c])=>({dimension,detail:c.detail}))};
    }
  }
  function markRendering(ordinal){const s=get(ordinal);requireThat(['pending','needs-improvement'].includes(s.status),'Cannot replace approved shot or active candidate');s.recovery=s.recovery||s.finding?.type==='confirmed';s.status='rendering';}
  function acceptAssembly({sha,artifactId,shotShas,reviewReceiptSha,checks}){
    requireThat(validHash(sha)&&validHash(reviewReceiptSha)&&typeof artifactId==='string'&&artifactId.length&&shots.every(s=>s.status==='verified')&&Array.isArray(shotShas)&&shotShas.length===shotCount&&shotShas.every((x,i)=>shots[i].attempts.at(-1).sha===x)&&required.every(k=>checks?.[k]==='pass'),'Assembly not independently verified');
    assembly={sha,artifactId,shotShas:[...shotShas],reviewReceiptSha,status:'verified'};
  }
  function snapshot(){
    const ui=shots.map(s=>({ordinal:s.ordinal,status:s.status,tone:s.status==='needs-improvement'?'amber':s.status==='verified'?'green':'neutral',
      labelKey:s.status==='needs-improvement'?(s.finding.type==='confirmed'?'improvement-found':'evidence-pending'):s.status==='verified'?(s.resolved?'improvement-resolved':'shot-verified'):s.status==='rendering'&&s.recovery?'improvement-in-progress':s.status,
      label:s.status==='needs-improvement'?(s.finding.type==='confirmed'?'Encontré un área de mejora':'Estoy comprobando un detalle'):s.status==='verified'?(s.resolved?'Mejora resuelta':'Toma verificada'):s.status==='candidate'?'Toma disponible para revisar':s.status==='reviewing'?'Revisando la toma':s.status==='rendering'?(s.recovery?'Estoy mejorando la toma':'Generando la toma'):'Pendiente',
      finding:s.finding,preview:s.attempts.at(-1)?{...s.attempts.at(-1),durationSeconds:s.attempts.at(-1).frames/24}:null}));
    return {revision,shotCount,shots:clone(ui),assembly:clone(assembly),history:clone(shots)};
  }
  return {candidate,reviewing,retryReview,evidence,adjudicate,markRendering,acceptAssembly,snapshot};
}
/** Non-destructive edit manifest inspired by OTIO RationalTime/Clip/Track.
 * Every source has real frames, and no trim may cross protected speech or
 * include a known visual artifact. This is an edit decision list, not MP4. */
export function compileCinemaEdit({revision,segments,approvedSources,fps=24}){
  requireThat(validHash(revision)&&fps===24&&Array.isArray(segments)&&segments.length&&Array.isArray(approvedSources),'Invalid edit input');
  const sources=new Map();
  for(const s of approvedSources){
    requireThat(validHash(s.sha)&&integer(s.frames)&&s.frames>0&&s.review==='verified'&&validHash(s.reviewReceiptSha)&&!sources.has(s.sha)&&Array.isArray(s.protectedSpeech)&&Array.isArray(s.badFrames)&&s.protectedSpeech.every(r=>integer(r.start)&&integer(r.end)&&r.start>=0&&r.end>r.start&&r.end<=s.frames)&&s.badFrames.every(f=>integer(f)&&f>=0&&f<s.frames),'Unverified or malformed source');
    sources.set(s.sha,s);
  }
  let cursor=0;
  const clips=segments.map((s,i)=>{
    const src=sources.get(s.sha);
    requireThat(src&&integer(s.inFrame)&&integer(s.outFrame)&&s.inFrame>=0&&s.outFrame>s.inFrame&&s.outFrame<=src.frames,'Invalid source range');
    requireThat(!src.protectedSpeech.some(r=>(r.start<s.inFrame&&s.inFrame<r.end)||(r.start<s.outFrame&&s.outFrame<r.end)),'Trim interrupts verified speech');
    requireThat(!src.badFrames.some(f=>f>=s.inFrame&&f<s.outFrame),'Clip contains known visual defect');
    const duration=s.outFrame-s.inFrame;
    const out={ordinal:i+1,sourceSha:s.sha,sourceReviewSha:src.reviewReceiptSha,sourceRange:{start:{value:s.inFrame,rate:fps},duration:{value:duration,rate:fps}},
      timelineRange:{start:{value:cursor,rate:fps},duration:{value:duration,rate:fps}},transition:'cut',sourceImmutable:true};
    cursor+=duration;return out;
  });
  for(const [sha,src] of sources){
    const selected=segments.filter(x=>x.sha===sha);
    if(selected.length)requireThat(src.protectedSpeech.every(r=>selected.some(x=>x.inFrame<=r.start&&x.outFrame>=r.end)),'Edit drops verified speech');
  }
  return {schema:'phoenix-edl/v1',revision,fps,totalFrames:cursor,durationSeconds:cursor/fps,tracks:[{kind:'video-audio-linked',clips}],requiresAssemblyReview:true};
}
