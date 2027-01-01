import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionDispatch } from '../src/session-dispatch.ts'
import { createAssistantMessage, createUserMessage } from '../../../llm/llm/src/message.ts'

// Historical fixture rows still require model provenance for the public-content boundary.
const fixtureSource = { kind:'model',provider:'mock',model:'mock' } as const

void test('projects only visible text, steers running work and refuses cross-session access', async () => {
  const actions: string[] = []
  const events = [
    { seq: 1, type: 'user/message', data: createUserMessage({ source: { kind:'user' }, content:[{ type:'text',text:'old' }] }) },
    { seq: 2, type: 'assistant/message', data: { message: { source:fixtureSource, content: [{ type:'reasoning', text:'hidden' }, { type:'text',text:'public' }] } } },
    { seq: 3, type: 'user/message', data: { source: { kind:'plugin' }, content: [{ type:'text',text:'internal' }] } },
    { seq: 4, type: 'tool/result', data: { secret:'internal' } },
  ]
  const agent = {
    id: 's', status: 'running', session: { events, surface: { nodes: [2,3,4] } },
    followup: () => actions.push('followup'), steer: () => actions.push('steer'), cancel: () => actions.push('stop'),
  }
  const run = sessionDispatch('workspace', () => agent as never, createUserMessage)
  const scope = { workspace:'workspace', session:'s', deviceId:'d', requestId:'12345678' }
  const read = { ...scope, command:{ kind:'session.read' as const } }
  await assert.rejects(run({ ...read, workspace:'other' }))
  await assert.rejects(run({ ...read, session:'other' }))
  assert.deepEqual(await run(read), { status:'running', messages:[{ seq:2,role:'assistant',text:'public' }] })
  const send = { ...scope, command:{ kind:'chat.send' as const, text:'hello' } }
  await run(send)
  await run({ ...scope, command:{ kind:'session.stop' } })
  agent.status = 'idle'
  await run(send)
  assert.deepEqual(actions,['steer','stop','followup'])
})

for(const model of ['finix-initiative','local-file-wake','native-reminder'] as const){
  void test('shows only the public native '+model+' in the same mobile session, not the internal plugin envelope',async()=>{
    const text=model==='finix-initiative'?'Propuesta por evaluar: Monitor local':model==='native-reminder'?'Recordatorio: Llevar el informe'
      :'Aviso local: archivo creado.\nArchivo: `report.txt`'
    const events=[
      { seq:1,type:'user/message',data:{ source:{ kind:'plugin',plugin:'hardness-'+model,form:'notice' },content:[{ type:'text',text }] } },
      { seq:2,type:'assistant/message',data:{ message:{ source:{ kind:'model',provider:'phoenix-host',model },content:[{ type:'text',text }] } } },
    ]
    const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[1,2] } } }
    const run=sessionDispatch('w',()=>agent as never,createUserMessage)
    const result=await run({ workspace:'w',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' } })
    assert.deepEqual(result,{ status:'idle',messages:[{ seq:2,role:'assistant',text }] })
  })
}

void test('voice frames fail closed when no speech recognizer was configured',async()=>{
  const agent={ id:'s',status:'idle',session:{ events:[],surface:{ nodes:[] } } }
  const run=sessionDispatch('workspace',()=>agent as never,createUserMessage)
  await assert.rejects(run({ workspace:'workspace',session:'s',deviceId:'d',requestId:'12345678',command:{
    kind:'voice.frame',stream:'voice001',sequence:0,pcm:Buffer.alloc(3200).toString('base64'),end:true } }))
})

