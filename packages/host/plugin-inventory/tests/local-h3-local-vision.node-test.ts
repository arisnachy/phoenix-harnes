import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { createH3LocalVisionVerifier, verifyH3Anchor, reviewH3ObservedActionBridge } from '../src/local-h3-local-vision.ts'

const selectedModelId = 'strata:qwen4-test'
const pixel = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')
const picture = { label: 'Referencia', png: pixel, sha: createHash('sha256').update(pixel).digest('hex') }
const input = { candidateSha: 'a'.repeat(64), storyBoard: 'La puerta sigue cerrada.', references: [picture],
  rawFrames: 158, trimHead: 22, trimTail: 0 }
const local = {
  snapshot: () => ({ phase: 'running', selectedModelId }),
  selectedModelMetadata: () => ({ backend: 'strata', id: selectedModelId, vision: true }),
  waitForMediaRestore: async () => {},
}
const common = {
  baseURL: 'http://127.0.0.1:17842/v1',
  manager: local, mediaLeaseReleased: () => true,
  extract: async (frames: readonly number[]) => frames.map(frame => ({ frame, png: pixel })),
}
test('asks the exact local Strata route with inline image bytes and does not claim lip sync', async () => {
  const fetcher: typeof fetch = async (url, options) => {
    assert.equal(String(url), 'http://127.0.0.1:17842/v1/chat/completions')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('x-phoenix-local-model-id'), selectedModelId)
    const body = JSON.parse(String(options?.body))
    assert.equal(body.model, selectedModelId)
    assert.equal(body.stream, false)
    assert.match(body.messages[0].content,/fuera de encuadre/u)
    assert.match(body.messages[0].content,/vestuario.*corte/u)
    assert.equal(body.messages[1].content.filter((part: { type: string }) => part.type === 'image_url').length, 4)
    assert.ok(JSON.stringify(body).includes(pixel.toString('base64')))
    const findings = ['cast', 'props', 'style', 'continuity'].map(check => ({
      check, decision: 'match', frames: [22, 157], reason: 'Visible.',
    }))
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ findings }) } }] })
  }
  const verifier = createH3LocalVisionVerifier({ ...common, fetcher })
  const result = await verifier(input, new AbortController().signal)
  assert.equal(result.status, 'consistent-samples')
  assert.equal(result.lipSyncVerified, false)
})

test('blocks external/redirection-prone routes and does not start vision inside a media lease', async () => {
  const fail: typeof fetch = async () => { throw Error('unexpected network') }
  assert.throws(() => createH3LocalVisionVerifier({ ...common, baseURL: 'https://example.org/v1', fetcher: fail }), /loopback/u)
  const verifier = createH3LocalVisionVerifier({ ...common, mediaLeaseReleased: () => false, fetcher: fail,
    manager: { ...local, waitForMediaRestore: async () => { throw Error('deadlock risk') } } })
  assert.match((await verifier(input, new AbortController().signal)).status, /not-certified/u)
})

const findings = ['cast', 'props', 'style', 'continuity'].map(check => ({
  check, decision: 'match', frames: [22, 157], reason: 'Visible.',
}))
const exactJson = JSON.stringify({ findings })

test('supports a single JSON fence and reserves a bounded visible verdict budget', async () => {
  let requested: Record<string, unknown> | undefined
  const fetcher: typeof fetch = async (_url, options) => {
    requested = JSON.parse(String(options?.body)) as Record<string, unknown>
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '\x60\x60\x60json\n' + exactJson + '\n\x60\x60\x60' } }] })
  }
  const result = await createH3LocalVisionVerifier({ ...common, fetcher })(input, new AbortController().signal)
  assert.equal(result.status, 'consistent-samples')
  assert.equal(requested?.max_tokens, 2048)
  assert.deepEqual(requested?.chat_template_kwargs, { enable_thinking: false })
  assert.equal(requested?.reasoning_effort, 'low')
})

test('does not accept truncation, prose-wrapped JSON, unfinished responses or reasoning as evidence', async () => {
  for (const [finish_reason, content] of [
    ['length', exactJson], ['stop', 'Te muestro el JSON: ' + exactJson], ['stop', ''],
    ['tool_calls', exactJson], [undefined, exactJson],
  ]) {
    const fetcher: typeof fetch = async () => Response.json({
      choices: [{ finish_reason, message: { content, reasoning_content: exactJson } }],
    })
    const result = await createH3LocalVisionVerifier({ ...common, fetcher })(input, new AbortController().signal)
    assert.equal(result.status, 'not-certified')
  }
})

test('timeline review samples middle events and refuses premature narrative milestones across genres', async () => {
  for (const [current, future, reason] of [
    ['A traveler waits on an empty platform.', 'A train arrives in the next shot.', 'Train visible prematurely.'],
    ['A chef prepares a sealed box.', 'The box opens to reveal a cake later.', 'Cake appears before the reveal.'],
  ] as const) {
    const fetcher: typeof fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body))
      assert.match(body.messages[0].content, /narrative/u)
      const parts = body.messages[1].content
      assert.ok(parts.some((p: { text?: string }) => p.text?.includes(future)))
      assert.ok(parts.some((p: { text?: string }) => p.text?.includes('Aitana')&&p.text?.includes('reparto')))
      assert.ok(parts.some((p: { text?: string }) => p.text?.includes('camera stays in the same axis')))
      assert.ok(parts.some((p: { text?: string }) => p.text?.includes('Fotograma real 89')))
      const findings = ['cast', 'props', 'style', 'continuity', 'narrative'].map(check => ({
        check, decision: check === 'narrative' ? 'mismatch' : 'match',
        frames: check === 'narrative' ? [89] : [22, 157],
        reason: check === 'narrative' ? reason : 'Visible.',
      }))
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ findings }) } }] })
    }
    const result = await createH3LocalVisionVerifier({ ...common, fetcher })({
      ...input, storyBoard: current, timeline: { ordinal: 1, futureScenes: [future], visualStyle: 'consistent 2D',visibleCast:['Aitana'],openingAnchor:'camera stays in the same axis' },
    }, new AbortController().signal)
    assert.equal(result.status, 'visual-mismatch')
  }
})

test('rejects a displaced prop in the reference still before spending a video render', async () => {
  const fetcher: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body))
    assert.match(body.messages[0].content, /posici[oó]n/u)
    assert.ok(body.messages[1].content.some((p: { text?:string }) => p.text?.includes('maleta encima del banco')))
    return Response.json({ choices: [{ finish_reason:'stop',message:{ content:JSON.stringify({
      findings:['cast','props','style','composition'].map(check=>({ check,
        decision:check==='props'?'mismatch':'match',reason:check==='props'?'La maleta está en el piso.':'Coincide.' })),
    }) } }] })
  }
  const result=await verifyH3Anchor({ png:pixel,prompt:'Una maleta encima del banco.',references:[],ordinal:1 },
    { ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch')
  assert.match(result.reason ?? '',/maleta/u)
})
test('cannot certify a still from fabricated or incomplete review', async () => {
  const fetcher: typeof fetch=async()=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:'{"findings":[]}' } }] })
  const result=await verifyH3Anchor({ png:pixel,prompt:'Still with an empty room.',references:[],ordinal:1 },
    { ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'unclear')
})

