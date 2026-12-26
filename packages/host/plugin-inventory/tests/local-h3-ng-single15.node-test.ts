import test from 'node:test'
import assert from 'node:assert/strict'
import { explicitStandaloneSingle15Request } from '../../../llm/llm/src/local-video-shot-lengths.ts'
import { localH3ExecutionBudgetMs,LOCAL_H3_ORDINARY_TIMEOUT_MS,LOCAL_H3_QUALIFIED_TIMEOUT_MS } from '../../../llm/llm-pi-ai/src/local-h3-tool-budget.ts'
import { assertSingle15Plan,parseSingle15Marker,single15Files } from '../src/local-h3-ng-single15.ts'
import type { Plan } from '../src/local-h3-production.ts'
const plan:Plan={ standaloneSingle15:true,durationSeconds:15,scenes:['[cast: Elena, Marcos] [speaker: Elena] Elena looks at Marcos.'],workspace:'test',imagePrompt:'Cafe',videoPrompt:'One take',dialogue:['Hola'],nativeAudio:{ language:'Spanish',voice:'Calm woman',soundscape:'Rain',music:'N/A' } }
test('explicit latest user request only, rejects long episodes, ambiguous clip, multiple cuts',()=>{
  for(const s of ['Haz una toma continua de 15 segundos','Una sola toma de quince segundos','One continuous shot, 15 seconds'])assert.ok(explicitStandaloneSingle15Request(s))
  for(const s of ['Haz un video de 15 segundos','Cuatro tomas de 15 segundos','Una toma continua de 15 segundos para una serie','Una toma continua de 15 segundos, y 2 tomas mas','Reanuda una toma continua de 15 segundos'])assert.equal(explicitStandaloneSingle15Request(s),false)
})
test('exact standalone shape and marker only, no repair or series',()=>{
  assert.doesNotThrow(()=>assertSingle15Plan(plan))
  const { standaloneSingle15: _flag, ...untrusted }=plan
  for(const p of [untrusted,{ ...plan,durationSeconds:16 },{ ...plan,scenes:['one','two'] },{ ...plan,guideWav:'x' },{ ...plan,series:{ id:'x',episode:1,cast:'x' } },{ ...plan,standaloneReview:{ candidateSha:'a'.repeat(64) } }])assert.throws(()=>assertSingle15Plan(p))
  const H='a'.repeat(64),m={ version:1,purpose:'single15-candidate-only',qualificationId:'01234567-89ab-cdef-0123-456789abcdef',profileSha:H,assetProofSha:H,modelConfigSha:H,sourceRequestId:H,sourceRequestSha:H,referenceSha:H,files:Object.fromEntries(single15Files.map(f=>[f,H])) }
  assert.equal(parseSingle15Marker(m).qualificationId,m.qualificationId)
  assert.throws(()=>parseSingle15Marker({ ...m,purpose:'split60-candidate-only' }))
  assert.throws(()=>parseSingle15Marker({ ...m,files:{ ...m.files,'single15-cpu-proof.json':'bad' } }))
})
test('bounded qualification timeout only for explicitly authored 15/1 with native audio',()=>{
  const scope={ explicitSplit60:false,explicitSingle15:true,hybrid:true,singularity:true,savedOperation:false,standaloneRepair:false,
    args:plan as unknown as Record<string,unknown> }
  assert.equal(localH3ExecutionBudgetMs(scope),LOCAL_H3_QUALIFIED_TIMEOUT_MS)
  for(const s of [{ ...scope,explicitSingle15:false },{ ...scope,savedOperation:true },{ ...scope,args:{ ...plan,scenes:['1','2'] } },{ ...scope,args:{ ...plan,guideWav:'x' } }])assert.equal(localH3ExecutionBudgetMs(s),LOCAL_H3_ORDINARY_TIMEOUT_MS)
})