void test('signed attachment reads require both a configured reader and visible attachment receipt',async()=>{
  const { createHash }=await import('node:crypto')
  const data=Buffer.from('report')
  const id='sha256:'+createHash('sha256').update(data).digest('hex')
  const events=[{ seq:1,type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'file',attachment:{ attachmentId:id,mediaType:'application/pdf',name:'report.pdf',bytes:data.length } }] } }]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[1] } } }
  const base={ workspace:'w',session:'s',deviceId:'d',requestId:'12345678' }
  const command={ kind:'attachment.read' as const,id,offset:0 }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage,async()=>data)
  const result=await run({ ...base,command })
  assert.equal((result as { base64:string }).base64,data.toString('base64'))
  await assert.rejects(run({ ...base,command:{ ...command,id:'sha256:'+'b'.repeat(64) } }))
  await assert.rejects(sessionDispatch('w',()=>agent as never,createUserMessage)({ ...base,command }))
  const read=await run({ ...base,command:{ kind:'session.read' } })
  assert.ok(JSON.stringify(read).includes('report.pdf'))
})

void test('voice notes are local presentation metadata, never model-facing raw audio',async()=>{
  const { submitMobileMessage }=await import('../src/session-dispatch.ts')
  let captured:unknown
  const agent={ status:'idle',followup:(message:unknown)=>{captured=message} } as never
  const attachment={ attachmentId:'sha256:'+'a'.repeat(64),mediaType:'audio/wav',bytes:100,name:'Nota de voz.wav' } as never
  submitMobileMessage(agent,createUserMessage,'Texto reconocido',attachment)
  const msg=captured as { content:unknown;source:unknown }
  assert.deepEqual(msg.content,[{ type:'text',text:'Texto reconocido' }])
  assert.deepEqual(msg.source,{ kind:'user',clientTransport:'phoenix-mobile',voiceNote:attachment })
})

void test('mobile text records authenticated transport without altering model-facing user content',async()=>{
  const { submitMobileMessage }=await import('../src/session-dispatch.ts')
  let captured:unknown
  submitMobileMessage({ status:'idle',followup:(message:unknown)=>{captured=message} } as never,createUserMessage,'Hola')
  const msg=captured as { source:unknown;content:unknown }
  assert.deepEqual(msg.source,{ kind:'user',clientTransport:'phoenix-mobile' })
  assert.deepEqual(msg.content,[{ type:'text',text:'Hola' }])
})

void test('tool chatter does not displace visible messages or spoof client origin',async()=>{
  const events=[
    { seq:1,type:'user/message',data:{ source:{ kind:'user',clientTransport:'phoenix-mobile' },content:[{ type:'text',text:'host-rpc' }] } },
    { seq:2,type:'user/message',data:{ source:{ kind:'user',clientTransport:'host-rpc' },content:[{ type:'text',text:'android' }] } },
    ...Array.from({ length:130 },(_,i)=>({ seq:i+3,type:'tool/result',data:{ secret:'hidden' } })),
  ]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:events.map(x=>x.seq) } } }
  const run=sessionDispatch('workspace',()=>agent as never,createUserMessage)
  const result=await run({ workspace:'workspace',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' } })
  assert.deepEqual(result,{ status:'idle',messages:[
    { seq:1,role:'user',text:'host-rpc',origin:'android' },
    { seq:2,role:'user',text:'android',origin:'host' },
  ] })
})

void test('mobile projects explicit read-only ui_canvas chart and caption, not ordinary JSON or private actions',async()=>{
  const canvas={ component:'ui_canvas',version:1,props:{ title:'Huerto escolar',children:[
    { type:'caption',text:'Datos de ejemplo' },{ type:'chart',title:'Altura cm',points:[{ label:'Lun',value:1.2 },{ label:'Mar',value:1.5 }] },
  ] } }
  const fence=(value:unknown)=>'Aquí está tu gráfico.\n\n'+String.fromCharCode(96).repeat(3)+'json\n'+JSON.stringify(value)+'\n'+String.fromCharCode(96).repeat(3)
  const invalid={ ...canvas,props:{ ...canvas.props,children:[...canvas.props.children,{ type:'button',label:'Enviar',prompt:'private action',action:'submit' }] } }
  const texts=[fence(canvas),fence({ example:canvas }),fence(invalid)]
  const events=texts.map((text,i)=>({ seq:i+1,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text }] } } }))
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[1,2,3] } } }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage)
  const result=await run({ workspace:'w',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' } }) as { messages:Array<{ role:string;text:string;figures?:unknown }> }
  assert.deepEqual(result.messages[0],{ seq:1,role:'delivery',title:'Huerto escolar',voiceEligible:true,text:'Aquí está tu gráfico.\n\nDatos de ejemplo',figures:[{ title:'Altura cm',bars:true,chartType:'bar',labels:['Categoría','Valor'],rows:[['Lun',1.2],['Mar',1.5]] }] })
  assert.equal(result.messages[1]?.text,texts[1])
  assert.equal(result.messages[2]?.text,texts[2])
})

