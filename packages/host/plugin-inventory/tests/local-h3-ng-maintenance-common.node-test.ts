import assert from 'node:assert/strict'
import { mkdtemp,mkdir,realpath,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join } from 'node:path'
import { test } from 'node:test'
import { readNgStream16Maintenance } from '../src/local-h3-ng-stream16.ts'
import { readNgRetake4Maintenance } from '../src/local-h3-ng-retake4-maintenance.ts'
import type { LocalModelRuntimeManager } from '../src/local-model/manager.ts'
import { finishMaintenance,prepareMaintenancePaths,runMaintenance,sha } from '../src/local-h3-ng-maintenance-common.ts'

void test('shared marker preserves distinct per-mode qualification and rejects missing retake pin',async()=>{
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

void test('shared worker uses the exact mode-specific pin and aborts before spawn',async()=>{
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


void test('maintenance checks the exact job and mode-specific pins before returning the saved path',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'phoenix-ng-paths-')))
  try{
    const jobId='a'.repeat(36),job=join(root,'jobs',jobId),reference=join(job,'output','master.mp4')
    const requestFolder=join(root,'request'),stream=join(root,'comfy','custom_nodes','PHOENIX-NG-Streaming')
    const retake=join(root,'comfy','custom_nodes','PHOENIX-NG-Retake4')
    const digest=sha(Buffer.from('pin'))
    for(const file of [reference,join(root,'ng-stream16-cache-worker.mjs'),join(root,'ng-retake4-worker.mjs'),
      join(job,'stream16-request.json'),join(job,'retake4-request.json'),join(stream,'__init__.py'),join(stream,'stream_graph.py'),
      join(retake,'__init__.py'),join(root,'model-assets-sha256-v1.json'),join(job,'receipt.json')]){
      await mkdir(dirname(file),{ recursive:true });await writeFile(file,'pin')
    }
    await mkdir(requestFolder)
    const marker={ version:1 as const,requestId:digest,jobId,requestSha:digest,workerSha:digest,
      nodeSha:digest,graphSha:digest,assetProofSha:digest }
    const input={ root,requestFolder,originalMaster:reference,marker }
    const a=await prepareMaintenancePaths(input,'stream16')
    assert.equal(a.worker,join(root,'ng-stream16-cache-worker.mjs'))
    assert.equal(a.proofPath,join(requestFolder,'stream16-candidate-'+digest+'.json'))
    await assert.rejects(prepareMaintenancePaths(input,'retake4'),/Calificacion/)
    const b=await prepareMaintenancePaths({ ...input,marker:{ ...marker,streamNodeSha:digest } },'retake4')
    assert.equal(b.originalReceiptSha,digest)
    assert.equal(b.request,join(job,'retake4-request.json'))
    await assert.rejects(prepareMaintenancePaths({ ...input,originalMaster:join(root,'wrong.mp4') },'stream16'),/proyecto guardado/)
    await writeFile(join(stream,'stream_graph.py'),'changed')
    await assert.rejects(prepareMaintenancePaths(input,'stream16'),/Calificacion/)
    // A validated saved candidate never starts the child or the GPU lease.
    const candidate={ rawMaster:reference,exactMaster:reference,rawMasterSha:digest,exactMasterSha:digest }
    await writeFile(a.proofPath,JSON.stringify({ candidate,voice:'review',requiresVisualQA:true }))
    let checks=0,leases=0
    const local={ withImageGpuTurn:()=>{leases++;throw Error('unexpected lease')} } as unknown as LocalModelRuntimeManager
    const result=await finishMaintenance({
      ...a,root,python:'unused',marker,expectedDialogue:'',language:'Spanish',operation:'STREAM16',failure:'failed',
      validate:async(c)=>{checks++;assert.deepEqual(c,candidate)},
      summary:c=>({ master:c.exactMaster,finishWarning:'candidate only' }),
    },local,new AbortController().signal)
    assert.equal(checks,1);assert.equal(leases,0)
    assert.deepEqual(result,{ master:reference,finishWarning:'candidate only' })
  }finally{await rm(root,{ recursive:true,force:true })}
})
