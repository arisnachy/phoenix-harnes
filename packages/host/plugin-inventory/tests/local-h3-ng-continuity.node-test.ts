import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NgBoundaryPreflightIncomplete, assessNgBoundaryPlan, buildNgSpeechSchedule, collectNgAffectedShots,
  validateNgStateContract, canonicalizeNgAuthoredEndpoints, ngEndpointDifferences, buildNgWorkerScenes,
  formatNgCriticalReviewNotice } from '../src/local-h3-ng-continuity.ts'
const plan = { imagePrompt:'Mira in observatory',visualStyle:'anime',durationSeconds:8,scenes:['Mira climbs and ends with both hands on ladder.','Mira starts with hand on eyepiece.'],dialogue:['','No esta en el mapa'] }
const valid={ boundaries:[{ from:1,to:2,previousEnd:'both hands on ladder',nextStart:'hand on eyepiece',bridge:'missing transition from ladder to eyepiece',actorStates:[{ id:'Mira',role:'primary',previousEnd:'both hands on ladder',nextStart:'hand on eyepiece' }],propStates:[{ id:'ladder',previousEnd:'Mira gripping it',nextStart:'out of frame' }],environment:{ previousEnd:'observatory, same night',nextStart:'observatory, same night' },narrativeDependencies:[1],visualDependencies:[1],decision:'gap',reason:'Show her reaching the eyepiece while remaining on the ladder.' }] }
const signal=new AbortController().signal
const manager={ snapshot:()=>({ phase:'running',selectedModelId:'qwen4' }),selectedModelMetadata:()=>({ id:'qwen4',backend:'strata' }) }
function options(reply:unknown){return { baseURL:'http://127.0.0.1:17842/v1',manager,fetcher:async()=>new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify(reply) } }] })) }}
test('blocks missing causal action before GPU; keeps the original plan unchanged',async()=>{
  const before=JSON.stringify(plan)
  await assert.rejects(assessNgBoundaryPlan(plan,options(valid),signal),/toma 1.*2.*reaching the eyepiece/i)
  assert.equal(JSON.stringify(plan),before)
})
test('preserves intentional match on action and checks every pair exactly',async()=>{
  const match={ boundaries:[{ ...valid.boundaries[0],nextStart:'both hands on ladder',bridge:'continues climbing in next angle',decision:'continuous',reason:'Same support and ongoing action' }] }
  const receipt=await assessNgBoundaryPlan({ ...plan,scenes:[plan.scenes[0]!, 'Mira starts with both hands on ladder and continues to eyepiece.'] },options(match),signal)
  assert.equal(receipt.boundaries.length,1)
  assert.equal(receipt.memory.source,'planned-not-observed')
  assert.equal(receipt.memory.boundaries[0]?.actorStates[0]?.id,'Mira')
  assert.deepEqual(receipt.dependencies,[{ ordinal:1,narrative:[],visual:[] },{ ordinal:2,narrative:[1],visual:[1] }])
  await assert.rejects(assessNgBoundaryPlan(plan,options({ boundaries:[] }),signal),/evidence|evidencia/i)
})
test('never uses network other than the pinned local provider',async()=>{
  let called=false
  await assert.rejects(assessNgBoundaryPlan(plan,{ ...options(valid),baseURL:'https://example.test/v1',fetcher:async()=>{called=true;throw Error('called')} },signal),/local/i)
  assert.equal(called,false)
})

