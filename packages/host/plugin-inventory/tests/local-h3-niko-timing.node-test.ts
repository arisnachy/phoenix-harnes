import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createNikoTiming } from '../src/local-h3-niko-timing.ts'

test('averages only comparable completed renders and resumes without guessed values', async ()=>{
  const root=await mkdtemp(join(tmpdir(),'phoenix-niko-timing-'))
  try{
    const a=createNikoTiming(root,'a'.repeat(64))
    const b=createNikoTiming(root,'b'.repeat(64))
    await a.record('base-speaker','00000000-0000-0000-0000-000000000001',80)
    await a.record('base-speaker','00000000-0000-0000-0000-000000000002',100)
    await a.record('base-speaker','00000000-0000-0000-0000-000000000002',100)
    await a.record('base-speaker','00000000-0000-0000-0000-000000000003',Infinity)
    assert.equal(await a.estimate(['base-speaker','continuation-silent']),undefined)
    assert.equal(await b.estimate(['base-speaker']),undefined)
    await a.record('continuation-silent','00000000-0000-0000-0000-000000000003',120)
    const resumed=createNikoTiming(root,'a'.repeat(64))
    assert.deepEqual(await resumed.estimate(['base-speaker','continuation-silent','base-speaker']),
      { activeSeconds:90,renderSeconds:300,samples:3 })
  }finally{await rm(root,{ recursive:true,force:true })}
})
