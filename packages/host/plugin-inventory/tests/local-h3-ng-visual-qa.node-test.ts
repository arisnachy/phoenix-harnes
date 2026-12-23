import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { reviewNgVisualEvidence, ngPhysicalSeams, ngShotWindows, ngShotWindowSamples, type NgVisualReviewInput } from '../src/local-h3-ng-visual-qa.ts'
import { alignNgShotSpeech } from '../src/local-h3-ng-speech.ts'
import { createH3LocalVisionVerifier } from '../src/local-h3-local-vision.ts'
const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex')
const input:NgVisualReviewInput={ candidateSha:'a'.repeat(64),frames:288,
  shots:[1,2,3].map(ordinal=>({ ordinal,scene:'Mira action '+ordinal,anchor:'Mira opening '+ordinal,cast:['Mira'] })),
  dialogue:['First','Second','Third'],references:[{ label:'Mira',png,sha:createHash('sha256').update(png).digest('hex') }],
  chunks:[{ start:0,end:107/24 },{ start:107/24,end:8 },{ start:8,end:12.25 }] }
const signal=new AbortController().signal
const extract=async(frames:readonly number[])=>frames.map(frame=>({ frame,png }))
const visibleCuts={ status:'measured' as const,schema:1,candidateSha:input.candidateSha,approval:'not-issued' as const,windows:[],candidateCount:0,unreviewedCandidateFrames:[] }
const cut=(frame:number)=>({ frame,first:frame-2,last:frame+2,samples:[frame-2,frame-1,frame,frame+1,frame+2] })
function setup(defect?:number,invalid?:boolean,wrongSpeaker=false){
  const sent:number[][]=[]
  const check=createH3LocalVisionVerifier({
    baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'qwen4' }),
      selectedModelMetadata:()=>({ id:'qwen4',backend:'strata',vision:true }),waitForMediaRestore:async()=>{} },
    mediaLeaseReleased:()=>true,
    extract,fetcher:async(_url,opts)=>{
      const body=JSON.parse(String(opts?.body))
      const frames=body.messages[1].content.filter((c:{ type:string;text?:string })=>c.type==='text'&&c.text?.startsWith('Fotograma real '))
        .map((c:{ text:string })=>Number(c.text.match(/Fotograma real (\d+)/)?.[1]))
      sent.push(frames)
      if(body.messages[0].content.includes('states, lista de pares')){
        const states=frames.map((_f:number,i:number)=>[String.fromCharCode(65+i),
          wrongSpeaker?(i%2?'other-open':'other-closed'):(i%2?'open':'closed')])
        return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
          states,...(wrongSpeaker?{ otherSpeaker:'Other actor' }:{}) }) } }] }))
      }
      const findings=['cast','props','style','continuity','narrative'].map(check=>({ check,
        decision:check==='continuity'&&defect!==undefined&&frames.includes(defect)?'mismatch':'match',
        frames:[frames[0],frames.at(-1)],reason:'Observed evidence' }))
      return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(invalid?{}:{ findings }) } }] }))
    },
  })
  return { sent,deps:{ check,extract,visibleCuts } }
}
test('checks every shot, physical and editorial seam and the exact final assembly',async()=>{
  const { sent,deps }=setup()
  const result=await reviewNgVisualEvidence(input,deps,signal)
  assert.equal(result.status,'consistent-samples')
  assert.equal(result.lipSyncVerified,false)
  assert.equal(result.mouthStatus,'pending')
  assert.deepEqual(sent,[[0,53,106],[107,149,191],[192,239,287],[105,106,107,108,109],[190,191,192,193,194],[94,95,96,97,98],[0,144,287]])
  assert.equal(result.records.length,7)
  assert.deepEqual(ngPhysicalSeams(input),[107,192])
})
test('detecting a ghost at frame 108 prevents certification even if every shot and assembly matches',async()=>{
  const { deps }=setup(108)
  const result=await reviewNgVisualEvidence(input,deps,signal)
  assert.equal(result.status,'visual-mismatch')
  assert.equal(result.records.find(r=>r.kind==='seam')?.verdict.status,'visual-mismatch')
})
test('invalid evidence and missing physical information conservatively return candidate needs review',async()=>{
  const { deps }=setup(undefined,true)
  assert.equal((await reviewNgVisualEvidence(input,deps,signal)).status,'not-certified')
  assert.equal((await reviewNgVisualEvidence({ ...input,chunks:[] },deps,signal)).status,'not-certified')
})