test('speech clocks retain every line and estimate each interlocutor from their delivery',()=>{
  const s=buildNgSpeechSchedule({ ...plan,scenes:['[speaker: Mira] Looks up','[speaker: Leo] Responds'],dialogue:['Hola, espera','Hola, espera'],nativeAudio:{ language:'Spanish',voice:'normal' },speakerVoices:[{ speaker:'Mira',voice:'slow whisper' },{ speaker:'Leo',voice:'natural conversational voice' }] })
  assert.deepEqual(s.map(x=>x.speaker),['Mira','Leo'])
  assert.equal(s[0]?.literal,'Hola, espera')
  assert.ok(s[0]!.estimatedSeconds>s[1]!.estimatedSeconds)
})
test('propagates only real narrative and visual dependencies, not unrelated later shots',()=>{
  assert.deepEqual(collectNgAffectedShots(1,[{ ordinal:1,narrative:[],visual:[] },{ ordinal:2,narrative:[],visual:[] },
    { ordinal:3,narrative:[2],visual:[2] }]),[1])
  assert.deepEqual(collectNgAffectedShots(1,[{ ordinal:1,narrative:[],visual:[] },{ ordinal:2,narrative:[1],visual:[] },
    { ordinal:3,narrative:[],visual:[2] }]),[1,2,3])
})
test('a camera cut alone never authenticates a missing action even if reviewer calls it motivated',async()=>{
  const b={ ...valid.boundaries[0],decision:'motivated-cut',previousEnd:{ contact:'ladder' },nextStart:{ contact:'eyepiece' },bridge:'camera changes',reason:'Cut hides the change' }
  await assert.rejects(assessNgBoundaryPlan({ ...plan,scenes:[plan.scenes[0]!, '[cut] Mira starts with hand on eyepiece.'] },options({ boundaries:[b] }),signal),/corte de camara.*accion intermedia/i)
  await assert.doesNotReject(assessNgBoundaryPlan({ ...plan,scenes:[plan.scenes[0]!, '[scene change] Next morning, Mira prepares a telescope in a new observatory.'] },options({ boundaries:[b] }),signal))
})
test('state contract prevents a hidden jump even when semantic judge approves it',()=>{
  assert.throws(()=>validateNgStateContract(['Mira climbs. [state-in: Mira at ladder base] [state-out: Mira gripping ladder]', '[cut] [state-in: Mira hand on eyepiece] Mira looks upward. [state-out: Mira looks upward]']),/Toma 1 a 2/)
  const valid=validateNgStateContract(['Mira climbs. [state-in: Mira at base] [state-out: Mira grasping eyepiece]', '[cut] [state-in: Mira grasping eyepiece] Mira looks at lens. [state-out: Mira looking at lens]'])
  assert.equal(valid[0]?.end,valid[1]?.start)
  assert.throws(()=>validateNgStateContract(['Mira climbs','Mira looks at lens']),/state-in/)
  assert.throws(()=>validateNgStateContract(['Mira climbs. [state-in: base] [state-out: ladder]','[scene change] [state-in: observatory] [state-out: platform]']),/transition/)
})
test('worker conditioning retains the approved anchor, cast, shot action and both state endpoints',()=>{
  const rendered=buildNgWorkerScenes([{ ordinal:2,continuation:false,cast:['Mira'],anchor:'Close view of Mira at telescope',scene:'[state-in: right hand on telescope] She leans forward. [state-out: face close to eyepiece] [speaker: Mira]' }],true)[0]!
  assert.match(rendered,/\[cut\].*\[cast: Mira\].*\[anchor: Close view of Mira at telescope\]/)
  assert.match(rendered,/Initial physical state: right hand on telescope/)
  assert.match(rendered,/She leans forward/)
  assert.match(rendered,/End state to reach visibly before the cut: face close to eyepiece/)
  assert.match(rendered,/\[speaker: Mira\]/)
})
test('a complete two-person state may exceed the old arbitrary 480-char budget; invalid length names the tag',()=>{
  const detailed='Lucia holds a bag at the counter, Tomas works at shelf, same lighting and wardrobe. '.repeat(7).trim()
  assert.ok(detailed.length>480&&detailed.length<700)
  const s=validateNgStateContract(['[state-in: '+detailed+'] Walk toward door. [state-out: At door, holding bag]', '[state-in: At door, holding bag] Open door. [state-out: Outside]'])
  assert.equal(s[0]?.start,detailed)
  const multi='Elena at counter holds small tool, others remain by door. '.repeat(14).trim()
  assert.ok(multi.length>700&&multi.length<1000)
  assert.equal(validateNgStateContract(['[state-in: '+multi+'] [state-out: At door]',
    '[state-in: At door] [state-out: Outside]'])[0]?.start,multi)
  assert.throws(()=>validateNgStateContract(['[state-in: '+('x'.repeat(1001))+'] [state-out: At door]','[state-in: At door] [state-out: Outside]']),/state-in.*1001.*1000/)
})
test('adaptive lenses stay in the original one-call boundary protocol and record planned-only roles',async()=>{
  let calls=0
  const continuous={ ...valid.boundaries[0],decision:'continuous',nextStart:'both hands on ladder' }
  const exact='No esta en el mapa'
  const current={ ...plan,videoPrompt:'Do not change Mira',scenes:['Mira climbs on ladder.','[cut] [speaker: Mira] Mira continues on ladder.'],dialogue:['',exact] }
  const reply=options({ boundaries:[continuous] })
  const receipt=await assessNgBoundaryPlan(current,{ ...reply,fetcher:async(_url,init)=>{
    calls++
    const request=JSON.parse(init?.body as string) as { messages:[{ content:string },{ content:string }] }
    assert.match(request.messages[0].content,/camera: Check camera geography/)
    assert.match(request.messages[0].content,/sound: Check literal dialogue/)
    assert.match(request.messages[0].content,/TOD[AO] la imagen: primer plano, fondo, extras, objetos, vehiculos/i)
    assert.match(request.messages[0].content,/estetica hibrida es valida solo cuando/)
    assert.match(request.messages[0].content,/topologia estable de objetos relevantes/)
    assert.match(request.messages[0].content,/objeto completo.*componente/u)
    assert.match(request.messages[0].content,/gravedad/u)
    assert.match(request.messages[0].content,/cantidades ni lados no especificados/)
    assert.match(request.messages[0].content,/Devuelve solo JSON \{boundaries:/)
    assert.doesNotMatch(request.messages[0].content,/optional revisedScenes/)
    assert.equal(JSON.parse(request.messages[1].content).scenes[1].dialogue,exact)
    return reply.fetcher()
  } },signal)
  assert.equal(calls,1)
  assert.equal(receipt.adaptive.modelCalls,1)
  assert.equal(receipt.adaptive.source,'planned-not-observed')
  assert.ok(receipt.adaptive.roles.includes('camera'))
  assert.match(receipt.adaptive.invariantSha,/^[a-f0-9]{64}$/)
  assert.equal(receipt.simulation.status,'needs-review')
})
test('simulation in same response remains separate and rejects concrete causal or literal contradictions',async()=>{
  const current={ ...plan,scenes:['Mira climbs on ladder.','[speaker: Mira] Mira continues on ladder.'] }
  const b={ ...valid.boundaries[0],decision:'continuous',nextStart:'both hands on ladder' }
  const simulation={ nodes:[{ id:'ladder',space:'observatory',zone:'ladder' },{ id:'telescope',space:'observatory',zone:'telescope' }],edges:[],actors:[{ id:'Mira',role:'principal',location:'ladder',visibility:'visible' }],props:[],shots:[
    { ordinal:1,durationSeconds:4,camera:{ axis:'front',transition:'continuous' },events:[] },
    { ordinal:2,durationSeconds:4,camera:{ axis:'front',transition:'cut' },events:[{ actor:'Mira',kind:'speak',start:0,end:4,text:current.dialogue[1] }] },
  ] }
  const receipt=await assessNgBoundaryPlan(current,options({ boundaries:[b],simulation }),signal)
  assert.equal(receipt.simulation.source,'simulation-only')
  assert.equal(receipt.simulation.status,'valid-plan')
  const corrupt=structuredClone(simulation)
  corrupt.shots[1]!.events[0]!.text='Una frase inventada'
  await assert.rejects(assessNgBoundaryPlan(current,options({ boundaries:[b],simulation:corrupt }),signal),/dialogo literal/)
  const impossible=structuredClone(simulation)
  impossible.shots[0]!.events=[{ actor:'Mira',kind:'move',start:0,end:2,path:['ladder','telescope'] }] as never
  await assert.rejects(assessNgBoundaryPlan(current,options({ boundaries:[b],simulation:impossible }),signal),/No physical connection/)
})

test('four shots use a larger bounded response and retry only malformed schema, never semantic gaps',async()=>{
  const four={ ...plan,durationSeconds:16,scenes:['Mira walks','Mira waits','Mira turns','Mira smiles'],dialogue:[] }
  const boundaries=[1,2,3].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',
    narrativeDependencies:[from],visualDependencies:[from] }))
  const budgets:number[]=[],prompts:string[]=[]
  const out=await assessNgBoundaryPlan(four,{ ...options({}),fetcher:async(_url,init)=>{
    const body=JSON.parse(init?.body as string)
    budgets.push(body.max_tokens)
    prompts.push(body.messages[0].content)
    return new Response(JSON.stringify({ choices:[budgets.length===1
      ?{ finish_reason:'length',message:{ content:'{"boundaries":[' } }
      :{ finish_reason:'stop',message:{ content:JSON.stringify({ boundaries }) } }] }))
  } },signal)
  assert.equal(out.boundaries.length,3)
  assert.deepEqual(budgets,[6200,7600])
  assert.equal(out.adaptive.modelCalls,2)
  assert.deepEqual(out.adaptive.preflightAttempts.map(a=>a.category),['cutoff','ok'])
  assert.match(prompts[1]??'',/no incluyas simulation/)
  let calls=0
  await assert.rejects(assessNgBoundaryPlan(four,{ ...options({}),fetcher:async()=>{
    calls++
    return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:'not json' } }] }))
  } },signal),/content-json.*content-json/)
  assert.equal(calls,2)
  calls=0
  await assert.rejects(assessNgBoundaryPlan(plan,{ ...options(valid),fetcher:async()=>{
    calls++
    return options(valid).fetcher()
  } },signal),/reaching the eyepiece/i)
  assert.equal(calls,1)
})
test('malformed optional simulator remains separately inconclusive without losing valid boundary evidence',async()=>{
  const b={ ...valid.boundaries[0],decision:'continuous',nextStart:'both hands on ladder' }
  const receipt=await assessNgBoundaryPlan(plan,options({ boundaries:[b],simulation:{ nonsense:true } }),signal)
  assert.equal(receipt.boundaries.length,1)
  assert.equal(receipt.adaptive.modelCalls,1)
  assert.equal(receipt.simulation.status,'needs-review')
})

