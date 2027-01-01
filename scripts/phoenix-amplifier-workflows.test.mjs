import test from 'node:test'
import assert from 'node:assert/strict'
import {runAmplifier,executeNumericRecipe,verifyNumericRecipe} from '../packages/core/tool-living/src/amplifier.ts'
import {saveNumericRecipe,runStoredNumericRecipe,saveTableRecipe,runStoredTableRecipe,listStoredRecipes,describeStoredRecipe} from '../packages/core/tool-living/src/amplifier-memory.ts'
import {livingActionSafety} from '../packages/core/tool-living/src/living-action-safety.ts'
const run=(op,x)=>runAmplifier(op,JSON.stringify(x))
const program={inputs:['x'],steps:[{id:'final',dependsOn:['first'],output:'z',expression:{op:'add',args:[{var:'y'},1]}},{id:'first',dependsOn:[],output:'y',expression:{op:'mul',args:[{var:'x'},2]}}]}
const recipe={program,fixtures:[1,2,3].map(x=>({inputs:{x},expected:{y:x*2,z:x*2+1}}))}
test('compiler executes topologically and validates actual numeric references and fixtures',()=>{
  const result=executeNumericRecipe(program,{x:4})
  assert.deepEqual(result.order,['first','final'])
  assert.equal(result.results.z,9)
  assert.throws(()=>executeNumericRecipe({...program,steps:[{...program.steps[0],dependsOn:[]},program.steps[1]]},{x:1}),/UNSATISFIED/)
  assert.throws(()=>executeNumericRecipe(program,{x:1,extra:2}),/INPUTS/)
  assert.equal(verifyNumericRecipe(recipe).passed,3)
  assert.throws(()=>verifyNumericRecipe({...recipe,fixtures:[recipe.fixtures[0],recipe.fixtures[0],recipe.fixtures[1]]}),/DUPLICATE_FIXTURE/)
  assert.throws(()=>verifyNumericRecipe({...recipe,fixtures:[...recipe.fixtures.slice(0,2),{inputs:{x:3},expected:{y:6,z:0}}]}),/FIXTURE_FAILED/)
})
test('saved recipes require human approval, are deduplicated, scope-bound and tamper-checked',async()=>{
  const records=[]
  let approvals=0
  const memory={projectIdForSession:id=>id==='s'||id==='s2'?'p':'other',allCognitiveRecords:()=>records,rememberCognitive:async input=>{const row={...input,status:'active',provenance:{sourceEventType:input.sourceEventType}};records.push(row);return row}}
  const context={memory,sessionId:'s',eventSeq:1,ask:{ask:async()=>{approvals++;return {answers:[{id:'amplifier-save-recipe',selected:['Guardar este procedimiento numérico']}]}}}}
  await assert.rejects(saveNumericRecipe(JSON.stringify(recipe),{...context,ask:undefined}),/APPROVAL_REQUIRED/)
  const saved=await saveNumericRecipe(JSON.stringify(recipe),context)
  assert.equal(records.length,1)
  assert.equal((await saveNumericRecipe(JSON.stringify(recipe),context)).reused,true)
  assert.equal(approvals,1)
  assert.equal(runStoredNumericRecipe(saved.id,{x:5},{...context,sessionId:'s2'}).results.z,11)
  assert.deepEqual(describeStoredRecipe(saved.id,'numeric',{...context,sessionId:'s2'}),{
    id:saved.id,kind:'numeric',inputs:['x'],outputs:['y','z'],fixtures:3,runOperation:'run',
    inputShape:'numeric-object',operations:['mul','add'],deterministic:true,externalPermissions:false,independentValidation:false,
  })
  assert.throws(()=>describeStoredRecipe(saved.id,'numeric',{...context,sessionId:'outside'}),/NOT_FOUND/)
  assert.throws(()=>describeStoredRecipe(saved.id,'table',context),/NOT_FOUND/)
  assert.throws(()=>describeStoredRecipe(saved.id,'unknown',context),/FIELDS/)
  assert.equal(approvals,1)

  assert.throws(()=>runStoredNumericRecipe(saved.id,{x:5},{...context,sessionId:'outside'}),/NOT_FOUND/)
  records[0].value+=' '
  assert.throws(()=>runStoredNumericRecipe(saved.id,{x:5},context),/NOT_FOUND/)
})
const tableDefinition = {
  id:'clean-items',title:'Clean fictitious items',kind:'table',columns:['item'],
  steps:[{op:'trim',column:'item'},{op:'upper',column:'item'}],
  fixtures:[' A ','b ','C'].map(item=>({inputs:{rows:[{item}]},expected:{rows:[{item:item.trim().toUpperCase()}]}})),
}
const allowTable = async request => ({ answers:[{id:request.questions[0].id,selected:[request.questions[0].options[1].label]}] })
function recipeFixture() {
  const records=[]
  let project='p'
  const memory={projectIdForSession:()=>project,allCognitiveRecords:()=>records,rememberCognitive:async input=>{
    const row={...input,status:'active',provenance:{sourceEventType:input.sourceEventType}};records.push(row);return row
  }}
  return {records,memory,changeScope:next=>{project=next},context:{memory,sessionId:'s',eventSeq:1,ask:{ask:allowTable}}}
}
test('table save rejects credential-like and contact fixture data before asking or writing',async()=>{
  const f=recipeFixture();let asked=0
  const ctx={...f.context,ask:{ask:async request=>{asked++;return allowTable(request)}}}
  for(const item of ['qa@example.invalid','https://example.invalid/path','Bearer qa-fixture-only','password=synthetic']){
    const def={...tableDefinition,fixtures:[...tableDefinition.fixtures.slice(0,2),{inputs:{rows:[{item}]},expected:{rows:[{item:item.toUpperCase()}]}}]}
    await assert.rejects(saveTableRecipe(JSON.stringify(def),ctx),/AMPLIFIER_RECIPE_SENSITIVE_INPUT/)
  }
  assert.equal(asked,0);assert.equal(f.records.length,0)
})
test('table and numeric recipes share one quota including forgotten records',async()=>{
  const f=recipeFixture()
  for(let i=0;i<31;i++)f.records.push({subject:'phoenix.amplifier.recipe.'+i,projectId:'p',sessionId:'s',status:'forgotten'})
  const saved=await saveTableRecipe(JSON.stringify(tableDefinition),f.context)
  assert.equal(f.records.length,32)
  assert.equal((await saveTableRecipe(JSON.stringify(tableDefinition),f.context)).id,saved.id)
  await assert.rejects(saveNumericRecipe(JSON.stringify(recipe),f.context),/QUOTA/)
  await assert.rejects(saveTableRecipe(JSON.stringify({...tableDefinition,id:'next'}),f.context),/QUOTA/)
})
test('table recipe approval rejects duplicate contradictory answers and drift during the wait',async()=>{
  const f=recipeFixture()
  await assert.rejects(saveTableRecipe(JSON.stringify(tableDefinition),{...f.context,ask:{ask:async request=>{
    const approved=await allowTable(request)
    return {answers:[...approved.answers,{id:request.questions[0].id,selected:['Cancelar']}]}
  }}}),/APPROVAL_REQUIRED/)
  await assert.rejects(saveTableRecipe(JSON.stringify(tableDefinition),{...f.context,ask:{ask:async request=>{
    f.changeScope('changed');return allowTable(request)
  }}}),/SCOPE_CHANGED/)
  assert.equal(f.records.length,0)
})
test('table recipe save verifies the actual active ledger readback and rejects pre-cancellation',async()=>{
  const f=recipeFixture()
  const cancel=new AbortController();cancel.abort()
  await assert.rejects(saveTableRecipe(JSON.stringify(tableDefinition),{...f.context,signal:cancel.signal}),/APPROVAL_REQUIRED/)
  assert.equal(f.records.length,0)
  const memory={...f.memory,rememberCognitive:async input=>({...input,status:'active'})}
  await assert.rejects(saveTableRecipe(JSON.stringify(tableDefinition),{...f.context,memory}),/PERSISTENCE_UNVERIFIED/)
})
test('table recipe is not a numeric recipe and cannot use alternate sessions without scope',async()=>{
  const f=recipeFixture();f.changeScope(undefined)
  const saved=await saveTableRecipe(JSON.stringify(tableDefinition),f.context)
  assert.throws(()=>runStoredNumericRecipe(saved.id,{x:5},f.context),/NOT_FOUND/)
  f.records[0].provenance={sourceEventType:'unrelated-tool'}
  assert.throws(()=>runStoredTableRecipe(saved.id,{rows:[]},f.context),/NOT_FOUND/)
  f.records[0].provenance={sourceEventType:'tool/phoenix_recipe_save_table'}
  assert.throws(()=>runStoredTableRecipe(saved.id,{rows:[]},{...f.context,sessionId:'another'}),/NOT_FOUND/)
  f.records[0].status='forgotten'
  assert.throws(()=>runStoredTableRecipe(saved.id,{rows:[]},f.context),/NOT_FOUND/)
})
test('recipe catalog returns bounded schema metadata without private fixture values',async()=>{
  const f=recipeFixture()
  const numeric=await saveNumericRecipe(JSON.stringify(recipe),f.context)
  const table=await saveTableRecipe(JSON.stringify(tableDefinition),f.context)
  const catalog=listStoredRecipes(f.context)
  assert.deepEqual(catalog.recipes,[{id:numeric.id,kind:'numeric',inputs:['x'],outputs:['y','z'],fixtures:3},
    {id:table.id,kind:'table',name:'clean-items',inputs:['item'],outputs:['item'],fixtures:3}])
  assert.equal(catalog.externalPermissions,false)
  assert.equal(JSON.stringify(catalog).includes('expected'),false)
  f.records[0].status='forgotten'
  f.records[1].provenance={sourceEventType:'unrelated'}
  assert.deepEqual(listStoredRecipes(f.context).recipes,[])
  assert.equal(listStoredRecipes(f.context).omittedInvalid,1)
  for(let i=0;i<40;i++)f.records.push({subject:'phoenix.amplifier.recipe.'+i,projectId:'p',sessionId:'s',status:'active'})
  const bounded=listStoredRecipes(f.context)
  assert.equal(bounded.truncated,true);assert.equal(bounded.omittedInvalid,32)
})
test('expired-only claims remain explicit unknown, not silently supported',()=>{
  const report=run('epistemic',{at:10,evidence:[{id:'e',claim:'claim',source:'src',observed:1,expires:9,stance:'supports'}]})
  assert.equal(report.claims[0].status,'no-current-evidence')
})
test('analogy search selects a directed relation-preserving mapping',()=>{
  const result=run('analogy-find',{source:['a','b'],target:['c','d'],sourceEdges:[{from:'a',to:'b',relation:'flow'}],targetEdges:[{from:'d',to:'c',relation:'flow'}]})
  assert.equal(result.preserved,1)
  assert.deepEqual(result.mapping,[{source:'a',target:'d'},{source:'b',target:'c'}])
})
test('objective exercise scoring and segment checks do not infer verified mastery or meaning',()=>{
  const result=run('mentor-grade',{skills:['math'],exercises:[{id:'a',skill:'math',expected:3,answer:2}]})
  assert.equal(result.attempts[0].correct,false)
  assert.deepEqual(result.practiceNext,['math'])
  const checked=run('babel-segments',{segments:[{id:'a',source:'Hospital {name} {name}',translation:'Hospital {name}'}],glossary:[{source:'Hospital',target:'Hospital'}]})
  assert.equal(checked.valid,false)
  assert.equal(checked.segments[0].placeholdersPreserved,false)
})
test('Sentinel deny-only connector safety rejects protected fields, credentials and URLs',()=>{
  assert.equal(livingActionSafety({count:2,operation:'adjust-stock'}),true)
  assert.equal(livingActionSafety({nested:{patientId:'synthetic'}}),false)
  assert.equal(livingActionSafety({description:'https://external.invalid'}),false)
  assert.equal(livingActionSafety({password:'not-a-real-secret'}),false)
  assert.equal(livingActionSafety(JSON.parse('{"__proto__":{}}')),false)
})