void test('voice can start from a committed visible reply while work continues, never hidden chunks or reasoning',async()=>{
  const { visibleAssistantText }=await import('../src/session-dispatch.ts')
  const events=[
    { seq:1,type:'assistant/chunk', data:{ chunk:{ type:'reasoning-delta',text:'hidden' } } },
    { seq:2,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text:'Primera frase.' },{ type:'reasoning',text:'private' }] } } },
    { seq:3,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text:'unpublished' }] } } },
  ]
  const agent={ status:'running',session:{ events,surface:{ nodes:[2] } } } as never
  assert.equal(visibleAssistantText(agent,2),'Primera frase.')
  assert.equal(visibleAssistantText(agent,1),undefined)
  assert.equal(visibleAssistantText(agent,3),undefined)
})


void test('speech uses only committed public text, strips markup and names a real visual delivery instead of reading JSON',async()=>{
  const { visibleAssistantText }=await import('../src/session-dispatch.ts')
  const events=[
    { seq:1,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text:'**Hola** [documento](https://example.com).' }] } } },
    { seq:2,type:'tool/result',data:{ meta:{ artifact:{ id:'delivery-1',mime:'application/vnd.phoenix.visual+json',title:'Resultados',executable:false,data:{ visualType:'chart',chartType:'bar',title:'Resultados',xKey:'x',series:[{ dataKey:'y' }],data:[{ x:'A',y:2 }] } } } } },
    { seq:3,type:'tool/result',data:{ error:{ code:'bad' },meta:{ artifact:{ id:'delivery-2',mime:'text/plain',title:'Failed',data:'secret',executable:false } } } },
  ]
  const agent={ session:{ events,surface:{ nodes:[1,2,3] } } } as never
  assert.equal(visibleAssistantText(agent,1),'Hola documento.')
  assert.match(visibleAssistantText(agent,2)??'',/Resultados/u)
  assert.equal(visibleAssistantText(agent,3),undefined)
})

void test('visible code-only answers acknowledge the chat without reading code',async()=>{
  const { visibleAssistantText }=await import('../src/session-dispatch.ts')
  const events=[{ seq:1,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text:'```js alert(42)```' }] } } }]
  const agent={ session:{ events,surface:{ nodes:[1] } } } as never
  assert.equal(visibleAssistantText(agent,1),'La respuesta está disponible para leer en el chat.')
})

void test('live call has a spoken opening and full chat, scoped to authorized public messages',async()=>{
  const { spokenOpening,visibleAssistantText }=await import('../src/session-dispatch.ts')
  const text='Hay dos opciones. ¿Quieres la más rápida?\n\n| Tiempo | Precio |\n| 5 | 10 |'
  const events=[{ seq:8,type:'assistant/message',data:{ message:{ source:fixtureSource, content:[{ type:'text',text },{ type:'reasoning',text:'secret' }] } } }]
  const queued:unknown[]=[]
  const agent={ id:'s',status:'running',session:{ events,surface:{ nodes:[8] } },steer:(request:unknown)=>queued.push(request) }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage)
  const scope={ workspace:'w',session:'s',deviceId:'d',requestId:'12345678' }
  const read={ ...scope,command:{ kind:'session.read' as const } }
  const spoken='Hay dos opciones. ¿Quieres la más rápida?'
  assert.deepEqual(await run(read,7),{ status:'running',messages:[{ seq:8,role:'assistant',spoken,text }] })
  assert.deepEqual(await run(read),{ status:'running',messages:[{ seq:8,role:'assistant',text }] })
  assert.equal(visibleAssistantText(agent as never,8,true),spoken)
  assert.equal(visibleAssistantText(agent as never,9,true),undefined)
  assert.equal(spokenOpening('| Column | 123 |'),'Te dejé los detalles en el chat.')
  await run({ ...scope,command:{ kind:'chat.send',text:'Corrige el precio' } },7)
  assert.equal((queued[0] as { source:{ liveCall:boolean } }).source.liveCall,true)
})