test('structural exhaustion carries a typed preflight-only error',async()=>{
  await assert.rejects(assessNgBoundaryPlan(plan,options({ boundaries:[] }),signal),NgBoundaryPreflightIncomplete)
  await assert.rejects(assessNgBoundaryPlan(plan,options(valid),signal),error=>!(error instanceof NgBoundaryPreflightIncomplete))
})

test('qualified 24-second standalone preflight checks all five boundaries and preserves six exact shots',async()=>{
  const six={ ...plan,durationSeconds:24,scenes:['One','Two','Three','Four','Five','Six'],dialogue:[] }
  const boundaries=[1,2,3,4,5].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',
    narrativeDependencies:[from],visualDependencies:[from] }))
  let calls=0
  const config={ ...options({ boundaries }),fetcher:async(_url:unknown,init?:RequestInit)=>{
    calls++
    const body=JSON.parse(init?.body as string)
    assert.equal(body.max_tokens,8600)
    return options({ boundaries }).fetcher()
  } }
  await assert.rejects(assessNgBoundaryPlan(six,config,signal),/tomas completas/i)
  assert.equal(calls,0)
  const result=await assessNgBoundaryPlan(six,{ ...config,qualifiedSplit24:true },signal)
  assert.equal(result.boundaries.length,5)
  assert.equal(result.dependencies.length,6)
  assert.equal(calls,1)
  await assert.rejects(assessNgBoundaryPlan({ ...six,durationSeconds:25 },{ ...config,qualifiedSplit24:true },signal),/tomas completas/i)
  assert.equal(calls,1)
})

