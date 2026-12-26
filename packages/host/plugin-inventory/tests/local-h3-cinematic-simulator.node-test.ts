import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildH3WorldReceipt } from '../src/local-h3-world-state.ts'
import { simulateH3CinematicPlan,type H3CinematicSimulation } from '../src/local-h3-cinematic-simulator.ts'
type Event=H3CinematicSimulation['shots'][number]['events'][number]
const prompts=['Original cafe scene; never rewrite','Original staircase scene; never rewrite']
const plan=(first:readonly Event[]=[],second:readonly Event[]=[],cameraReason='motivated reverse shot'):H3CinematicSimulation=>({
  nodes:[{ id:'table',space:'cafe',zone:'table' },{ id:'door',space:'cafe',zone:'doorway',boundary:'both' },
    { id:'patio',space:'outside',zone:'patio' },{ id:'ladder',space:'outside',zone:'ladder' },{ id:'roof',space:'outside',zone:'roof' }],
  edges:[{ from:'table',to:'door',mode:'walk',minSeconds:1,bidirectional:true },{ from:'door',to:'patio',mode:'door',minSeconds:.5,bidirectional:true },
    { from:'patio',to:'ladder',mode:'walk',minSeconds:.5 },{ from:'ladder',to:'roof',mode:'ladder',minSeconds:2 }],
  actors:[{ id:'lucia',role:'principal',location:'table',visibility:'visible' },{ id:'extra',role:'extra',location:'table',visibility:'visible' },
    { id:'barista',role:'extra',location:'patio',visibility:'offscreen' }],
  props:[{ id:'cup',holder:'lucia',location:null }],
  fantasyRules:[{ id:'magic-door',description:'Door teleports anyone who opens it.' }],
  shots:[{ ordinal:1,durationSeconds:4,camera:{ axis:'east',transition:'cut',visible:['lucia','extra'] },events:first },
    { ordinal:2,durationSeconds:4,camera:{ axis:'west',transition:'cut',reason:cameraReason,visible:['lucia'] },events:second }],
})
test('cafe extra persists offscreen and props remain owned across deliberate camera reversal without altering prompt',()=>{
  const r=simulateH3CinematicPlan(prompts,plan([
    { kind:'act',actor:'extra',start:0,end:4,action:'eating' },
    { kind:'speak',actor:'lucia',start:1,end:2,text:'Hola' },
  ]))
  assert.equal(r.status,'valid-plan')
  assert.equal(r.source,'simulation-only')
  assert.equal(r.shots[1]?.sourcePrompt,prompts[1])
  assert.deepEqual(r.shots[1]?.endActors.find(a=>a.id==='extra'),{ id:'extra',location:'table',visibility:'offscreen',certainty:'planned' })
  assert.equal(r.shots[1]?.endProps[0]?.holder,'lucia')
})
test('door and ladder route must connect physically and fit authored timing',()=>{
  const valid=simulateH3CinematicPlan(prompts,plan([{ kind:'move',actor:'lucia',start:0,end:2,path:['table','door','patio'] }],
    [{ kind:'move',actor:'lucia',start:0,end:3,path:['patio','ladder','roof'] }]))
  assert.equal(valid.status,'valid-plan')
  assert.equal(valid.shots[1]?.endActors[0]?.location,'roof')
  const invalid=simulateH3CinematicPlan(prompts,plan([{ kind:'move',actor:'lucia',start:0,end:2,path:['table','roof'] }]))
  assert.equal(invalid.status,'replan')
  assert.ok(invalid.issues.some(i=>i.code==='disconnected-trajectory'))
  const tooFast=simulateH3CinematicPlan(prompts,plan([{ kind:'move',actor:'lucia',start:0,end:1,path:['table','door','patio'] }]))
  assert.ok(tooFast.issues.some(i=>i.code==='movement-too-short'))
})
test('co-located handoff transfers ownership; distant teleporting prop is rejected',()=>{
  const ok=simulateH3CinematicPlan(prompts,plan([{ kind:'handoff',actor:'lucia',prop:'cup',recipient:'extra',start:1,end:2 }]))
  assert.equal(ok.shots[1]?.endProps[0]?.holder,'extra')
  const bad=simulateH3CinematicPlan(prompts,plan([{ kind:'handoff',actor:'lucia',prop:'cup',recipient:'barista',start:1,end:2 }]))
  assert.ok(bad.issues.some(i=>i.code==='handoff-location-conflict'))
  assert.equal(bad.shots[1]?.endProps[0]?.holder,'lucia')
})
test('fantasy effect must be explicitly authored; camera cut alone cannot make a person absent',()=>{
  const ok=simulateH3CinematicPlan(prompts,plan([{ kind:'teleport',actor:'lucia',start:1,end:2,destination:'roof',rule:'magic-door',cause:'opens magical door' }]))
  assert.equal(ok.status,'valid-plan')
  assert.equal(ok.shots[0]?.endActors[0]?.location,'roof')
  const bad=simulateH3CinematicPlan(prompts,plan([{ kind:'teleport',actor:'lucia',start:1,end:2,destination:'roof',rule:'unwritten',cause:'cut' }]))
  assert.ok(bad.issues.some(i=>i.code==='undeclared-fantasy-transition'))
  const disappearance=simulateH3CinematicPlan(prompts,plan([{ kind:'visibility',actor:'extra',start:1,end:2,visibility:'absent',reason:'camera changes' }]))
  assert.ok(disappearance.issues.some(i=>i.code==='unexplained-exit-or-entry'))
})
test('multiple speakers use separate time and may deliberately overlap, but impossible speech and action lengths fail',()=>{
  const a:Event={ kind:'speak',actor:'lucia',start:0,end:2,text:'Hola amigo' }
  const b:Event={ kind:'speak',actor:'extra',start:1,end:3,text:'Buenos días' }
  assert.ok(simulateH3CinematicPlan(prompts,plan([a,b])).issues.some(i=>i.code==='dialogue-overlap'))
  const intentional=simulateH3CinematicPlan(prompts,plan([{ ...a,intentionalOverlap:true },{ ...b,intentionalOverlap:true }]))
  assert.equal(intentional.status,'valid-plan')
  const over=simulateH3CinematicPlan(prompts,plan([{ ...a,end:.1 },{ kind:'act',actor:'extra',start:0,end:1,minSeconds:3,action:'eat' }]))
  assert.ok(over.issues.some(i=>i.code==='speech-overrun'))
  assert.ok(over.issues.some(i=>i.code==='action-too-short'))
})
test('missing structured plan, uncertain interval and unjustified reverse camera return review rather than invention',()=>{
  assert.equal(simulateH3CinematicPlan(prompts).status,'needs-review')
  assert.ok(simulateH3CinematicPlan(prompts,plan([],[],'')).issues.some(i=>i.code==='axis-change'))
  const p=plan([{ kind:'move',actor:'lucia',start:0,end:2,path:['table','door'] }])
  const unknown={ ...p,edges:p.edges.map((e)=>{if(e.from!=='table')return e;const { minSeconds:_minSeconds,...rest }=e;return rest}) }
  assert.ok(simulateH3CinematicPlan(prompts,unknown).issues.some(i=>i.code==='unmeasured-travel-time'))
})

