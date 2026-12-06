import test from 'node:test'
import assert from 'node:assert/strict'
import { parseNvidiaMemory, probeLocalHardware } from './phoenix-local-hardware.mjs'
const cases=[["GPU-abcd, 12288, 10000, 42",1],["GPU-a, 8192, 9999, 40",0],["GPU-a, 8192, 4096, N/A",1],["invalid, 8192, 4096, 40",0],["GPU-a, 8192, 4096, 40\nGPU-b, 4096, 2048, 50",2]]
for(const [input,count] of cases)test(input,()=>assert.equal(parseNvidiaMemory(input).length,count))
test('unknown GPU is not zero VRAM', async()=>{
 const result=await probeLocalHardware()
 assert.equal(result.gpuStatus,'unknown')
 assert.deepEqual(result.gpus,[])
 assert.ok(result.totalRamBytes>0)
})