const mouthFixture=(frames:readonly(string|number)[]=['A','B','C','D','E'],unclear=false)=>({
  states:frames.map((frame,i)=>[frame,unclear?'unclear':i===2?'open':'closed']),
})
test('spoken review splits scene and mouth, preserving mandatory frames, refs and attribution', async () => {
  const { localH3VisionBudgetMs }=await import('../src/local-h3-local-vision.ts')
  assert.equal(localH3VisionBudgetMs(1),60_000)
  assert.equal(localH3VisionBudgetMs(9),220_000)
  assert.throws(()=>localH3VisionBudgetMs(10))
  const phases:number[]=[]
  const fetcher:typeof fetch=async (_url,options)=>{
    const body=JSON.parse(String(options?.body))
    const parts=body.messages[1].content
    const count=parts.filter((part:{ type:string })=>part.type==='image_url').length
    phases.push(count)
    if(phases.length===1){
      assert.equal(count,6)
      assert.ok(parts.some((p:{ text?:string })=>p.text?.includes('Fotograma real 89')))
      assert.ok(parts.some((p:{ text?:string })=>p.text?.includes('Prior end')))
      assert.ok(parts.some((p:{ text?:string })=>p.text?.includes('Future action')))
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:[
        ...findings,{ check:'narrative',decision:'match',frames:[22,157],reason:'Visible.' },
      ] }) } }] })
    }
    assert.equal(count,7)
    for(const frame of [48,58,69,79,90])assert.ok(parts.some((p:{ text?:string })=>p.text?.includes('Fotograma real '+frame+'; ASR: inside')))
    assert.ok(!parts.some((p:{ text?:string })=>p.text?.includes('Prior end')||p.text?.includes('Future action')))
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(mouthFixture()) } }] })
  }
  const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
    references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' },{ ...picture,label:'Prior end' }],
    timeline:{ ordinal:2,futureScenes:['Future action.'] },speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
  assert.deepEqual(phases,[6,7])
  assert.equal(result.status,'consistent-samples')
})

test('spoken phase failure does not certify and cites exact phase; no cross-phase fabricated frame',async()=>{
  for(const mode of ['scene-timeout','mouth-timeout','mouth-frame','mouth-unclear'] as const){
    let calls=0
    const fetcher:typeof fetch=async()=>{
      calls++
      if(mode==='scene-timeout'&&calls===1||mode==='mouth-timeout'&&calls===2)return Response.json({}, { status:503 })
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(mouthFixture(mode==='mouth-frame'?[22,'B','C','D','E']:undefined,mode==='mouth-unclear')) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
      references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],
      speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(result.status,'not-certified')
    assert.ok('reason' in result)
    assert.match(result.reason??'',mode==='scene-timeout'?/Escena.*HTTP 503/u:mode==='mouth-timeout'?/Boca.*HTTP 503/u:/Boca|mouth/u)
    assert.equal(calls,mode==='scene-timeout'?1:mode==='mouth-frame'?4:2)
  }
})
test('network and unfinished responses preserve safe reasons but never certify or leak backend content',async()=>{
  for(const [fetcher,expected] of [
    [async()=>{throw Error('private response path')},/transporte/u],
    [async()=>Response.json({ private:'private response path' },{ status:503 }),/HTTP 503/u],
    [async()=>Response.json({ choices:[{ finish_reason:'length',message:{ content:'private response path' } }] }),/incompleto/u],
    [async()=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:'private response path' } }] }),/JSON/u],
  ] as const){
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })(input,new AbortController().signal)
    assert.equal(result.status,'not-certified')
    assert.ok('reason' in result)
    assert.match(result.reason??'',expected)
    assert.doesNotMatch(result.reason??'',/private response path/u)
  }
})

test('local timeout produces a count-and-budget diagnostic, while user cancellation propagates',async (t)=>{
  let budget=0
  t.mock.method(AbortSignal,'timeout',(ms:number)=>{
    budget=ms
    return AbortSignal.abort(new DOMException('deadline','TimeoutError'))
  })
  const fetcher:typeof fetch=async (_url,options)=>{
    options?.signal?.throwIfAborted()
    throw Error('expected abortion')
  }
  const verify=createH3LocalVisionVerifier({ ...common,fetcher })
  const result=await verify(input,new AbortController().signal)
  assert.equal(budget,120_000)
  assert.equal(result.status,'not-certified')
  assert.ok('reason' in result)
  assert.match(result.reason??'',/4 imágenes.*120 segundos/u)
  const cancelled=new AbortController()
  cancelled.abort()
  await assert.rejects(verify(input,cancelled.signal),{ name:'AbortError' })
})

test('focused phase accepts exact labels but never interprets arbitrary image ordinals as frame numbers',async()=>{
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    assert.match(body.messages[0].content,calls<3?/A.*22/u:/A.*48/u)
    if(calls===1||calls===2){
      const result=findings.map((f,i)=>({ ...f,frames:calls===1&&i===0?[1]:['A','C'] }))
      if(calls===2)assert.match(body.messages[0].content,/Corrección de esquema/u)
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:result }) } }] })
    }
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(mouthFixture()) } }] })
  }
  const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
    references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
  assert.equal(calls,3)
  assert.equal(result.status,'consistent-samples')
  assert.ok('findings' in result)
  assert.deepEqual(result.findings.find(f=>f.check==='mouth')?.frames,[48,58,69,79,90])
})

test('malformed schema retries once; valid visual mismatch is never retried',async()=>{
  for(const mode of ['duplicate','extra','missing','mismatch'] as const){
    let calls=0
    const fetcher:typeof fetch=async()=>{
      calls++
      const rows=mode==='duplicate'?findings.map((f,i)=>i===1?findings[0]:f):
        mode==='extra'?findings.map((f,i)=>i===0?{ ...f,unexpected:true }:f):
          mode==='missing'?findings.slice(1):
            calls===1?findings.map((f,i)=>i===0?{ ...f,decision:'mismatch' }:f):[]
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(mode==='mismatch'&&calls===2?mouthFixture():{ findings:rows }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
      references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,mode==='mismatch'?'visual-mismatch':'not-certified')
    if(mode!=='mismatch'){assert.ok('reason' in result);assert.match(result.reason??'',/duplicada|adicionales|Cantidad/u)}
  }
})

test('scene-only uses labeled strict schema; missing spoken ASR is never treated as silence or certified',async()=>{
  for(const speechExpected of [false,true]){
    let calls=0
    const fetcher:typeof fetch=async(_url,options)=>{
      calls++
      const body=JSON.parse(String(options?.body))
      assert.match(body.messages[0].content,/A.*22/u)
      if(calls===2)assert.match(body.messages[0].content,/Corrección de esquema/u)
      const parts=body.messages[1].content
      assert.ok(parts.some((p:{ text?:string })=>p.text?.includes(speechExpected?'Diálogo esperado':'No hay dialogo previsto')))
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:findings.map((f,i)=>({
        ...f,frames:calls===1&&i===0?[1]:['A','C'],
      })) }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,speechExpected },new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,speechExpected?'not-certified':'consistent-samples')
    assert.equal(result.lipSyncVerified,false)
    if(speechExpected){assert.ok('reason' in result);assert.match(result.reason??'',/Boca.*ASR/u)}
  }
})

test('compact mouth tuple map diagnoses malformed count, duplicate, state and alternate identity without raw text',async()=>{
  for(const mode of ['missing','duplicate','enum','other-name'] as const){
    let calls=0
    const fetcher:typeof fetch=async()=>{
      calls++
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      const states=mouthFixture().states
      if(mode==='missing')states.pop()
      if(mode==='duplicate')states[1]=['A','closed']
      if(mode==='enum')states[2]=['C','private-invalid-value']
      if(mode==='other-name')states[2]=['C','other-open']
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ states }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
      references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(calls,4)
    assert.equal(result.status,'not-certified')
    assert.ok('reason' in result)
    assert.match(result.reason??'',mode==='missing'?/cantidad/u:mode==='duplicate'?/duplicada/u:mode==='enum'?/estado inválido/u:/otherSpeaker/u)
    assert.doesNotMatch(result.reason??'',/private-invalid-value/u)
  }
})

