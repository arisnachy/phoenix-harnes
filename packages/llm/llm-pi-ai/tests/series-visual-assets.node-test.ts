import { validateUniversalCreativeActorSelections } from '../src/series-character-refs.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageSeriesVisualAsset,approveSeriesVisualAsset,recallSeriesVisualAsset,recallSeriesCastReference,
  rememberSeriesCharacter,parseSeriesCastSelector,stageSeriesVisualSourceCrop,parseSeriesArtSelections,resolveSeriesArtReferences,
  UNIVERSAL_VISUAL_SCOPE,listUniversalVisualAssets,transferApprovedVisualToUniversal,
  parseUniversalActorSelections,resolveUniversalActorReferences,readSeriesVisualDraft,type SeriesVisualKey } from '../src/series-character-refs.ts'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/gqkAAAAASUVORK5CYII=','base64')
const visual:SeriesVisualKey={ seriesId:'lighthouse',kind:'character',name:'Elena',version:'v1' }
test('candidate is never available to director until exact human approval; versions remain immutable',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-canon-'))
  const card=await stageSeriesVisualAsset(folder,visual,png)
  assert.equal(await recallSeriesVisualAsset(folder,visual),undefined)
  assert.equal(await recallSeriesCastReference(folder,'new-world','lighthouse::Elena@v1'),undefined)
  await assert.rejects(approveSeriesVisualAsset(folder,visual,'f'.repeat(64)),/exactos/)
  await approveSeriesVisualAsset(folder,visual,card.sha256)
  const ref=await recallSeriesCastReference(folder,'new-world','lighthouse::Elena@v1')
  assert.equal(ref?.character.id,card.id)
  assert.deepEqual(ref?.png,png)
  const changed=Buffer.from(png);changed[42]=changed[42]!^1
  await assert.rejects(stageSeriesVisualAsset(folder,visual,changed),/versión visual ya existe/)
  const v2={ ...visual,version:'v2' }
  const next=await stageSeriesVisualAsset(folder,v2,changed,undefined,card)
  assert.equal(next.derivedFrom?.sha256,card.sha256)
  assert.equal(await recallSeriesVisualAsset(folder,v2),undefined)
  assert.equal((await recallSeriesVisualAsset(folder,visual))?.asset.sha256,card.sha256)
})
test('scene and prop with same name stay separate and are not misrouted as actors',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-kind-'))
  for(const kind of ['scene','object'] as const){
    const asset={ ...visual,kind,name:'Clock' }
    const card=await stageSeriesVisualAsset(folder,asset,png)
    await approveSeriesVisualAsset(folder,asset,card.sha256)
    assert.equal((await recallSeriesVisualAsset(folder,asset))?.asset.kind,kind)
  }
  assert.equal(await recallSeriesCastReference(folder,'lighthouse','Clock@v1'),undefined)
  await rememberSeriesCharacter(folder,'lighthouse',{ name:'Legacy' },png)
  assert.ok(await recallSeriesCastReference(folder,'lighthouse','Legacy'))
  await assert.rejects(recallSeriesCastReference(folder,'other','lighthouse::Legacy'),/versión visual aprobada/)
})
test('explicit selector never guesses series/version; tampered exact bytes fail closed',async()=>{
  assert.deepEqual(parseSeriesCastSelector('new-world','lighthouse::Elena@v1'),
    { origin:'lighthouse',name:'Elena',version:'v1' })
  assert.throws(()=>parseSeriesCastSelector('new-world','../outside::Elena@v1'))
  assert.throws(()=>parseSeriesCastSelector('new-world','lighthouse::Elena@../bad'))
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-checksum-'))
  const card=await stageSeriesVisualAsset(folder,visual,png)
  await approveSeriesVisualAsset(folder,visual,card.sha256)
  const changed=Buffer.from(png);changed[42]=changed[42]!^1
  await writeFile(join(folder,'.artifacts','series','show-lighthouse','visual-assets','character',card.id,'reference.png'),changed)
  await assert.rejects(recallSeriesVisualAsset(folder,visual),/Cambió la referencia/)
})


