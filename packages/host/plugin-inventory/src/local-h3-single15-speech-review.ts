/** Independent actual ASR occurrence evidence; no claim based on authored timing. */
export interface TimedSpeechOccurrenceInput {
  readonly text:string
  readonly start:number
  readonly end:number
}
export interface Single15SpeechTrack {
  readonly engine:string
  readonly candidateSha:string
  readonly receiptSha:string
  readonly segments:readonly TimedSpeechOccurrenceInput[]
}
const tokens=(v:string)=>v.normalize('NFD').replace(/\p{M}/gu,'').normalize('NFC').toLocaleLowerCase('es').match(/[\p{L}\p{N}]+/gu)??[]
const hex=/^[a-f0-9]{64}$/u
export function assessSingle15ObservedDialogue(expected:string,candidateSha:string,durationSeconds:number,
  tracks:readonly Single15SpeechTrack[]){
  const phrase=tokens(expected),plannedCount=phrase.length?1:0
  const valid=hex.test(candidateSha)&&Number.isFinite(durationSeconds)&&durationSeconds>0&&durationSeconds<=16
  const observed=tracks.map((t)=>{
    const validTrack=valid&&t.candidateSha===candidateSha&&hex.test(t.receiptSha)&&typeof t.engine==='string'&&t.engine.trim().length>0
      &&t.segments.length<=160&&t.segments.every((s,i)=>typeof s.text==='string'&&Number.isFinite(s.start)&&Number.isFinite(s.end)
        &&s.start>=0&&s.end>s.start&&s.end<=durationSeconds+.01&&(i===0||s.start>=(t.segments[i-1]?.start??Infinity)))
    const words=t.segments.flatMap(s=>tokens(s.text))
    let occurrences=0
    if(phrase.length)for(let i=0;i+phrase.length<=words.length;i++)if(phrase.every((w,k)=>w===words[i+k])){occurrences++;i+=phrase.length-1}
    const exact=words.length===phrase.length&&phrase.every((w,i)=>w===words[i])
    const lexical=t.segments.filter(s=>tokens(s.text).length>0),start=lexical[0]?.start,end=lexical.at(-1)?.end
    return { engine:t.engine,receiptSha:t.receiptSha,count:occurrences,valid:validTrack,exact,
      ...(start!==undefined&&end!==undefined?{ start,end }:{}) }
  })
  const independent=observed.length>=2&&observed.every(v=>v.valid)
    &&new Set(observed.map(v=>v.engine.trim().toLowerCase())).size===observed.length
    &&new Set(observed.map(v=>v.receiptSha)).size===observed.length
  const repeated=independent&&observed.filter(v=>v.count>1).length>=2
  const first=observed[0],start=first?.start,end=first?.end
  const aligned=plannedCount===0||start!==undefined&&end!==undefined&&observed.every(v=>v.start!==undefined&&v.end!==undefined
    &&Math.min(end,v.end)-Math.max(start,v.start)>=.5*Math.min(end-start,v.end-v.start))
  const exact=independent&&aligned&&observed.every(v=>v.count===plannedCount&&v.exact)
  const verdict=repeated?'repeat-confirmed' as const:exact?(plannedCount?'once-confirmed' as const:'silent-confirmed' as const):'not-certified' as const
  return { candidateSha,plannedCount,observed,verdict,qualificationEligible:exact&&!repeated }
}