test('requires semantic evidence before restoring omitted endpoint details; never accepts an actual mismatch by similarity',async()=>{
  const scenes=['[state-in: Maya sits by door] Stand. [state-out: Maya stands by door holding red bag]',
    '[state-in: Maya stands by door] She opens it. [state-out: Maya at open door holding red bag]']
  const draft={ ...plan,scenes }
  const opts={ ...options(valid),inspectAuthoredEndpoints:true as const }
  const base={ ...valid.boundaries[0],decision:'continuous',previousEnd:'Maya stands by door holding red bag',nextStart:'Maya stands by door' }
  assert.equal(ngEndpointDifferences(scenes).length,1)
  await assert.rejects(assessNgBoundaryPlan(draft,{ ...opts,...options({ boundaries:[base] }) },signal),/equivalencia/)
  const falseProof={ relation:'next-subset',previousQuote:'blue bag',nextQuote:'Maya stands by door',reason:'She has no change in location or pose.' }
  await assert.rejects(assessNgBoundaryPlan(draft,{ ...opts,...options({
    boundaries:[{ ...base,authoredEndpointCheck:falseProof }],
  }) },signal),/equivalencia/)
  const proof={ ...falseProof,previousQuote:'holding red bag' }
  const receipt=await assessNgBoundaryPlan(draft,{ ...opts,...options({ boundaries:[{ ...base,authoredEndpointCheck:proof }] }) },signal)
  const canonical=canonicalizeNgAuthoredEndpoints(scenes,receipt.boundaries)
  assert.equal(canonical[1],'[state-in: Maya stands by door holding red bag] She opens it. [state-out: Maya at open door holding red bag]')
  assert.equal(scenes[1],'[state-in: Maya stands by door] She opens it. [state-out: Maya at open door holding red bag]')
  assert.doesNotThrow(()=>validateNgStateContract(canonical))
  await assert.rejects(assessNgBoundaryPlan(draft,{ ...opts,...options({ boundaries:[{ ...base,decision:'gap',authoredEndpointCheck:proof }] }) },signal),/Toma 1 a 2/)
})

