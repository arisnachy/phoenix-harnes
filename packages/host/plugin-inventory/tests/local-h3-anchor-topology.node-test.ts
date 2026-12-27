import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyH3Anchor } from '../src/local-h3-local-vision.ts'
import { reviewH3CanonicalProportion } from '../src/local-h3-actor-topology.ts'

// Synthetic wire fixtures only. These bytes prove routing/contract, not visual recognition.
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex')
const selectedModelId = 'strata:qwen4-fixture'
const prompt = 'A fictional animal stands on the floor and looks toward the door.'
const baseReply = { findings: ['cast', 'props', 'style', 'composition'].map(check => [check, 'match', 'Fixture compatible.']) }
const reply = (data: unknown) => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] })
const group = (part: string, expected: number | null, visible: number, visibility = 'complete', connection = 'connected', basis = 'species') => ({
  kind: part === 'eyes' ? 'eye' : 'limb', part, basis, expected, visible, visibility, connection, evidence: 'Observed component locations and connections.',
})
const actor = (limbs = group('legs', 4, 4), overrides: Record<string, unknown> = {}) => ({
  actor: 'animal', species: 'fixture quadruped', groups: [limbs, group('eyes', 2, 2)],
  eyeAlignment: { decision: 'compatible', evidence: 'Both eye positions consistent with viewpoint.' },
  gaze: { decision: 'match', expected: 'looks toward the door', observed: 'Face and eyes directed toward door.' },
  ...overrides,
})
const topology = (actors: unknown[], scene = 'actors') => ({ scene, evidence: 'Independent image observation.', actors })

async function inspect(answer: unknown, overrides: Record<string, unknown> = {}, first: unknown = baseReply, retryAnswer?: unknown) {
  let calls = 0
  const signal = new AbortController().signal
  const fetcher: typeof fetch = async (url, options) => {
    calls++
    assert.equal(url, 'http://127.0.0.1:17842/v1/chat/completions')
    assert.equal(options?.redirect, 'error')
    assert.equal(new Headers(options?.headers).get('x-phoenix-local-model-id'), selectedModelId)
    assert.equal(typeof options?.body, 'string')
    if (typeof options?.body !== 'string') throw Error('Missing request body')
    const body = JSON.parse(options.body) as { messages: Array<{ content: unknown }> }
    if (calls === 1) return reply(first)
    assert.match(String(body.messages[0]?.content), /topolog/i)
    assert.match(String(body.messages[0]?.content), /oclusi/i)
    assert.match(String(body.messages[0]?.content), /pose/i)
    assert.ok(JSON.stringify(body.messages[1]?.content).includes(png.toString('base64')))
    if (calls===3 && retryAnswer!==undefined) return reply(retryAnswer)
    return reply(answer)
  }
  const result = await verifyH3Anchor({
    png, prompt, references: [{ name: 'animal', png }], ordinal: 1, anatomyRequired: true, ...overrides,
  }, {
    baseURL: 'http://127.0.0.1:17842/v1',
    manager: { snapshot: () => ({ phase: 'running', selectedModelId }),
      selectedModelMetadata: () => ({ backend: 'strata', id: selectedModelId, vision: true }),
      waitForMediaRestore: async () => {} },
    mediaLeaseReleased: () => true, fetcher,
  }, signal)
  return { result, calls }
}

