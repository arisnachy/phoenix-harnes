import assert from 'node:assert/strict'
import { mkdtemp,realpath,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readNgStream16Maintenance } from '../src/local-h3-ng-stream16.ts'
import { readNgRetake4Maintenance } from '../src/local-h3-ng-retake4-maintenance.ts'
import { runMaintenance } from '../src/local-h3-ng-maintenance-common.ts'

test('shared marker preserves distinct per-mode qualification and rejects missing retake pin',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-ng-maint-')))
  try {
    const marker=join(root,'marker.json'),sha='a'.repeat(64)
    const data={ version:1,requestId:sha,jobId:'a'.repeat(36),requestSha:sha,workerSha:sha,nodeSha:sha,graphSha:sha,assetProofSha:sha }
    assert.equal(await readNgStream16Maintenance(marker,sha),undefined)
    await writeFile(marker,JSON.stringify(data))
    assert.deepEqual(await readNgStream16Maintenance(marker,sha),data)
    assert.equal(await readNgRetake4Maintenance(marker,'b'.repeat(64)),undefined)
    await assert.rejects(readNgRetake4Maintenance(marker,sha),/Marcador/)
    const retake={ ...data,streamNodeSha:sha }
    await writeFile(marker,JSON.stringify(retake))
    assert.deepEqual(await readNgRetake4Maintenance(marker,sha),retake)
  }finally{await rm(root,{ recursive:true,force:true })}
})

test('shared worker uses the exact mode-specific pin and aborts before spawn',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-ng-worker-')))
  try{
    const worker=join(root,'worker.mjs'),marker={ requestSha:'a'.repeat(64),assetProofSha:'b'.repeat(64) }
    await writeFile(worker,`const key='PHOENIX_NG_'+process.argv[2];console.log(JSON.stringify({
      qualification:process.env[key+'_QUALIFIED'],request:process.env[key+'_REQUEST_SHA'],
      assets:process.env[key+'_ASSET_PROOF_SHA'],lease:process.env.PHOENIX_NG_GPU_LEASE
    }))`)
    for(const mode of ['STREAM16','RETAKE4'] as const){
      const signal=new AbortController().signal
      assert.deepEqual(await runMaintenance(root,worker,mode,'python',marker,mode,'failed',signal),
        { qualification:'host-opt-in',request:marker.requestSha,assets:marker.assetProofSha,lease:'held-by-phoenix' })
    }
    await assert.rejects(runMaintenance(root,worker,'RETAKE4','python',marker,'RETAKE4','failed',AbortSignal.abort()),/aborted/i)
  }finally{await rm(root,{ recursive:true,force:true })}
})