const withSpeech:NgVisualReviewInput={ ...input,
  references:[...input.references,{ label:'group',png,sha:createHash('sha256').update(png).digest('hex') }],
  speechBounds:[{ speaker:'Mira',startFrame:10,endFrame:60 },{ speaker:'Mira',startFrame:107,endFrame:146 },
    { speaker:'Mira',startFrame:208,endFrame:248 }] }
test('uses independent speech bounds and canonical speaker for real mouth evidence, never lipsync certification',async()=>{
  const { deps,sent }=setup()
  const result=await reviewNgVisualEvidence(withSpeech,deps,signal)
  assert.equal(result.status,'consistent-samples')
  assert.equal(result.mouthStatus,'consistent-samples')
  assert.equal(result.lipSyncVerified,false)
  assert.deepEqual(sent[1],[10,22,34,46,59])
  assert.deepEqual(sent[3],[107,116,126,135,145])
  assert.equal(result.records.filter(r=>r.kind==='shot').length,3)
})
test('wrong actor speech is a real visual finding, not a passing mouth result',async()=>{
  const result=await reviewNgVisualEvidence(withSpeech,setup(undefined,false,true).deps,signal)
  assert.equal(result.mouthStatus,'speaker-mismatch')
  assert.equal(result.status,'visual-mismatch')
  assert.equal(result.lipSyncVerified,false)
})
test('missing canonical group and crossed bounds remain pending without guessed mouth evidence',async()=>{
  const result=await reviewNgVisualEvidence({ ...withSpeech,references:input.references },setup().deps,signal)
  assert.equal(result.mouthStatus,'pending')
  const crossed=await reviewNgVisualEvidence({ ...withSpeech,speechBounds:[{ speaker:'Mira',startFrame:80,endFrame:108 }] },setup().deps,signal)
  assert.equal(crossed.mouthStatus,'pending')
  assert.equal(crossed.status,'consistent-samples')
})

test('long authored scenes cannot hide boundary-specific evidence requirements or the next action',async()=>{
  const { deps }=setup()
  const boards:string[]=[]
  const longInput={ ...input,shots:[
    { ordinal:1,scene:'Walk toward the door. '+ 'Extended scene context. '.repeat(110),anchor:'Door exterior',cast:['Mira'] },
    { ordinal:2,scene:'Climb to the telescope. '+ 'Extended scene context. '.repeat(110),anchor:'At ladder base',cast:['Mira'] },
    { ordinal:3,scene:'Touch the telescope eyepiece. '+ 'Extended scene context. '.repeat(110),anchor:'Hand on eyepiece',cast:['Mira'] },
  ] }
  await reviewNgVisualEvidence(longInput,{ ...deps,check:async(review,signal)=>{
    if(review.storyBoard.startsWith('Empalme '))boards.push(review.storyBoard)
    return deps.check(review,signal)
  } },signal)
  const seam=boards.find(b=>b.includes('191 y 192'))!
  assert.ok(seam.includes('Touch the telescope eyepiece'))
  assert.ok(seam.includes('191')&&seam.includes('192'))
  assert.ok(seam.includes('estado fisico observado'))
  assert.ok(seam.includes('accion intermedia'))
  assert.ok(seam.includes('no inferir'))
  assert.ok(seam.length<=1600)
})