void test('rejects visible extra limbs even if ordinary anchor findings all match', async () => {
  const { result, calls } = await inspect(topology([actor(group('legs', 4, 6))]))
  assert.equal(calls, 2)
  assert.equal(result.status, 'mismatch')
  assert.match(result.reason ?? '', /animal.*legs.*6.*4/i)
})
void test('accepts the expected visible topology instead of treating reference pose as fixed', async () => {
  const { result, calls } = await inspect(topology([actor()]))
  assert.equal(result.status, 'match')
  assert.equal(calls, 2)
})
void test('does not reject partial framing, occlusion, an approved amputation, or a six-legged fictional creature', async () => {
  for (const limbs of [group('legs', 4, 2, 'partial', 'occluded'), group('legs', 3, 3, 'complete', 'connected', 'canonical'),
    group('legs', 6, 6, 'complete', 'connected', 'scene'), group('tentacles', null, 7, 'partial', 'connected', 'unknown')]) {
    assert.equal((await inspect(topology([actor(limbs)]))).result.status, 'match')
  }
})
void test('rejects missing clearly visible limbs and disconnected extra structures, even for unknown species', async () => {
  for (const limbs of [group('legs', 4, 3), group('tentacles', null, 3, 'partial', 'disconnected', 'unknown')]) {
    assert.equal((await inspect(topology([actor(limbs)]))).result.status, 'mismatch')
  }
})
void test('rejects visibly incompatible eyes and a gaze that contradicts the exact opening direction', async () => {
  const crossed = actor(undefined, { eyeAlignment: { decision: 'defect', evidence: 'Eyes independently misaligned.' } })
  const wrong = actor(undefined, { gaze: { decision: 'mismatch', expected: 'looks toward the door', observed: 'Eyes look away from the door.' } })
  for (const row of [crossed, wrong]) assert.equal((await inspect(topology([row]))).result.status, 'mismatch')
})
void test('never rejects a fabricated gaze instruction and allows legitimately hidden eyes when not required', async () => {
  const invented = actor(undefined, { gaze: { decision: 'mismatch', expected: 'looks at a clock', observed: 'Looks forward.' } })
  assert.equal((await inspect(topology([invented]))).result.status, 'unclear')
  const rear = actor(group('legs', 4, 2, 'partial', 'occluded'), {
    groups: [group('legs', 4, 2, 'partial', 'occluded'), group('eyes', 2, 0, 'hidden', 'occluded')],
    eyeAlignment: { decision: 'not-visible', evidence: 'Actor seen from behind.' },
    gaze: { decision: 'not-required', expected: '', observed: 'Eyes outside view.' },
  })
  const result = await inspect(topology([rear]), { prompt: 'A character seen from behind.' })
  assert.equal(result.result.status, 'match')
})
void test('closed eyes are visible anatomy; retry malformed evidence on the same image without approving it', async () => {
  const closed=actor(undefined,{ eyeAlignment:{ decision:'closed',evidence:'Both visible eyelids are closed.' },
    gaze:{ decision:'not-required',expected:'',observed:'Both eyelids closed.' } })
  const malformed=actor(undefined,{ eyeAlignment:{ decision:'not-visible',evidence:'Both visible eyelids are closed.' },
    gaze:{ decision:'not-required',expected:'',observed:'Both eyelids closed.' } })
  const { result,calls }=await inspect(topology([malformed]),{ prompt:'An animal rests with eyes closed.' },baseReply,topology([closed]))
  assert.equal(calls,3)
  assert.equal(result.status,'match')
  const unresolved=await inspect(topology([malformed]),{ prompt:'An animal rests with eyes closed.' })
  assert.equal(unresolved.result.status,'unclear')
  assert.equal(unresolved.calls,3)
  const defect=actor(undefined,{ eyeAlignment:{ decision:'defect',evidence:'Visible anatomical eye deformity.' } })
  const rejected=await inspect(topology([defect]))
  assert.equal(rejected.result.status,'mismatch')
  assert.equal(rejected.calls,2)
})
void test('malformed or internally inconsistent evidence does not silently approve', async () => {
  for (const data of [{}, topology([]), topology([actor(group('legs', 4, 6, 'hidden', 'connected'))]),
    topology([actor(group('legs', null, 4, 'complete', 'connected', 'species'))]), topology([actor(), actor()])]) {
    assert.equal((await inspect(data)).result.status, 'unclear')
  }
})
void test('accepts an explicitly observed empty scene and never invokes optional anatomy when ordinary check fails', async () => {
  const empty = await inspect(topology([], 'empty'), { prompt: 'An empty room.', references: [] })
  assert.equal(empty.result.status, 'match')
  const failed = await inspect(topology([actor()]), {}, { findings: [
    ['cast','mismatch','Wrong actor'], ['props','match','OK'], ['style','match','OK'], ['composition','match','OK'],
  ] })
  assert.equal(failed.result.status, 'mismatch')
  assert.equal(failed.calls, 1)
})

void test('counts distinct actors independently and never imposes a single species count across a frame', async () => {
  const quad = actor(group('legs', 4, 4))
  const winged = actor(group('wings', 2, 2, 'complete', 'connected', 'scene'), { actor: 'winged creature', species: 'fictional' })
  assert.equal((await inspect(topology([quad, winged]))).result.status, 'match')
  const invalid = actor(group('wings', 2, 3, 'partial', 'connected', 'scene'), { actor: 'winged creature', species: 'fictional' })
  const verdict = (await inspect(topology([quad, invalid]))).result
  assert.equal(verdict.status, 'mismatch')
  assert.match(verdict.reason ?? '', /winged creature.*wings.*3.*2/i)
})

void test('a canonical proportion defect rejects a false topology match',async()=>{
  let calls=0
  const canonical=Buffer.concat([png,Buffer.from('separate-canonical')])
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    const body=JSON.parse(String(options?.body)) as { messages:Array<{ content:unknown }> }
    if(calls===1)return reply(baseReply)
    if(calls===2)return reply(topology([actor()]))
    assert.match(String(body.messages[0]?.content),/body proportions/i)
    assert.ok(JSON.stringify(body.messages[1]?.content).includes(canonical.toString('base64')))
    return reply(proportions('animal', 'defect'))
  }
  const result=await verifyH3Anchor({
    png,prompt,references:[{ name:'animal',png:canonical }],ordinal:1,anatomyRequired:true,
    canonicalProportionRequired:true,
  },{
    baseURL:'http://127.0.0.1:17842/v1',
    manager:{ snapshot:()=>({ phase:'running',selectedModelId }),selectedModelMetadata:()=>({ backend:'strata',id:selectedModelId,vision:true }),
      waitForMediaRestore:async()=>{} },mediaLeaseReleased:()=>true,fetcher,
  },new AbortController().signal)
  assert.equal(result.status,'mismatch')
  assert.equal(calls,3)
  assert.match(result.reason??'',/Topolog.a de actores:/)
})