test('approved first-frame crop records distinct immutable provenance and still requires explicit library approval',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-crop-'))
  const proof={ sourceKind:'approved-source-frame' as const,sourceFrame:png,sourceApprovalReceipt:Buffer.from('trusted local receipt'),
    crop:{ x:0,y:0,width:1,height:1 } }
  await assert.rejects(stageSeriesVisualSourceCrop(folder,visual,png,proof,async()=>false),/No se verificó/)
  await assert.rejects(stageSeriesVisualSourceCrop(folder,visual,png,{ ...proof,crop:{ ...proof.crop,x:1 } },
    async()=>true),/Recorte visual/)
  const asset=await stageSeriesVisualSourceCrop(folder,visual,png,proof,async (evidence)=>{
    assert.equal(evidence.origin.kind,'approved-source-frame')
    assert.deepEqual(evidence.sourceFrame,png);assert.deepEqual(evidence.cropPng,png)
    return true
  })
  assert.equal(asset.origin?.kind,'approved-source-frame')
  assert.equal(await recallSeriesVisualAsset(folder,visual),undefined)
  await approveSeriesVisualAsset(folder,visual,asset.sha256)
  assert.equal((await recallSeriesVisualAsset(folder,visual))?.asset.origin?.kind,'approved-source-frame')
  await assert.rejects(stageSeriesVisualAsset(folder,visual,png),/versión visual ya existe/)
})

test('an exact approved master frame is distinct from a reference PNG; missing frame identity cannot register',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-video-frame-'))
  const proof={ sourceKind:'approved-video-frame' as const,masterSha:'a'.repeat(64),frameIndex:60,sourceFrame:png,
    sourceApprovalReceipt:Buffer.from('actual trusted video review'),crop:{ x:0,y:0,width:1,height:1 } }
  await assert.rejects(stageSeriesVisualSourceCrop(folder,visual,png,{ ...proof,frameIndex:-1 },async()=>true),/Fotograma/)
  const record=await stageSeriesVisualSourceCrop(folder,visual,png,proof,async (input)=>{
    assert.equal(input.origin.kind,'approved-video-frame')
    if(input.origin.kind!=='approved-video-frame')return false
    assert.equal(input.origin.masterSha,proof.masterSha)
    assert.equal(input.origin.frameIndex,60)
    return true
  })
  assert.equal(record.origin?.kind,'approved-video-frame')
  assert.equal(await recallSeriesVisualAsset(folder,visual),undefined)
  await approveSeriesVisualAsset(folder,visual,record.sha256)
  const loaded=await recallSeriesVisualAsset(folder,visual)
  assert.equal(loaded?.asset.origin?.kind,'approved-video-frame')
})

test('scoped scene and object references only become render inputs after exact approval; no cast or implicit all-shot scope',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-art-select-'))
  const scene={ ...visual,kind:'scene' as const,name:'Lighthouse',ordinal:1 }
  const prop={ ...visual,kind:'object' as const,name:'Key',ordinal:2 }
  const chosen=parseSeriesArtSelections([scene,prop],2)
  await assert.rejects(resolveSeriesArtReferences(folder,chosen),/no aprobada/)
  for(const item of [scene,prop]){
    const card=await stageSeriesVisualAsset(folder,item,png)
    await approveSeriesVisualAsset(folder,item,card.sha256)
  }
  const refs=await resolveSeriesArtReferences(folder,chosen)
  assert.deepEqual(refs?.map(r=>[r.kind,r.name,r.ordinal]),[['scene','Lighthouse',1],['object','Key',2]])
  assert.deepEqual(refs?.[0]?.png,png)
  assert.throws(()=>parseSeriesArtSelections([{ ...scene,kind:'character' }],2),/personajes/)
  assert.throws(()=>parseSeriesArtSelections([scene,{ ...scene,name:'Other' }],2),/dupliques/)
  assert.throws(()=>parseSeriesArtSelections([{ ...prop,ordinal:3 }],2),/Toma/)
})