test('actual observed state outranks authored opening position and prop holder, without modifying the receipt',()=>{
  const pixel=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex')
  const frames=[0,47,95].map(frame=>({ frame,png:pixel }))
  const e=(id:string,role:string,identity:string,holder='unknown')=>({ id,role,identity,visibility:'visible',
    visibilityReason:'Visible in frame',appearance:identity,location:{ space:'cafe',zone:'table',landmark:'table 2',grid:null },
    screen:[.3,.4],pose:'standing',action:'waiting',motion:'unknown',destination:'unknown',holder })
  const receipt=buildH3WorldReceipt({ candidateSha:'a'.repeat(64),ordinal:1,startFrame:0,endFrame:96,decodedFrames:96,frames },{
    complete:true,samples:frames.map(f=>({ frame:f.frame,camera:{ view:'front',axis:'east',mapping:'table view',change:'continuous' },
      entities:[e('new-1','principal','Lucia'),e('new-2','prop','cup','new-1')] })) })!
  const before=JSON.stringify(receipt)
  const p=plan()
  const wrong={ ...p,actors:p.actors.map(a=>a.id==='lucia'?{ ...a,observedId:'e1',location:'roof' }:a),
    props:p.props.map(p=>({ ...p,observedId:'e2',holder:'extra' })) }
  const result=simulateH3CinematicPlan(prompts,wrong,receipt)
  assert.ok(result.issues.some(i=>i.code==='observed-location-conflict'))
  assert.ok(result.issues.some(i=>i.code==='observed-holder-conflict'))
  assert.equal(result.shots[0]?.endActors[0]?.location,'table')
  assert.equal(result.shots[0]?.endProps[0]?.holder,'lucia')
  assert.equal(JSON.stringify(receipt),before)
})

