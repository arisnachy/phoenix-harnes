import {basename} from 'node:path';
const text=x=>typeof x==='string'?x:'';
export function convert(plan){
 if(plan.director)throw Error('Only host-authored creative plan accepted');
 const scenes=Array.isArray(plan.scenes)?plan.scenes:[], duration=Number(plan.durationSeconds);
 if(duration!==24||scenes.length!==6)throw Error('Qualification contract: 8, 12 or opt-in 16 seconds of editorial 4s scenes');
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
  let visual=raw.replace(/\[speaker:[^\]]+\]/gi,'').replace(/\[cast:\s*([^\]]+)\]/gi,' Cast: $1. ').replace(/\[anchor:\s*([^\]]+)\]/gi,' Continuity anchor: $1. ');
  for(const r of spoken){
    // Remove the already-assigned utterance so H3 never receives it twice; keep the speaker/action visual.
    visual=visual.replaceAll(r.text,'').replace(/(?:says|whispers|speaks|dice|susurra)\s*:\s*["“”«»]*\s*(?=$|[.;])?/gi,' visibly speaks with natural synchronized mouth movement ').replace(/["“”«»]+\s*$/g,'').trim();
    if(!r.speaker_id)visual+=' The visible character '+r.onScreen+' speaks the line, with synchronized mouth movements, not as off-screen narration.';
  }
  return {id:'shot_'+(i+1),start:i*4,end:(i+1)*4,text:visual,spoken:spoken.map(({onScreen,...line})=>line),media:contexts.map(c=>({schema_version:1,context_id:c.widgets.context_id,role:'context'}))};
 });
 const actual=shotDoc.flatMap(s=>s.spoken.map(v=>v.text));
 if(expected.length&&JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Explicit dialogue not mapped exactly to shots');
 let idea=text(plan.videoPrompt)||text(plan.imagePrompt);for(const line of actual)idea=idea.replaceAll(line,'');
 return {director:{idea,shots:JSON.stringify({format:'h3-director-shots',schema_version:1,shots:shotDoc}),project_seconds:duration,chunk_seconds:4,width:864,height:480,mode:'ref2va',continuity:'video_audio',pin_frames:'22',soundscape:text(plan.nativeAudio?.soundscape)||'Continuous matching ambience',music:text(plan.nativeAudio?.music)||'N/A',style:['Anime','Cinematic','Documentary','Photorealistic'].includes(plan.visualStyle)?plan.visualStyle:'None',output:'video'},contexts};
}