void test('keeps the authentic public summary with a visible answer after the active poll ends', async()=>{
  const events=[
    { seq:1,type:'turn/start',data:{ turn:1 } },
    { seq:2,type:'step/start',data:{ turn:1,step:1 } },
    { seq:3,type:'assistant/chunk',data:{ turn:1,step:1,chunk:{ type:'reasoning-delta',text:'',publicSummary:{ title:'Enfoque inicial',paragraph:'Comparar opciones de transporte.' } } } },
    { seq:4,type:'assistant/chunk',data:{ turn:1,step:1,chunk:{ type:'reasoning-delta',text:'PRIVATE',publicSummary:{ title:'Invalid',paragraph:'PRIVATE' } } } },
    { seq:5,type:'assistant/message',surfaceOp:'append',sourceEventSeqs:[3,4],data:{ turn:1,step:1,message:{ source:fixtureSource, content:[{ type:'text',text:'El tren tarda diez minutos.' }] } } },
    { seq:6,type:'turn/end',data:{ turn:1 } },
    { seq:7,type:'turn/start',data:{ turn:2 } },
    { seq:8,type:'step/start',data:{ turn:2,step:1 } },
    { seq:9,type:'assistant/chunk',data:{ turn:2,step:1,chunk:{ type:'reasoning-delta',text:'',publicSummary:{ title:'Otro enfoque',paragraph:'Revisar el pronóstico.' } } } },
    { seq:10,type:'assistant/message',surfaceOp:'append',sourceEventSeqs:[3,9],data:{ turn:2,step:1,message:{ source:fixtureSource, content:[{ type:'text',text:'Lloverá.' }] } } },
    { seq:11,type:'turn/end',data:{ turn:2 } },
  ]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[5,10] } } }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage)
  const scope={ workspace:'w',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' as const } }
  const first=await run(scope)
  assert.deepEqual((first as { messages:unknown[] }).messages,[
    { seq:5,role:'assistant',text:'El tren tarda diez minutos.',publicProgress:{ title:'Enfoque inicial',paragraph:'Comparar opciones de transporte.' } },
    { seq:10,role:'assistant',text:'Lloverá.',publicProgress:{ title:'Otro enfoque',paragraph:'Revisar el pronóstico.' } },
  ])
  assert.deepEqual(await run(scope),first)
  assert.ok(!JSON.stringify(first).includes('PRIVATE'))
  const { visibleAssistantText }=await import('../src/session-dispatch.ts')
  assert.equal(visibleAssistantText(agent as never,5),'El tren tarda diez minutos.')
})

