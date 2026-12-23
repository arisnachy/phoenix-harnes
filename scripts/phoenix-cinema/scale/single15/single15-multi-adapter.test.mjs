import test from 'node:test';import assert from 'node:assert/strict';import {allocateDialogueTurns,compileMultiDialogueFixture,confirmMultiDialoguePreview} from './single15-multi-adapter.mjs';
const cast=['Elena','Marcos'],voices=[{speaker:'Elena',voice:'Calm Dominican Spanish woman'},{speaker:'Marcos',voice:'Warm Dominican Spanish man'}],turns=[{speakerId:'Elena',text:'¿Oíste eso?'},{speakerId:'Marcos',text:'Sí, vino del libro.',delivery:'whisper softly'}],args={turns,cast,voices,language:'Spanish',requiredLiterals:['¿Oíste eso?','Sí, vino del libro.']};
const plan={durationSeconds:15,scenes:['[cast: Elena, Marcos] Elena looks at the book; Marcos holds a cup.'],imagePrompt:'Anime café',videoPrompt:'A continuous anime shot of two characters at a café.',dialogueTurns:turns,dialogueBeats:['Elena lifts the book.','Elena looks at Marcos.','Marcos lowers the cup.','Marcos meets her gaze.','Both breathe.'],nativeAudio:{language:'Spanish',soundscape:'rain',music:'N/A'},speakerVoices:voices,approvedReferences:[{id:'ref0',path:'reference-0.png',groupMembers:cast}],visualStyle:'Anime'};
test('ordered distinct speaker slots preserve literals, individual rate, pause and quiet tail',()=>{const a=allocateDialogueTurns(args);assert.equal(a.slots[0].rate,2.5);assert.equal(a.slots[1].rate,1.65);assert.equal(a.slots[1].start-a.slots[0].end,.75);assert.ok(a.tailSeconds>=2);assert.deepEqual(a.slots.map(t=>t.text),args.requiredLiterals);assert.deepEqual(a.slots.map(t=>t.speakerId),cast)});
test('reject overbudget, duplicated/unknown identity, identical voice or missing/reordered literal',()=>{for(const bad of [{...args,turns:[{speakerId:'Elena',text:'word '.repeat(30)},{speakerId:'Marcos',text:'short'}]},{...args,turns:[turns[0],{...turns[1],speakerId:'Other'}]},{...args,turns:[turns[0],{...turns[1],speakerId:'Elena'}]},{...args,turns:[...turns,{speakerId:'Elena',text:turns[0].text}]},{...args,voices:[voices[0],{...voices[1],voice:voices[0].voice}]},{...args,requiredLiterals:[turns[1].text,turns[0].text]},{...args,turns:[{...turns[0],start:0},turns[1]]}])assert.throws(()=>allocateDialogueTurns(bad))});
test('same continuous H3 shot with host-owned native inline events and preserved literal metadata',()=>{
 const c=compileMultiDialogueFixture({plan,requiredLiterals:args.requiredLiterals}),doc=JSON.parse(c.fixture.director.shots),s=doc.shots[0];
 assert.equal(doc.shots.length,1);assert.equal(c.fixture.director.project_seconds,15);assert.equal(s.end,15);assert.equal(s.spoken.length,0);
 assert.deepEqual(c.spoken.map(t=>t.text),args.requiredLiterals);
 assert.ok(c.spoken.every(t=>Object.keys(t).sort().join(',')==='delivery,language,schema_version,speaker_id,text,voice'&&t.speaker_id===''));
 assert.match(c.spoken[0].voice,/Elena/);assert.match(c.spoken[1].voice,/Marcos/);
 assert.match(s.text,/camera remains continuous/);assert.match(s.text,/quiet natural reaction/);
 assert.throws(()=>compileMultiDialogueFixture({plan:{...plan,scenes:[plan.scenes[0]+' Marcos asks a question.']}}));
});
test('native CPU preview validation rejects reordered, duplicated, missing or extra events',()=>{
 const c=compileMultiDialogueFixture({plan,requiredLiterals:args.requiredLiterals});
 let prompt=c.shotText;
 for(const [i,s] of c.spoken.entries())prompt=prompt.replace('@voice('+s.voice+') ['+s.language+'] '+s.delivery+': '+s.text,s.voice+' (S'+(i+1)+') '+s.delivery+', <d>['+s.language+'] '+s.text+'</d>');
 const p={ok:true,fps:24,width:864,height:480,requested_frames:362,total_frames:362,issues:[],chunks:[{index:0,mode:'ref2va',story_start_f:0,story_end_f:362,sampled_frames:362,head_frames:0,refs:[{ctx_id:'ref0'}],prompt,shots:[{shot_id:'shot_1',shot_start_f:0,shot_end_f:360,spoken:[],text:c.shotText}]}]};
 assert.equal(confirmMultiDialoguePreview(c,p).renderReady,false);
 for(const mutate of [
 x=>x.chunks[0].shots[0].spoken.push(c.spoken[0]),
 x=>x.chunks[0].prompt+=' '+turns[0].text,
 x=>x.chunks[0].prompt=x.chunks[0].prompt.replace(turns[0].text,'missing'),
 x=>x.chunks[0].prompt=x.chunks[0].prompt.replace(c.closing,'')+' <d>[Spanish] extra</d> '+c.closing,
 x=>x.chunks[0].prompt=c.closing+' '+x.chunks[0].prompt.replace(c.closing,''),
 x=>x.chunks[0].prompt=x.chunks[0].prompt.replace('Visible character Marcos','Visible character Elena'),
 x=>x.chunks[0].prompt=x.chunks[0].prompt.replace(c.spoken[0].voice,'TEMP_VOICE').replace(c.spoken[1].voice,c.spoken[0].voice).replace('TEMP_VOICE',c.spoken[1].voice)
 ]){const bad=structuredClone(p);mutate(bad);assert.throws(()=>confirmMultiDialoguePreview(c,bad))}
});

