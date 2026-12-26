import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assessNikoMasterSegments, corroborateMasterContext } from '../src/local-h3-niko-master-audio.ts'

test('a second exact timed full-mix reading corroborates disputed speech without crossing a cut',()=>{
  const shots=['Ven','Voy'].map((line,i)=>({ ordinal:i+1,line,speaker:'Sol',firstFrame:i*144,lastExclusive:(i+1)*144 }))
  const scope={ frames:288,seams:[144],shots }
  const segments=shots.map(shot=>({ shot,result:{ voice:'review' as const,evidence:{
    second:{ text:shot.line,bounds:{ start:1,end:2 },words:[{ word:shot.line,start:1,end:2 }] },
  } } }))
  const context={ text:'Ven. Voy.',tokenClock:[{ token:' Ven',start:1,end:2 },{ token:' Voy',start:7,end:8 }] }
  const decision=assessNikoMasterSegments(scope,segments)
  const check=(input:typeof context)=>corroborateMasterContext(decision,input).status
  assert.equal(check(context),'dialogue-corroborated')
  assert.equal(check({ ...context,text:'Ven voy voy' }),'needs-review')
  for(const start of [5.9,6.1,8.2]){
    assert.equal(check({ ...context,tokenClock:context.tokenClock.map((v,i)=>i?{ ...v,start }:v) }),'needs-review')
  }
  assert.equal(corroborateMasterContext(assessNikoMasterSegments(scope,segments.map(s=>({
    ...s,result:{ ...s.result,voice:false },
  }))),context).status,'needs-review')
  assert.equal(decision.status,'needs-review')
})
