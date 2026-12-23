import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp,mkdir,writeFile,rm,realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolveNgSavedRetakeCandidate } from '../src/local-h3-ng-retake4-maintenance.ts'

test('read-only retake resolution requires exact candidate SHA, same original receipt and graph, and unchanged media',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-retake-review-')))
  const job=join(root,'job'),out=join(job,'output'),folder=join(root,'request')
  const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
  const signal=new AbortController().signal
  try{
    await mkdir(out,{ recursive:true });await mkdir(folder)
    const sourceReceipt='original receipt',graphSha=digest('original graph')
    const originalMaster=join(out,'exact-16s.mp4'),originalRawMaster=join(out,'original.mp4')
    const exactMaster=join(out,'exact-retake-test.mp4'),rawMaster=join(out,'retake-proof-test.mp4')
    const files=[[originalMaster,'original exact'],[originalRawMaster,'original raw'],[exactMaster,'retake exact'],[rawMaster,'retake raw']]
    for(const [p,bytes] of files)await writeFile(p??'',bytes??'')
    await writeFile(join(job,'receipt.json'),sourceReceipt)
    const candidateSha=digest('retake exact')
    const input={ requestFolder:folder,originalMaster,originalRawMaster,candidateSha,graphSha }
    const candidate={ state:'retake4-stream-candidate',sourceReceiptSha:digest(sourceReceipt),sourceGraphSha:graphSha,
      originalMastersPreserved:[{ path:originalMaster,sha:digest('original exact') },{ path:originalRawMaster,sha:digest('original raw') }],
      prefixLatentsReused:3,sampledNativeParts:[4],newFourthKey:'a'.repeat(32),newFourthLatentSha:digest('new'),
      oldFourthLatentSha:digest('old'),rawMaster,exactMaster,rawMasterSha:digest('retake raw'),exactMasterSha:candidateSha,
      retainedLatentIdentityVerified:true,verifiedMaster:false,requiresIndependentQA:true,durationSeconds:16,rawFrames:396,exactFrames:384,collector:'NGCollectVideo' }
    const proof=join(folder,'retake4-candidate-'+'a'.repeat(64)+'.json')
    await writeFile(proof,JSON.stringify({ candidate,voice:true,requiresVisualQA:true }))
    assert.equal((await resolveNgSavedRetakeCandidate(input,signal))?.exactMaster,exactMaster)
    assert.equal(await resolveNgSavedRetakeCandidate({ ...input,candidateSha:digest('different') },signal),undefined)
    await assert.rejects(resolveNgSavedRetakeCandidate({ ...input,graphSha:digest('different graph') },signal),/geometria/)
    await writeFile(rawMaster,'tampered')
    await assert.rejects(resolveNgSavedRetakeCandidate(input,signal),/Recodificacion/)
    await writeFile(rawMaster,'retake raw')
    await writeFile(originalMaster,'changed')
    await assert.rejects(resolveNgSavedRetakeCandidate(input,signal),/original de la retoma cambio/)
  }finally{await rm(root,{ recursive:true,force:true })}
})
