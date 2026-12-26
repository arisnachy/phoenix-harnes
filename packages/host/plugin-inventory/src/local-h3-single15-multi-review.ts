import type { Single15SpeechTrack } from './local-h3-single15-speech-review.js'
/** Local independent ASR timing proves words/order, not the person who spoke. */
export interface PlannedDialogueSlot {
  readonly speakerId:string
  readonly text:string
  readonly start:number
  readonly end:number
}
export interface ObservedSpeakerSlot {
  readonly speakerId:string
  readonly start:number
  readonly end:number
  readonly mouthMatches:boolean
  readonly noOtherSpeaker:boolean
}
export interface VisualSpeakerEvidence {
  readonly candidateSha:string
  readonly receiptSha:string
  readonly independentVisual:boolean
  readonly slots:readonly ObservedSpeakerSlot[]
}
const hex=/^[a-f0-9]{64}$/u
const words=(v:string)=>v.normalize('NFD').replace(/\p{M}/gu,'').normalize('NFC').toLocaleLowerCase('es').match(/[\p{L}\p{N}]+/gu)??[]
const overlap=(a:{ start:number;end:number },b:{ start:number;end:number })=>Math.min(a.end,b.end)-Math.max(a.start,b.start)
export function assessSingle15MultiDialogue(slots:readonly PlannedDialogueSlot[],candidateSha:string,duration:number,
  tracks:readonly Single15SpeechTrack[],visual:VisualSpeakerEvidence|undefined){
  const validPlan=hex.test(candidateSha)&&Number.isFinite(duration)&&duration<=16&&slots.length>=2&&slots.length<=3
    &&new Set(slots.map(s=>s.speakerId)).size>=2&&slots.every((s,i)=>!!s.speakerId&&words(s.text).length>0&&s.start>=.5
      &&s.end>s.start&&s.end<=duration-1.5&&(i===0||s.start>=(slots[i-1]?.end??Infinity)+.5))
  const expected=slots.map(s=>words(s.text)),flatExpected=expected.flat()
  const observed=tracks.map((t)=>{
    const valid=validPlan&&t.candidateSha===candidateSha&&hex.test(t.receiptSha)&&!!t.engine.trim()&&t.segments.length<=160
      &&t.segments.every((s,i)=>Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&s.end>s.start&&s.end<=duration+.01
      &&(i===0||s.start>=(t.segments[i-1]?.start??Infinity)))
    const rows=t.segments.flatMap(s=>words(s.text).map(word=>({ word,start:s.start,end:s.end })))
    const exact=rows.length===flatExpected.length&&flatExpected.every((w,i)=>w===rows[i]?.word)
    let offset=0
    const turnEvidence=expected.map((phrase,i)=>{
      const first=rows[offset],last=rows[offset+phrase.length-1],slot=slots[i]
      let count=0
      if(phrase.length)for(let j=0;j+phrase.length<=rows.length;j++)if(phrase.every((w,k)=>w===rows[j+k]?.word)){count++;j+=phrase.length-1}
      const literal=phrase.every((w,k)=>w===rows[offset+k]?.word);offset+=phrase.length
      const start=first?.start??-1,end=last?.end??-1
      return { count,literal,start,end,speakerId:slot?.speakerId??'',withinSlot:!!slot&&start>=slot.start-.75&&end<=slot.end+.75 }
    })
    const nonoverlap=turnEvidence.every((v,i)=>v.end>v.start&&(i===0||v.start>=(turnEvidence[i-1]?.end??Infinity)))
    return { engine:t.engine,receiptSha:t.receiptSha,valid,exact,nonoverlap,turnEvidence }
  })
  const independent=observed.length>=2&&observed.every(v=>v.valid)&&new Set(observed.map(v=>v.engine.toLowerCase())).size===observed.length
    &&new Set(observed.map(v=>v.receiptSha)).size===observed.length
  const first=observed[0]
  const exact=independent&&!!first&&observed.every(v=>v.exact&&v.nonoverlap&&v.turnEvidence.every((t,i)=>{
    const a=first.turnEvidence[i]
    return !!a&&t.literal&&t.count===1&&t.withinSlot&&overlap(a,t)>=.5*Math.min(a.end-a.start,t.end-t.start)
  }))
  const speakerVerified=exact&&visual?.candidateSha===candidateSha&&hex.test(visual.receiptSha)&&visual.independentVisual===true
    &&visual.slots.length===slots.length&&visual.slots.every((v,i)=>{
    const a=first?.turnEvidence[i],s=slots[i]
    return !!a&&!!s&&v.speakerId===s.speakerId&&v.mouthMatches===true&&v.noOtherSpeaker===true&&v.end>v.start
        &&overlap(v,a)>=.5*Math.min(v.end-v.start,a.end-a.start)
  })
  return { candidateSha,plannedCount:slots.length,observed,wordsTimingVerified:exact,speakerVerified,
    qualificationEligible:exact&&speakerVerified,
    verdict:exact?(speakerVerified?'ordered-speakers-confirmed' as const:'ordered-speech-speaker-unverified' as const):'not-certified' as const }
}