test('targeted repair rechecks only unclear real sample after contrast, and preserves the four clear observations',async()=>{
  for(const resolved of [true,false]){
    let calls=0
    const fetcher:typeof fetch=async(_url,options)=>{
      calls++
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      const parts=JSON.parse(String(options?.body)).messages[1].content
      if(calls===2)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        states:[['A','unclear'],['B','closed'],['C','closed'],['D','open'],['E','open']],
      }) } }] })
      assert.equal(parts.filter((p:{ type:string })=>p.type==='image_url').length,3)
      assert.ok(parts.some((p:{ text?:string })=>p.text?.includes('Fotograma real 48')))
      assert.ok(!parts.some((p:{ text?:string })=>p.text?.includes('Fotograma real 69')))
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ states:[['A',resolved?'closed':'unclear']] }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
      references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(calls,3)
    assert.equal(result.status,resolved?'consistent-samples':'not-certified')
    assert.equal(result.lipSyncVerified,false)
  }
})

test('persistent full schema failure falls back to exact separate 3/2 frame groups once',async()=>{
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
    const parts=JSON.parse(String(options?.body)).messages[1].content
    if(calls<=3)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:'{"states":[]}' } }] })
    assert.equal(parts.filter((p:{ type:string })=>p.type==='image_url').length,calls===4?5:4)
    const states=calls===4?[['A','closed'],['B','closed'],['C','open']]:[['A','open'],['B','closed']]
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ states }) } }] })
  }
  const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
    references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
  assert.equal(calls,5)
  assert.equal(result.status,'consistent-samples')
  assert.equal(result.lipSyncVerified,false)
})

test('a conflicting or verified other actor is never repaired into an expected-speaker match',async()=>{
  for(const ambiguous of [false,true]){
    let calls=0
    const fetcher:typeof fetch=async()=>{
      calls++
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      const states=[['A','closed'],['B','other-closed'],['C','other-open'],['D',ambiguous?'unclear':'other-open'],['E','closed']]
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ states,otherSpeaker:'Luis' }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher })({ ...input,
      references:[{ ...picture,label:'group' },{ ...picture,label:'Ana' }],speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,ambiguous?'not-certified':'visual-mismatch')
  }
})

test('no-contrast full frames request native detail only, merge visible contrast and never erase competing actor evidence',async()=>{
  for(const mode of ['resolve','unclear','other','ambiguous-crop'] as const){
    let calls=0,detailCalls=0,crops=0
    const full=Buffer.from(pixel);full.writeUInt32BE(864,16);full.writeUInt32BE(480,20)
    const portrait=Buffer.from(pixel);portrait.writeUInt32BE(160,16);portrait.writeUInt32BE(160,20)
    const fetcher:typeof fetch=async(_url,options)=>{
      calls++
      const body=JSON.parse(String(options?.body)),instruction=body.messages[0].content
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      if(calls===2)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        states:[['A','unclear'],['B','closed'],['C','closed'],['D','closed'],['E',mode==='other'?'other-open':'closed']],
        ...(mode==='other'?{ otherSpeaker:'Luis' }:{}),
      }) } }] })
      if(instruction.includes('coordenadas enteras')){
        return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
          match:mode==='ambiguous-crop'&&calls===3?'ambiguous':'unique',speaker:'Ana',visiblePeople:1,identity:'match',face:'visible',otherPeopleInBox:false,
          coordinateSystem:'pixels',box:[300,80,460,250],
        }) } }] })
      }
      if(instruction.includes('RECORTE REAL'))return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ sameIdentity:true,face:'visible',otherPeople:false,portrait:true }) } }] })
      assert.match(instruction,/detalle/u)
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        states:mode==='ambiguous-crop'?[['A','open'],['B','closed']]:[['A','closed'],['B',mode==='resolve'?'open':'unclear'],['C','closed']],
      }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher,
      extractDetail:async (frames)=>{detailCalls++;assert.deepEqual(frames,[48,69,79]);return frames.map(frame=>({ frame,png:full }))},
      cropPng:async(_png,rect)=>{
        crops++;const crop=Buffer.from(pixel);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
      },
    })({ ...input,references:[{ ...picture,label:'group' },{ label:'Ana',png:portrait,sha:createHash('sha256').update(portrait).digest('hex') }],
      speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(result.status,mode==='resolve'?'consistent-samples':'not-certified')
    assert.equal(detailCalls,mode==='other'?0:1)
    assert.equal(crops,mode==='other'?0:mode==='ambiguous-crop'?2:3)
    assert.equal(result.lipSyncVerified,false)
  }
})

test('independently verified native crops use a focused contact image; ambiguous other actors cannot pass',async()=>{
  for(const mode of ['contrast','closed','ambiguous','multi','multi-unclear'] as const){
    let calls=0,composites=0,crops=0
    const full=Buffer.from(pixel);full.writeUInt32BE(864,16);full.writeUInt32BE(480,20)
    const portrait=Buffer.from(pixel);portrait.writeUInt32BE(160,16);portrait.writeUInt32BE(160,20)
    const sheet=Buffer.from(pixel);sheet.writeUInt32BE(600,16);sheet.writeUInt32BE(240,20)
    const fetcher:typeof fetch=async(_url,options)=>{
      calls++
      const body=JSON.parse(String(options?.body)),instruction=body.messages[0].content
      const images=body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url')
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:exactJson } }] })
      if(calls===2)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ states:[
        ['A',mode==='multi-unclear'?'unclear':'closed'],['B','closed'],['C','closed'],['D','closed'],['E','closed'],
      ] }) } }] })
      if(instruction.includes('coordenadas enteras'))return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        match:mode==='ambiguous'?'ambiguous':'unique',speaker:'Ana',visiblePeople:mode.startsWith('multi')?2:1,identity:'match',
        face:'visible',otherPeopleInBox:false,coordinateSystem:'pixels',box:[300,80,460,250],
      }) } }] })
      if(instruction.includes('RECORTE REAL'))return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ sameIdentity:true,face:'visible',otherPeople:false,portrait:true }) } }] })
      assert.equal(images.length,mode==='multi-unclear'?8:1)
      if(mode!=='multi-unclear'){
        assert.equal(images[0].image_url.url,'data:image/png;base64,'+sheet.toString('base64'))
        assert.match(instruction,/paneles etiquetados/u)
      }
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        states:[['A','closed'],['B',mode==='contrast'||mode==='multi'?'open':'closed'],['C','closed']],
      }) } }] })
    }
    const result=await createH3LocalVisionVerifier({ ...common,fetcher,
      extractDetail:async (frames)=>{assert.deepEqual(frames,[48,69,79]);return frames.map(frame=>({ frame,png:full }))},
      cropPng:async(_png,rect)=>{
        crops++;const crop=Buffer.from(pixel);crop.writeUInt32BE(rect.width,16);crop.writeUInt32BE(rect.height,20);return crop
      },
      composeContactSheet:async (panels)=>{composites++;assert.deepEqual(panels.map(p=>p.label),['A','B','C'])
        assert.ok(panels.every(p=>p.png.readUInt32BE(16)===160));return sheet},
    })({ ...input,references:[{ ...picture,label:'group' },{ label:'Ana',png:portrait,sha:createHash('sha256').update(portrait).digest('hex') }],
      speech:{ speaker:'Ana',startFrame:48,endFrame:91 } },new AbortController().signal)
    assert.equal(result.status,mode==='contrast'||mode==='multi'?'consistent-samples':'not-certified')
    assert.equal(composites,mode==='contrast'||mode==='closed'||mode==='multi'?1:0)
    assert.equal(crops,mode==='ambiguous'?0:3)
    assert.equal(result.lipSyncVerified,false)
  }
})