test('repository worker resolves all imports and rejects execution without the exact Host lease',async()=>{
 const {spawnSync}=await import('node:child_process');
 const {fileURLToPath}=await import('node:url');
 const worker=fileURLToPath(new URL('./ng-single15-multi-worker.mjs',import.meta.url));
 const result=spawnSync(process.execPath,[worker],{encoding:'utf8',timeout:5000});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Explicit host-owned qualification required/);
 assert.doesNotMatch(result.stderr,/ERR_MODULE_NOT_FOUND/);
});

test('real reported Spanish performance instruction leak cannot reach native conditioning',()=>{
 const exact={...plan,dialogueTurns:[{speakerId:'Elena',text:'¿Una llave sobre la mesa?',delivery:'Curiosa, suave, con entonación de pregunta'},{speakerId:'Marcos',text:'Yo sé qué abre.',delivery:'Calmada, baja y estable'}],
 speakerVoices:[{speaker:'Elena',voice:'Warm adult female native Spanish voice, mid-range, soft and curious, natural conversational pace.',speakerAppearance:'adult-woman'},{speaker:'Marcos',voice:'Calm adult male native Spanish voice, low and steady, unhurried delivery.',speakerAppearance:'adult-man'}]};
 const c=compileMultiDialogueFixture({plan:exact,requiredLiterals:exact.dialogueTurns.map(t=>t.text)}),s=JSON.parse(c.fixture.director.shots).shots[0];
 const native=JSON.stringify(c.fixture);assert.ok(!native.includes('Curiosa, suave'));assert.ok(!native.includes('Calmada, baja'));assert.ok(!native.includes('entonación'));
 assert.deepEqual(c.spoken.map(t=>t.text),exact.dialogueTurns.map(t=>t.text));assert.deepEqual(c.spoken.map(t=>t.delivery),['asks','says']);
 assert.match(c.spoken[0].voice,/female, mid-register, warm, soft/);assert.match(c.spoken[1].voice,/male, low-register, calm/);
})

test('one speaker retains the same acoustic identity when delivery changes across turns',()=>{
 const t=[...turns,{speakerId:'Elena',text:'Ahora entiendo.',delivery:'susurra suavemente'}];const c=compileMultiDialogueFixture({plan:{...plan,dialogueTurns:t,dialogueBeats:[...plan.dialogueBeats.slice(0,4),'Elena lowers her book.','Elena looks toward the window.','Both breathe.']},requiredLiterals:t.map(x=>x.text)});assert.equal(c.spoken[0].voice,c.spoken[2].voice);assert.equal(c.spoken[2].delivery,'whispers')
});

test('R97 regression: chronological native voice events precede closing silence, not appended duplicate spoken records',()=>{
 const beats=['Elena lifts the book.','Elena looks at Marcos.','Marcos tightens his jaw.','Marcos meets her gaze.','Both lower their shoulders.'];
 const c=compileMultiDialogueFixture({plan:{...plan,dialogueBeats:beats},requiredLiterals:args.requiredLiterals}),shot=JSON.parse(c.fixture.director.shots).shots[0];
 assert.equal(shot.spoken.length,0,'Native structured spoken records append speech after the final action');
 const pos=beats.map(b=>shot.text.indexOf(b));
 assert.ok(pos.every((p,i)=>p>=0&&(i===0||p>pos[i-1])));
 assert.ok(shot.text.indexOf(turns[0].text)>pos[1]&&shot.text.indexOf(turns[0].text)<pos[2]);
 assert.ok(shot.text.indexOf(turns[1].text)>pos[3]&&shot.text.indexOf(turns[1].text)<pos[4]);
 assert.equal(shot.text.split(turns[0].text).length,2);
 assert.equal(shot.text.split(turns[1].text).length,2);
 assert.throws(()=>compileMultiDialogueFixture({plan:{...plan,dialogueBeats:beats.slice(0,4)}}));
 assert.throws(()=>compileMultiDialogueFixture({plan:{...plan,dialogueBeats:[...beats.slice(0,4),'@voice(narrator) says: extra']}}));
});
