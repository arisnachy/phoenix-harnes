import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile, mkdir, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { expertCatalog, verifyExpertAsset, resolveExpertCapabilities, validateExpertRequest, createExpertAssetVerifier } from '../src/local-experts/registry.ts'
import type { ExpertRequest, ExpertCapability } from '../src/local-experts/contracts.ts'

test('catalog pins only the three retained experts and 13 components', () => {
  assert.equal(expertCatalog.length, 3)
  assert.equal(expertCatalog.flatMap(x => x.assets).length, 13)
  assert.ok(expertCatalog.flatMap(x=>x.assets).every(x=>x.bytes>0))
  assert.equal(expertCatalog.find(x=>x.id==='ecg-image')?.backend,'llama-cpp')
  assert.ok(expertCatalog.every(x=>x.assets.every(a=>a.directory!=='ECG-FM')))
  assert.deepEqual(expertCatalog.map(x=>x.id),['anatomy-segment','ecg-image','music-original'])
  assert.ok(expertCatalog.every(x => x.assets.every(a => /^[a-f0-9]{64}$/.test(a.sha256) && a.revision)))
})

test('asset checks bytes, hash and containment', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-expert-test-'))
  try {
    await mkdir(join(root, 'expert'))
    const payload = Buffer.from('fixture')
    const asset = { directory: 'expert', file: 'weights.bin', bytes: payload.length, sha256: createHash('sha256').update(payload).digest('hex'), revision: 'pinned', provenance: 'publisher-sha256' as const }
    assert.equal((await verifyExpertAsset(root, asset)).status, 'missing')
    await writeFile(join(root, 'expert', 'weights.bin'), 'broken!')
    assert.equal((await verifyExpertAsset(root, asset)).status, 'invalid')
    await writeFile(join(root, 'expert', 'weights.bin'), 'short')
    assert.equal((await verifyExpertAsset(root, asset)).status, 'invalid')
    await writeFile(join(root, 'expert', 'weights.bin'), payload)
    assert.equal((await verifyExpertAsset(root, asset)).status, 'verified')
    assert.equal((await verifyExpertAsset(root, { ...asset, directory: '..' })).status, 'invalid')
    assert.equal((await verifyExpertAsset(root, { ...asset, revision: '' })).status, 'invalid')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('missing files never qualify an expert', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-expert-empty-'))
  try {
    const results = await resolveExpertCapabilities(root)
    assert.equal(results.length, 3)
    assert.ok(results.every(r => r.status === 'missing'))
  } finally { await rm(root, { recursive:true,force:true }) }
})

const request: ExpertRequest = { expertId: 'ecg-image', intent: 'analyze', modality: 'ecg-signal', locale: 'es-DO', attachments: [{ ref: 'authorized-1', kind: 'ecg-signal' }] }
const capability = (id: ExpertRequest['expertId'], status: ExpertCapability['status']): ExpertCapability => ({ expertId:id, status, assets:[] })

test('downloaded is not runnable, unknown expert rejected', () => {
  assert.equal(validateExpertRequest(request, [capability('ecg-image','downloaded')]).ok, false)
  assert.equal(validateExpertRequest({ ...request, expertId:'unknown' as ExpertRequest['expertId'] }, []).ok, false)
  assert.equal(validateExpertRequest(request, [capability('ecg-image','qualified')]).ok, true)
})

test('PULSE accepts both ECG modalities but never treats a photo as a digital signal or volume', () => {
  assert.equal(validateExpertRequest({ ...request, modality:'image', attachments:[{ ref:'authorized-1',kind:'image' }] }, [capability('ecg-image','qualified')]).ok, true)
  assert.equal(validateExpertRequest({ ...request,modality:'ecg-signal',attachments:[{ ref:'img',kind:'image' }] },[capability('ecg-image','qualified')]).ok,false)
  assert.equal(validateExpertRequest({ ...request,expertId:'ecg-signal' },[capability('ecg-signal','qualified')]).ok,false)
  assert.equal(validateExpertRequest({ ...request,attachments:[...request.attachments,...request.attachments] },[capability('ecg-image','qualified')]).ok,false)
  const segment: ExpertRequest = { ...request, expertId:'anatomy-segment', intent:'segment', modality:'ct-volume', attachments:[{ ref:'authorized-2',kind:'image' }] }
  assert.equal(validateExpertRequest(segment,[capability('anatomy-segment','qualified')]).ok,false)
  assert.equal(validateExpertRequest({ ...segment, attachments:[{ ref:'authorized-2',kind:'ct-volume' }] },[capability('anatomy-segment','qualified')]).ok,true)
})

test('only explicit use, local authorized opaque refs, and original music intent admitted', () => {
  const music: ExpertRequest = { ...request,expertId:'music-original', intent:'generate-original', modality:'text',attachments:[] }
  assert.equal(validateExpertRequest(music,[capability('music-original','qualified')]).ok,true)
  assert.equal(validateExpertRequest({ ...music,intent:'describe' },[capability('music-original','qualified')]).ok,false)
  assert.equal(validateExpertRequest({ ...request,attachments:[{ ref:'../secret',kind:'ecg-signal' }] },[capability('ecg-image','qualified')]).ok,false)
  assert.equal(validateExpertRequest({ ...request,attachments:[] },[capability('ecg-image','qualified')]).ok,false)
})

test('verified unchanged files reuse one full hash but a same-size overwrite is rehashed',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-cache-'))
  try{
    await mkdir(join(root,'expert'))
    const file=join(root,'expert','weights.bin'),payload=Buffer.from('fixture')
    const asset={ directory:'expert',file:'weights.bin',bytes:payload.length,sha256:createHash('sha256').update(payload).digest('hex'),revision:'pinned',provenance:'publisher-sha256' as const }
    const verifier=createExpertAssetVerifier()
    await writeFile(file,payload)
    assert.equal((await verifier.verify(root,asset)).status,'verified')
    assert.equal((await verifier.verify(root,asset)).status,'verified')
    assert.deepEqual(verifier.metrics(),{ hashed:1,reused:1 })
    const before=await stat(file)
    await writeFile(file,'mutated')
    await utimes(file,before.atime,before.mtime)
    assert.equal((await verifier.verify(root,asset)).status,'invalid')
    assert.deepEqual(verifier.metrics(),{ hashed:2,reused:1 })
    await writeFile(file,payload)
    assert.equal((await verifier.verify(root,asset)).status,'verified')
    assert.deepEqual(verifier.metrics(),{ hashed:3,reused:1 })
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('retired MedGemma is rejected even if an obsolete session claims qualification',()=>{
  for(const id of ['medgemma-fast','medgemma-image'] as const){
    assert.deepEqual(validateExpertRequest({ expertId:id,modality:'text',intent:'analyze',locale:'es-DO',attachments:[] },
      [capability(id,'qualified')]),{ ok:false,reason:'unknown-expert' })
  }
})

test('admits actual content-addressed attachment IDs without admitting paths or malformed hashes',()=>{
  const available=[capability('ecg-image','qualified')]
  assert.equal(validateExpertRequest({ ...request,attachments:[{ ref:'sha256:'+'a'.repeat(64),kind:'ecg-signal' }] },available).ok,true)
  for(const ref of ['sha256:../secret','sha256:abc','sha256:'+'x'.repeat(64),'C:/file.json']){
    assert.equal(validateExpertRequest({ ...request,attachments:[{ ref,kind:'ecg-signal' }] },available).ok,false)
  }
})