test('anchor compact tuple retries malformed format once but never repeats a real wardrobe mismatch',async()=>{
  let calls=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    const body=JSON.parse(String(opts?.body));calls++
    if(calls===2)assert.match(body.messages[0].content,/Correccion de formato/)
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:calls===1?[]:[
      ['cast','mismatch','Collar diferente'],['props','match','Taza visible'],['style','match','Anime'],['composition','match','Encuadre'],
    ] }) } }] })
  }
  const result=await verifyH3Anchor({ png:pixel,prompt:'Mismo personaje con su taza',references:[],ordinal:1 },{ ...common,fetcher },new AbortController().signal)
  assert.equal(calls,2);assert.equal(result.status,'mismatch');assert.match(result.reason??'',/Collar/)
})

test('an editorial opening cannot pass merely because the specifically corrected state is hidden',async()=>{
  const ordinary=['cast','props','style','composition'].map(check=>({ check,decision:'match',reason:'Coincide.' }))
  const fetcher:typeof fetch=async()=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:ordinary }) } }] })
  const request={ png:pixel,prompt:'Same person in a medium shot.',references:[],ordinal:2,
    editorialDirection:'Keep the cup on the table and hands resting next to it.' }
  const result=await verifyH3Anchor(request,{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'unclear')
})

test('editorial guide requires positive visible evidence of the requested correction',async()=>{
  const request={ png:pixel,prompt:'A medium shot',references:[],ordinal:2,editorialDirection:'Keep the cup on the table.' }
  for(const decision of ['unclear','match'] as const){
    const fetcher:typeof fetch=async(_url,options)=>{
      const body=JSON.parse(String(options?.body))
      assert.match(body.messages[0].content,/editEvidence/)
      assert.ok(body.messages[1].content.some((item:{ text?:string })=>item.text?.includes(request.editorialDirection)))
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
        findings:['cast','props','style','composition','editEvidence'].map(check=>({ check,
          decision:check==='editEvidence'?decision:'match',reason:check==='editEvidence'&&decision==='unclear'?'Cup hidden.':'Visible match.' })),
      }) } }] })
    }
    const result=await verifyH3Anchor(request,{ ...common,fetcher },new AbortController().signal)
    assert.equal(result.status,decision)
  }
})


test('a new angle cannot certify contradictory eyelines or object continuity across the real edit',async()=>{
  const fetcher:typeof fetch=async(_url,options)=>{
    const body=JSON.parse(String(options?.body))
    assert.match(body.messages[0].content,/spatialContinuity/)
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:
      ['cast','props','style','composition','spatialContinuity','editEvidence'].map(check=>[
        check,check==='spatialContinuity'?'mismatch':'match',check==='spatialContinuity'?'Speaker looks away from partner; cup vanished.':'Visible.']) }) } }] })
  }
  const result=await verifyH3Anchor({ png:pixel,prompt:'Same café, reverse angle',references:[],ordinal:2,priorFrame:pixel,
    editorialDirection:'Same wardrobe and gaze towards the other actor.' },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/cup vanished/)
})

test('rechecks a disputed opening composition from the same pixels against explicit storyboard evidence',async()=>{
  const prompt='Woman on the left looking right; man on the right looking left.'
  for(const mode of ['match','mismatch','fabricated','contradictory','unclear'] as const){
    let calls=0
    const fetcher:typeof fetch=async(_url,opts)=>{
      const body=JSON.parse(String(opts?.body));calls++
      assert.ok(JSON.stringify(body).includes(pixel.toString('base64')))
      if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:[
        ['cast','match','Both visible'],['props','match','Correct'],['style','match','Anime'],
        ['composition','mismatch','Woman looks right, contradicting that she looks right.'],
      ] }) } }] })
      assert.match(body.messages[0].content,/cita literal/u)
      const row={ decision:mode==='fabricated'||mode==='contradictory'?'mismatch':mode,
        expected:mode==='fabricated'?'Woman must face left':'Woman on the left looking right',
        observed:mode==='mismatch'?'Woman on the right looking left':'Woman on the left looking right' }
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(row) } }] })
    }
    const result=await verifyH3Anchor({ png:pixel,prompt,references:[],ordinal:1 },{ ...common,fetcher },new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,mode==='fabricated'||mode==='contradictory'?'unclear':mode)
  }
})

test('after two malformed anchor verdicts, focused groups inspect the same pixels and detect a duplicated principal',async()=>{
  let calls=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    calls++
    const body=JSON.parse(String(opts?.body))
    if(calls<=2)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:'no structured response' } }] })
    assert.match(body.messages[0].content,/grupo focalizado/u)
    const subset=calls===3?['cast','props']:['style','composition']
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:subset.map(check=>
      [check,check==='cast'?'mismatch':'match',check==='cast'?'Protagonista duplicada al fondo':'Compatible con el plano']) }) } }] })
  }
  const result=await verifyH3Anchor({ png:pixel,prompt:'Una mujer junto a la mesa; dos extras distintos al fondo.',
    references:[],ordinal:2 },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/duplicada/u);assert.equal(calls,4)
})

test('NG disputed visual mismatch requires a fresh labelled contact sheet before authorizing repair', async () => {
  for (const second of ['match','mismatch','unclear'] as const) {
    let calls=0, sheets=0
    const verifier=createH3LocalVisionVerifier({ ...common,corroborateSceneMismatch:true,
      composeContactSheet:async (panels)=>{
        sheets++
        assert.deepEqual(panels.map(p=>p.label),['A','B','C'])
        return pixel
      },
      fetcher:async(_url,opts)=>{
        calls++
        const body=JSON.parse(String(opts?.body))
        if(calls===2){
          assert.ok(body.messages[1].content.some((p:{ text?:string })=>p.text?.includes('Contacto de fotogramas reales')))
          assert.ok(!JSON.stringify(body).includes('Taza ausente, afirmacion anterior'))
        }
        const checks=['cast','props','style','continuity']
        const findings=checks.map(check=>({ check,decision:check==='props'?(calls===1?'mismatch':second):'match',
          frames:[22,157],reason:calls===1?'Taza ausente, afirmacion anterior':'Comprobacion independiente.' }))
        return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
      },
    })
    const result=await verifier(input,new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(sheets,1)
    assert.equal(result.status,second==='mismatch'?'visual-mismatch':'not-certified')
  }
})

test('long valid reasons survive independent mismatch corroboration without invalidating all evidence',async()=>{
  for(const confirmed of [true,false]){
    let calls=0
    const verifier=createH3LocalVisionVerifier({ ...common,corroborateSceneMismatch:true,
      composeContactSheet:async()=>pixel,fetcher:async()=>{
        calls++
        const findings=['cast','props','style','continuity'].map(check=>({ check,
          decision:check==='style'&&(calls===1||confirmed)?'mismatch':'match',
          frames:[22,157],reason:'Concrete visual description. '.repeat(10) }))
        return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
      } })
    const result=await verifier(input,new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,confirmed?'visual-mismatch':'not-certified')
    assert.ok('findings' in result&&result.findings?.length===4)
    if('findings' in result)assert.ok(result.findings?.every(f=>f.reason.length<=320))
  }
})
test('NG schema recovery partitions mandatory findings after two bad full contracts; invalid partial never approves',async()=>{
  for(const bad of [false,true]){
    let calls=0
    const verifier=createH3LocalVisionVerifier({ ...common,sceneSchemaRecovery:true,fetcher:async(_url,opts)=>{
      calls++
      const body=JSON.parse(String(opts?.body))
      const checks=(body.messages[0].content.match(/checks exactos ([^.]+)\./u)?.[1]??'').split(', ')
      const findings=checks.map((check:string)=>({ check,decision:'match',frames:['A','C'],reason:'Real evidence.' }))
      const content=calls<=2?{}:bad&&calls===4?{ findings:[] }:{ findings }
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(content) } }] })
    } })
    const verified=await verifier(input,new AbortController().signal)
    assert.equal(calls,4)
    assert.equal(verified.status,bad?'not-certified':'consistent-samples')
  }
})