test('canonical graph fixes only unique node aliases and duplicate scheduling, and preserves concurrent authored expression',()=>{
  const scenes=['Mira walks and smiles.','Mira picks up the book.']
  const spec:H3CinematicSimulation={
    nodes:[{ id:'Door',space:'room',zone:'entrance' },{ id:'Desk',space:'room',zone:'workstation' }],
    edges:[{ from:'Door',to:'Desk',mode:'walk',minSeconds:1 }],
    actors:[{ id:'Mira',role:'principal',location:' door ',visibility:'visible' }],
    props:[{ id:'book',holder:null,location:'workstation' }],
    shots:[
      { ordinal:1,durationSeconds:4,camera:{ axis:'side',transition:'continuous' },events:[
        { kind:'move',actor:'Mira',start:0,end:2,path:['entrance','desk'] },
        { kind:'move',actor:'Mira',start:0,end:2,path:['entrance','desk'] },
        { kind:'act',actor:'Mira',start:0,end:2,action:'smiles',channel:'expression',evidence:'Mira walks and smiles.' },
      ] },
      { ordinal:2,durationSeconds:4,camera:{ axis:'side',transition:'cut' },events:[
        { kind:'pickup',actor:'Mira',start:0,end:1,prop:'book' },
      ] },
    ],
  }
  const before=JSON.stringify(spec)
  const result=simulateH3CinematicPlan(scenes,spec)
  assert.equal(result.status,'valid-plan')
  assert.equal(JSON.stringify(spec),before)
  assert.ok(result.normalization?.some(n=>n.code==='unique-node-alias'))
  assert.ok(result.normalization?.some(n=>n.code==='duplicate-event'))
  assert.equal(result.shots[1]?.endProps[0]?.holder,'Mira')
  const noEvidence={ ...spec,shots:[{ ...spec.shots[0]!,events:spec.shots[0]!.events.map(e=>
    e.kind==='act'?{ ...e,evidence:'invented evidence' }:e) },spec.shots[1]!] }
  assert.ok(simulateH3CinematicPlan(scenes,noEvidence).issues.some(i=>i.code==='actor-action-overlap'))
  const otherLocation={ ...spec,props:[{ id:'book',holder:null,location:'Door' }] }
  assert.ok(simulateH3CinematicPlan(scenes,otherLocation).issues.some(i=>i.code==='pickup-location-conflict'))
  const ambiguous={ ...spec,nodes:[...spec.nodes,{ id:'OtherDoor',space:'room',zone:'entrance' }] }
  const uncertain=simulateH3CinematicPlan(scenes,ambiguous)
  assert.equal(uncertain.status,'replan')
  assert.ok(uncertain.issues.some(i=>i.code==='unknown-movement-path'))
  assert.ok(uncertain.issues.some(i=>i.code==='pickup-location-after-invalid-movement'))
  assert.ok(!uncertain.issues.some(i=>i.code==='pickup-location-conflict'))
})

test('opaque overlapping look/lean annotations remain unconfirmed, exact gaze/body/voice can coexist, true conflicts block',()=>{
  const scene='Lucia looks down at the key; she leans slightly over the table and speaks.'
  const authored={ kind:'act',actor:'lucia',start:0,end:3,action:'leans slightly over the table',channel:'body',evidence:'she leans slightly over the table and speaks.' } as const
  const ambiguous={ kind:'act',actor:'lucia',start:0,end:2,action:'looks at the key',channel:'gaze',evidence:'Lucia looks down at the key' } as const
  const voice={ kind:'speak',actor:'lucia',start:1,end:2,text:'Una llave' } as const
  const unclear=simulateH3CinematicPlan([prompts[0]!,scene],plan([],[ambiguous,authored,voice]))
  assert.equal(unclear.status,'needs-review')
  assert.ok(unclear.issues.some(i=>i.code==='actor-action-overlap'&&i.severity==='unclear'))
  const grounded={ ...ambiguous,action:'looks down at the key' }
  assert.equal(simulateH3CinematicPlan([prompts[0]!,scene],plan([],[grounded,authored,voice])).status,'valid-plan')
  const conflictScene='Lucia leans slightly over the table; simultaneously jumps away from the table.'
  const conflicting={ kind:'act',actor:'lucia',start:1,end:2,action:'jumps away from the table',channel:'body',evidence:'simultaneously jumps away from the table' } as const
  const conflict=simulateH3CinematicPlan([prompts[0]!,conflictScene],plan([],[{ ...authored,evidence:'Lucia leans slightly over the table' },conflicting]))
  assert.equal(conflict.status,'replan')
  assert.ok(conflict.issues.some(i=>i.code==='actor-action-overlap'&&i.severity==='invalid'))
  const moves=simulateH3CinematicPlan(prompts,plan([{ kind:'move',actor:'lucia',start:0,end:2,path:['table','door'] },{ kind:'move',actor:'lucia',start:1,end:3,path:['table','door','patio'] }]))
  assert.equal(moves.status,'replan')
  assert.ok(moves.issues.some(i=>i.code==='actor-action-overlap'&&i.severity==='invalid'))
})