test('style review covers the entire frame, not just the actor, and respects explicitly authored hybrid style',async()=>{
  const prompts:string[]=[]
  const evaluate=async(style:string,mismatch:boolean)=>{
    const { deps }=setup()
    return reviewNgVisualEvidence({ ...input,visualStyle:style },{ ...deps,check:async(review,turn)=>{
      const check=createH3LocalVisionVerifier({
        baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'qwen4' }),
          selectedModelMetadata:()=>({ id:'qwen4',backend:'strata',vision:true }),waitForMediaRestore:async()=>{} },
        mediaLeaseReleased:()=>true,extract,fetcher:async(_url,opts)=>{
          const body=JSON.parse(String(opts?.body))
          prompts.push(body.messages[0].content)
          const frames=body.messages[1].content.filter((c:{ type:string;text?:string })=>
            c.type==='text'&&c.text?.startsWith('Fotograma real '))
            .map((c:{ text:string })=>Number(c.text.match(/Fotograma real (\d+)/)?.[1]))
          const findings=['cast','props','style','continuity','narrative'].map(check=>({ check,
            decision:check==='style'&&mismatch?'mismatch':'match',
            frames:[frames[0],frames.at(-1)],reason:mismatch&&check==='style'?'Live action cars visible in anime exterior':'Observed evidence' }))
          return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] }))
        },
      })
      return check(review,turn)
    } },signal)
  }
  assert.equal((await evaluate('anime entero',true)).status,'visual-mismatch')
  assert.equal((await evaluate('anime en personajes; exterior y vehiculos live action expresamente elegidos',false)).status,'consistent-samples')
  assert.ok(prompts.every(p=>p.includes('fondo/interior/exterior')&&p.includes('extras, objetos/vehiculos')))
  assert.ok(prompts.every(p=>p.includes('expresamente un estilo hibrido')&&p.includes('referencia hibrida por accidente')))
})

test('topology review checks object parts despite matching style, and permits legitimate mirror or alternate face',async()=>{
  const prompts:string[]=[]
  const evaluate=async(decision:'match'|'mismatch'|'unclear',reason:string)=>{
    const check=createH3LocalVisionVerifier({
      baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId:'qwen4' }),
        selectedModelMetadata:()=>({ id:'qwen4',backend:'strata',vision:true }),waitForMediaRestore:async()=>{} },
      mediaLeaseReleased:()=>true,extract,fetcher:async(_url,opts)=>{
        const body=JSON.parse(String(opts?.body))
        prompts.push(body.messages[0].content)
        const frames=body.messages[1].content.filter((c:{ type:string;text?:string })=>
          c.type==='text'&&c.text?.startsWith('Fotograma real '))
          .map((c:{ text:string })=>Number(c.text.match(/Fotograma real (\d+)/)?.[1]))
        const findings=['cast','props','style','continuity','narrative'].map(check=>({ check,
          decision:check==='props'?decision:'match',frames:[frames[0],frames.at(-1)],
          reason:check==='props'?reason:'Observed evidence' }))
        return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] }))
      },
    })
    return reviewNgVisualEvidence(input,{ check,extract,visibleCuts },signal)
  }
  assert.equal((await evaluate('mismatch','Same hinge acquires duplicated disconnected component')).status,'visual-mismatch')
  assert.equal((await evaluate('match','Other face seen from reverse angle; identical connections')).status,'consistent-samples')
  assert.equal((await evaluate('unclear','Component occluded; cannot confirm quantity')).status,'not-certified')
  assert.ok(prompts.every(p=>p.includes('cantidad de piezas')&&p.includes('conexiones')&&p.includes('relaciones espaciales')))
  assert.ok(prompts.every(p=>p.includes('reflejo, perspectiva')&&p.includes('caras distintas')&&p.includes('diseno desconocido')))
})