test('physical seam corroboration requires exact adjacent frames and the same independently observed transition',async()=>{
  const boundaryInput={ ...input,rawFrames:384,trimHead:207,trimTail:172,sampleOrdinals:[207,208,209,210,211],
    timeline:{ ordinal:3,futureScenes:[] },visualOnly:true,boundaryFrame:209 }
  for(const mode of ['different-pair','different-state','missing-state','confirmed'] as const){
    let calls=0
    const verifier=createH3LocalVisionVerifier({ ...common,corroborateSceneMismatch:true,composeContactSheet:async()=>pixel,
      fetcher:async(_url,opts)=>{
        calls++
        const body=JSON.parse(String(opts?.body)),parts=body.messages[1].content
        if(calls===1){
          assert.match(body.messages[0].content,/Solo la frontera fisica/u)
          assert.doesNotMatch(body.messages[0].content,/inicio, mitad y final reales del candidato/u)
          const indexFrame=parts.findIndex((p:{ text?:string })=>p.text?.includes('Fotograma real 207'))
          const indexRef=parts.findIndex((p:{ text?:string })=>p.text?.includes('Referencia externa R1'))
          assert.ok(indexFrame>=0&&indexRef>indexFrame)
        }
        const transition={ entity:'Elena',attribute:'contact',before:'key held beside face',after:'key held near mouth' }
        const beforeFrames=mode==='different-pair'?['A','B']:['B','C']
        const frames=calls===1?beforeFrames:['B','C']
        const findings=['cast','props','style','continuity','narrative'].map(check=>({
          check,decision:check==='continuity'||check==='narrative'?'mismatch':'match',
          frames:check==='continuity'||check==='narrative'?frames:['B','C'],reason:'Visible before/after state.',
          ...((check==='continuity'||check==='narrative')&&mode!=='missing-state'?{
            transition:calls===2&&mode==='different-state'?{ ...transition,after:'empty hand' }:transition }:{}),
        }))
        return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
      } })
    const result=await verifier(boundaryInput,new AbortController().signal)
    assert.equal(calls,2)
    assert.equal(result.status,mode==='confirmed'?'visual-mismatch':'not-certified')
    assert.ok('findings' in result&&result.findings?.length===5)
  }
})
test('no boundary finding is admitted when exact previous/next frame is not in the sample set',async()=>{
  let calls=0
  const verifier=createH3LocalVisionVerifier({ ...common,fetcher:async()=>{calls++;throw Error('unexpected') } })
  const r=await verifier({ ...input,boundaryFrame:100 },new AbortController().signal)
  assert.equal(r.status,'not-certified')
  assert.equal(calls,0)
})

test('cast mismatch needs the same independently observed actor and identity evidence, not just the same frame', async () => {
  for (const mode of ['missing', 'other-actor', 'other-trait', 'confirmed'] as const) {
    let calls=0
    const verifier=createH3LocalVisionVerifier({ ...common,corroborateSceneMismatch:true,
      composeContactSheet:async()=>pixel,fetcher:async()=>{
        calls++
        const first={ entity:'Elena',attribute:'appearance',before:'short black hair',after:'long red hair' }
        const evidence=calls===1?first:mode==='other-actor'?{ ...first,entity:'Mateo' }
          :mode==='other-trait'?{ ...first,before:'round face',after:'square face' }:first
        const findings=['cast','props','style','continuity'].map(check=>({
          check,decision:check==='cast'?'mismatch':'match',frames:['A','C'],
          reason:'Observed cast feature.',
          ...(check==='cast'&&mode!=='missing'?{ transition:evidence }:{}),
        }))
        return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
      },
    })
    const result=await verifier(input,new AbortController().signal)
    assert.equal(calls,2,mode)
    assert.equal(result.status,mode==='confirmed'?'visual-mismatch':'not-certified',mode)
    assert.ok('findings' in result&&result.findings?.some(f=>f.check==='cast'&&f.decision===(mode==='confirmed'?'mismatch':'unclear')),mode)
  }
})

test('a complete bounded observed-endpoint context must reach the opening verifier, not fail the obsolete 5000-character gate',async()=>{
  const prompt='Same cafe, older man holds the cup. '+ 'Observed state: actor, prop, holder, camera, place. '.repeat(126)
  assert.ok(prompt.length>5000&&prompt.length<12000)
  let calls=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    calls++
    const body=JSON.parse(String(opts?.body))
    assert.ok(body.messages[1].content.some((p:{ text?:string })=>p.text?.endsWith(prompt)))
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:[
      ['cast','match','Identity stable'],['props','mismatch','Cup missing'],['style','match','Anime'],['composition','match','Framing'],['spatialContinuity','match','Same axis'],
    ] }) } }] })
  }
  const input={ png:pixel,prompt,references:[],ordinal:2,priorFrame:pixel }
  assert.equal((await verifyH3Anchor(input,{ ...common,fetcher },new AbortController().signal)).status,'mismatch')
  assert.equal(calls,1)
  assert.equal((await verifyH3Anchor({ ...input,prompt:'x'.repeat(12001) },{ ...common,fetcher },new AbortController().signal)).status,'unclear')
  assert.equal(calls,1)
})

test('a physical seam match cites the exact adjacent frames rather than context extremes',async()=>{
  const boundaryInput={ ...input,rawFrames:302,trimHead:138,trimTail:151,sampleOrdinals:[138,143,144,145,150],
    timeline:{ ordinal:2,futureScenes:[] },visualOnly:true,boundaryFrame:144 }
  for(const labels of [['B','C'],['A','E']] as const){
    const verifier=createH3LocalVisionVerifier({ ...common,fetcher:async()=>{
      const findings=['cast','props','style','continuity','narrative'].map(check=>({
        check,decision:'match',frames:labels,reason:'Observed state across the physical cut.',
      }))
      return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
    } })
    const result=await verifier(boundaryInput,new AbortController().signal)
    assert.equal(result.status,labels[0]==='B'?'consistent-samples':'not-certified')
  }
})

test('an opening camera cut inspects all retained 39 frames as observation, and rejects unfinished actions',async()=>{
  let calls=0
  const priorTail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    assert.match(body.messages[0].content,/actionContinuity/)
    assert.match(JSON.stringify(body.messages[1]),/105.*117/)
    assert.match(JSON.stringify(body.messages[1]),/131.*143/)
    assert.equal(body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url').length,5)
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:
      ['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[
        check,check==='actionContinuity'?'mismatch':'match',check==='actionContinuity'?'The letter was still held by its original owner.':'Visible.']) }) } }] })
  }
  const query={ png:pixel,prompt:'New angle of the same letter handover',references:[],ordinal:2,priorFrame:pixel,priorTail }
  const result=await verifyH3Anchor(query,{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/letter/)
  assert.equal(calls,1)
  assert.equal((await verifyH3Anchor({ ...query,priorTail:[priorTail[0]!,priorTail[2]!] },{ ...common,fetcher },new AbortController().signal)).status,'unclear')
  assert.equal(calls,1)
})