test('60-second batches retry optional malformed graph once without losing mandatory boundary or literal evidence',async()=>{
  const scenes=['Elena stands at the table with key on table.','Tomas points at cabinet.','Elena picks up the key from table.','Elena walks from table to cabinet, key in right hand.']
  const draft={ ...plan,durationSeconds:16,scenes,dialogue:['','','',''] }
  const boundaries=[1,2,3].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',narrativeDependencies:[from],visualDependencies:[from] }))
  const simulation={ nodes:[{ id:'table',space:'room',zone:'table' },{ id:'cabinet',space:'room',zone:'cabinet' }],edges:[],actors:[{ id:'Elena',role:'principal',location:'table',visibility:'visible' }],props:[{ id:'key',holder:null,location:'table' }],shots:scenes.map((_s,i)=>({ ordinal:i+1,durationSeconds:4,camera:{ axis:'front',transition:'cut' },events:i===2?[{ kind:'move',actor:'Elena',start:0,end:1,path:['table','unknown node'] }]:i===3?[{ kind:'putdown',actor:'Elena',start:0,end:1,prop:'key' }]:[] })) }
  let calls=0
  const output=await assessNgBoundaryPlan(draft,{ ...options({}),optionalGraphRecovery:true,
    fetcher:async(_u,init)=>{
      calls++
      if(calls===2)assert.match(JSON.parse(String(init?.body)).messages[0].content,/Segunda comprobacion solo de la extraccion opcional/)
      return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ boundaries,simulation }) } }] }))
    } },signal)
  assert.equal(calls,2)
  assert.equal(output.boundaries.length,3)
  assert.equal(output.simulation.status,'needs-review')
  assert.equal(output.simulation.shots.length,0)
  assert.ok(output.simulation.issues.some(i=>i.detail.includes('unknown-movement-path')))
  assert.ok(output.simulation.issues.some(i=>i.detail.includes('wrong-prop-owner')))
  assert.ok(output.simulation.issues.some(i=>i.code==='optional-graph-retry-exhausted'))
  // The Niko path must use the same derived-graph recovery without relaxing its mandatory boundaries.
  let nikoCalls=0
  const niko=await assessNgBoundaryPlan(draft,{ ...options({ boundaries,simulation }),recoverDerivedGraph:true,batchStartOrdinal:4,
    fetcher:async(_u,init)=>{
      nikoCalls++
      const body=JSON.parse(String(init?.body))
      assert.match(body.messages[0].content,/Lote posterior/)
      assert.equal(JSON.parse(body.messages[1].content).globalStartOrdinal,4)
      return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ boundaries,simulation }) } }] }))
    },
  },signal)
  assert.equal(nikoCalls,2)
  assert.equal(niko.boundaries.length,3)
  assert.equal(niko.simulation.status,'needs-review')
  assert.ok(niko.simulation.issues.some(i=>i.code==='unverified-optional-graph'))
  const unverified=[{ ...boundaries[0],decision:'unclear' },...boundaries.slice(1)]
  await assert.rejects(assessNgBoundaryPlan(draft,{ ...options({ boundaries:unverified,simulation }),
    recoverDerivedGraph:true },signal),/Toma 1 a 2/)
  const literalBad={ ...draft,scenes:[...scenes.slice(0,2),'[speaker: Elena] '+scenes[2],scenes[3]!],dialogue:['','','Voy a abrirlo.',''] }
  await assert.rejects(assessNgBoundaryPlan(literalBad,options({ boundaries,simulation }),signal),/dialogo literal|named graph nodes/)
  const incompleteLiteral=await assessNgBoundaryPlan(literalBad,{ ...options({ boundaries,simulation }),optionalGraphRecovery:true },signal)
  assert.equal(incompleteLiteral.simulation.status,'needs-review')
  assert.ok(incompleteLiteral.simulation.issues.some(i=>i.detail.includes('derived-dialogue')))
  assert.equal(incompleteLiteral.speechSchedule[0]?.literal,'Voy a abrirlo.')
  const gap=[{ ...boundaries[0],decision:'gap' },...boundaries.slice(1)]
  await assert.rejects(assessNgBoundaryPlan(draft,
    { ...options({ boundaries:gap,simulation }),optionalGraphRecovery:true },signal),/Toma 1 a 2|state-in/)
  const groundedScenes=['Tomas holds the key; Elena stands at the table.',...scenes.slice(1,3),'Tomas holds the key while Elena puts down the key.']
  const grounded={ ...simulation,actors:[{ ...simulation.actors[0],evidence:'Elena stands at the table' },{ id:'Tomas',role:'principal',location:'table',visibility:'visible',evidence:'Tomas holds the key' }],props:[{ ...simulation.props[0],holder:'Tomas',evidence:'Tomas holds the key' }],shots:simulation.shots.map((shot,i)=>({ ...shot,events:i===3?[{ kind:'putdown',actor:'Elena',start:0,end:1,prop:'key',evidence:'Tomas holds the key while Elena puts down the key.',ownerEvidence:'Tomas holds the key while Elena puts down the key.' }]:[] })) }
  await assert.rejects(assessNgBoundaryPlan({ ...draft,scenes:groundedScenes },
    { ...options({ boundaries,simulation:grounded }),optionalGraphRecovery:true },signal),/current holder/)
  await assert.rejects(assessNgBoundaryPlan({ ...draft,scenes:groundedScenes },
    { ...options({ boundaries,simulation:grounded }),recoverDerivedGraph:true },signal),/current holder/)
})