test('actual edit earlier than nominal or cache seam is checked, and a causal defect is not certified',async()=>{
  const { deps,sent }=setup(90)
  const boards:string[]=[]
  const result=await reviewNgVisualEvidence(input,{ ...deps,
    visibleCuts:{ ...visibleCuts,candidateCount:1,windows:[cut(90)] },check:async(review,turn)=>{
      if(review.storyBoard.startsWith('Corte visual candidato'))boards.push(review.storyBoard)
      return deps.check(review,turn)
    } },signal)
  assert.equal(result.status,'visual-mismatch')
  assert.equal(result.visibleCutCoverage,'measured')
  assert.ok(sent.some(frames=>JSON.stringify(frames)===JSON.stringify([88,89,90,91,92])))
  assert.ok(result.records.some(r=>r.kind==='visible-cut-candidate'&&r.verdict.status==='visual-mismatch'))
  assert.ok(boards[0]?.includes('Mira action 1')&&boards[0]?.includes('Mira action 2'))
})
test('an intentional measured cut still needs semantics, and near-nominal cuts get exact samples',async()=>{
  const { deps,sent }=setup()
  const result=await reviewNgVisualEvidence(input,{ ...deps,visibleCuts:{ ...visibleCuts,candidateCount:1,windows:[cut(93)] } },signal)
  assert.equal(result.status,'consistent-samples')
  assert.ok(sent.some(frames=>JSON.stringify(frames)===JSON.stringify([91,92,93,94,95])))
  assert.equal(result.lipSyncVerified,false)
})
test('unavailable, partial, wrong SHA and malformed probe evidence cannot certify even if primary QA matches',async()=>{
  for(const evidence of [undefined,{ ...visibleCuts,candidateSha:'b'.repeat(64) },{ ...visibleCuts,candidateCount:1,windows:[{ ...cut(90),samples:[90] }] },
    { ...visibleCuts,candidateCount:2,windows:[cut(90)],unreviewedCandidateFrames:[91] }]){
    const { deps }=setup()
    const result=await reviewNgVisualEvidence(input,{ ...deps,visibleCuts:evidence } as typeof deps,signal)
    assert.equal(result.status,'not-certified')
    assert.ok(result.records.some(r=>r.kind==='assembly'))
    assert.notEqual(result.visibleCutCoverage,'measured')
  }
  const { deps }=setup(108)
  const { visibleCuts:_ignored,...withoutVisibleCuts }=deps
  assert.equal((await reviewNgVisualEvidence(input,withoutVisibleCuts,signal)).status,'visual-mismatch')
})

test('four take receipt fixes actual scopes, silent boundaries, and previous/next seam context',async()=>{
  const long:NgVisualReviewInput={ ...input,frames:384,
    shots:[1,2,3,4].map(ordinal=>({ ordinal,scene:'Scene '+ordinal,anchor:'Opening '+ordinal,cast:['Mira'] })),
    dialogue:['','','A single line',''],
    chunks:[{ start:0,end:4.458 },{ start:4.458,end:8.708 },{ start:8.708,end:12.25 },{ start:12.25,end:16.5 }] }
  assert.deepEqual(ngShotWindows(long),[{ first:0,endExclusive:107 },{ first:107,endExclusive:209 },
    { first:209,endExclusive:294 },{ first:294,endExclusive:384 }])
  const { deps,sent }=setup()
  const reviews:Parameters<typeof deps.check>[0][]=[]
  const result=await reviewNgVisualEvidence(long,{ ...deps,check:async(review,turn)=>{
    reviews.push(review)
    return deps.check(review,turn)
  } },signal)
  assert.deepEqual(sent.slice(0,4),[[0,53,106],[107,157,208],[209,251,293],[294,338,383]])
  assert.deepEqual(reviews.slice(0,4).map(r=>r.speechExpected),[false,false,true,false])
  const physical=reviews.filter(r=>r.storyBoard.startsWith('Empalme seam'))
  assert.equal(physical.length,3)
  assert.deepEqual(physical.map(r=>r.boundaryFrame),[107,209,294])
  assert.ok(physical[0]?.storyBoard.includes('Scene 1')&&physical[0]?.storyBoard.includes('Scene 2'))
  assert.ok(physical[1]?.storyBoard.includes('Scene 2')&&physical[1]?.storyBoard.includes('Scene 3'))
  assert.ok(physical[2]?.storyBoard.includes('Scene 3')&&physical[2]?.storyBoard.includes('Scene 4'))
  assert.ok(reviews.slice(4).every(r=>r.visualOnly===true&&!r.speechExpected))
  assert.equal(result.mouthStatus,'pending')
  assert.equal(ngShotWindows({ ...long,chunks:[...long.chunks.slice(0,3),{ start:12,end:16.5 }] }),undefined)
})

test('records fail independently; one missing decoded window retries once without erasing later checks',async()=>{
  const { deps }=setup()
  let attempts=0
  const r=await reviewNgVisualEvidence(input,{ ...deps,check:async(review,turn)=>{
    if(review.trimHead===107){
      attempts++
      return { candidateSha:review.candidateSha,lipSyncVerified:false,status:'not-certified',
        reason:'Faltan fotogramas reales en la ventana retenida.' }
    }
    return deps.check(review,turn)
  } },signal)
  assert.equal(attempts,2)
  assert.equal(r.status,'not-certified')
  assert.ok(r.records.some(v=>v.kind==='assembly'&&v.verdict.status==='consistent-samples'))
})