test('byte-identical retained opening proves physical equality after all semantic checks, without an extra fallible visual comparison',async()=>{
  let calls=0
  const priorTail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  const query={ png:Buffer.from(pixel),prompt:'Same station and closed suitcase.',references:[],ordinal:2,priorFrame:pixel,priorTail,strictAdjacent:true as const }
  const fetcher:typeof fetch=async()=>{
    calls++
    const findings=['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[check,'match','Visible.'])
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(calls===1?{ findings }:{ decision:'match',before:'',after:'',reason:'Incomplete format.' }) } }] })
  }
  const result=await verifyH3Anchor(query,{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'match');assert.equal(calls,1)
  const rejected=await verifyH3Anchor(query,{ ...common,fetcher:async()=>Response.json({ choices:[{ finish_reason:'stop',
    message:{ content:JSON.stringify({ findings:['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[
      check,check==='props'?'mismatch':'match','Required object missing.']) }) } }] }) },new AbortController().signal)
  assert.equal(rejected.status,'mismatch')
})
test('an immediate camera cut cannot approve a contradictory actual hand state just because a planned pose matches',async()=>{
  let calls=0
  const priorTail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body)),instruction=body.messages[0].content
    if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:
        ['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[check,'match','Visible.']) }) } }] })
    // The independent pass is intentionally blind to the planned pose.
    assert.match(instruction,/estado fisico/)
    assert.ok(!JSON.stringify(body.messages[1]).includes('arms lowered'))
    assert.equal(body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url').length,2)
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
      decision:'mismatch',before:'Hands clasped in front',after:'Arms down at the sides',reason:'B changes the physical hand position without an action.' }) } }] })
  }
  const changed=Buffer.from(pixel);changed.writeUInt32BE(2,16)
  const result=await verifyH3Anchor({ png:changed,prompt:'same scene, arms lowered',references:[],ordinal:2,priorFrame:pixel,priorTail,strictAdjacent:true },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/Hands clasped/);assert.equal(calls,2)
})

test('observed completed watch action corrects a conflicting next direction before a GPU render',async()=>{
  const input={ scene:'Ana looks at her watch again then turns to Luis.',line:'Mira la puerta.',
    memory:'Actual frame 143: Ana looks at Luis. Her watch check has already completed.',ordinal:2,
    images:[{ label:'Actual previous frame 143',png:pixel }] }
  let calls=0
  const response=(decision:string,scene:string)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
    decision,opening:'Ana is already looking at Luis.',completed:['Ana checked her watch.'],
    pending:['Ana lowers her hands; Luis points.'],reason:'Do not replay the watch check.',scene,
  }) } }] })
  const fetcher:typeof fetch=async(_url,options)=>{
    const body=JSON.parse(String(options?.body))
    calls++
    if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ decision:'observed',opening:'Ana is already looking at Luis.' }) } }] })
    assert.match(JSON.stringify(body),/Actual frame 143/u)
    if(calls===2)return response('repair','Ana keeps her gaze on Luis, lowers her hands; Luis points to the door.')
    assert.match(JSON.stringify(body),/keeps her gaze on Luis/u)
    return response('match','')
  }
  const result=await reviewH3ObservedActionBridge(input,{ ...common,fetcher },new AbortController().signal)
  assert.equal(calls,3)
  assert.match(result.scene,/keeps her gaze on Luis/u)
  assert.deepEqual(result.completed,['Ana checked her watch.'])
  await assert.rejects(reviewH3ObservedActionBridge(input,{ ...common,fetcher:async(_url,options)=>JSON.stringify(JSON.parse(String(options?.body)).messages[0]).includes('Describe solamente')?Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ decision:'observed',opening:'Ana is already looking at Luis.' }) } }] }):response('repair','Ana says Mira la puerta.') },
    new AbortController().signal),/Continuidad causal/u)
})

test('prior-state review requests causal rescheduling of an occluding action without rewriting protected speech',async()=>{
  const input={ scene:'Ana raises a box in front of her face as she speaks.',line:'The delivery is here.',
    memory:'Ana holds a box at waist height.',ordinal:2,images:[{ label:'Actual previous endpoint',png:pixel }] }
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  const corrected='Ana holds the box at waist height while visibly speaking. After the line ends, she lifts the box onto the shelf.'
  const fields={ opening:'Ana holds a box at waist height.',completed:[],pending:['Ana places the box on the shelf.'],reason:'The box would obstruct the mouth during speech.' }
  let calls=0
  const actual=await reviewH3ObservedActionBridge(input,{ ...common,fetcher:async(_url,options)=>{
    const body=JSON.parse(String(options?.body)); calls++
    if(calls===1)return response({ decision:'observed',opening:fields.opening })
    assert.match(body.messages[0].content,/occlusion risk/u)
    assert.match(body.messages[0].content,/after the complete line/u)
    assert.match(body.messages[0].content,/preserve causal order/u)
    if(calls===2)return response({ ...fields,decision:'repair',scene:corrected })
    assert.match(JSON.stringify(body),/After the line ends/u)
    return response({ ...fields,decision:'match',scene:'' })
  } },new AbortController().signal)
  assert.equal(actual.scene,corrected)
  assert.equal(calls,3)
})

test('retries one malformed action-bridge result with exact schema feedback before accepting real evidence',async()=>{
  const input={ scene:'Ana looks at her watch again.',line:'Mira la puerta.',memory:'Ana already looked at her watch.',ordinal:2,
    images:[{ label:'Actual previous frame',png:pixel }] }
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  const valid={ decision:'match',opening:'Ana faces Luis.',completed:['Watch check'],pending:['Luis points'],reason:'Action continues.',scene:'' }
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    if(calls===1)return response({ decision:'observed',opening:'Ana faces Luis.' })
    if(calls===2)return response({ ...valid,completed:'Watch check' })
    if(calls===3){
      assert.match(JSON.stringify(body),/completed/u)
      assert.match(JSON.stringify(body),/schema|esquema/u)
      return response({ ...valid,decision:'repair',scene:'Ana faces Luis and lowers her hands.' })
    }
    assert.match(JSON.stringify(body),/Ana faces Luis and lowers her hands/u)
    return response(valid)
  }
  const result=await reviewH3ObservedActionBridge(input,{ ...common,fetcher },new AbortController().signal)
  assert.equal(calls,4)
  assert.equal(result.scene,'Ana faces Luis and lowers her hands.')
  calls=0
  await assert.rejects(reviewH3ObservedActionBridge(input,{ ...common,fetcher:async()=>{
    calls++;return calls===1?response({ decision:'observed',opening:'Ana faces Luis.' }):response({ ...valid,completed:'Watch check' })
  } },new AbortController().signal),/Revision causal.*completed/u)
  assert.equal(calls,3)
})
test('accepts a substantive bounded causal explanation without dropping the validated observed state',async()=>{
  const input={ scene:'Ana faces Luis.',line:'Mira la puerta.',memory:'Ana already checked her watch.',ordinal:2,images:[{ label:'Frame 143',png:pixel }] }
  const reason='The visible state supports the next action without replaying the watch check. '.repeat(8)
  const valid={ decision:'match',opening:'Ana faces Luis.',completed:['Watch check'],pending:['Luis points'],reason,scene:'' }
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  let calls=0
  const actual=await reviewH3ObservedActionBridge(input,{ ...common,fetcher:async()=>{calls++;return calls===1?response({ decision:'observed',opening:'Ana faces Luis.' }):response(valid)} },new AbortController().signal)
  assert.equal(calls,2);assert.equal(actual.reason,reason)
  await assert.rejects(reviewH3ObservedActionBridge(input,{ ...common,fetcher:async(_url,options)=>JSON.stringify(JSON.parse(String(options?.body)).messages[0]).includes('Describe solamente')?response({ decision:'observed',opening:'Ana faces Luis.' }):response({ ...valid,reason:'x'.repeat(1201) }) },
    new AbortController().signal),/Revision causal.*reason/u)
})
test('observes the exact last frame without the proposed action and preserves that endpoint',async()=>{
  const input={ scene:'Ana has already lowered her hands all the way.',line:'Mira la puerta.',
    memory:'Prior state may include planned motions.',ordinal:2,
    images:[{ label:'Historical frame',png:pixel },{ label:'Exact retained endpoint',png:pixel }] }
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    if(calls===1){
      assert.ok(!JSON.stringify(body).includes(input.scene))
      assert.ok(!JSON.stringify(body).includes(input.memory))
      assert.equal(body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url').length,1)
      return response({ decision:'observed',opening:'Ana has both hands together at waist height; Luis looks at her.' })
    }
    assert.match(JSON.stringify(body),/both hands together at waist height/u)
    return response({ decision:'match',opening:'Ana has arms at her sides.',completed:['Watch check'],pending:['Luis points'],
      reason:'The scene agrees with the plan.',scene:'' })
  }
  const result=await reviewH3ObservedActionBridge(input,{ ...common,fetcher },new AbortController().signal)
  assert.equal(calls,2)
  assert.equal(result.opening,'Ana has both hands together at waist height; Luis looks at her.')
})

