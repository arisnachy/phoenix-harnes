import test from 'node:test';
import assert from 'node:assert/strict';
import {convert} from './split24-fresh-plan.mjs';

const plan=()=>({
 durationSeconds:24,imagePrompt:'Two visible actors in a room',scenes:Array.from({length:6},(_,i)=>
  '[cast: Alice, Bob] '+(i===1?'[speaker: Alice] Alice speaks.':i===3?'[speaker: Bob] Bob speaks.':'Both quietly move.')),
 dialogue:['','Hola.','','Gracias.','',''],nativeAudio:{language:'Spanish',voice:'Default',soundscape:'Rain'},
 speakerVoices:[{speaker:'Alice',voice:'A clear woman voice'},{speaker:'Bob',voice:'A low man voice'}],
 approvedReferences:[{id:'ref0',path:'group.png',name:'Scene composition',groupMembers:['Alice','Bob']}]
});
test('group image is not assigned as one speaking person',()=>{
 const f=convert(plan()),shots=JSON.parse(f.director.shots).shots;
 assert.equal(f.contexts[0].widgets.content,'composition');
 assert.equal(f.contexts[0].widgets.name,'Scene composition');
 assert.equal(shots[1].spoken[0].speaker_id,'');
 assert.equal(shots[3].spoken[0].speaker_id,'');
 assert.match(shots[1].spoken[0].voice,/Alice, A clear woman voice/);
 assert.match(shots[3].spoken[0].voice,/Bob, A low man voice/);
 assert.deepEqual(shots.flatMap(s=>s.spoken.map(v=>v.text)),['Hola.','Gracias.']);
 assert.equal(shots.every(s=>s.media[0].context_id==='ref0'),true);
 assert.match(shots[1].text,/visible character Alice/);
 assert.match(shots[3].text,/visible character Bob/);
});
test('group requires exact cast and individual voice, and rejects invalid group',()=>{
 for(const change of [p=>p.speakerVoices.pop(),p=>p.scenes[3]='[cast: Alice] [speaker: Bob] Bob speaks.',
  p=>p.approvedReferences[0].groupMembers=['Alice','Alice']]){
  const p=plan();change(p);assert.throws(()=>convert(p),/Group reference|Invalid explicit group/);
 }
});
test('individual mismatched reference remains rejected',()=>{
 const p=plan();delete p.approvedReferences[0].groupMembers;p.approvedReferences[0].name='Alice';
 assert.throws(()=>convert(p),/only approved character reference: Bob/);
});