test('actual windows bind independent words beyond nominal boundary and world-state extraction uses identical samples',()=>{
  const shots=[1,2,3,4].map(ordinal=>({ ordinal,scene:'Scene '+ordinal,anchor:'Opening '+ordinal,cast:['Mira'] }))
  const chunks=[{ start:0,end:4.458 },{ start:4.458,end:8.708 },{ start:8.708,end:12.25 },{ start:12.25,end:16.5 }]
  const windows=ngShotWindows({ shots,frames:384,chunks })
  assert.ok(windows)
  assert.deepEqual(windows.map(ngShotWindowSamples),[[0,53,106],[107,157,208],[209,251,293],[294,338,383]])
  const trace={ words:[{ word:'Hola',start:11.7,end:11.9 },{ word:'Mira',start:11.95,end:12.2 }] }
  const bounds=alignNgShotSpeech(windows.map((w,i)=>({ speaker:'Mira',line:i===2?'Hola Mira':'',
    firstFrame:w.first,lastExclusive:w.endExclusive })),trace,trace,'Spanish')
  assert.deepEqual(bounds[2],{ speaker:'Mira',startFrame:281,endFrame:292,latestEndFrame:293 })
  assert.equal(alignNgShotSpeech([{ speaker:'Mira',line:'Hola Mira',firstFrame:192,lastExclusive:288 }],
    trace,trace,'Spanish')[0],undefined)
})

test('six physical windows review only exact delivered 576 frames and all five actual seams',async()=>{
  const shots=Array.from({ length:6 },(_,i)=>({ ordinal:i+1,scene:'Scene '+(i+1),anchor:'Opening',cast:['Mira'] }))
  const clock=[0,4.458,8.708,12.25,16.5,20.042,24.292]
  const long:NgVisualReviewInput={ ...input,frames:576,shots,dialogue:['','','','','',''],chunks:clock.slice(0,-1).map((start,i)=>({ start,end:clock[i+1]! })) }
  assert.deepEqual(ngShotWindows(long),[
    { first:0,endExclusive:107 },{ first:107,endExclusive:209 },{ first:209,endExclusive:294 },
    { first:294,endExclusive:396 },{ first:396,endExclusive:481 },{ first:481,endExclusive:576 },
  ])
  const { deps }=setup()
  const physical:number[]=[]
  const result=await reviewNgVisualEvidence(long,{ ...deps,check:async(review,turn)=>{
    if(review.storyBoard.startsWith('Empalme seam'))physical.push(review.boundaryFrame!)
    return deps.check(review,turn)
  } },signal)
  assert.deepEqual(physical,[107,209,294,396,481])
  assert.equal(result.records.filter(r=>r.kind==='shot').length,6)
  assert.equal(result.lipSyncVerified,false)
  assert.equal(ngShotWindows({ ...long,frames:583 }),undefined)
})

test('approved group composition retains corroborated timing while individual speaker identity stays pending',async()=>{
  const group={ ...input.references[0]!,label:'Scene composition',groupMembers:['Mira','Other'] }
  const result=await reviewNgVisualEvidence({ ...withSpeech,references:[group] },setup().deps,signal)
  assert.equal(result.mouthStatus,'pending')
  assert.equal(result.lipSyncVerified,false)
  assert.ok(result.speechTiming?.some(record=>record.status==='identity-pending'&&record.bounds?.speaker==='Mira'))
  const first=result.records.find(r=>r.kind==='shot'&&r.ordinal===1)?.verdict
  assert.ok(first&&'reason' in first&&first.reason.includes('intervalo ASR verificado; falta retrato individual'))
})
test('truly absent timing remains missing ASR instead of missing portrait',async()=>{
  const result=await reviewNgVisualEvidence({ ...input,speechBounds:[] },setup().deps,signal)
  assert.equal(result.speechTiming?.[0]?.status,'missing-bounds')
  const first=result.records.find(r=>r.kind==='shot'&&r.ordinal===1)?.verdict
  assert.ok(first&&'reason' in first&&first.reason.includes('falta intervalo ASR verificado'))
})
