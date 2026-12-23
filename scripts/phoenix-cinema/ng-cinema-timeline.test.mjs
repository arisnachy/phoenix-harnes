import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCinemaClock,createCinemaTimeline,compileCinemaEdit} from './ng-cinema-timeline.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const profile={engine:'synthetic local engine',hardware:'fixture device',modelSha:sha('model'),width:864,height:480,steps:8};
const rendering={phase:'rendering',workSha:sha('two chunks 107/107 sampled')};
const finalReview={phase:'final-review',workSha:sha('review-two-shot')};
function historical(seconds,receipt,phase=rendering){
  let now=1000;
  const c=createCinemaClock({profile,startedAt:now,now:()=>now,phases:[phase]});
  c.start(0);now+=Math.round(seconds*1000);c.finish(sha(receipt));
  return c.snapshot().observed[0];
}
test('synthetic completed observations feed only exact matching phases and no unsupported total ETA',()=>{
  // Fixture values are invented for portability, not actual performance claims.
  const history=[historical(400,'synthetic-a'),historical(500,'synthetic-b'),
    historical(100,'synthetic-c',{phase:'rendering',workSha:sha('different workload')})];
  let now=1000;
  const c=createCinemaClock({profile,phases:[rendering,finalReview],history,startedAt:now,now:()=>now});
  c.start(0);now+=10000;
  let s=c.snapshot();
  assert.equal(s.estimate.current.seconds,440);assert.equal(s.estimate.current.samples,2);
  assert.equal(s.estimate.remainingSeconds,null);assert.equal(s.estimate.pending[0].seconds,null);
  now+=500000;s=c.snapshot();assert.equal(s.estimate.current.reason,'historical-estimate-exceeded');assert.equal(s.estimate.current.seconds,null);
  c.finish(sha('render receipt'));c.start(1);now+=100;c.finish(sha('review cancelled'),'cancelled');
  s=c.snapshot();assert.equal(s.terminal,'cancelled');assert.equal(s.estimate.remainingSeconds,null);assert.equal(s.phase,null);
});
test('ETA appears for every compatible phase and ignores duplicate or failed receipts',()=>{
  const row=historical(400,'synthetic-a');
  const history=[row,row,{...row,receiptSha:sha('failed'),result:'failed'},historical(50,'review-a',finalReview)];
  let now=1000;
  const c=createCinemaClock({profile,phases:[rendering,finalReview],history,startedAt:now,now:()=>now});
  c.start(0);now+=10000;
  const estimate=c.snapshot().estimate;
  assert.equal(estimate.current.samples,1);
  assert.equal(estimate.remainingSeconds,440);
  const changed=createCinemaClock({profile:{...profile,width:1024},phases:[rendering],history,startedAt:now,now:()=>now});
  changed.start(0);assert.equal(changed.snapshot().estimate.remainingSeconds,null);
});
test('whole-master evidence cannot certify a standalone candidate with different bytes or incomplete dimensions',()=>{
  const t=createCinemaTimeline({revision:sha('reference and exact plan'),shotCount:2});
  const original=sha('standalone native preview');
  t.candidate({ordinal:2,sha:original,artifactId:'owned-local-clip',frames:85});
  t.reviewing(2,original);
  assert.throws(()=>t.evidence({ordinal:2,sha:sha('whole master'),dimension:'visual',result:'mismatch',receiptSha:sha('review'),detail:'Review of different artifact'}));
  assert.throws(()=>t.adjudicate(2,original));
  assert.equal(t.snapshot().shots[1].status,'reviewing');
});
test('recoverable defect is amber, never green until independent corrected hash review passed',()=>{
  const required=['visual','dialogue','technical','continuity','lip-sync'];
  const t=createCinemaTimeline({revision:sha('revision'),shotCount:1,required});
  const a=sha('first'),b=sha('second');
  function review(s,bad){
    t.reviewing(1,s);
    for(const dimension of required)t.evidence({ordinal:1,sha:s,dimension,result:dimension===bad?'mismatch':'pass',receiptSha:sha(s+dimension),detail:dimension===bad?'La taza cambia de mano.':'Comprobación aprobada.'});
    t.adjudicate(1,s);
  }
  t.candidate({ordinal:1,sha:a,artifactId:'one',frames:107});review(a,'continuity');
  let s=t.snapshot().shots[0];assert.equal(s.tone,'amber');assert.equal(s.preview.verdict,'rejected');assert.equal(s.preview.durationSeconds,107/24);
  t.markRendering(1);assert.equal(t.snapshot().shots[0].label,'Estoy mejorando la toma');
  t.candidate({ordinal:1,sha:b,artifactId:'two',frames:96,kind:'editorial-shot'});review(b);
  s=t.snapshot().shots[0];assert.equal(s.label,'Mejora resuelta');assert.equal(s.tone,'green');
  assert.throws(()=>t.acceptAssembly({sha:sha('master'),artifactId:'master',shotShas:[a],checks:{},reviewReceiptSha:sha('receipt')}));
  const checks=Object.fromEntries(required.map(x=>[x,'pass']));
  t.acceptAssembly({sha:sha('master'),artifactId:'verified-master',shotShas:[b],checks,reviewReceiptSha:sha('receipt')});
  assert.equal(t.snapshot().assembly.status,'verified');
});
test('inconclusive evidence is unverified rather than a confirmed defect',()=>{
  const t=createCinemaTimeline({revision:sha('revision'),shotCount:1,required:['visual']});
  const a=sha('candidate');
  t.candidate({ordinal:1,sha:a,artifactId:'preview',frames:96});t.reviewing(1,a);
  t.evidence({ordinal:1,sha:a,dimension:'visual',result:'inconclusive',receiptSha:sha('receipt'),detail:'Falta evidencia del fotograma final.'});
  t.adjudicate(1,a);
  const s=t.snapshot().shots[0];
  assert.equal(s.preview.verdict,'inconclusive');assert.equal(s.finding.type,'unverified');assert.equal(s.tone,'amber');
  t.retryReview(1,a);
  t.evidence({ordinal:1,sha:a,dimension:'visual',result:'pass',receiptSha:sha('second review'),detail:'Fotograma final comprobado.'});
  t.adjudicate(1,a);
  assert.equal(t.snapshot().shots[0].label,'Toma verificada');assert.equal(t.snapshot().history[0].attempts.length,1);
});
test('edit manifest never modifies originals, exact frame ranges, rejects speech interruption and known bad frame',()=>{
  const a=sha('one'),b=sha('two');
  const approvedSources=[{sha:a,frames:107,review:'verified',reviewReceiptSha:sha('review-a'),protectedSpeech:[{start:80,end:92}],badFrames:[106]},{sha:b,frames:102,review:'verified',reviewReceiptSha:sha('review-b'),protectedSpeech:[],badFrames:[0,1]}];
  const revision=sha('rev');
  const d=compileCinemaEdit({revision,segments:[{sha:a,inFrame:0,outFrame:96},{sha:b,inFrame:2,outFrame:98}],approvedSources});
  assert.equal(d.totalFrames,192);assert.equal(d.durationSeconds,8);assert.equal(d.tracks[0].clips[1].timelineRange.start.value,96);assert.equal(d.requiresAssemblyReview,true);
  assert.throws(()=>compileCinemaEdit({revision,segments:[{sha:a,inFrame:0,outFrame:84}],approvedSources}),/speech/);
  assert.throws(()=>compileCinemaEdit({revision,segments:[{sha:b,inFrame:0,outFrame:98}],approvedSources}),/defect/);
  assert.throws(()=>compileCinemaEdit({revision,segments:[{sha:a,inFrame:0,outFrame:70}],approvedSources}),/drops verified speech/);
});
