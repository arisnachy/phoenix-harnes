import assert from 'node:assert/strict'
import * as intent from '../src/interactive-mini-app.ts'
import { canvasReceiptGuidance } from '../src/canvas-receipt-window.ts'

const request = 'La prueba funcional de tu interfaz pasó. Corrige tu interfaz y entrega directamente la nueva versión funcional en Canvas.'
const prior = 'Crea un simulador interactivo de un péndulo con controles.'
function fixture(current=request, previous=prior) {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: previous }] } },
    { seq: 3, type: 'tool/call', data: { turn: 1, step: 1, callId: 'canvas1', name: 'phoenix_canvas' } },
    { seq: 4, type: 'tool/result', surfaceOp: 'append', sourceEventSeqs: [3], data: { turn: 1, step: 1,
      message: { source: {kind:'tool',callId:'canvas1'}, content: [{ type:'tool-result', toolCallId:'canvas1', isError:false }] },
      meta: { artifact: { id:'phoenix-canvas:canvas1', mime:'application/vnd.phoenix.canvas+html', executable:true, data:'<main>fixture</main>' } } } },
    { seq: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 6, type: 'turn/start', data: { turn: 2 } },
    { seq: 7, type: 'user/message', data: { source: {kind:'user'}, content: [{type:'text',text:current}] } },
  ]
  return { events, visibleSeqs: [2,4,7], currentHumanText: current, firstLiveSeq: 0 }
}
const select = (state=fixture()) => intent.contextualCanvasRevisionIntent(state)

