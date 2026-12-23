interface Split60VoicePlan {
  durationSeconds:number
  scenes:readonly string[]
  dialogue?:readonly string[]
  nativeAudio?:{ language:string;voice:string }
  speakerVoices?:readonly { speaker:string;voice:string }[]
  characterReferences?:readonly { name:string }[]
}
const identity=(name:string)=>name.normalize('NFKC').trim().toLowerCase()
const castOf=(scene:string)=>(/\[cast:\s*([^\]]+)\]/iu.exec(scene)?.[1]??'').split(',').map(n=>n.trim()).filter(Boolean)
const voiceKey=(text:string)=>identity(text).normalize('NFD').replace(/\p{M}/gu,'').replace(/\s+/gu,' ')
function mixedVoice(text:string){
  const value=voiceKey(text)
  return /\b(?:mixed|multiple|both|various|mezcla|mixtas?|ambas|varias|multiples)\s+(?:male|female|voices?|voces|locutores?)\b/u.test(value)
    ||/\b(?:male|man|masculin[ao]|hombre)\s+(?:and|y|or|o|\/)\s+(?:female|woman|femenin[ao]|mujer)\b/u.test(value)
    ||/\b(?:female|woman|femenin[ao]|mujer)\s+(?:and|y|or|o|\/)\s+(?:male|man|masculin[ao]|hombre)\b/u.test(value)
    ||/^(?:none|n\/?a|voice|voz|mixed voices?|voces mixtas?)\.?$/u.test(value)
}
/** Exact split60 group speakers are authored identities, not guessed from a mixed voice field.
 * Call before the single-use claim or reference drawing, including on direct Host callers.
 */
export function assertLocalH3Split60VoiceContract(plan:Split60VoicePlan):void {
  if(plan.durationSeconds!==60||plan.scenes.length!==15)return
  const fail=(detail:string)=>{throw Error('Área de mejora antes de generar: '+detail
    +' Conserva las 15 tomas y el diálogo literal; corrige solo la ficha de voz o su nombre, sin preguntar al usuario.')}
  const audio=plan.nativeAudio
  const language=audio?.language.trim()??''
  if(!language||/[\r\n;\/]|\b(?:and|y|or|o)\b/iu.test(language))fail('indica un idioma nativo único en nativeAudio.language.')
  const initial=castOf(plan.scenes[0]??'')
  const approved=plan.characterReferences?.length?plan.characterReferences.map(r=>r.name):initial
  const visibleKeys=new Set(approved.map(identity))
  const speakers=new Map<string,string>()
  for(const [i,scene] of plan.scenes.entries()){
    if(!plan.dialogue?.[i]?.trim())continue
    const markers=[...scene.matchAll(/\[speaker:\s*([^\]]+)\]/giu)]
    const name=markers[0]?.[1]?.trim()??''
    if(markers.length!==1||!name)fail('Toma '+(i+1)+': indica [speaker: nombre exacto] para su frase.')
    const named=identity(name),visible=castOf(scene)
    if((visible.length||approved.length>1)&&!visible.some(n=>identity(n)===named))fail('Toma '+(i+1)+': el hablante '+name+' debe estar visible en [cast: ...].')
    speakers.set(named,name)
  }
  if(!speakers.size)return
  const multiple=speakers.size>1,group=approved.length>1
  if(!multiple&&!group)return
  if(visibleKeys.size!==approved.length||approved.length<2||[...speakers.keys()].some(n=>!visibleKeys.has(n)))
    fail('declara las identidades exactas de '+[...speakers.values()].join(', ')+' en [cast: ...] inicial y referencias aprobadas.')
  const heard=[...speakers.values()]
  const cards=plan.speakerVoices??[]
  const missing=heard.filter(name=>!cards.some(c=>typeof c.speaker==='string'&&c.speaker.toLowerCase()===name.toLowerCase()
    &&typeof c.voice==='string'&&c.voice.trim()))
  if(missing.length)fail('faltan speakerVoices individuales para '+missing.join(', ')
    +'. Usa [{speaker: nombre exacto, voice: descripción individual}]; nativeAudio.voice mezclada no sustituye las fichas.')
  const selected=heard.map(name=>cards.find(c=>c.speaker.toLowerCase()===name.toLowerCase()))
  const voices=selected.map(c=>c?.voice??'')
  if(voices.some(v=>!v.trim()||mixedVoice(v)))fail('cada hablante necesita una voz individual, no una lista o mezcla genérica.')
  if(new Set(voices.map(voiceKey)).size!==voices.length)fail('cada hablante necesita una descripción de voz distinta.')
  const listed=new Set<string>()
  for(const c of cards){
    const name=identity(c.speaker)
    if(!name||listed.has(name))fail('speakerVoices contiene un nombre vacío o duplicado.')
    listed.add(name)
  }
}
