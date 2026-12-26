import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('the real Host guards the exact NG clock before setup and again before legacy fallback', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
  const body = source.slice(source.indexOf('async generateLocalH3('))
  assert.match(body, /await assertNgEditorialClock\(/u)
  const setup=body.indexOf('const useFlux=fluxImagePreferred()')
  assert.ok(setup>body.indexOf('await assertNgEditorialClock('))
  assert.ok(body.indexOf('assertNgEditorialClockBeforeFallback(') > body.indexOf('return await generateLocalNg(brief, local, signal, draw, media, preview)'))
  assert.ok(body.indexOf('assertNgEditorialClockBeforeFallback(') < body.indexOf('if (\'scenes\' in brief && await localNikoDirectorEnabled())'))
})

import { assertNgEditorialClock, assertNgEditorialClockBeforeFallback } from '../src/local-h3-ng-clock-admission.ts'
const plan=(durationSeconds:number,count:number)=>({ durationSeconds, scenes:Array.from({ length:count },()=> 'shot') })
const enabled=async()=>true
const available={ singularity:true,ref2vaAvailable:true,eligible:()=>true,enabled }

test('ordinary legacy and previously qualified clocks are unaffected and never probe NG', async () => {
  const never=()=>{ throw Error('must not probe marker') }
  for (const [duration,count] of [[5,1],[8,2],[12,2],[16,2],[16,3],[18,3],[24,6],[60,10]] as const) {
    const p=plan(duration,count)
    await assertNgEditorialClock(p,{ singularity:false,ref2vaAvailable:false,eligible:never,enabled:never })
    assert.doesNotThrow(()=>assertNgEditorialClockBeforeFallback(p))
  }
})

test('exact 12/3 and 16/4 clocks reject missing marker, installation or wrong profile before rendering', async () => {
  for (const [duration,count] of [[12,3],[16,4]] as const) {
    const p=plan(duration,count)
    for (const bad of [{ singularity:false },{ ref2vaAvailable:false },{ eligible:()=>false },{ enabled:async()=>false }]) {
      await assert.rejects(assertNgEditorialClock(p,{ ...available,...bad }),/No se inicia otro render/u)
    }
    let seen=0
    await assertNgEditorialClock(p,{ ...available,enabled:async (d)=>{seen=d;return true} })
    assert.equal(seen,duration)
    // A missing marker after preflight cannot turn into a Niko/legacy render.
    assert.throws(()=>assertNgEditorialClockBeforeFallback(p),/director NG local calificado/u)
    await assert.rejects(assertNgEditorialClock(p,{ ...available,enabled:async()=>{throw Error('invalid marker')} }),/invalid marker/u)
  }
})