const proportions=(name='animal',decision='match')=>({
  actor:name,referenceKind:'fictional quadruped',candidateKind:'fictional quadruped',
  referenceBody:'Rounded torso with four attached legs and compact head.',
  candidateBody:'Torso and visible legs attach to the same compact body.',
  decision,evidence:decision==='defect'?'Actor torso extends beneath another actor, unlike canonical body.':'Both observed body shapes are compatible.',
})

void test('canonical body evidence identifies the target independently and rejects unbound or conflicting matches',()=>{
  assert.equal(reviewH3CanonicalProportion(proportions(),'animal')?.status,'match')
  assert.equal(reviewH3CanonicalProportion(proportions('another actor'),'animal'),undefined)
  assert.equal(reviewH3CanonicalProportion({ ...proportions(),candidateKind:'different creature' },'animal'),undefined)
  assert.equal(reviewH3CanonicalProportion({ ...proportions(),referenceBody:'' },'animal'),undefined)
  const copied={ ...proportions(),candidateBody:proportions().referenceBody }
  assert.equal(reviewH3CanonicalProportion(copied,'animal'),undefined)
  assert.equal(reviewH3CanonicalProportion(copied,'animal',true)?.status,'match')
  assert.equal(reviewH3CanonicalProportion({ ...proportions(),evidence:('The body remains attached; '.repeat(11)).trim() },'animal')?.status,'match')
  assert.equal(reviewH3CanonicalProportion({ ...proportions(),evidence:'x'.repeat(501) },'animal'),undefined)
  assert.equal(reviewH3CanonicalProportion({ decision:'match',evidence:'A different actor looks right.' },'animal'),undefined)
  assert.equal(reviewH3CanonicalProportion(proportions('animal','defect'),'animal')?.status,'mismatch')
  assert.equal(reviewH3CanonicalProportion(proportions('animal','unclear'),'animal')?.status,'unclear')
})

void test('canonical mismatch of actor binding rechecks the same images once, not a new image',async()=>{
  const canonical=Buffer.concat([png,Buffer.from('separate-canonical')])
  let calls=0
  const fetcher:typeof fetch=async(_url,options)=>{
    calls++
    if(calls===1)return reply(baseReply)
    if(calls===2)return reply(topology([actor()]))
    const body=JSON.parse(String(options?.body)) as { messages:Array<{ content:unknown }> }
    assert.match(String(body.messages[0]?.content),/body proportions|body geometry/i)
    const user=JSON.stringify(body.messages[1]?.content)
    assert.ok(user.includes(canonical.toString('base64')))
    assert.ok(user.includes(png.toString('base64')))
    assert.match(user,/Target actor: animal/)
    if(calls===3)return reply(proportions('another actor'))
    assert.match(user,/exact target name|exact actor/i)
    return reply(proportions())
  }
  const result=await verifyH3Anchor({
    png,prompt,references:[{ name:'animal',png:canonical }],ordinal:1,anatomyRequired:true,canonicalProportionRequired:true,
  },{
    baseURL:'http://127.0.0.1:17842/v1',manager:{ snapshot:()=>({ phase:'running',selectedModelId }),
      selectedModelMetadata:()=>({ backend:'strata',id:selectedModelId,vision:true }),waitForMediaRestore:async()=>{} },
    mediaLeaseReleased:()=>true,fetcher,
  },new AbortController().signal)
  assert.equal(result.status,'match')
  assert.equal(calls,4)
})

void test('a fully off-frame limb group with zero observed parts has no observable connection', async () => {
  // Real Desktop wire failure: arms/hands and eyes were visible, but legs were outside the frame.
  const cropped=actor(group('arms',2,2,'partial','connected'),{
    groups:[group('arms',2,2,'partial','connected'),group('hands',2,2),group('legs',2,0,'hidden','unclear'),group('eyes',2,2)],
  })
  const verdict=await inspect(topology([cropped]))
  assert.equal(verdict.result.status,'match')
  assert.equal(verdict.calls,2)
  // Visible but uncertain connections still block, and contradictory hidden counts still fail closed.
  const uncertain=actor(group('legs',4,2,'partial','unclear'))
  assert.equal((await inspect(topology([uncertain]))).result.status,'unclear')
  const contradictory=actor(group('legs',4,1,'hidden','unclear'))
  assert.equal((await inspect(topology([contradictory]))).result.status,'unclear')
})