void test('completed mobile progress rejects retry, uncited, cross-step and hidden summaries',async()=>{
  const summary=(seq:number,turn:number,step:number,paragraph:string,text='')=>({ seq,type:'assistant/chunk',data:{ turn,step,chunk:{ type:'reasoning-delta',text,publicSummary:{ title:'Avance',paragraph } } } })
  const answer=(seq:number,step:number,sources:number[],surfaceOp:unknown='append')=>({ seq,type:'assistant/message',surfaceOp,sourceEventSeqs:sources,data:{ turn:1,step,message:{ source:fixtureSource, content:[{ type:'text',text:'Resultado '+seq }] } } })
  const events=[
    { seq:1,type:'turn/start',data:{ turn:1 } },
    summary(2,1,1,'retry-old'),
    { seq:3,type:'llm/retry',data:{ turn:1,step:1 } },
    summary(4,1,1,'valid-after-retry'),
    summary(5,1,1,'uncited'),
    summary(6,1,2,'different-step'),
    summary(7,1,1,'raw-secret','raw-secret'),
    answer(8,1,[2,4,6,7]),
    answer(9,1,[2]),
    answer(10,2,[6]),
    answer(11,1,[4],{ op:'replace',start:8,end:9 }),
    answer(12,1,[]),
    { seq:13,type:'turn/end',data:{ turn:1 } },
  ]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[8,9,11,12] } } }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage)
  const result=await run({ workspace:'w',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' } }) as { messages:unknown[] }
  assert.deepEqual(result.messages,[
    { seq:8,role:'assistant',text:'Resultado 8',publicProgress:{ title:'Avance',paragraph:'valid-after-retry' } },
    { seq:9,role:'assistant',text:'Resultado 9' },
    { seq:11,role:'assistant',text:'Resultado 11' },
    { seq:12,role:'assistant',text:'Resultado 12' },
  ])
})

void test('local model protocol reasoning stays out of phone chat and spoken output',async()=>{
  const { visibleAssistantText }=await import('../src/session-dispatch.ts')
  const message=createAssistantMessage({
    source:{ provider:'phoenix-local',model:'fixture' },
    content:[{ type:'text',text:'<think>synthetic-private-note</think>Resultado visible.' }],
  })
  const events=[{ seq:1,type:'assistant/message',data:{ message } }]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:[1] } } } as never
  const run=sessionDispatch('w',()=>agent,createUserMessage)
  const result=await run({ workspace:'w',session:'s',deviceId:'d',requestId:'12345678',command:{ kind:'session.read' } })
  assert.deepEqual(result,{ status:'idle',messages:[{ seq:1,role:'assistant',text:'Resultado visible.' }] })
  assert.equal(visibleAssistantText(agent,1),'Resultado visible.')
})

void test('minimal native notices cursor excludes model text, legacy, hidden and mismatched notices',async()=>{
  const notice=(seq:number,model:string,verifiedNativeNotice?:string,provider='phoenix-host')=>({
    seq,type:'assistant/message',surfaceOp:'append',data:{ ...(verifiedNativeNotice?{ verifiedNativeNotice }:{}),
      message:{ source:{ kind:'model',provider,model },content:[{ type:'text',text:'private payload' }] } },
  })
  const events=[notice(1,'finix-initiative','finix-initiative'),notice(2,'native-reminder','native-reminder'),
    notice(3,'local-file-wake'),notice(4,'ordinary','native-reminder'),notice(5,'native-reminder','native-reminder','other'),
    notice(6,'local-file-wake','local-file-wake'),...Array.from({ length:105 },(_,i)=>notice(7+i,'ordinary'))]
  const agent={ id:'s',status:'idle',session:{ events,surface:{ nodes:events.map(row=>row.seq).filter(seq=>seq!==6) } } }
  const run=sessionDispatch('w',()=>agent as never,createUserMessage)
  const scope={ workspace:'w',session:'s',deviceId:'d',requestId:'12345678' }
  const minimal={ ...scope,command:{ kind:'session.read' as const,noticesOnly:true as const } }
  assert.deepEqual(await run(minimal),{ status:'idle',latestNativeNoticeSeq:2 })
  const full=await run({ ...scope,command:{ kind:'session.read' } })
  assert.equal((full as { latestNativeNoticeSeq?:number }).latestNativeNoticeSeq,2)
  assert.equal((full as { messages:unknown[] }).messages.length,100)
  await assert.rejects(run({ ...minimal,session:'foreign' }))
  await assert.rejects(run({ ...minimal,workspace:'foreign' }))
  agent.session.surface.nodes=[]
  assert.deepEqual(await run(minimal),{ status:'idle',latestNativeNoticeSeq:0 })
})
