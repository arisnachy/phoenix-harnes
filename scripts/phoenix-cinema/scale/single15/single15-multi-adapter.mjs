/** DRAFT pure compiler for explicit ordered dialogue turns in one native 15s shot.
 * No runtime/Host activation; must pass actual upstream CPU planner first.
 */
import {basename} from 'node:path';
const requireThat=(v,m)=>{if(!v)throw Error(m)},text=v=>typeof v==='string'?v:'';
const identity=v=>text(v).normalize('NFKC').trim().toLowerCase();
const norm=v=>text(v).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const quarter=v=>Math.ceil(v*4)/4;
function capacity(literal,language,delivery){
 const phrase=literal.normalize('NFC').trim(),words=phrase.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)??[];
 const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,characters=(phrase.match(cjk)??[]).length;
 const units=(characters?(phrase.replace(cjk,' ').match(/[\p{L}\p{N}]+/gu)??[]).length:words.length)+characters/2;
 const l=norm(language),d=norm(delivery),rate=/\b(?:slow(?:ly)?|whisper\w*|susurr\w*|despacio|lent\w*|pausad\w*|chuchot\w*|lentement)\b/u.test(d)?1.65:
  /^(?:es(?:[-_]|$)|spanish\b|espanol\b|castellano\b)/u.test(l)?2.5:/^(?:en(?:[-_]|$)|english\b|ingles\b)/u.test(l)?2.7:2.4;
 requireThat(units>0,'Utterance must contain actual words');return {units,rate,reservedSeconds:Math.max(1.25,quarter(units/rate+.5))};
}
// Native voice metadata is controlled English; raw model annotations are not
// allowed to become acoustic conditioning text. Only the literal is speakable.
function voiceDescriptor(card){
 const v=norm(card.voice),a=norm(card.speakerAppearance);
 const has=(p)=>p.test(v),female=/woman|female|mujer|femenin|girl|nina/.test(a+' '+v),male=/\b(?:man|male|hombre|masculin|boy|nino)\b/.test(a+' '+v);
 const age=/child|kid|boy|girl|nino|nina/.test(a+' '+v)?'child':/elder|senior|older|ancian|mayor/.test(a+' '+v)?'older adult':'adult';
 const sex=female&&!male?'female':male&&!female?'male':'neutral';
 const pitch=has(/\b(?:low|deep|grave|baja|bajo)\b/)?'low-register':has(/\b(?:high|bright|aguda|agudo)\b/)?'high-register':'mid-register';
 const character=has(/\b(?:warm|calid[oa])\b/)?'warm':has(/\b(?:calm|steady|calmad[oa]|tranquil[oa])\b/)?'calm':'clear';
 const softness=has(/\b(?:soft|gentle|suave|whisper\w*|susurr\w*)\b/)?'soft':'natural';
 const pace=has(/\b(?:slow\w*|unhurried|despacio|pausad\w*|lent\w*|whisper\w*|susurr\w*)\b/)?'measured':'conversational';
 const accent=/dominican|dominican[oa]/.test(v)?'Dominican Spanish':/latin american|latinoamerican|spanish|espanol/.test(v)?'Latin American Spanish':'native speech';
 return [age,sex,pitch,character,softness,pace,accent].join(', ');
}
function nativeDelivery(literal,delivery){const d=norm(delivery);if(/\b(?:whisper\w*|susurr\w*)\b/.test(d))return 'whispers';if(/\b(?:shout\w*|grit\w*)\b/.test(d))return 'shouts';return /[?？]$/.test(literal.trim())?'asks':'says';}
/** requiredLiterals is trusted extracted user speech (never model-supplied). */
export function allocateDialogueTurns({turns,cast,voices,language,requiredLiterals=[],durationSeconds=15}){
 requireThat(durationSeconds===15&&Array.isArray(turns)&&turns.length>=2&&turns.length<=3&&Array.isArray(cast)&&cast.length>=2&&cast.length<=6&&new Set(cast.map(identity)).size===cast.length&&cast.every(x=>identity(x)&&x.length<=80&&!/[<>\[\]\r\n]/u.test(x)),'Explicit 2–3 turns and a visible named cast required');
 requireThat(Array.isArray(voices)&&voices.length===cast.length&&new Set(voices.map(v=>identity(v.speaker))).size===voices.length&&voices.every(v=>cast.some(n=>identity(n)===identity(v.speaker))&&text(v.voice).trim()&&v.voice.length<=480)&&new Set(voices.map(v=>identity(v.voice))).size===voices.length,'Each visible speaker needs a distinct exact voice card');
 requireThat(typeof language==='string'&&language.trim()&&Array.isArray(requiredLiterals)&&requiredLiterals.every(x=>typeof x==='string'&&x.trim()),'Explicit native language and trusted literal list required');
 const normalized=turns.map(t=>{
  requireThat(t&&typeof t==='object'&&Object.keys(t).every(k=>['speakerId','text','delivery'].includes(k))&&typeof t.speakerId==='string'&&typeof t.text==='string'&&t.text.trim()&&t.text.length<=500&&!/[<>\[\]\r\n]/u.test(t.text)&&(!Object.hasOwn(t,'delivery')||typeof t.delivery==='string'&&t.delivery.length<=120),'Invalid typed dialogue turn; no caller timing or extra fields');
  const speaker=cast.find(n=>identity(n)===identity(t.speakerId)),card=voices.find(v=>identity(v.speaker)===identity(t.speakerId));
  requireThat(!!speaker&&!!card,'Utterance speaker is not an exact visible cast identity');
  return {speakerId:speaker,text:t.text,voice:card.voice,delivery:text(t.delivery),nativeVoice:voiceDescriptor(card),nativeDelivery:nativeDelivery(t.text,t.delivery),...capacity(t.text,language,card.voice+' '+text(t.delivery))};
 });
 requireThat(new Set(normalized.map(t=>identity(t.speakerId))).size>=2,'At least two distinct speakers required');
 // Repeated literal requires a separate occurrence-aware qualification; don't silently alter user words.
 requireThat(new Set(normalized.map(t=>identity(t.text).replace(/[^\p{L}\p{N}]+/gu,' ').trim())).size===normalized.length,'Repeated authored literal requires explicit occurrence-level support; do not rewrite it');
 let j=0;for(const t of normalized)if(j<requiredLiterals.length&&t.text===requiredLiterals[j])j++;
 requireThat(j===requiredLiterals.length,'Required user literals missing, altered or reordered');
 // Distinguish prepared silence from spoken duration; keep 2 s final closed-mouth tail.
 const lead=1,tail=2,pause=.75,minimum=lead+tail+pause*(normalized.length-1)+normalized.reduce((n,t)=>n+t.reservedSeconds,0);
 requireThat(minimum<=durationSeconds,'Dialogue budget exceeds 15 seconds; replan only creative nonliteral lines or request longer duration, never truncate required words');
 const spare=durationSeconds-minimum;let cursor=lead+Math.floor(spare*.35*4)/4;
 const slots=normalized.map((t,i)=>{const start=cursor,end=start+t.reservedSeconds;cursor=end+pause;return {...t,index:i,start,end}});
 requireThat(slots.at(-1).end<=durationSeconds-tail,'Quiet endpoint margin lost');
 return {durationSeconds,leadSeconds:slots[0].start,tailSeconds:durationSeconds-slots.at(-1).end,pauseSeconds:pause,slots,requiredLiterals:[...requiredLiterals],candidateOnly:true};
}
const hasSpeechCue=s=>/\b(?:says|whispers|speaks|asks|utters|replies|responds|answers|talks|shouts|dice|susurra|pregunta|responde|contesta|habla|grita)\b/iu.test(s);
/** Existing H3 structured spoken[] fields only. Timing is a natural visual direction,
 * not an invented native timecode/speaker context id. */
