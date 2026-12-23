import test from 'node:test'
import assert from 'node:assert/strict'
import { explicitStandaloneSingle15Conversation } from '../../../llm/llm/src/local-video-shot-lengths.ts'
import { extractSingle15RequiredLiterals,parseSingle15DialogueTurns,parseSingle15DialogueBeats } from '../../../llm/llm-pi-ai/src/local-h3-single15-turns.ts'
import { assessSingle15MultiDialogue } from '../src/local-h3-single15-multi-review.ts'
import { assertSingle15Plan,parseSingle15Marker,single15MultiFiles,assertSingle15MultiNativeProof } from '../src/local-h3-ng-single15.ts'
const H='a'.repeat(64),J='b'.repeat(64),K='c'.repeat(64)
const turns=[{ speakerId:'Elena',text:'¿Oíste eso?' },{ speakerId:'Tomás',text:'Sí, vino del libro.' }]
const [first,second]=turns
assert.ok(first&&second)
const slots=[{ ...first,start:3,end:4.5 },{ ...second,start:5.25,end:7.5 }]
test('human must explicitly request a conversation in the one continuous take; preserve typed literals',()=>{
  const q='Haz una sola toma continua de 15 segundos, una conversación entre dos personajes: «¿Oíste eso?» “Sí, vino del libro.”'
  assert.ok(explicitStandaloneSingle15Conversation(q))
  assert.equal(explicitStandaloneSingle15Conversation('Haz una sola toma continua de 15 segundos sin diálogo entre dos personajes'),false)
  assert.equal(explicitStandaloneSingle15Conversation('Haz un video de 15 segundos con conversación entre dos personajes'),false)
  assert.deepEqual(extractSingle15RequiredLiterals(q),turns.map(t=>t.text))
  assert.deepEqual(parseSingle15DialogueTurns(turns),turns)
  assert.throws(()=>parseSingle15DialogueTurns([{ ...turns[0],start:4 },turns[1]]))
})
test('separate marker and no untrusted dialogueTurns on ordinary one-line request',()=>{
  const m={ version:1,purpose:'single15-multi-candidate-only',qualificationId:'01234567-89ab-cdef-0123-456789abcdef',profileSha:H,
    assetProofSha:H,modelConfigSha:H,sourceRequestId:H,sourceRequestSha:H,referenceSha:H,
    files:Object.fromEntries(single15MultiFiles.map(f=>[f,H])) }
  assert.doesNotThrow(()=>parseSingle15Marker(m,true));assert.throws(()=>parseSingle15Marker(m))
  const plan={ standaloneSingle15:true as const,durationSeconds:15,scenes:['[cast: Elena, Tomás] One camera.'],workspace:'test',
    imagePrompt:'reference',videoPrompt:'scene',nativeAudio:{ language:'Spanish',voice:'natural',soundscape:'rain',music:'N/A' },dialogueTurns:turns }
  assert.throws(()=>assertSingle15Plan(plan))
  const beats=['Elena looks up.','Elena holds the book.','Tomás turns.','Tomás looks back.','Both breathe.']
  assert.throws(()=>assertSingle15Plan({ ...plan,standaloneSingle15Multi:true,requiredDialogueLiterals:[] }))
  assert.doesNotThrow(()=>assertSingle15Plan({ ...plan,standaloneSingle15Multi:true,requiredDialogueLiterals:[],dialogueBeats:beats }))
  assert.deepEqual(parseSingle15DialogueBeats(beats,turns),beats)
  assert.throws(()=>parseSingle15DialogueBeats(beats.slice(1),turns))
  assert.throws(()=>parseSingle15DialogueBeats([...beats.slice(0,4),first.text],turns))
})
test('independent exact ordered word/timing AND actual mouth owner evidence are needed',()=>{
  const segments=[{ text:turns[0]?.text??'',start:3.1,end:4.3 },{ text:turns[1]?.text??'',start:5.4,end:7.1 }]
  const tracks=[{ engine:'Parakeet',candidateSha:H,receiptSha:J,segments },{ engine:'Whisper',candidateSha:H,receiptSha:K,segments }]
  const visual={ candidateSha:H,receiptSha:H,independentVisual:true,slots:slots.map(s=>({ ...s,mouthMatches:true,noOtherSpeaker:true })) }
  assert.equal(assessSingle15MultiDialogue(slots,H,15,tracks,visual).qualificationEligible,true)
  assert.equal(assessSingle15MultiDialogue(slots,H,15,tracks,undefined).speakerVerified,false)
  const wrong={ ...visual,slots:visual.slots.map(s=>({ ...s,speakerId:'wrong' })) }
  assert.equal(assessSingle15MultiDialogue(slots,H,15,tracks,wrong).qualificationEligible,false)
  const repeatedSegment={ text:first.text,start:12,end:13 }
  const repeat=tracks.map(t=>({ ...t,segments:[...segments,repeatedSegment] }))
  assert.equal(assessSingle15MultiDialogue(slots,H,15,repeat,visual).qualificationEligible,false)
  const merged=tracks.map(t=>({ ...t,segments:[{ text:turns.map(x=>x.text).join(' '),start:3,end:7.1 }] }))
  assert.equal(assessSingle15MultiDialogue(slots,H,15,merged,visual).qualificationEligible,false)
})

test('host preclaim admits pinned chronological inline proof and refuses old appended speech',()=>{
  const source=['Until second 1, Elena lifts the key.','During seconds 1 to 2, Elena studies the key.','@voice(Visible Elena) [Spanish] asks: ¿Qué abre?','From second 2 to 3, Tomas looks up.','During seconds 3 to 4, Tomas looks back.','@voice(Visible Tomas) [Spanish] says: No lo sé.','After second 4, both rest lips closed.'].join('\n')
  const prompt=source.replace('@voice(Visible Elena) [Spanish] asks: ¿Qué abre?','Visible Elena (S1) asks, <d>[Spanish] ¿Qué abre?</d>').replace('@voice(Visible Tomas) [Spanish] says: No lo sé.','Visible Tomas (S2) says, <d>[Spanish] No lo sé.</d>')
  const native={ ok:true,total_frames:362,issues:[],chunks:[{ sampled_frames:362,head_frames:0,mode:'ref2va',shots:[{ text:source,spoken:[] }],prompt }] }
  assert.doesNotThrow(()=>assertSingle15MultiNativeProof(native,prompt))
  const old=structuredClone(native);old.chunks[0]!.prompt=prompt.replace('After second 4, both rest lips closed.','')+' extra';assert.throws(()=>assertSingle15MultiNativeProof(old,old.chunks[0]!.prompt))
  const swapped=structuredClone(native);swapped.chunks[0]!.prompt=prompt.replace('Visible Elena (S1)','Visible Tomas (S1)');assert.throws(()=>assertSingle15MultiNativeProof(swapped,swapped.chunks[0]!.prompt))
  assert.throws(()=>assertSingle15MultiNativeProof(native,prompt+' mismatch'))
})
