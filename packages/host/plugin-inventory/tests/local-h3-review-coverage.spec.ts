import { describe,expect,it } from 'vitest'
import { assessSingle15ObservedDialogue,type Single15SpeechTrack } from '../src/local-h3-single15-speech-review.ts'
import {
  assessSingle15MultiDialogue,type PlannedDialogueSlot,type VisualSpeakerEvidence,
} from '../src/local-h3-single15-multi-review.ts'

const H='a'.repeat(64),J='b'.repeat(64),K='c'.repeat(64)
const literal='¿Una llave sobre la mesa?'
const spoken=[{ text:literal,start:7.52,end:9.68 }]
const track=(engine:string,receiptSha:string,segments=spoken):Single15SpeechTrack=>({ engine,candidateSha:H,receiptSha,segments })
const tracks=()=>[track('Parakeet',J),track('Whisper',K)]
describe('independent single-take occurrence evidence',()=>{
  it('accepts aligned exact speech, punctuation and accented spelling; silent evidence is independently corroborated',()=>{
    expect(assessSingle15ObservedDialogue(literal,H,15,tracks()).verdict).toBe('once-confirmed')
    const normalized=[track('Parakeet',J,[{ text:'Una llave sobre la mesa.',start:7.5,end:9.7 }]),track('Whisper',K)]
    expect(assessSingle15ObservedDialogue(literal,H,15,normalized).qualificationEligible).toBe(true)
    expect(assessSingle15ObservedDialogue('',H,15,[track('Parakeet',J,[]),track('Whisper',K,[])])).toMatchObject({
      verdict:'silent-confirmed',qualificationEligible:true,
    })
    expect(assessSingle15ObservedDialogue('',H,15,tracks()).qualificationEligible).toBe(false)
  })
  it('never approves repeated, extra, missing, differently timed or text-divergent speech',()=>{
    const repeating=[...spoken,{ text:literal,start:12.56,end:14.8 }]
    expect(assessSingle15ObservedDialogue(literal,H,15,[track('p',J,repeating),track('w',K,repeating)])).toMatchObject({
      verdict:'repeat-confirmed',qualificationEligible:false,
    })
    for(const altered of [
      [],[{ text:'Otro texto',start:7.5,end:9.7 }],[{ text:literal+' hola',start:7.5,end:9.7 }],
      [{ text:literal,start:1,end:2 }],repeating,
    ]){
      expect(assessSingle15ObservedDialogue(literal,H,15,[track('p',J),track('w',K,altered)]).qualificationEligible).toBe(false)
    }
  })
  it('requires exact candidate, independent receipts and finite ordered whole-track timing',()=>{
    const good=tracks(),first=good[0]!,second=good[1]!
    for(const [sha,duration] of [['bad',15],[H,NaN],[H,0],[H,17]] as const)
      expect(assessSingle15ObservedDialogue(literal,sha,duration,good).qualificationEligible).toBe(false)
    const badTracks:Single15SpeechTrack[]=[
      { ...second,candidateSha:J },{ ...second,receiptSha:'bad' },{ ...second,receiptSha:first.receiptSha },
      { ...second,engine:first.engine.toUpperCase() },{ ...second,engine:' ' },{ ...second,segments:Array(161).fill(spoken[0]) },
    ]
    for(const [start,end] of [[NaN,2],[1,Infinity],[-1,2],[2,2],[14,17]] as const)
      badTracks.push({ ...second,segments:[{ text:literal,start,end }] })
    badTracks.push({ ...second,segments:[{ text:'x',start:3,end:4 },{ text:literal,start:1,end:2 }] })
    for(const bad of badTracks)expect(assessSingle15ObservedDialogue(literal,H,15,[first,bad]).qualificationEligible).toBe(false)
    expect(assessSingle15ObservedDialogue(literal,H,15,[]).qualificationEligible).toBe(false)
    expect(assessSingle15ObservedDialogue(literal,H,15,[first]).qualificationEligible).toBe(false)
  })
})
const slots:PlannedDialogueSlot[]=[
  { speakerId:'Elena',text:'¿Oíste eso?',start:3,end:4.5 },
  { speakerId:'Tomás',text:'Sí, vino del libro.',start:5.25,end:7.5 },
]
const segments=slots.map(s=>({ text:s.text,start:s.start+.1,end:s.end-.1 }))
const dialogueTracks=()=>[track('Parakeet',J,segments),track('Whisper',K,segments)]
const visual=():VisualSpeakerEvidence=>({ candidateSha:H,receiptSha:H,independentVisual:true,
  slots:slots.map(s=>({ ...s,mouthMatches:true,noOtherSpeaker:true })) })
