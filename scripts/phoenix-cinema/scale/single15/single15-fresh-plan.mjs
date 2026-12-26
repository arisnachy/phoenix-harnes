import {basename} from 'node:path';
const text=x=>typeof x==='string'?x:'';
// Same conservative word/CJK rates as assessLocalH3SpeechBudget (Host director).
// Natural English time directions only: no unproven timed <d> syntax.
export function allocateSingleUtterance({literal,language,delivery,duration=15}){
 const norm=v=>text(v).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
 const l=norm(language),d=norm(delivery),phrase=literal.normalize('NFC').trim();
 const words=phrase.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)??[];
 const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,characters=(phrase.match(cjk)??[]).length;
 const units=(characters?(phrase.replace(cjk,' ').match(/[\p{L}\p{N}]+/gu)??[]).length:words.length)+characters/2;
 const rate=/\b(?:slow(?:ly)?|whisper\w*|susurr\w*|despacio|lent\w*|pausad\w*|chuchot\w*|lentement)\b/u.test(d)?1.65:
  /^(?:es(?:[-_]|$)|spanish\b|espanol\b|castellano\b)/u.test(l)?2.5:/^(?:en(?:[-_]|$)|english\b|ingles\b)/u.test(l)?2.7:2.4;
 const available=duration-.5-.75;
 if(!units||units>Math.floor(available*rate))throw Error('Single utterance exceeds authored speech budget');
 // Reserve at least 0.5 s lead and 0.75 s tail; shorter phrases get a longer quiet tail.
 const quarter=v=>Math.ceil(v*4)/4,window=Math.max(1.5,quarter(units/rate+.75));
 if(window>available)throw Error('Single utterance has no safe lead/tail margin');
 const slack=duration-window-.5-.75,start=.5+Math.floor(slack*.35*4)/4,end=start+window;
 return {start,end,rate,units,tail:duration-end};
}
function cleanSpeechDirection(raw,literal){
 let s=raw.replace(/\[speaker:[^\]]+\]/gi,'').replace(/\[cast:\s*([^\]]+)\]/gi,' Cast: $1. ').replace(/\[anchor:\s*([^\]]+)\]/gi,' Continuity anchor: $1. ');
 // A request for repetition or explicit timing is a different creative contract;
 // do not silently override authored words, additional voices or custom timing.
 if(/\b(?:repeat(?:s|ed|ing)?|repite|repetir|twice|two times|dos veces|again and again)\b.{0,45}\b(?:line|question|dialogue|frase|pregunta|words?|utterance)\b|\b(?:line|question|dialogue|frase|pregunta|words?|utterance)\b.{0,45}\b(?:again|twice|dos veces|repeat(?:s|ed|ing)?)\b/iu.test(s))throw Error('Authored repeated dialogue conflicts with one utterance');
 if(/\b(?:at|from|between|after|before|en|desde|entre|despues de)\s+\d+(?:\.\d+)?\s*(?:seconds?|segundos?|s)\b.{0,100}\b(?:says|speaks|asks|whispers|dice|pregunta|susurra)\b/iu.test(s))throw Error('Authored utterance timing requires explicit reconciliation');
 if(literal){
  const count=s.split(literal).length-1;if(count>1)throw Error('Dialogue appears more than once in authored visual direction');
  s=s.replaceAll(literal,'');
 }
 // Remove only unambiguous generic cues to the already-authored line, preserving action and subject.
 s=s.replace(/,?\s+and\s+(?:then\s+)?(?:asks|poses|speaks|says|utters|whispers|delivers)\s+(?:the|a|this|that|her|his)\s+(?:question|line|utterance|dialogue|phrase)\b/giu,'');
 if(literal)s=s.replace(/\s+and\s+(?:then\s+)?(?:asks|speaks|says|utters|whispers)(?=\s*[,.;])/giu,'');
 s=s.replace(/\b(?:no one|nobody|none of them)\s+(?:speaks|talks)\b/giu,'everyone remains quiet');
 s=s.replace(/\b(?:asks|poses)\s+(?:the|a|this|that|her|his)\s+question\b/giu,'looks inquisitively');
 s=s.replace(/\b(?:speaks|says|utters|whispers|delivers)\s+(?:the|this|that|her|his)\s+(?:line|utterance|dialogue|phrase)\b/giu,'remains visibly present');
 s=s.replace(/\b(?:says|whispers|speaks|asks|dice|susurra|pregunta)\s*:\s*["“”«»']*\s*(?=$|[.;])/giu,' remains visibly present').replace(/["“”«»]+\s*$/g,'').trim();
 // Unrecognized speech cues could indicate an actual second speaker or line; replan instead of guessing.
 if(/\b(?:says|whispers|speaks|asks|utters|replies|responds|answers|talks|shouts|dice|susurra|pregunta|responde|contesta|habla|grita)\b/iu.test(s))throw Error('Unresolved additional or ambiguous speech direction; keep the single literal in dialogue only');
 return s;
}