test('retries an object-only retained endpoint without inventing an offscreen actor',async()=>{
  const input={ scene:'Return to the two people looking into the suitcase.',line:'Sus agujas van al revés.',
    memory:'Previous wide scene has two people.',ordinal:4,images:[{ label:'Historical frame',png:pixel },{ label:'Exact endpoint',png:pixel }] }
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  const opening='A gold watch and attached chain rest on dark purple fabric inside an open brown suitcase. No person is visible in this crop.'
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body))
    if(calls<=2){
      assert.ok(!JSON.stringify(body).includes(input.scene));assert.ok(!JSON.stringify(body).includes(input.memory))
      assert.equal(body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url').length,1)
      if(calls===1)return response({ decision:'unclear',opening })
      if(!/object|objeto/iu.test(body.messages[0].content)||!/outside the crop|fuera de cuadro/iu.test(body.messages[0].content))
        return response({ decision:'unclear',opening })
      return response({ decision:'observed',opening })
    }
    assert.ok(JSON.stringify(body).includes(opening))
    return response({ decision:'match',opening,completed:['Watch revealed'],pending:['Return to wider angle'],reason:'Visible watch; actors outside the insert.',scene:'' })
  }
  const result=await reviewH3ObservedActionBridge(input,{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.opening,opening);assert.equal(result.scene,input.scene);assert.equal(calls,3)
  await assert.rejects(reviewH3ObservedActionBridge(input,{ ...common,fetcher:async()=>response({ decision:'unclear',opening }) },
    new AbortController().signal),/No se pudo observar el estado fisico exacto/u)
})
test('an authored independent cut keeps the two-shot and the on-camera speaker after an object insert',async()=>{
  const input={ scene:'Elena speaks visibly to Tomas.',line:'Sus agujas van al revés.',memory:'Earlier wide shows both actors on a green bench.',
    ordinal:4,images:[{ label:'Actual earlier wide',png:pixel },{ label:'Actual insert endpoint',png:pixel }],
    editorialCut:{ anchor:'Medium two-shot of Elena and Tomas on the green bench.',cast:['Elena','Tomas'],speaker:'Elena' } }
  const opening='A gold watch rests on purple cloth inside an open brown suitcase.'
  const response=(value:unknown)=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(value) } }] })
  let calls=0
  const accepted={ decision:'match',opening,completed:['Object insert'],pending:['Return to two-shot'],reason:'Same physical state, new framing.',scene:'' }
  const offscreen={ ...accepted,decision:'repair',scene:"The camera stays on the suitcase. Elena's face is not visible, but her voice murmurs the protected dialogue." }
  const result=await reviewH3ObservedActionBridge(input,{ ...common,fetcher:async(_url,options)=>{
    calls++
    const request=JSON.parse(String(options?.body))
    if(calls===1){
      assert.ok(!JSON.stringify(request).includes(input.editorialCut.anchor))
      return response({ decision:'observed',opening })
    }
    if(!JSON.stringify(request).includes(input.editorialCut.anchor))return response(offscreen)
    assert.match(request.messages[0].content,/intentional independent cut/u)
    assert.match(request.messages[0].content,/on-camera/u)
    return response(accepted)
  } },new AbortController().signal)
  assert.equal(calls,2);assert.equal(result.scene,input.scene)
  calls=0
  await assert.rejects(reviewH3ObservedActionBridge(input,{ ...common,fetcher:async()=>{
    calls++;return calls===1?response({ decision:'observed',opening }):response(offscreen)
  } },new AbortController().signal),/Continuidad causal/u)
  assert.equal(calls,2)
})

test('a returning cast cannot approve a byte-identical object-only endpoint as the new opening',async()=>{
  const tail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  const result=await verifyH3Anchor({ png:Buffer.from(pixel),priorFrame:pixel,priorTail:tail,strictAdjacent:true,
    ordinal:4,prompt:'Return to two-shot of Elena and Tomas from object insert.',references:[],requireDistinctOpening:true },
  { ...common,fetcher:async()=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
    findings:['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[check,'match','Visible.']),
  }) } }] }) },new AbortController().signal)
  assert.equal(result.status,'mismatch')
  assert.match(result.reason??'',/encuadre/u)
})

test('returning cast independently checks the shared object topology and historical staging, not offscreen appearance',async()=>{
  const changed=Buffer.from(pixel);changed.writeUInt32BE(2,16)
  const historical=Buffer.from(pixel);historical.writeUInt32BE(3,16)
  const tail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  let calls=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    calls++
    const body=JSON.parse(String(opts?.body))
    if(calls===1)return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:
      ['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[check,'match','Visible.']) }) } }] })
    assert.match(body.messages[0].content,/topologia/u)
    assert.match(body.messages[0].content,/fuera de cuadro/u)
    assert.equal(body.messages[1].content.filter((p:{ type:string })=>p.type==='image_url').length,3)
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({
      decision:'mismatch',before:'Chain attached to the watch.',after:'Chain attached to the suitcase.',reason:'Physical connection changed.' }) } }] })
  }
  const result=await verifyH3Anchor({ png:changed,priorFrame:pixel,historicalFrame:historical,priorTail:tail,strictAdjacent:true,
    ordinal:4,prompt:'Return to both actors after a watch insert.',references:[],requireDistinctOpening:true },
  { ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch')
  assert.match(result.reason??'',/Physical connection changed/u)
  assert.equal(calls,2)
})

test('a broad match after an insert still requires focused object evidence from actual candidate pixels',async()=>{
  const changed=Buffer.from(pixel);changed.writeUInt32BE(864,16);changed.writeUInt32BE(480,20)
  const historical=Buffer.from(pixel);historical.writeUInt32BE(3,16)
  const detail=Buffer.from(pixel);detail.writeUInt32BE(256,16);detail.writeUInt32BE(128,20)
  const tail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  let calls=0,crops=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    calls++
    const body=JSON.parse(String(opts?.body))
    const response=calls===1?{ findings:['cast','props','style','composition','spatialContinuity','actionContinuity'].map(check=>[check,'match','Visible.']) }
      :calls===2?{ decision:'match',before:'Object inside case.',after:'Object inside case.',reason:'Broad match.' }
        :calls===3?{ decision:'visible',box:[458,860,595,965],object:'Pocket watch and chain' }
          :{ decision:'mismatch',beforeConnection:'Chain on fabric.',afterConnection:'Chain attached to case.',reason:'Different connection.' }
    if(calls===4)assert.ok(JSON.stringify(body.messages[1]).includes(detail.toString('base64')))
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(response) } }] })
  }
  const result=await verifyH3Anchor({ png:changed,priorFrame:pixel,historicalFrame:historical,priorTail:tail,strictAdjacent:true,
    ordinal:4,prompt:'Return to both actors after a watch insert.',references:[],requireDistinctOpening:true },
  { ...common,fetcher,cropPng:async(png,rect)=>{
    crops++;assert.equal(png,changed)
    assert.ok(rect.left<396&&rect.top<413&&rect.left+rect.width>514&&rect.top+rect.height>=463)
    detail.writeUInt32BE(rect.width,16);detail.writeUInt32BE(rect.height,20);return detail
  } },
  new AbortController().signal)
  assert.equal(result.status,'mismatch')
  assert.match(result.reason??'',/Different connection/u)
  assert.equal(calls,4);assert.equal(crops,1)
})

