import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localH3ExecutionBudgetMs,LOCAL_H3_ORDINARY_TIMEOUT_MS,LOCAL_H3_QUALIFIED_TIMEOUT_MS } from '../src/local-h3-tool-budget.ts'
test('only exact human qualified 60/15 standalone plan has 120-minute budget',()=>{
  const scope={ explicitSplit60:true,hybrid:true,singularity:true,savedOperation:false,standaloneRepair:false,
    args:{ durationSeconds:60,scenes:Array.from({ length:15 },()=> 'action'),nativeAudio:{ language:'Spanish' } } }
  assert.equal(localH3ExecutionBudgetMs(scope),LOCAL_H3_QUALIFIED_TIMEOUT_MS)
  for(const denied of [
    { ...scope,explicitSplit60:false },{ ...scope,hybrid:false },{ ...scope,singularity:false },
    { ...scope,savedOperation:true },{ ...scope,standaloneRepair:true },
    { ...scope,args:{ ...scope.args,durationSeconds:24 } },
    { ...scope,args:{ ...scope.args,scenes:Array.from({ length:12 },()=> 'action') } },
    { ...scope,args:{ ...scope.args,seriesId:'series' } },{ ...scope,args:{ ...scope.args,guideWav:'file' } },
    { ...scope,args:{ ...scope.args,nativeAudio:undefined } },{ ...scope,args:{ ...scope.args,resume:true } },
  ])assert.equal(localH3ExecutionBudgetMs(denied),LOCAL_H3_ORDINARY_TIMEOUT_MS)
})