export function convert(plan){
 if(plan.director)throw Error('Only host-authored creative plan accepted');
 const scenes=Array.isArray(plan.scenes)?plan.scenes:[], duration=Number(plan.durationSeconds);
 if(duration!==15||scenes.length!==1)throw Error('Qualification contract: explicit one continuous 15s editorial shot');
 const language=String(plan.nativeAudio?.language||'Spanish');
 const languageTag=/espa|spanish|castellano/i.test(language)?'Spanish':language;
 const dialogue=Array.isArray(plan.dialogue)?plan.dialogue.map(v=>typeof v==='string'?v:text(v.text)):[];
 const refs=Array.isArray(plan.approvedReferences)?plan.approvedReferences:[];
 const identity=x=>text(x).normalize('NFKC').trim().toLowerCase();
 const groups=refs.filter(r=>r.groupMembers!==undefined);
 if(groups.length&&(refs.length!==1||groups.length!==1||!Array.isArray(groups[0].groupMembers)
  ||groups[0].groupMembers.length!==2||new Set(groups[0].groupMembers.map(identity)).size!==2
  ||groups[0].groupMembers.some(n=>!identity(n)||n.length>80||/[\r\n<>\[\]]/.test(n))))throw Error('Invalid explicit group reference');
 const groupMembers=groups.length?groups[0].groupMembers.map(identity):[];
 const contexts=refs.map((r,i)=>({media:'image',widgets:{image:basename(r.path),
  name:groups.length?'Scene composition':text(r.name)||'Character'+(i+1),
  description:text(r.description)||'Preserve exact identity and outfit',content:groups.length?'composition':'character',
  usage:'reference',preserve:'high',context_id:text(r.id)||'ref'+i}}));
 const speakerName=v=>text(v?.speakerId||v?.speaker||v?.name);
 const voiceFor=name=>{
  const values=plan.speakerVoices;
  const candidate=Array.isArray(values)?values.find(v=>speakerName(v).toLowerCase()===name.toLowerCase()):values?.[name];
  return typeof candidate==='string'?candidate:text(candidate?.voice||candidate?.description)||text(plan.nativeAudio?.voice)||'a natural adult on-screen voice';
 };
 const normalizeLine=v=>typeof v==='string'?{text:v}:v||{};
 const expected=dialogue.filter(Boolean);
 const shotDoc=scenes.map((scene,i)=>{
  const raw=typeof scene==='string'?scene:text(scene.text||scene.prompt||scene.videoPrompt);
  if(!raw.trim())throw Error('Empty video scene');
  const marker=raw.match(/\[speaker:\s*([^\]]+)\]/i)?.[1]?.trim()||speakerName(scene);
  const byScene=typeof scene==='object'&&scene!==null&&Object.hasOwn(scene,'dialogue')?(Array.isArray(scene.dialogue)?scene.dialogue:[scene.dialogue]):null;
  let explicit=byScene??(dialogue.length===scenes.length?[dialogue[i]]:dialogue.filter(d=>d&&raw.includes(d)));
  const spoken=explicit.map(normalizeLine).filter(v=>typeof v.text==='string'&&v.text.trim()).map(v=>{
    const speaker=speakerName(v)||marker;
    if(groupMembers.length&&(!speaker||!groupMembers.includes(identity(speaker))
      ||!Array.isArray(plan.speakerVoices)||!plan.speakerVoices.some(v=>identity(speakerName(v))===identity(speaker)&&text(v.voice).trim())
      ||!raw.match(/\[cast:\s*([^\]]+)\]/i)?.[1]?.split(',').some(n=>identity(n)===identity(speaker))))
      throw Error('Group reference requires a named visible cast speaker and explicit individual voice: '+speaker);
    const ref=groupMembers.length?null:contexts.find(c=>identity(c.widgets.context_id)===identity(speaker)||identity(c.widgets.name)===identity(speaker))??(contexts.length===1?contexts[0]:null);
    const onScreen=speaker||ref?.widgets.name||'the visible speaking character';
    if(speaker&&ref&&contexts.length===1&&speaker.toLowerCase()!==ref.widgets.name.toLowerCase()&&speaker.toLowerCase()!==ref.widgets.context_id.toLowerCase())throw Error('Speaker does not match the only approved character reference: '+speaker);
    const voice=text(v.voice)||voiceFor(onScreen);
    return {schema_version:1,text:v.text,speaker_id:ref?.widgets.context_id||'',voice:ref?voice:('The visible on-screen character '+onScreen+', '+voice),language:text(v.language)||languageTag,delivery:'says',onScreen};
  });
  if(spoken.length>1)throw Error('Single15 requires exactly one authored utterance or silence');
  let visual=cleanSpeechDirection(raw,spoken[0]?.text);
  if(spoken.length){
    const r=spoken[0],window=allocateSingleUtterance({literal:r.text,language:r.language,delivery:r.voice,duration});
    visual+=' During seconds '+window.start+' to '+window.end+', '+r.onScreen+' performs the one specified utterance with natural synchronized mouth movement. Before this interval, '+r.onScreen+' continues the planned physical action in quiet closed-mouth acting. After this interval, '+r.onScreen+
      ' completes the ongoing physical action and reaction with relaxed closed lips through the final frame. All other visible people continue their own planned physical actions naturally, with resting closed mouths. The physical ambience continues throughout.';
  }else visual+=' All visible people maintain natural silent acting with resting closed mouths; the physical ambience continues throughout.';
  return {id:'shot_'+(i+1),start:0,end:15,text:visual,spoken:spoken.map(({onScreen,...line})=>line),media:contexts.map(c=>({schema_version:1,context_id:c.widgets.context_id,role:'context'}))};
 });
 const actual=shotDoc.flatMap(s=>s.spoken.map(v=>v.text));
 if(expected.length&&JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Explicit dialogue not mapped exactly to shots');
 const idea=cleanSpeechDirection(text(plan.videoPrompt)||text(plan.imagePrompt),actual[0]);
 return {director:{idea,shots:JSON.stringify({format:'h3-director-shots',schema_version:1,shots:shotDoc}),project_seconds:duration,chunk_seconds:15,width:864,height:480,mode:'ref2va',continuity:'video_audio',pin_frames:'22',soundscape:text(plan.nativeAudio?.soundscape)||'Continuous matching ambience',music:text(plan.nativeAudio?.music)||'N/A',style:['Anime','Cinematic','Documentary','Photorealistic'].includes(plan.visualStyle)?plan.visualStyle:'None',output:'video'},contexts};
}