export function compileMultiDialogueFixture({plan,requiredLiterals=[]}){
 requireThat(plan&&plan.durationSeconds===15&&plan.scenes?.length===1&&typeof plan.scenes[0]==='string'&&plan.scenes[0].trim()&&plan.dialogue===undefined&&!plan.director&&!plan.series&&!plan.guideWav,'Exactly one continuous editorial scene and typed turns expected');
 const refs=plan.approvedReferences;requireThat(refs?.length===1&&refs[0].id==='ref0'&&Array.isArray(refs[0].groupMembers),'One exact previously approved group reference required');
 const ref=refs[0],raw=plan.scenes[0],cast=raw.match(/\[cast:\s*([^\]]+)\]/iu)?.[1]?.split(',').map(x=>x.trim());
 requireThat(cast&&cast.length===ref.groupMembers.length&&new Set(cast.map(identity)).size===cast.length&&ref.groupMembers.every(n=>cast.some(x=>identity(x)===identity(n)))&&!/\[speaker:|\[cut\]|\[scene change\]/iu.test(raw),'Cast must match source and remain in one continuous camera shot');
 const allocation=allocateDialogueTurns({turns:plan.dialogueTurns,cast,voices:plan.speakerVoices,language:plan.nativeAudio?.language,requiredLiterals,durationSeconds:15});
 const visual=raw.replace(/\[cast:\s*([^\]]+)\]/gi,' Cast: $1. ').replace(/\[anchor:\s*([^\]]+)\]/gi,' Continuity anchor: $1. ').trim();
 const idea=text(plan.videoPrompt)||text(plan.imagePrompt);
 requireThat(!hasSpeechCue(visual)&&!hasSpeechCue(idea)&&allocation.slots.every(t=>!visual.includes(t.text)&&!idea.includes(t.text)),'Authored visual/summary must describe physical action only; typed turns own the only literals');
 const lang=/espa|spanish|castellano/i.test(plan.nativeAudio.language)?'Spanish':plan.nativeAudio.language;
 // The upstream structured spoken[] compiler appends voices after shot.text.
 // In a native one-shot conversation this puts them AFTER the closing silence.
 // Use its supported inline @voice grammar, generated only by this host from
 // typed turns, so the upstream event parser retains playback order.
 const beats=plan.dialogueBeats;
 requireThat(Array.isArray(beats)&&beats.length===allocation.slots.length*2+1&&beats.every(b=>typeof b==='string'&&b.trim()&&b.length<=800&&!/[<>@\[\]\r\n]/u.test(b)&&!hasSpeechCue(b)&&allocation.slots.every(t=>!b.includes(t.text))),'Provide ordered non-spoken physical beats: lead, each speaker action, each pause, and closing');
 requireThat(!/[<>@\[\]\r\n]/u.test(visual)&&!/[\r\n\[\]():]/u.test(lang)&&cast.every(n=>!/[\r\n\[\]():@]/u.test(n)),'Unsafe native dialogue syntax delimiter');
 const time=n=>String(Number(n.toFixed(2)));
 const spoken=allocation.slots.map(t=>({schema_version:1,text:t.text,speaker_id:'',voice:'Visible character '+t.speakerId+', '+t.nativeVoice,language:lang,delivery:t.nativeDelivery}));
 requireThat(new Map(allocation.slots.map(t=>[identity(t.speakerId),t.nativeVoice])).size===new Set(allocation.slots.map(t=>t.nativeVoice)).size,'Voice identities need distinguishable controlled acoustic descriptions');
 const lead='Until second '+time(allocation.leadSeconds)+', '+beats[0].trim()+' Visible people have resting closed lips.';
 const direction=[visual,'The camera remains continuous.',lead], anchors=[];
 for(const t of allocation.slots){
  const cue='During seconds '+time(t.start)+' to '+time(t.end)+',',line=spoken[t.index];
  direction.push(cue+' '+beats[2*t.index+1].trim()+' The listening people have resting closed lips.');
  direction.push('@voice('+line.voice+') ['+line.language+'] '+line.delivery+': '+line.text);
  anchors.push(cue);
  const next=allocation.slots[t.index+1];if(next)direction.push('From second '+time(t.end)+' to '+time(next.start)+', '+beats[2*t.index+2].trim()+' A quiet natural reaction, lips resting closed.');
 }
 const closing='After second '+time(allocation.slots.at(-1).end)+',';
 direction.push(closing+' '+beats.at(-1).trim()+' All visible people have resting closed mouths and stable physical ambience through the final frame.');
 const shotText=direction.join('\n');
 const doc={format:'h3-director-shots',schema_version:1,shots:[{id:'shot_1',start:0,end:15,text:shotText,spoken:[],media:[{schema_version:1,context_id:'ref0',role:'context'}]}]};
 const fixture={director:{idea:visual,shots:JSON.stringify(doc),project_seconds:15,chunk_seconds:15,width:864,height:480,mode:'ref2va',continuity:'video_audio',pin_frames:'22',soundscape:text(plan.nativeAudio.soundscape)||'Continuous matching ambience',music:text(plan.nativeAudio.music)||'N/A',style:['Anime','Cinematic','Documentary','Photorealistic'].includes(plan.visualStyle)?plan.visualStyle:'None',output:'video'},contexts:[{media:'image',widgets:{image:basename(ref.path),name:'Scene composition',description:text(ref.description)||'Preserve the approved group identities and outfits',content:'composition',usage:'reference',preserve:'high',context_id:'ref0'}}]};
 return {fixture,allocation,spoken,shotText,anchors,closing,candidateOnly:true};
}
/** Native planner evidence: fail if upstream cannot carry ordered multiple spoken blocks. */
export function confirmMultiDialoguePreview(compiled,preview){
 const c=preview?.chunks?.[0];requireThat(preview?.ok===true&&preview.fps===24&&preview.width===864&&preview.height===480&&preview.requested_frames===362&&preview.total_frames===362&&preview.chunks.length===1&&c.index===0&&c.mode==='ref2va'&&c.story_start_f===0&&c.story_end_f===362&&c.sampled_frames===362&&c.head_frames===0&&preview.issues?.length===0&&c.refs?.some(r=>r.ctx_id==='ref0'),'Native CPU planner did not retain one continuous 362-frame take and group reference');
 requireThat(c.shots?.length===1&&c.shots[0].shot_id==='shot_1'&&c.shots[0].shot_start_f===0&&c.shots[0].shot_end_f===360,'Editorial shot identity changed');
 const out=c.shots[0];requireThat(Array.isArray(out.spoken)&&out.spoken.length===0&&out.text===compiled.shotText,'Native planner changed or duplicated inline dialogue events');
 let last=-1;const speakerIds=new Map();
 for(const [i,s] of compiled.spoken.entries()){
  if(!speakerIds.has(s.voice))speakerIds.set(s.voice,speakerIds.size+1);
  const voiceEvent=s.voice+' (S'+speakerIds.get(s.voice)+') '+s.delivery+', <d>['+s.language+'] '+s.text+'</d>';
  const position=c.prompt.indexOf(voiceEvent),anchor=c.prompt.indexOf(compiled.anchors[i]);
  const next=c.prompt.indexOf(compiled.anchors[i+1]??compiled.closing);
  requireThat(anchor>last&&position>anchor&&next>position&&c.prompt.split(s.text).length===2&&c.prompt.includes(s.voice),'Native dialogue is not interleaved with its playback action and closing silence');
  last=position;
 }
 requireThat((c.prompt.match(/<d>/g)??[]).length===compiled.spoken.length,'Unexpected native vocal event');
 return {plannedOnly:true,utteranceCount:compiled.spoken.length,nativeSingleChunk:true,renderReady:false};
}
