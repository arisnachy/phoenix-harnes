import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { performance } from 'node:perf_hooks';

const positive = n => Number.isFinite(n) && n > 0;
const avg = xs => xs.reduce((a,b)=>a+b,0)/xs.length;
const asSeconds = str => str.split(':').reduce((a,b)=>60*a+Number(b),0);
const clean = str => str.replace(/\x1b\[[0-9;]*m/g,'');
const promptPattern = /^\[INFO\] Prompt executed in (\d{1,3}:\d\d(?::\d\d)?|\d+(?:\.\d+)?)(?: seconds)?\s*$/;
const key = (config,chunk) => JSON.stringify([config.modelSha,config.width,config.height,config.steps,chunk.sampled,chunk.head]);
const settings = graph => {const d=Object.values(graph).filter(n=>n.class_type==='NGH3Director'); if(d.length!==1)throw Error('Ambiguous director graph'); return d[0].inputs;};
const validateConfig = c => {
  if(!/^[a-f0-9]{64}$/i.test(c.modelSha)||![c.width,c.height,c.steps].every(x=>Number.isInteger(x)&&positive(x))||!Array.isArray(c.chunks)||!c.chunks.length||c.chunks.some(x=>!Number.isInteger(x.sampled)||!positive(x.sampled)||!Number.isInteger(x.head)||x.head<0||x.head>=x.sampled))throw Error('Invalid progress plan');
  return {...c,chunks:c.chunks.map(x=>({...x}))};
};

// Exactly one owned child stderr, one submitted prompt, one freshly rendered ordered graph;
// do not reuse this inferential tqdm parser across resumed or shared-worker prompts.
export function createNGProgress({config, history=[], emit=()=>{}, now=()=>performance.now(), onInvalid=()=>{}}) {
  config=validateConfig(config);
  const decoder=new StringDecoder('utf8');
  const t0=now();
  let buffer='', ordinal=0, step=0, stepSeconds=0, invalid=false, finishedPrompt=false, phase='preparing';
  const measured=[];
  const total=config.chunks.length, steps=config.steps;
  const validHistory=history.filter(h=>h&&h.config?.modelSha===config.modelSha&&h.config.width===config.width&&h.config.height===config.height&&h.config.steps===steps&&Array.isArray(h.chunks));
  const pick = i => validHistory.flatMap(h=>h.chunks.filter(x=>x.key===key(config,config.chunks[i])&&positive(x.seconds)).map(x=>x.seconds));
  const estimate=()=>{
    if(invalid||finishedPrompt||phase!=='rendering')return null;
    const expected=[];
    let count=0, historical=0, live=0;
    for(let i=ordinal-1;i<total;i++){
      if(i<0)continue;
      const prior=pick(i);
      if(i===ordinal-1&&step===steps){expected.push(0);continue;}
      // Real cumulative sampler time, not the tqdm speculative ETA.
      const current=i===ordinal-1;
      if(current&&step>=2&&positive(stepSeconds)){
        expected.push(Math.max(0,(stepSeconds/step)*(steps-step)));count+=step;live+=step;
      }else if(prior.length){
        expected.push(Math.max(0,avg(prior)-(current?stepSeconds:0)));count+=prior.length;historical+=prior.length;
      }else return null;
    }
    const overhead=validHistory.filter(h=>Number.isFinite(h.overheadSeconds)&&h.overheadSeconds>=0&&h.chunks.length===total&&h.chunks.every((c,i)=>c.key===key(config,config.chunks[i]))).map(h=>h.overheadSeconds);
    // Historical overhead includes loading/between-part/decode stages. Some may already
    // have elapsed, so do not claim an end-to-end ETA in absence of comparable evidence.
    const samplerRemainingSeconds=Math.ceil(expected.reduce((a,b)=>a+b,0));
    const consumedOverhead=Math.max(0,(now()-t0)/1000-measured.reduce((a,b)=>a+b.seconds,0)-(step===steps?0:stepSeconds));
    const remainingSeconds=overhead.length?Math.ceil(samplerRemainingSeconds+Math.max(0,avg(overhead)-consumedOverhead)):null;
    return expected.length&&(count||overhead.length)?{samplerRemainingSeconds,samples:count+overhead.length,historicalSamples:historical,liveStepSamples:live,source:live&&(historical||overhead.length)?'mixed':live?'measured':'historical',completedPromptOverheadSeconds:overhead.length?Math.round(avg(overhead)):null,overheadSamples:overhead.length,remainingSeconds,scope:remainingSeconds===null?'sampler-only':'comfy-prompt-only'}:null;
  };
  const publish = () => emit({type:'ng-progress',ordinal:ordinal||null,total,step:ordinal?step:null,steps,phase,elapsed:Math.max(0,(now()-t0)/1000),estimate:estimate()});
  const fail = reason => { if(!invalid){invalid=true;onInvalid(reason);} };
  const line = raw => {
    const text=clean(raw);
    if(invalid)return;
    const done=text.match(promptPattern);
    if(done){
      if(measured.length!==total){fail('Prompt finished without all sampler parts');return;}
      finishedPrompt=true;phase='prompt-completed';publish();return;
    }
    const m=text.match(/^\s*(\d{1,3})%\|[^|]*\|\s*(\d+)\/(\d+)\s+\[(\d{1,3}:\d\d(?::\d\d)?)</);
    if(!m){
      // At final 8/8, there is still decoding. Confirm only on the actual audio VAE load.
      if(ordinal===total&&step===steps&&phase==='rendering'&&/^\[INFO\] Requested to load MiniMaxH3AudioVAE\s*$/.test(text)){phase='decoding';publish();}
      return;
    }
    if(finishedPrompt){fail('Unexpected sampler after prompt completion');return;}
    const p=Number(m[1]),s=Number(m[2]),n=Number(m[3]),sec=asSeconds(m[4]);
    if(n!==steps||s<0||s>steps||Math.abs(p-100*s/steps)>1){fail('Sampler disagrees with plan');return;}
    if(s===0){
      if(ordinal===0||step===steps){
        // Only a fresh reset (00:00) can advance to the next plan part.
        if(sec!==0||ordinal===total){fail('Unexpected sampler reset');return;}
        ordinal++;step=0;stepSeconds=0;phase='rendering';publish();
      }
      return;
    }
    if(!ordinal||s>step+1||s<step||sec<stepSeconds){fail('Nonmonotonic or missing sampler evidence');return;}
    if(s===step){return;} // tqdm often reports the same step twice.
    step=s;stepSeconds=sec;
    if(step===steps)measured.push({ordinal,key:key(config,config.chunks[ordinal-1]),seconds:sec});
    publish();
  };
  return {
    push(data){buffer+=typeof data==='string'?data:decoder.write(data);if(buffer.length>1024*1024){fail('Oversized stderr record');buffer='';return;}const lines=buffer.split(/[\r\n]/);buffer=lines.pop();for(const l of lines)if(l)line(l);},
    flush(){buffer+=decoder.end();if(buffer)line(buffer);buffer='';},
    // These phases must be called only AFTER corresponding worker operation begins.
    setPhase(next){if(invalid||!finishedPrompt||!['mounting','reviewing','completed'].includes(next))return false;const transitions={'prompt-completed':['mounting','reviewing'],'mounting':['reviewing'],'reviewing':['completed']};if(!transitions[phase]?.includes(next))return false;phase=next;publish();return true;},
    snapshot(){return {valid:!invalid,finishedPrompt,ordinal,total,step,steps,phase,measured:[...measured]};}
  };
}

export function historyFromJob(job){
  const receipt=JSON.parse(readFileSync(join(job,'receipt.json'),'utf8'));
  const graph=JSON.parse(readFileSync(join(job,'api-graph.json'),'utf8'));
  const d=settings(graph);
  const historyReceipt=JSON.parse(readFileSync(join(job,'history.json'),'utf8'));
  if(historyReceipt?.status?.status_str!=='success'||historyReceipt.status.completed!==true||createHash('sha256').update(JSON.stringify(graph)).digest('hex')!==receipt.graphSha)throw Error('Historical graph or execution receipt mismatch');
  if(receipt.completed!==receipt.total||receipt.total!==receipt.chunks.length||!positive(receipt.bytes))throw Error('Incomplete history receipt');
  const config=validateConfig({modelSha:receipt.modelSha,width:d.width,height:d.height,steps:d.steps,chunks:receipt.chunks});
  const log=readFileSync(join(job,'stderr.log'));
  const tracker=createNGProgress({config});
  tracker.push(log);tracker.flush();
  const result=tracker.snapshot();
  const prompts=clean(log.toString()).split(/[\r\n]/).map(l=>l.match(promptPattern)).filter(Boolean);
  if(!result.valid||!result.finishedPrompt||result.measured.length!==receipt.total||prompts.length!==1)throw Error('History sampler evidence missing/ambiguous');
  const promptSeconds=asSeconds(prompts[0][1]);
  const overheadSeconds=promptSeconds-result.measured.reduce((a,b)=>a+b.seconds,0);
  if(overheadSeconds<0)throw Error('History clocks disagree');
  return {config,chunks:result.measured,promptSeconds,overheadSeconds};
}