test('derived graph cannot replace authored Tomas dialogue or speaker in 60s recovery',async()=>{
  const authored={ ...plan,scenes:['Elena holds the key.','[speaker: Tomas] Tomas points at the cabinet.'],dialogue:['','Esa llave abre el armario.'] }
  const b={ ...valid.boundaries[0],decision:'continuous',nextStart:'both hands on ladder' }
  const simulation={ nodes:[{ id:'table',space:'room',zone:'table' }],edges:[],actors:[{ id:'Tomas',role:'principal',location:'table',visibility:'visible' }],props:[],shots:[
    { ordinal:1,durationSeconds:4,camera:{ axis:'front',transition:'cut' },events:[] },
    { ordinal:2,durationSeconds:4,camera:{ axis:'front',transition:'cut' },events:[{ kind:'speak',actor:'Tomas',start:0,end:4,text:'Abre el armario.' }] }] }
  let calls=0
  const result=await assessNgBoundaryPlan(authored,{ ...options({}),optionalGraphRecovery:true,fetcher:async()=>{
    calls++;return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ boundaries:[b],simulation }) } }] }))
  } },signal)
  assert.equal(calls,2)
  assert.equal(result.simulation.status,'needs-review')
  assert.equal(result.simulation.shots.length,0)
  assert.equal(result.speechSchedule[0]?.literal,'Esa llave abre el armario.')
  assert.equal(result.speechSchedule[0]?.speaker,'Tomas')
  assert.ok(result.simulation.issues.some(i=>i.detail.includes('derived-dialogue')))
  assert.deepEqual(authored.dialogue,['','Esa llave abre el armario.'])
  await assert.rejects(assessNgBoundaryPlan(authored,options({ boundaries:[b],simulation }),signal),/dialogo literal/)
})