test('numeric table receipt binds the definition; approved saved table runs and stays scoped',async()=>{
  const def={id:'rank-ratios',title:'Rank synthetic tasks',kind:'table',columns:['gain','cost'],
    steps:[{op:'calculate',output:'ratio',operator:'div',args:[{column:'gain'},{column:'cost'}]},
      {op:'project',columns:['ratio']}],
    fixtures:[2,4,6].map(gain=>({inputs:{rows:[{gain:String(gain),cost:'2'}]},expected:{rows:[{ratio:String(gain/2)}]}}))}
  const proof=run('table-recipe-test',def)
  assert.equal(proof.passed,3)
  assert.equal(proof.externalPermissions,false)
  assert.equal(proof.persistent,false)
  assert.match(proof.definitionFingerprint,/^[a-f0-9]{64}$/)
  const f=recipeFixture()
  await assert.rejects(saveTableRecipe(JSON.stringify(def),{...f.context,ask:undefined}),/APPROVAL_REQUIRED/)
  const saved=await saveTableRecipe(JSON.stringify(def),f.context)
  assert.deepEqual(runStoredTableRecipe(saved.id,{rows:[{gain:'9',cost:'2'}]},f.context).results.rows,[{ratio:'4.5'}])
  assert.throws(()=>runStoredTableRecipe(saved.id,{rows:[{gain:'9',cost:'0'}]},f.context),/FACTORY_TABLE_DIV_ZERO/)
  f.changeScope('other')
  assert.throws(()=>runStoredTableRecipe(saved.id,{rows:[]},f.context),/NOT_FOUND/)
})
