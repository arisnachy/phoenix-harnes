import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ngPreviewJobId,readNgCandidatePreview } from '../src/local-h3-ng-preview.ts'
test('accepts only hash-verified candidate preview belonging to the exact worker job',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ng-preview-host-')),jobId='6661f449-ae55-4353-848d-0edd4051e48a'
  try{
    const dir=join(root,'jobs',jobId,'output','phoenix-take-previews')
    await mkdir(dir,{ recursive:true })
    const previewPath=join(dir,'take-0001-'+'a'.repeat(32)+'.mp4')
    const data=Buffer.from('0000ftypabcdefgh')
    await writeFile(previewPath,data)
    const event={ type:'ng-take-preview',jobId,ordinal:1,total:2,state:'candidate',seamFinalized:false,previewPath,bytes:data.length,
      sha256:createHash('sha256').update(data).digest('hex') }
    assert.equal(ngPreviewJobId({ type:'ng-job-start',jobId }),jobId)
    assert.deepEqual(await readNgCandidatePreview(root,jobId,2,event),{ ordinal:1,data })
    for(const changed of [{ state:'accepted' },{ jobId:'other' },{ ordinal:2 },{ sha256:'b'.repeat(64) },{ previewPath:join(root,'elsewhere.mp4') }])
      assert.equal(await readNgCandidatePreview(root,jobId,2,{ ...event,...changed }),undefined)
    await writeFile(previewPath,Buffer.from('0000ftypzzzzzzzz'))
    assert.equal(await readNgCandidatePreview(root,jobId,2,event),undefined)
  }finally{await rm(root,{ recursive:true,force:true })}
})