test('60s unsupported future-shot negative gets exact pair-only retry and stays explicitly pending, not a fake semantic approval',async()=>{
  const same='Elena at table, Tomas on stool, key on table'
  const scenes=['[state-in: '+same+'] Elena looks at key. [state-out: '+same+']','[state-in: '+same+'] Medium two-shot, Tomas watches. [state-out: '+same+']',
    '[state-in: '+same+'] A map appears in a later scene. [state-out: '+same+']']
  const draft={ ...plan,durationSeconds:12,scenes,dialogue:['','',''] }
  const first={ ...valid.boundaries[0],decision:'gap',reason:'Tomas already folds the map in shot2.',propStates:[{ id:'map',previousEnd:'none',nextStart:'folding' }] }
  const second={ ...valid.boundaries[0],from:2,to:3,decision:'continuous',narrativeDependencies:[2],visualDependencies:[2] }
  let calls=0
  const result=await assessNgBoundaryPlan(draft,{ ...options({}),inspectAuthoredEndpoints:true,optionalGraphRecovery:true,
    fetcher:async(_u,init)=>{
      calls++
      if(calls===2){const body=JSON.parse(String(init?.body)),data=JSON.parse(body.messages[1].content)
        assert.equal(data.focusedPairs.length,1)
        assert.equal(data.focusedPairs[0].nextScene,scenes[1])
        assert.ok(!JSON.stringify(data).includes('map appears'))
      }
      return new Response(JSON.stringify({ choices:[{ finish_reason:'stop',message:{ content:JSON.stringify({ boundaries:calls===1?[first,second]:[first] }) } }] }))
    } },signal)
  assert.equal(calls,2)
  assert.equal(result.boundaries[0]?.decision,'unclear')
  assert.equal(result.boundaries[0]?.semanticDisposition,'authored-contract-only')
  assert.deepEqual(result.boundaries[0]?.propStates,[])
  assert.equal(result.boundaries[0]?.previousEnd,same)
  assert.deepEqual(result.boundaries[0]?.visualDependencies,[1])
  assert.equal(result.boundaries[1]?.decision,'continuous')
  const realGapDraft={ ...draft,scenes:[scenes[0]!.replace('Elena looks at key.','Elena remains at the table.'),scenes[1]!.replace('Medium two-shot, Tomas watches.','Elena is outside at the lighthouse door.'),scenes[2]!] }
  const actualGap={ ...first,reason:'Elena remains at the table. contradicts Elena is outside at the lighthouse door.',gapEvidence:{ entity:'Elena',previousQuote:'Elena remains at the table.',nextQuote:'Elena is outside at the lighthouse door.' } }
  await assert.rejects(assessNgBoundaryPlan(realGapDraft,{ ...options({ boundaries:[actualGap,second] }),
    inspectAuthoredEndpoints:true,optionalGraphRecovery:true },signal),/contradicts/)
  await assert.rejects(assessNgBoundaryPlan(draft,options({ boundaries:[{ ...first,semanticDisposition:'authored-contract-only' },second] }),signal),/Toma 1 a 2/)
  const changed={ ...draft,scenes:[scenes[0]!,scenes[1]!.replace('[state-in: '+same+']','[state-in: Tomas outside]'),scenes[2]!] }
  await assert.rejects(assessNgBoundaryPlan(changed,{ ...options({ boundaries:[first,second] }),
    inspectAuthoredEndpoints:true,optionalGraphRecovery:true },signal),/estados escritos distintos/)
})

test('high-risk screenplay receives exactly one fresh local advisory critic; its proposed rewrite cannot mutate approved inputs',async()=>{
  const current={ ...plan,durationSeconds:12,scenes:['Mira walks.','Mira recalls a secret.','Mira reaches the telescope.'],
    dialogue:['','No esta en el mapa',''],characterReferences:[{ name:'Mira',png:Buffer.from([1,2,3]) }] }
  const before=JSON.stringify(current)
  const boundaries=[1,2].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',
    nextStart:'both hands on ladder',narrativeDependencies:[from],visualDependencies:[from] }))
  let calls=0
  const receipt=await assessNgBoundaryPlan(current,{ ...options({ boundaries }),fetcher:async(_url,init)=>{
    calls++
    const body=JSON.parse(String(init?.body))
    if(calls===1)return options({ boundaries }).fetcher()
    assert.equal(body.messages.length,2)
    assert.equal(body.model,'qwen4')
    assert.match(body.messages[0].content,/contexto fresco/)
    const data=JSON.parse(body.messages[1].content)
    assert.equal(data.invariants.dialogue[1],'No esta en el mapa')
    assert.equal(data.invariants.references[0].identity,'Mira')
    assert.match(data.invariants.references[0].sha,/^[a-f0-9]{64}$/)
    assert.equal(data.invariants.durationSeconds,12)
    return options({ invariantSha:data.invariantSha,decision:'revise',
      findings:[{ role:'narrative-critic',shot:2,reason:'Change the story',evidence:'Mira recalls a secret.' }],
      revisedScenes:['Mira walks.','Mira changes her identity.','Mira reaches the telescope.'] }).fetcher()
  } },signal)
  assert.equal(calls,2)
  assert.equal(receipt.adaptive.modelCalls,2)
  assert.equal(receipt.adaptive.criticalReview?.status,'unresolved')
  assert.equal(receipt.adaptive.criticalReview?.findings.length,1)
  assert.equal(receipt.memory.source,'planned-not-observed')
  assert.equal(JSON.stringify(current),before)
})
test('fresh critical review shares the one retry budget and never expands all long-video batches',async()=>{
  const current={ ...plan,durationSeconds:12,scenes:['Mira walks.','Mira recalls a secret.','Mira reaches the telescope.'] }
  const boundaries=[1,2].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',
    nextStart:'both hands on ladder',narrativeDependencies:[from],visualDependencies:[from] }))
  let calls=0
  const receipt=await assessNgBoundaryPlan(current,{ ...options({ boundaries }),optionalGraphRecovery:true,fetcher:async()=>{
    calls++
    return options({ boundaries }).fetcher()
  } },signal)
  assert.equal(calls,1)
  assert.equal(receipt.adaptive.criticalReview?.status,'not-run')
})