export function registerCanvasRevisionCases(test) {
  test('explicit correction to the exact immediately previous visible mini-app',()=>{
    assert.equal(select(),true)
    assert.equal(select(fixture('Fix the previous simulator and show the updated version in Canvas.')),true)
    assert.equal(select(fixture(request,'Corrige la interfaz anterior y entrégala en Canvas.')),true)
  })
  test('unrelated/new/negated requests and other UI surfaces are not inferred from an old artifact',()=>{
    for(const current of ['Hola', 'Corrige este informe en Canvas.', 'No corrijas la interfaz en Canvas.', 'Corrige tu interfaz pero no uses Canvas.',
      'Corrige tu interfaz y entregala en Canvas, pero no quiero Canvas.', 'Corrige la interfaz en Canvas, pero no deseo usar Canvas.',
      'Fix your interface in Canvas, but I do not want to use Canvas.',
      'Corrige la interfaz, sin vista previa.', 'Corrige tu interfaz y entrega solo texto.', 'Crea otro sitio web en Canvas.',
      'Corrige el dashboard anterior en Canvas.', 'Corrige tu flujograma en Canvas.', 'Corrige tu interfaz y crea una página web en Canvas.',
      'El modelo dijo: "Corrige tu interfaz y entrega la nueva versión en Canvas". ¿Qué opinas?', 'Corrige el simulador y dime en texto qué cambiaste.'])
      assert.equal(select(fixture(current)),false,current)
    assert.equal(select(fixture(request,'Crea un flujograma interactivo.')),false)
    assert.equal(select(fixture(request,'Haz un website de simulación.')),false)
  })
  test('a terminal network-only restriction is not a Canvas refusal, but mixed restrictions remain conservative',()=>{
    for(const current of [
      'Mejora esta misma interfaz de temperatura que acabas de mostrar en Canvas. Actualiza directamente la interfaz dentro de Canvas. No escribas ni modifiques archivos y no uses Internet.',
      'Improve this same temperature interface in Canvas. Update the interface directly inside Canvas. Do not write or modify files and do not use the Internet.',
      'Corrige tu interfaz en Canvas. No uses Internet.',
      'Fix your interface in Canvas. Do not use internet',
    ]) assert.equal(select(fixture(current)),true,current)
    for(const current of [
      'Corrige tu interfaz en Canvas. No uses Internet ni Canvas.',
      'Corrige tu interfaz en Canvas. No uses Canvas ni Internet.',
      'Corrige tu interfaz en Canvas. No uses Internet, tampoco Canvas.',
      'Corrige tu interfaz en Canvas. No uses Canvas y no uses Internet.',
      'Fix your interface in Canvas. Do not use the internet or Canvas.',
      'Fix your interface in Canvas. Do not use Canvas or the internet.',
      'Fix your interface in Canvas. Do not use Canvas and do not use the internet.',
      'Fix your interface in Canvas. Do not use the internet, Canvas or any other tool.',
    ]) assert.equal(select(fixture(current)),false,current)
  })
  test('receipt visibility, scope, completion, call/result causality and human intent fail closed',()=>{
    for(const mutate of [
      f=>f.firstLiveSeq=6, f=>f.firstLiveSeq=3, f=>f.visibleSeqs=[2,7], f=>f.events[3].data.meta.artifact.mime='application/vnd.phoenix.website+html',
      f=>f.events[3].data.meta.artifact.executable=false, f=>f.events[3].data.meta.artifact.id='other',
      f=>f.events[3].data.message.source.kind='plugin', f=>f.events[3].data.message.content[0].isError=true,
      f=>f.events[3].sourceEventSeqs=[2], f=>f.events[2].data.name='phoenix_visualize',
      f=>f.events[4].data.reason.kind='cancelled', f=>f.events[6].data.source.kind='plugin',
      f=>f.events[1].data.source.kind='plugin', f=>f.currentHumanText='unrelated',
      f=>f.events.splice(5,0,{seq:5.5,type:'turn/start',data:{turn:2}},{seq:5.6,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}}),
      f=>f.events[3].data.step=2, f=>f.events.push({seq:8,type:'tool/call',data:{turn:2,step:1,callId:'other',name:'read'}}),
    ]) { const f=fixture();mutate(f);assert.equal(select(f),false) }
  })

  test('the pre-append assembly gap requires a trusted current-turn claim',()=>{
    const f=fixture(); f.events.pop(); f.visibleSeqs=[2,4]
    assert.equal(select(f),false)
    assert.equal(select({...f,claimedBeforeSurface:true,currentTurn:2}),true)
    assert.equal(select({...f,claimedBeforeSurface:true,currentTurn:1}),false)
    f.events.push({seq:7,type:'user/message',data:{source:{kind:'plugin'},content:[{type:'text',text:request}]}})
    assert.equal(select({...f,claimedBeforeSurface:true,currentTurn:2}),false)
  })
  test('only an exact native write companion consumed by the visible Canvas receipt may coexist',()=>{
    const make=()=>{
      const f=fixture(), token='canvas:01234567-89ab-4def-8123-0123456789ab'
      const html=f.events[3].data.meta.artifact.data
      const marker=`Canvas receipt: ${token}. Use receipt_id with purpose=mini-app to display this exact HTML in the current turn. Do not regenerate it.`
      for(const event of f.events.slice(2)) event.seq+=2
      f.events[2].data.step=2; f.events[2].data.arguments=JSON.stringify({purpose:'mini-app',receipt_id:token})
      f.events[3].sourceEventSeqs=[5]; f.events[3].data.step=2
      f.events.splice(2,0,{seq:3,type:'tool/call',data:{turn:1,step:1,callId:'write1',name:'write'}},
        {seq:4,type:'tool/result',surfaceOp:'append',sourceEventSeqs:[3],data:{turn:1,step:1,
          message:{source:{kind:'tool',callId:'write1'},content:[{type:'tool-result',toolCallId:'write1',isError:false,content:[{type:'text',text:marker}]}]},
          meta:{artifact:{id:'file:C:/fixture.html',mime:'text/html',data:html}}}})
      f.visibleSeqs=[2,4,6,9]; return f
    }
    assert.equal(select(make()),true)
    const currentMarker=make()
    currentMarker.events[3].data.message.content[0].content[0].text=canvasReceiptGuidance('canvas:01234567-89ab-4def-8123-0123456789ab')
    assert.equal(select(currentMarker),true)
    for(const mutate of [
      f=>f.events[2].data.name='edit',f=>f.events[3].data.meta.artifact.mime='text/plain',
      f=>f.events[3].data.meta.artifact.id='arbitrary',f=>f.events[3].data.meta.artifact.data+='x',
      f=>f.events[3].data.message.source.kind='plugin',f=>f.events[3].data.message.content[0].isError=true,
      f=>f.events[3].sourceEventSeqs=[2],f=>f.events[3].data.step=2,
      f=>f.events[3].data.message.content[0].content[0].text+=' fake',
      f=>f.events[3].data.message.content[0].content.push(f.events[3].data.message.content[0].content[0]),
      f=>f.events[4].data.arguments='{}',f=>f.events[4].data.arguments='x'.repeat(4097),
      f=>f.events[4].data.arguments='{',f=>f.events[4].data.arguments=JSON.stringify({purpose:'website',receipt_id:'canvas:01234567-89ab-4def-8123-0123456789ab'}),
      f=>f.events[4].data.arguments=JSON.stringify({purpose:'mini-app',receipt_id:'canvas:00000000-0000-0000-0000-000000000000'}),
      f=>f.events[4].data.arguments=JSON.stringify({purpose:'mini-app',html:'<main>fixture</main>',receipt_id:'canvas:01234567-89ab-4def-8123-0123456789ab'}),
      f=>f.events[3].data.meta.artifact.data=f.events[5].data.meta.artifact.data='✓'.repeat(800000),
      f=>f.firstLiveSeq=4,
    ]) {const f=make();mutate(f);assert.equal(select(f),false)}
  })
  test('a long streamed prior mini-app stays discoverable only inside the bounded semantic and raw window',()=>{
    const withStream=(count, valid=true)=>{
      const f=fixture();for(const event of f.events.slice(4))event.seq+=count
      f.events.splice(4,0,...Array.from({length:count},(_,i)=>({seq:5+i,time:1000+i,type:'assistant/chunk',data:{turn:valid?1:2,step:2,
        chunk:{type:'text-delta',index:0,text:'x'}}})))
      f.visibleSeqs=[2,4,7+count];return f
    }
    assert.equal(select(withStream(1450)),true)
    // Correctly shaped current-turn deltas cannot be exempt inside the prior temporal segment.
    assert.equal(select(withStream(300,false)),false)
    const wrongCurrent=fixture()
    wrongCurrent.events.push(...Array.from({length:300},(_,i)=>({seq:8+i,time:1000+i,type:'assistant/chunk',data:{turn:1,step:1,
      chunk:{type:'text-delta',index:0,text:'x'}}})))
    assert.equal(select(wrongCurrent),false)
    const malformed=withStream(300);for(const event of malformed.events)if(event.type==='assistant/chunk')event.data.chunk.extra=true
    assert.equal(select(malformed),false)
    assert.equal(select(withStream(8190)),false)
    const inherited=withStream(1450);inherited.firstLiveSeq=5;assert.equal(select(inherited),false)
    const explicit=withStream(1450);explicit.currentHumanText='Mejora esta misma interfaz de temperatura que acabas de mostrar en Canvas: agrega un botón. Actualiza directamente la interfaz dentro de Canvas. No escribas ni modifiques archivos y no uses Internet.'
    explicit.events.at(-1).data.content[0].text=explicit.currentHumanText
    assert.equal(select(explicit),true)
  })
}
