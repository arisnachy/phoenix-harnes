import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { qualificationMatches, saveQualification, loadQualification } from '../src/local-experts/qualification.ts'
import type { ExpertQualificationBinding, ExpertQualificationReceipt } from '../src/local-experts/qualification.ts'

const hash=(x:string)=>x.repeat(64)
const binding:ExpertQualificationBinding={ expertId:'anatomy-segment',modality:'ct-volume',runtimeHash:hash('a'),configHash:hash('b'),hardwareHash:hash('c'),baseProfileHash:hash('d') }
const receipt:ExpertQualificationReceipt={ schema:1,binding,level:'gpu-worker',fixtureHash:hash('e'),outputHash:hash('f'),elapsedMs:5000,restored:true,qualifiedAt:'2026-12-27T04:30:00.000Z' }

test('worker GPU evidence is distinct from Desktop production evidence',()=>{
  assert.equal(qualificationMatches(receipt,binding,'gpu-worker'),true)
  assert.equal(qualificationMatches(receipt,binding,'desktop'),false)
  assert.equal(qualificationMatches({ ...receipt,level:'desktop' },binding,'desktop'),false)
  assert.equal(qualificationMatches({ ...receipt,level:'desktop',desktopEvidenceHash:hash('9') },binding,'desktop'),true)
  assert.equal(qualificationMatches({ ...receipt,level:'cpu-smoke' },binding,'gpu-worker'),false)
  assert.equal(qualificationMatches({ ...receipt,restored:false },binding,'gpu-worker'),false)
  assert.equal(qualificationMatches({ ...receipt,outputHash:'' },binding,'gpu-worker'),false)
})
test('any profile, modality, engine, or hardware change invalidates qualification',()=>{
  for(const changed of [{ modality:'mr-volume' },{ runtimeHash:hash('0') },{ configHash:hash('1') },{ hardwareHash:hash('2') },{ baseProfileHash:hash('3') },{ expertId:'ecg-signal' }]) {
    assert.equal(qualificationMatches(receipt,{ ...binding,...changed } as ExpertQualificationBinding,'gpu-worker'),false)
  }
})
test('Host store rejects malformed and wrong qualification and never promotes CPU evidence',async()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-expert-qualification-'))
  try{
    assert.equal(await loadQualification(root,binding,'gpu-worker'),undefined)
    await saveQualification(root,receipt)
    assert.deepEqual(await loadQualification(root,binding,'gpu-worker'),receipt)
    assert.equal(await loadQualification(root,binding,'desktop'),undefined)
    await assert.rejects(saveQualification(root,{ ...receipt,restored:false } as unknown as ExpertQualificationReceipt),/invalid/)
    await writeFile(join(root,'qualification','anatomy-segment-ct-volume.json'),'bad')
    assert.equal(await loadQualification(root,binding,'gpu-worker'),undefined)
  }finally{await rm(root,{ recursive:true,force:true })}
})