test('fresh critic can request safe replan only for simulator-proved exact exclusive ownership contradiction',async()=>{
  const affirmed='Tomas alone holds the key while Elena puts down the key.'
  const own='Tomas holds the key; Elena stands at the table.'
  const run=async(clause:string,witnessQuote=clause)=>{
    const scenes=[own,'Elena recalls a secret.',clause]
    const draft={ ...plan,durationSeconds:12,scenes,dialogue:['','',''] }
    const boundaries=[1,2].map(from=>({ ...valid.boundaries[0],from,to:from+1,decision:'continuous',
      nextStart:'both hands on ladder',narrativeDependencies:[from],visualDependencies:[from] }))
    const criticalSimulation={ nodes:[{ id:'table',space:'room',zone:'table' }],edges:[],
      actors:[{ id:'Elena',role:'principal',location:'table',visibility:'visible',evidence:'Elena stands at the table' },
        { id:'Tomas',role:'principal',location:'table',visibility:'visible',evidence:'Tomas holds the key' }],
      props:[{ id:'key',holder:'Tomas',location:'table',evidence:'Tomas holds the key' }],
      shots:scenes.map((_s,i)=>({ ordinal:i+1,durationSeconds:4,camera:{ axis:'front',transition:'cut' },
        events:i===2?[{ kind:'putdown',actor:'Elena',start:0,end:1,prop:'key',
          evidence:witnessQuote,ownerEvidence:witnessQuote }]:[] })) }
    let calls=0
    try{
      return await assessNgBoundaryPlan(draft,{ ...options({ boundaries }),fetcher:async(_url,init)=>{
        if(++calls===1)return options({ boundaries }).fetcher()
        const data=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
        return options({ invariantSha:data.invariantSha,decision:'unclear',criticalSimulation,
          findings:[{ role:'continuity',shot:3,evidence:witnessQuote,reason:'Possible conflicting holder.' }] }).fetcher()
      } },signal)
    }finally{
      assert.equal(calls,2)
      assert.deepEqual(draft.scenes,scenes)
      assert.deepEqual(draft.dialogue,['','',''])
    }
  }
  await assert.rejects(run(affirmed),{ code:'PHOENIX_H3_PREFLIGHT_SEMANTIC',message:/Toma 3: propiedad exclusiva/ })
  for(const [clause,quote] of [
    ['Tomas holds the key while Elena puts down the key.',undefined],
    ['Not '+affirmed,affirmed],
    ['Elena imagines '+affirmed,affirmed],
    ['Elena holds and carries the key.',affirmed],
  ] as const){
    const receipt=await run(clause,quote)
    assert.equal(receipt.adaptive.criticalReview?.status,'unresolved')
    const notice=formatNgCriticalReviewNotice(receipt.adaptive.criticalReview)
    assert.match(notice,/no verificada|no concluyente/)
    assert.doesNotMatch(notice,/entrega aprobada/)
  }
})

test('reports broken markers for every shot before asking for another plan',()=>{
  assert.throws(()=>validateNgStateContract(['[state-in: start]', '[state-out: finish]']),
    /Toma 1: .*state-out.*Toma 2: .*state-in/)
})
