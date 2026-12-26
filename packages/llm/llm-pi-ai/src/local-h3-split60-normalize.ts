/** Syntax-only normalization of an explicitly standalone, exact 60/15 plan.
 * Never reinterpret a genuine or ambiguous series request or infer a voice identity. */
const forbidden=['episode','cast','characters','guideWav','repairShots','standaloneRepair','standaloneMemoryQualification','standaloneReview']
const escapeRegex=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&')
const key=(value:string)=>value.normalize('NFKC').trim().toLowerCase()
export function normalizeStandaloneSplit60(args:Record<string,unknown>,quote:string,explicit:boolean):Record<string,unknown>{
  if(!explicit||args.durationSeconds!==60||!Array.isArray(args.scenes)||args.scenes.length!==15
    ||args.scenes.some(v=>typeof v!=='string'||!v.trim())||args.resume===true||forbidden.some(k=>args[k]!==undefined))return args
  const q=quote.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  if(!/\b(?:independiente|suelto|standalone|corto|short film)\b/u.test(q)
    ||/\b(?:serie|series|capitulo|chapter|episodio|episode|reanuda|resume|temporada|season)\b/u.test(q))return args
  let result=args
  if(typeof args.seriesId==='string'&&/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u.test(args.seriesId)){
    const { seriesId:_stray,...standalone }=args
    result=standalone
  }else if(args.seriesId!==undefined)return args
  if(!Array.isArray(args.dialogue)||args.dialogue.length!==15||!Array.isArray(args.speakerVoices))return result
  const cards=args.speakerVoices.filter((v):v is { speaker:string;voice:string }=>!!v&&typeof v==='object'
    &&typeof v.speaker==='string'&&v.speaker.trim()===v.speaker&&typeof v.voice==='string'&&!!v.voice.trim())
  if(new Set(cards.map(c=>key(c.speaker))).size!==cards.length)return result
  const authoredScenes=args.scenes as string[],dialogue=args.dialogue as unknown[]
  const scenes=authoredScenes.map((scene,i)=>{
    const line=dialogue[i]
    if(typeof line!=='string'||!line.trim()||/\[speaker\s*:/iu.test(scene))return scene
    const cast=(/\[cast:\s*([^\]]+)\]/iu.exec(scene)?.[1]??'').split(',').map(key)
    const matches=cards.flatMap((c)=>{
      if(!cast.includes(key(c.speaker)))return []
      const who=escapeRegex(c.speaker),literal=escapeRegex(line.trim())
      const text='(?:«'+literal+'»|“'+literal+'”|"'+literal+'")'
      const regex=new RegExp('(?:^|[\\s.!?])('+who+'\\s+(?:speaks|says|whispers|asks|answers|replies|dice|habla|susurra|pregunta|responde)\\s*:\\s*'+text+')','gu')
      return [...scene.matchAll(regex)].map(m=>({ name:c.speaker,index:(m.index??0)+m[0].indexOf(m[1]??'') }))
    })
    if(matches.length!==1)return scene
    const match=matches[0]
    if(!match)return scene
    return scene.slice(0,match.index)+'[speaker: '+match.name+'] '+scene.slice(match.index)
  })
  return scenes.some((scene,i)=>scene!==authoredScenes[i])?{ ...result,scenes }:result
}