test('universal actor has stable entity ID across variants and exact approved versions across productions',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-actor-'))
  const source=await stageSeriesVisualAsset(folder,visual,png)
  const target={ ...visual,seriesId:UNIVERSAL_VISUAL_SCOPE }
  await assert.rejects(transferApprovedVisualToUniversal(folder,visual,target),/previamente aprobada/)
  await approveSeriesVisualAsset(folder,visual,source.sha256)
  const imported=await transferApprovedVisualToUniversal(folder,visual,target)
  assert.equal(imported.asset.origin?.kind,'approved-reference-transfer')
  assert.equal(imported.asset.derivedFrom?.sha256,source.sha256)
  assert.equal(imported.asset.sha256,source.sha256)
  assert.deepEqual(imported.png,png)
  const v2={ ...target,version:'v2' }
  const next=await stageSeriesVisualAsset(folder,v2,png,undefined,imported.asset)
  assert.ok(imported.asset.entityId)
  assert.equal(next.entityId,imported.asset.entityId)
  assert.notEqual(next.id,imported.asset.id)
  assert.deepEqual((await recallSeriesCastReference(folder,'new-world','@universal::Elena@v1'))?.png,png)
  assert.equal(await recallSeriesCastReference(folder,'new-world','@universal::Elena@v2'),undefined)
  const catalog=await listUniversalVisualAssets(folder,'Elena','character')
  assert.deepEqual(catalog.references.map(r=>[r.version,r.status]),[['v1','approved-record'],['v2','draft']])
  assert.equal(catalog.references[0]?.entityId,catalog.references[1]?.entityId)
  assert.equal((await listUniversalVisualAssets(folder,'Unknown')).total,0)
  const selected=parseUniversalActorSelections([{ scope:'universal',name:'Elena',version:'v1',entityId:next.entityId }])
  assert.deepEqual((await resolveUniversalActorReferences(folder,selected))?.[0]?.png,png)
  await assert.rejects(resolveUniversalActorReferences(folder,[{ scope:'universal',name:'Elena',version:'v1',entityId:'f'.repeat(64) }]))
  assert.deepEqual((await recallSeriesVisualAsset(folder,visual))?.png,png)
})
test('universal scene/prop references do not require seriesId and remain typed per-shot; unapproved versions stay invisible',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-art-'))
  const key={ ...visual,seriesId:UNIVERSAL_VISUAL_SCOPE,kind:'scene' as const,name:'Faro' }
  const item={ scope:'universal',kind:'scene',name:'Faro',version:'v1',ordinal:2 }
  const card=await stageSeriesVisualAsset(folder,key,png)
  const refs=parseSeriesArtSelections([item],2)
  await assert.rejects(resolveSeriesArtReferences(folder,refs),/no aprobada/)
  await approveSeriesVisualAsset(folder,key,card.sha256)
  const resolved=await resolveSeriesArtReferences(folder,refs)
  assert.equal(resolved?.[0]?.seriesId,UNIVERSAL_VISUAL_SCOPE)
  assert.equal(resolved?.[0]?.ordinal,2)
  assert.equal(resolved?.[0]?.kind,'scene')
  assert.deepEqual(resolved?.[0]?.png,png)
  assert.throws(()=>parseSeriesArtSelections([{ ...item,seriesId:'other' }],2))
  await assert.rejects(resolveUniversalActorReferences(folder,[{ scope:'universal',name:'Faro',version:'v1' }]))
})

test('read-only retained drafts preserve exact bytes without promoting them',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-visual-retained-draft-'))
  const target={ ...visual,seriesId:UNIVERSAL_VISUAL_SCOPE }
  const asset=await stageSeriesVisualAsset(folder,target,png)
  const retained=await readSeriesVisualDraft(folder,target)
  assert.equal(retained?.asset.id,asset.id)
  assert.deepEqual(retained?.png,png)
  assert.equal(retained?.approved,false)
  assert.equal(await recallSeriesVisualAsset(folder,target),undefined)
})

test('delegated casting selects an exact approved catalog identity without user naming that actor',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-casting-'))
  const other=await mkdtemp(join(tmpdir(),'phoenix-universal-other-workspace-'))
  const actor={ ...visual,seriesId:UNIVERSAL_VISUAL_SCOPE }
  const v1=await stageSeriesVisualAsset(folder,actor,png)
  const selection={ scope:'universal' as const,name:actor.name,version:actor.version }
  await assert.rejects(validateUniversalCreativeActorSelections(folder,[selection]))
  await approveSeriesVisualAsset(folder,actor,v1.sha256)
  await validateUniversalCreativeActorSelections(folder,[selection])
  await assert.rejects(validateUniversalCreativeActorSelections(other,[selection]))
  const v2key={ ...actor,version:'v2' }
  const v2=await stageSeriesVisualAsset(folder,v2key,png,undefined,v1)
  await assert.rejects(validateUniversalCreativeActorSelections(folder,[{ ...selection,version:'v2' }]))
  await approveSeriesVisualAsset(folder,v2key,v2.sha256)
  await assert.rejects(validateUniversalCreativeActorSelections(folder,[selection]))
  assert.ok(v1.entityId);assert.ok(v2.entityId)
  await validateUniversalCreativeActorSelections(folder,[{ ...selection,entityId:v1.entityId }])
  await validateUniversalCreativeActorSelections(folder,[{ ...selection,version:'v2',entityId:v2.entityId }])
  await assert.rejects(validateUniversalCreativeActorSelections(folder,[{ ...selection,entityId:'f'.repeat(64) }]))
  assert.deepEqual((await resolveUniversalActorReferences(folder,[{ ...selection,entityId:v1.entityId }]))?.[0]?.png,png)
})