test('a detailed bounded positive topology verdict is not rejected for a slightly longer evidence sentence',async()=>{
  const changed=Buffer.from(pixel);changed.writeUInt32BE(864,16);changed.writeUInt32BE(480,20)
  const historical=Buffer.from(pixel);historical.writeUInt32BE(3,16)
  const detail=Buffer.from(pixel)
  const tail=[{ firstFrame:105,lastFrame:117,png:pixel },{ firstFrame:118,lastFrame:130,png:pixel },
    { firstFrame:131,lastFrame:143,png:pixel }]
  let calls=0
  const reason='Both images display the identical object topology: a gold pocket watch with a specific chain arrangement resting on purple fabric. '
    +'The physical contact and component relationships are consistent.'
  const fetcher:typeof fetch=async()=>{
    calls++
    const response=calls===1?{ findings:['cast','props','style','composition','spatialContinuity','actionContinuity']
      .map(check=>[check,'match','Visible.']) }
      :calls===2?{ decision:'match',before:'Object on cloth.',after:'Object on cloth.',reason:'Broad match.' }
        :calls===3?{ decision:'visible',box:[461,853,575,928],object:'Pocket watch and chain' }
          :{ decision:'match',beforeConnection:'Fine chain attached to the watch bow and coiled on cloth.',
            afterConnection:'Fine chain attached to the watch bow and coiled on cloth.',reason }
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(response) } }] })
  }
  const result=await verifyH3Anchor({ png:changed,priorFrame:pixel,historicalFrame:historical,priorTail:tail,strictAdjacent:true,
    ordinal:4,prompt:'Return to both actors after the watch insert.',references:[],requireDistinctOpening:true },
  { ...common,fetcher,cropPng:async(_png,rect)=>{
    detail.writeUInt32BE(rect.width,16);detail.writeUInt32BE(rect.height,20);return detail
  } },new AbortController().signal)
  assert.equal(result.status,'match');assert.equal(calls,4)
})

test('boundary recovery labels the physical previous/next pair, not two frames of the new shot',async()=>{
  const boundaryInput={ ...input,rawFrames:5,trimHead:0,trimTail:0,sampleOrdinals:[0,1,2,3,4],
    timeline:{ ordinal:4,futureScenes:[] },visualOnly:true,boundaryFrame:2 }
  let calls=0
  const prompts:string[]=[]
  const verifier=createH3LocalVisionVerifier({ ...common,sceneSchemaRecovery:true,fetcher:async(_url,opts)=>{
    calls++
    const body=JSON.parse(String(opts?.body)),prompt=String(body.messages[0].content)
    prompts.push(prompt)
    const checks=(prompt.match(/checks exactos ([^.]+)\./u)?.[1]??'').split(', ')
    // The observed local model twice cited C,D (both on the new side).
    // The focused phase must not still request the full category list.
    const conflicting=checks.length<5&&/EXACTAMENTE cast, props, style, continuity/u.test(prompt)
    const frames=calls<=2||!prompt.includes('B=ultimo fotograma anterior; C=primer fotograma siguiente')?['C','D']:['B','C']
    const findings=(conflicting?['cast','props','style','continuity','narrative']:checks)
      .map(check=>({ check,decision:'match',frames,reason:'Observed state.' }))
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
  } })
  const result=await verifier(boundaryInput,new AbortController().signal)
  assert.equal(result.status,'consistent-samples')
  assert.equal(calls,4)
  assert.match(prompts[2]!,/"frames":\["B","C"\]/u)
  assert.doesNotMatch(prompts[2]!,/EXACTAMENTE cast, props, style, continuity/u)
})

test('anchor verification receives measured raster dimensions instead of guessing the aspect ratio',async()=>{
  const landscape=Buffer.from(pixel);landscape.writeUInt32BE(1536,16);landscape.writeUInt32BE(1024,20)
  const fetcher:typeof fetch=async(_url,opts)=>{
    const body=JSON.parse(String(opts?.body));const system=body.messages[0].content
    assert.match(system,/1536\s*[x×]\s*1024/u)
    assert.match(system,/3:2/u);assert.match(system,/16:9/u)
    assert.match(system,/no.*(estimes|infieras).*proporci[oó]n/u)
    if(system.includes('cita literal'))return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ decision:'mismatch',expected:'Abril hugs her knees',observed:'Abril has not hugged her knees' }) } }] })
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:[
      ['cast','match','both visible'],['props','match','blanket visible'],['style','match','same style'],['composition','mismatch','Abril has not hugged her knees'],
    ] }) } }] })
  }
  const result=await verifyH3Anchor({ png:landscape,prompt:'Abril hugs her knees in the 16:9 central safe area',references:[],ordinal:2 },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/knees/u)
})

test('opening verifier diagnoses an exact malformed finding rather than reporting an ambiguous generic error',async()=>{
  let calls=0
  const fetcher:typeof fetch=async(_url,opts)=>{
    calls++;const system=JSON.parse(String(opts?.body)).messages[0].content
    if(calls===2)assert.match(system,/duplicad[oa].*cast/iu)
    const findings=calls===1?[['cast','match','Actor visible'],['cast','mismatch','Duplicate'],['style','match','Correct'],['composition','match','Correct']]:[
      ['cast','match','Actor visible'],['props','mismatch','Blanket not distinguishable from upholstery'],['style','match','Correct'],['composition','match','Correct']]
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings }) } }] })
  }
  const result=await verifyH3Anchor({ png:pixel,prompt:'A person sits beside a distinct blanket',references:[],ordinal:1 },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/Blanket/);assert.equal(calls,2)
})

test('opening mismatch summary retains every failed criterion when descriptions are long',async()=>{
  const detail='The observed visual object is not the expected one. '.repeat(7).trim()
  const fetcher:typeof fetch=async()=>Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:[
    ['cast','match','Both visible'],['props','mismatch',detail],['style','mismatch',detail],['composition','mismatch',detail],
  ] }) } }] })
  const result=await verifyH3Anchor({ png:pixel,prompt:'Distinct props and clean animation',references:[],ordinal:1 },{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/props:/);assert.match(result.reason??'',/style:/);assert.match(result.reason??'',/composition:/)
  assert.ok((result.reason??'').length<=500)
})


void test('an authentic preceding design rejects a smaller replacement lid even when ordinary composition and identity match',async()=>{
  const request={ png:pixel,prompt:'Same workshop; hold the lid open.',references:[],ordinal:2,designReference:pixel }
  const fetcher:typeof fetch=async(_url,options)=>{
    assert.ok(typeof options?.body==='string')
    const body=JSON.parse(options.body) as { messages:[{ content:string },{ content:{ text?:string }[] }] }
    assert.match(body.messages[0].content,/propDesignContinuity/)
    assert.ok(body.messages[1].content.some((item:{ text?:string })=>item.text?.includes('Diseño aprobado previo A')))
    return Response.json({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ findings:['cast','props','style','composition','propDesignContinuity'].map(check=>[check,check==='propDesignContinuity'?'mismatch':'match',check==='propDesignContinuity'?'The lid lost the knob and became narrower.':'Visible match.']) }) } }] })
  }
  const result=await verifyH3Anchor(request,{ ...common,fetcher },new AbortController().signal)
  assert.equal(result.status,'mismatch');assert.match(result.reason??'',/lid lost the knob/)
})