describe('ordered native multi-speaker evidence',()=>{
  it('certifies only both actual ears plus separately observed speaker ownership',()=>{
    const ears=dialogueTracks()
    expect(assessSingle15MultiDialogue(slots,H,15,ears,visual())).toMatchObject({
      verdict:'ordered-speakers-confirmed',qualificationEligible:true,
    })
    expect(assessSingle15MultiDialogue(slots,H,15,ears,undefined)).toMatchObject({
      verdict:'ordered-speech-speaker-unverified',speakerVerified:false,
    })
    for(const bad of [
      { ...visual(),candidateSha:J },{ ...visual(),receiptSha:'bad' },{ ...visual(),independentVisual:false },
      { ...visual(),slots:[] },...[
        { speakerId:'Wrong' },{ mouthMatches:false },{ noOtherSpeaker:false },{ start:4,end:4 },{ start:11,end:12 },
      ].map(p=>({ ...visual(),slots:visual().slots.map((s,i)=>i===0?{ ...s,...p }:s) })),
    ])expect(assessSingle15MultiDialogue(slots,H,15,ears,bad).qualificationEligible).toBe(false)
  })
  it('rejects structurally impossible plans rather than treating ASR as a substitute',()=>{
    const ears=dialogueTracks()
    for(const [sha,duration] of [['bad',15],[H,NaN],[H,17]] as const)
      expect(assessSingle15MultiDialogue(slots,sha,duration,ears,visual()).qualificationEligible).toBe(false)
    for(const bad of [[],slots.slice(0,1),[...slots,...slots],slots.map(s=>({ ...s,speakerId:'Elena' })),
      ...[{ speakerId:'' },{ text:' ' },{ start:0 },{ end:2 },{ end:14 },{ start:4.6 }].map(p=>slots.map((s,i)=>i===1?{ ...s,...p }:s)),
    ])expect(assessSingle15MultiDialogue(bad,H,15,ears,visual()).qualificationEligible).toBe(false)
    const missing=slots.map((s,i)=>i===1?{ ...s,speakerId:undefined }:s) as unknown as PlannedDialogueSlot[]
    expect(assessSingle15MultiDialogue(missing,H,15,ears,visual()).qualificationEligible).toBe(false)
  })
  it('rejects uncorroborated tracks, repeats, unknown words, overlaps and timing outside the plan',()=>{
    const ears=dialogueTracks(),first=ears[0]!,second=ears[1]!
    const badTracks:Single15SpeechTrack[]=[
      { ...second,candidateSha:J },{ ...second,receiptSha:'bad' },{ ...second,receiptSha:first.receiptSha },
      { ...second,engine:first.engine.toUpperCase() },{ ...second,engine:' ' },{ ...second,segments:Array(161).fill(segments[0]) },
      { ...second,segments:[] },{ ...second,segments:[...segments,{ text:slots[0]!.text,start:12,end:13 }] },
      { ...second,segments:[{ text:slots.map(s=>s.text).join(' '),start:3,end:7.1 }] },
      { ...second,segments:segments.map((s,i)=>i===1?{ ...s,text:'Incorrecto' }:s) },
      { ...second,segments:segments.map((s,i)=>i===1?{ ...s,start:3.9 }:s) },
      { ...second,segments:segments.map(s=>({ ...s,start:s.start+2,end:s.end+2 })) },
      { ...second,segments:segments.map((s,i)=>i===1?{ ...s,start:4.5,end:5.1 }:s) },
    ]
    for(const [start,end] of [[NaN,2],[1,Infinity],[-1,2],[2,2],[14,17],[1,2]] as const)
      badTracks.push({ ...second,segments:segments.map((s,i)=>i===1?{ ...s,start,end }:s) })
    for(const bad of badTracks)expect(assessSingle15MultiDialogue(slots,H,15,[first,bad],visual()).qualificationEligible).toBe(false)
    expect(assessSingle15MultiDialogue(slots,H,15,[],visual()).qualificationEligible).toBe(false)
    expect(assessSingle15MultiDialogue(slots,H,15,[first],visual()).qualificationEligible).toBe(false)
  })
})
