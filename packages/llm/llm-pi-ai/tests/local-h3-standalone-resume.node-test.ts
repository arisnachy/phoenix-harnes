import { explicitH3OrdinalRepair } from '@phoenix-ai/dsh-llm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explicitTwoShotPreservation, findLocalH3StandaloneResume, findDeliveredH3Artifact, findH3SavedOperation, findExplicitSplit24Draft, findExplicitSplit60Draft, findExplicitSplit60PreencoderResume, closeSingleTerminalStateOut } from '../src/local-h3-standalone-resume.ts'

const human=(text:string)=>({ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'text',text }] } })
const call=(callId:string,args:unknown)=>({ type:'tool/call',data:{
  name:'local_video_generation',callId,arguments:JSON.stringify(args),
} })
const preview=(callId:string)=>({ type:'tool/media-preview',data:{
  callId,kind:'reference',previewId:'a'.repeat(64)+':reference:0:'+'b'.repeat(64),
} })
const result=(callId:string,code:string)=>({ type:'tool/result',data:{
  message:{ source:{ kind:'tool',callId } },error:{ code },
} })
const original={ imagePrompt:'Bridge at dusk',scenes:['One','Two','Three'],durationSeconds:18 }
const changed={ ...original,scenes:['One','Two','A new ending'] }
const resume=human('Continúa el mismo corto, reutiliza la referencia que ya preparaste y aprobaste')

test('reuses executed whole plan across more than one resume, excluding failed or altered arguments',()=>{
  const events=[human('Hazme un corto de suspenso'),call('a',original),preview('a'),
    call('d',changed),result('d','TOOL_NOT_OFFERED'),call('p',changed),result('p','INVALID_ARGS'),
    resume,call('old-resume',changed),preview('old-resume'),resume,call('b',changed)]
  assert.deepEqual(findLocalH3StandaloneResume(events,'b'),{ kind:'resume',args:original })
  assert.deepEqual(findLocalH3StandaloneResume(structuredClone(events),'b'),{ kind:'resume',args:original })
})

test('only intervenes on same-video human continuity, and never reuses a series or WAV authorization',()=>{
  const start=[human('Haz un corto'),call('a',original),result('a','PHOENIX_H3_QA_TERMINAL')]
  assert.deepEqual(findLocalH3StandaloneResume([...start,human('Continúa el mismo corto pero cambia el final'),call('b',changed)],'b'),{ kind:'normal' })
  assert.deepEqual(findLocalH3StandaloneResume([...start,human('Haz otro video'),call('b',changed)],'b'),{ kind:'normal' })
  assert.deepEqual(findLocalH3StandaloneResume([...start,call('s',{ ...original,seriesId:'my-series',episode:2 }),preview('s'),
    resume,call('b',changed)],'b'),{ kind:'unavailable' })
  assert.deepEqual(findLocalH3StandaloneResume([...start,call('w',{ ...original,guideWav:'vo.wav' }),preview('w'),
    resume,call('b',changed)],'b'),{ kind:'unavailable' })
  assert.deepEqual(findLocalH3StandaloneResume([human('Haz un corto'),call('a',original),result('a','TOOL_NOT_OFFERED'),
    resume,call('b',changed)],'b'),{ kind:'unavailable' })
})

test('recovers the exact admitted standalone plan after a saved reference review, not a preflight rejection',()=>{
  const saved={ type:'tool/result',data:{
    message:{ source:{ kind:'tool',callId:'b' },content:[{ type:'tool-result',isError:true,
      content:[{ type:'text',text:'Error: Referencia conservada; estado inicial no certificado: Hallazgos visuales de referencia inválidos.' }] }] },
    error:{ code:'UNKNOWN' },
  } }
  const prior=[human('Haz un corto'),call('a',original),result('a','INVALID_ARGS'),call('b',changed),saved]
  assert.deepEqual(findLocalH3StandaloneResume([...prior,resume,call('c',{})],'c'),{ kind:'resume',args:changed })
  assert.deepEqual(findLocalH3StandaloneResume([human('Haz un corto'),call('a',original),
    result('a','PHOENIX_H3_REFERENCE_REVIEW'),resume,call('c',{})],'c'),{ kind:'resume',args:original })
})

test('an explicit model-selected revision recovers original arguments, not the changed or denied plan',()=>{
  const repair={ standaloneRepair:{ ordinal:3,direction:'Correct the camera; preserve other shots.' } }
  const events=[human('Haz un corto'),call('original',original),preview('original'),call('denied',changed),
    result('denied','TOOL_NOT_OFFERED'),human('Haz que el último empalme quede natural sin tocar el resto.'),call('repair',repair)]
  assert.deepEqual(findLocalH3StandaloneResume(events,'repair',true),{ kind:'resume',args:original })
  assert.deepEqual(findLocalH3StandaloneResume([human('Corrige ese corto'),call('repair',repair)],'repair',true),{ kind:'unavailable' })
})
test('failed editorial repair does not replace the immutable original plan on the next repair',()=>{
  const repair={ standaloneRepair:{ ordinal:3,direction:'Preserve costume and camera.' } }
  const events=[human('Haz un corto'),call('original',original),preview('original'),
    human('Corrige el final'),call('failed-repair',repair),result('failed-repair','PHOENIX_H3_REFERENCE_REVIEW'),
    human('Repara el final sin tocar lo anterior'),call('next-repair',repair)]
  assert.deepEqual(findLocalH3StandaloneResume(events,'next-repair',true),{ kind:'resume',args:original })
})


test('an editorial retry using empty or whole-plan arguments cannot shadow the original evidence',()=>{
  const originalTwo={ ...original,scenes:['One','Two'],durationSeconds:12 }
  const fix=human('Conserva la primera toma intacta y corrige solo la segunda.')
  const events=[human('Haz un corto'),call('original',originalTwo),preview('original'),
    fix,call('empty-repair',{}),result('empty-repair','PHOENIX_H3_REFERENCE_REVIEW'),
    fix,call('mistaken-whole-plan',changed),result('mistaken-whole-plan','PHOENIX_H3_REFERENCE_REVIEW'),
    fix,call('next-repair',{ standaloneRepair:{ ordinal:2,direction:'Correct camera.' } })]
  assert.deepEqual(findLocalH3StandaloneResume(events,'next-repair',true),{ kind:'resume',args:originalTwo })
})

test('autonomous last-cut repair selects the current request with terminal QA and a verified prefix only once',()=>{
  const repair={ standaloneRepair:{ ordinal:3,direction:'Keep the original line, fix camera.',replacementScene:'Vidal sits alone.' } }
  const accepted=(id:string,ordinal:number)=>({ type:'tool/media-preview',data:{ callId:id,kind:'accepted',ordinal,
    previewId:'a'.repeat(64)+':accepted:'+ordinal+':'+'b'.repeat(64) } })
  const rejected={ type:'tool/media-preview',data:{ callId:'a',kind:'rejected',ordinal:3,
    previewId:'a'.repeat(64)+':rejected:3:'+'c'.repeat(64) } }
  const start=[human('Haz un corto'),call('a',original),accepted('a',1),accepted('a',2),rejected,result('a','PHOENIX_H3_QA_TERMINAL')]
  assert.deepEqual(findLocalH3StandaloneResume([...start,call('repair',repair)],'repair',true),{ kind:'resume',args:original })
  assert.equal(findLocalH3StandaloneResume([...start,call('repair',repair),result('repair','PHOENIX_H3_QA_TERMINAL'),
    call('again',repair)],'again',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([human('Haz un corto'),call('a',original),rejected,result('a','PHOENIX_H3_QA_TERMINAL'),
    call('repair',repair)],'repair',true).kind,'unavailable')
})

test('a natural defect-recovery request resumes the delivered plan instead of creating a default 15-second plan',()=>{
  const lab={ ...original,scenes:['One','Two'],durationSeconds:12 }
  const accepted={ type:'tool/media-preview',data:{ callId:'actual',kind:'accepted',ordinal:1,
    previewId:'a'.repeat(64)+':accepted:1:'+'b'.repeat(64) } }
  const candidate={ type:'tool/media-preview',data:{ callId:'actual',kind:'candidate',ordinal:2,
    previewId:'a'.repeat(64)+':candidate:2:'+'c'.repeat(64) } }
  const request=human('Contin\u00faa el mismo corto del laboratorio desde las tomas guardadas y corrige cualquier defecto que encuentres, sin empezar de cero.')
  const events=[human('Haz un corto de doce segundos'),call('early',original),preview('early'),
    call('actual',lab),accepted,candidate,result('actual','PHOENIX_H3_QA_TERMINAL'),
    request,call('resume',{})]
  assert.deepEqual(findLocalH3StandaloneResume(events,'resume'),{ kind:'resume',args:lab })
  assert.deepEqual(findLocalH3StandaloneResume([...events.slice(0,-2),
    human('Continua el mismo corto y cambia el final para que ella escape.'),call('changed',changed)],'changed'),{ kind:'normal' })
})

test('within the same originating request prefer real rendered evidence over later references only',()=>{
  const lab={ ...original,scenes:['One','Two'],durationSeconds:12 }
  const accepted={ type:'tool/media-preview',data:{ callId:'actual',kind:'accepted',ordinal:1,
    previewId:'a'.repeat(64)+':accepted:1:'+'b'.repeat(64) } }
  const events=[human('Haz un corto'),call('actual',lab),accepted,result('actual','PHOENIX_H3_QA_TERMINAL'),
    call('wrong',changed),preview('wrong'),result('wrong','PHOENIX_H3_REFERENCE_REVIEW'),
    resume,call('again',{})]
  assert.deepEqual(findLocalH3StandaloneResume(events,'again'),{ kind:'resume',args:lab })
})

test('a resumed request repairs the final rejected shot against the original accepted revision, once',()=>{
  const lab={ ...original,scenes:['One','Two'],durationSeconds:12 }
  const media=(callId:string,kind:string,ordinal:number,rev='a')=>({ type:'tool/media-preview',data:{
    callId,kind,ordinal,previewId:rev.repeat(64)+':'+kind+':'+ordinal+':'+'b'.repeat(64) } })
  const repair={ standaloneRepair:{ ordinal:2,direction:'Keep green sleeve and original dialogue.' } }
  const start=[human('Haz un corto de doce segundos'),call('actual',lab),media('actual','accepted',1),
    media('actual','candidate',2),result('actual','PHOENIX_H3_QA_TERMINAL'),
    human('Continua el mismo corto y corrige cualquier defecto que encuentres sin empezar de cero.'),
    call('premature',repair),result('premature','INVALID_ARGS'),
    call('resumed',changed),media('resumed','rejected',2),result('resumed','PHOENIX_H3_QA_TERMINAL')]
  assert.deepEqual(findLocalH3StandaloneResume([...start,call('repair',repair)],'repair',true),{ kind:'resume',args:lab })
  assert.deepEqual(findLocalH3StandaloneResume([...start,call('repair',repair),result('repair','INVALID_ARGS'),
    call('again',repair)],'again',true),{ kind:'unavailable' })
  const foreign=[...start.slice(0,-2),media('resumed','rejected',2,'c'),result('resumed','PHOENIX_H3_QA_TERMINAL')]
  assert.deepEqual(findLocalH3StandaloneResume([...foreign,call('repair',repair)],'repair',true),{ kind:'unavailable' })
})

test('recovers exact pre-render plan when the host saved references but individual portrait review stopped',()=>{
  const progress={ type:'tool/media-preview',data:{ callId:'a',kind:'progress',
    previewId:'a'.repeat(64)+':progress:references:0:1797985640819' } }
  const stopped={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'a' },
    content:[{ type:'tool-result',isError:true,content:[{ type:'text',
      text:'Error: No se pudo localizar el hablante en la referencia grupal. Retrato demasiado amplio; no hay un recorte individual seguro.' }] }] } } }
  const request=human('Continúa el mismo corto de ocho segundos en dos cortes de cuatro segundos, conserva las referencias que ya están bien y termina el video.')
  const base=[human('Hazme un corto'),call('a',original)]
  assert.deepEqual(findLocalH3StandaloneResume([...base,progress,stopped,request,call('b',changed)],'b'),{ kind:'resume',args:original })
  assert.equal(findLocalH3StandaloneResume([...base,progress,request,call('b',changed)],'b').kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...base,stopped,request,call('b',changed)],'b').kind,'unavailable')
})

test('an empty retry within the original human request recovers the admitted eight-second brief, never defaults to fifteen seconds',()=>{
  const eight={ ...original,durationSeconds:8,scenes:['One','Two'] }
  const fifteen={ ...original,durationSeconds:15,scenes:['One','Two','Three'] }
  const events=[human('Haz un corto de ocho segundos'),call('a',eight),result('a','PHOENIX_H3_REFERENCE_REVIEW')]
  assert.deepEqual(findLocalH3StandaloneResume([...events,call('b',{})],'b'),{ kind:'resume',args:eight })
  assert.deepEqual(findLocalH3StandaloneResume([...events,call('b',fifteen)],'b'),{ kind:'resume',args:eight })
  assert.deepEqual(findLocalH3StandaloneResume([...events,human('Haz otro de quince segundos'),call('b',fifteen)],'b'),{ kind:'normal' })
  assert.deepEqual(findLocalH3StandaloneResume([...events,call('b',{ ...eight,imagePrompt:'Corrected composition' })],'b'),{ kind:'normal' })
})

test('empty follow-up after a completed standalone repair inspects the repaired artifact, never defaults to 15 seconds',()=>{
  const path='C:\\workspace\\.artifacts\\generated-videos\\minimax-h3-11111111-1111-4111-8111-111111111111.mp4'
  const receipt={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'repair' },content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:'Video local generado: '+path+' MP4 de 4235986 bytes. Pista de video presente.' }] }] } } }
  const events=[human('Rehaz el mismo corto'),call('repair',{ standaloneRepair:{ ordinal:2,direction:'Correct ladder' } }),receipt,call('review',{})]
  assert.equal(findDeliveredH3Artifact(events,'review'),path)
  assert.equal(findDeliveredH3Artifact([...events,human('Haz otro video'),call('new',{})],'new'),undefined)
  assert.equal(findDeliveredH3Artifact([...events,human('Revisa este video sin cambios'),call('new-review',{})],'new-review'),path)
})
test('a complete NG candidate blocks an automatic full-plan retry, preserving the exact existing video',()=>{
  const path='C:/workspace/.artifacts/generated-videos/minimax-h3-22222222-2222-4222-8222-222222222222.mp4'
  const receipt=(id:string,ng:boolean)=>({ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:id },content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:'Video local generado: '+path+' MP4 de 1582913 bytes. '+(ng?'Prueba local Director NG: montaje conjunto de 2 tomas. Candidato conservado: no es entrega aprobada.':'Otro motor.') }] }] } } })
  const base=[human('Haz un corto'),call('ng',original),receipt('ng',true),call('repair',{ standaloneRepair:{ ordinal:2,direction:'Fix cup' } }),result('repair','INVALID_ARGS'),call('new-plan',changed)]
  assert.equal(findDeliveredH3Artifact(base,'new-plan',true),path)
  assert.equal(findDeliveredH3Artifact([...base,human('Haz otro video'),call('different',changed)],'different',true),undefined)
  assert.equal(findDeliveredH3Artifact([human('Haz un corto'),call('ng',original),receipt('ng',false),call('new-plan',changed)],'new-plan',true),undefined)
})

test('typed incomplete structural preflight preserves exact admitted standalone brief within same user request only',()=>{
  const sixteen={ ...original,durationSeconds:16,scenes:['One','Two','Three','Four'] }
  const revised={ ...sixteen,imagePrompt:'Wrong new reference',scenes:['Different','Two','Three','Four'] }
  const events=[human('Haz un corto de dieciseis segundos'),call('a',sixteen),result('a','PHOENIX_H3_PREFLIGHT_INCOMPLETE')]
  assert.deepEqual(findLocalH3StandaloneResume([...events,call('b',{})],'b'),{ kind:'resume',args:sixteen })
  assert.deepEqual(findLocalH3StandaloneResume([...events,call('b',revised)],'b'),{ kind:'resume',args:sixteen })
  assert.deepEqual(findLocalH3StandaloneResume([...events,human('Haz otro corto con otra ropa'),call('b',revised)],'b'),{ kind:'normal' })
  assert.equal(findLocalH3StandaloneResume([...events,human('Continua el mismo corto'),call('b',{})],'b').kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...events,call('b',{ standaloneRepair:{ ordinal:2,direction:'Change camera' } })],'b',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...events,call('b',{}),result('b','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),call('c',{})],'c').kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([human('Haz un corto'),call('a',sixteen),result('a','UNKNOWN'),call('b',{})],'b').kind,'normal')
})

test('saved candidate review resolves negated generation to exact NG production, not unrelated files or another brief',()=>{
  const sixteen={ ...original,durationSeconds:16,scenes:['One','Two','Three','Four'] }
  const path='C:/workspace/.artifacts/generated-videos/minimax-h3-22222222-2222-4222-2222-222222222222.mp4'
  const delivery={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'ng' },content:[{ type:'tool-result',isError:false,
    content:[{ type:'text',text:'Video local generado: '+path+' MP4 de 123 bytes. Prueba local Director NG: Candidato conservado.' }] }] } } }
  const prior=[human('Haz un corto'),call('ng',sixteen),delivery]
  const quote='Revisa de nuevo el mismo corto de 16 segundos que acabas de generar, usando el candidato guardado. No generes un video nuevo ni cambies el guion. Localiza problemas de voz y objetos.'
  assert.deepEqual(findH3SavedOperation([...prior,human(quote),call('check',changed)],'check'),{ kind:'review',args:sixteen,path,quote })
  assert.equal(findH3SavedOperation([...prior,human('Revisa el archivo de video de C:/otros'),call('check',{})],'check'),undefined)
  assert.equal(findH3SavedOperation([...prior,human('Revisa el mismo corto y genera otro'),call('check',{})],'check'),undefined)
  assert.equal(findH3SavedOperation([...prior,human('Revisa el mismo corto, no generes otro pero cambia el final'),call('check',{})],'check'),undefined)
  assert.equal(findH3SavedOperation([...prior,human('Corrige únicamente la última toma y cambia la ropa'),call('check',{})],'check'),undefined)
  assert.equal(findH3SavedOperation([...prior,human('Revisa el mismo corto de 12 segundos'),call('check',{})],'check')?.args,undefined)
  const fix='Corrige únicamente la última toma'
  assert.deepEqual(findH3SavedOperation([...prior,human(fix),call('check',changed)],'check'),{ kind:'last-repair',args:sixteen,path,quote:fix })
  assert.equal(findH3SavedOperation([human(fix),call('check',{})],'check')?.args,undefined)
})

test('latest retake delivery retains exact original plan; explicit original and subsequent read-only review do not switch latest branch',()=>{
  const sixteen={ ...original,durationSeconds:16,scenes:['One','Two','Three','Four'] }
  const path='C:/workspace/.artifacts/generated-videos/minimax-h3-22222222-2222-4222-2222-222222222222.mp4'
  const corrected='C:/workspace/.artifacts/generated-videos/minimax-h3-33333333-3333-4333-8333-333333333333.mp4'
  const delivery=(id:string,p:string,warning:string)=>({ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:id },
    content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:'Video local generado: '+p+' MP4 de 123 bytes. '+warning }] }] } } })
  const prior=[human('Haz un corto'),call('ng',sixteen),delivery('ng',path,'Prueba local Director NG: Candidato conservado.'),
    human('Corrige solamente la ultima toma'),call('retake',{}),
    delivery('retake',corrected,'Se conservaron los tres latentes originales y solo se remuestreo la ultima parte nativa.')]
  const review='Revisa el mismo corto de 16 segundos'
  assert.deepEqual(findH3SavedOperation([...prior,human(review),call('check',{})],'check'),{ kind:'review',args:sixteen,path:corrected,quote:review })
  assert.equal(findH3SavedOperation([...prior,human('Revisa el candidato corregido'),call('check',{})],'check')?.path,corrected)
  const explicit='Revisa el corto original'
  assert.deepEqual(findH3SavedOperation([...prior,human(explicit),call('check',{})],'check'),{ kind:'review',args:sixteen,path,quote:explicit })
  const after=[...prior,human(explicit),call('old-review',{}),delivery('old-review',path,'Prueba local Director NG: Revision nativa.')]
  assert.equal(findH3SavedOperation([...after,human(review),call('check',{})],'check')?.path,corrected)
})

test('recovers original rejected six-cut 24s request but never four-shot rewrite or changed human project',()=>{
  const exact={ ...original,durationSeconds:24,scenes:['One','Two','Three','Four','Five','Six'],dialogue:['','','','','',''],
    nativeAudio:{ language:'Spanish',voice:'Natural',soundscape:'Rain',music:'N/A' } }
  const four={ ...exact,scenes:['One','Two','Three','Four'],dialogue:['','','',''] }
  const legacy={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,
    content:[{ type:'text',text:'Error: Se requiere un plan con hasta 240 tomas equilibradas de 5 a 15 segundos.' }] }] } } }
  const prior=[human('Haz un corto de 24 segundos, seis tomas'),call('first',exact),legacy,call('second',four),result('second','UNKNOWN')]
  assert.deepEqual(findExplicitSplit24Draft([...prior,call('next',four)],'next'),exact)
  assert.deepEqual(findExplicitSplit24Draft([...prior,human('Continua el mismo corto de 24 segundos, seis tomas'),call('next',{})],'next'),exact)
  assert.equal(findExplicitSplit24Draft([...prior,human('Haz otro corto de 24 segundos, seis tomas'),call('next',{})],'next'),undefined)
  assert.equal(findExplicitSplit24Draft([...prior,human('Continua el mismo corto pero cambia el final de 24 segundos, seis tomas'),call('next',{})],'next'),undefined)
  assert.equal(findExplicitSplit24Draft([...prior,preview('second'),call('next',{})],'next'),undefined)
})


test('closes exactly one unclosed terminal state-out without altering the source or creative fields',()=>{
  const originalScene='[state-in: Maya sits] She stands. [state-out: Maya stands'
  const args={ durationSeconds:24,scenes:['[state-in: Maya enters] [state-out: Maya sits]',originalScene],dialogue:['Hola',''],imagePrompt:'Maya',nativeAudio:{ language:'Spanish' } }
  const repaired=closeSingleTerminalStateOut(args)
  assert.deepEqual(repaired,{ ...args,scenes:[args.scenes[0],originalScene+']'] })
  assert.equal(args.scenes[1],originalScene)
  assert.equal(closeSingleTerminalStateOut(repaired),repaired)
  for(const bad of [
    ['[state-in: Maya enters','[state-in: Maya sits] [state-out: Maya stands'],
    ['[state-in: Maya enters] [state-out: Maya sits]','[state-in: Maya sits] [state-out: Maya stands [speaker: Maya'],
    ['[state-in: Maya enters] [state-out: Maya sits]','[state-in: Maya sits] [state-out: Maya stands] [state-out: Maya stands'],
    ['[state-in: Maya enters] [state-out: Maya sits]','[state-in: Maya sits] [state-out: x'],
    ['[state-in: Maya enters] [state-out: Maya sits]','[state-in: Maya sits] She stands.'],
    ['[state-in: Maya enters] [state-out: Maya sits]','[state-in: Maya sits] [state-out: Maya stands\nSpoken dialogue'],
  ]){
    const candidate={ ...args,scenes:bad }
    assert.equal(closeSingleTerminalStateOut(candidate),candidate)
  }
})

test('native review of just delivered 24s recovers the effective six-scene replay, not its empty arguments',()=>{
  const exact={ ...original,durationSeconds:24,scenes:['One','Two','Three','Four','Five','Six'],dialogue:['','','','','',''],nativeAudio:{ language:'Spanish' } }
  const legacy={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: Se requiere un plan con hasta 240 tomas equilibradas de 5 a 15 segundos.' }] }] } } }
  const path='C:/workspace/.artifacts/generated-videos/minimax-h3-22222222-2222-4222-8222-222222222222.mp4'
  const delivery={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'done' },content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:'Video local generado: '+path+' MP4 de 123 bytes. Prueba local Director NG: 24 segundos exactos.' }] }] } } }
  const quote='Revisa el video que acabas de entregar, sin regenerarlo'
  assert.deepEqual(findH3SavedOperation([human('Haz un corto de 24 segundos, seis tomas'),call('first',exact),legacy,human('Continua el mismo corto de 24 segundos, seis tomas'),call('done',{}),delivery,human(quote),call('review',{})],'review'),{ kind:'review',args:exact,path,quote })
})

const draft60={ imagePrompt:'Same courtyard',videoPrompt:'Same mystery',durationSeconds:60,
  scenes:Array.from({ length:15 },(_,i)=>'[state-in: Actor at mark '+i+'] Action '+i+'. [state-out: Actor at mark '+(i+1)+']'),
  dialogue:Array.from({ length:15 },(_,i)=>i===3?'¿Qué ocurrió?':i===8?'No lo sé.':''),
  nativeAudio:{ language:'Spanish',voice:'Natural',soundscape:'Rain',music:'N/A' },
  speakerVoices:[{ speaker:'Luz',voice:'Young woman' },{ speaker:'Luis',voice:'Young man' }] }
const creation60=human('Haz un corto de 60 segundos, 15 tomas de 4 segundos')
const continue60=human('Continúa el mismo corto de 60 segundos, quince tomas de cuatro segundos, sin cambios')
function simulatorFailure(id:string,detail:string){
  return { type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:id },content:[{ type:'tool-result',isError:true,
    content:[{ type:'text',text:'Error: Area de mejora antes de generar: '+detail+' Corrige el plan de las tomas sin cambiar la historia, referencias ni dialogo literal; vuelve a llamar a la herramienta, sin preguntarle al usuario.' }] }] } } }
}

test('recovers the latest exact failed-minute draft without reauthoring, including both voices and literal dialogue',()=>{
  const newer={ ...draft60,videoPrompt:'Same mystery with exact framing' }
  const prior=[creation60,call('step3',draft60),simulatorFailure('step3','Toma 3: Movement route must consist of named graph nodes. / Toma 4: Only the current holder can release or transfer this prop.'),
    call('step4',newer),simulatorFailure('step4','Toma 1: Actor or explicit event interval is outside the shot. / Toma 1: Actor or explicit event interval is outside the shot. / Toma 1: Actor or explicit event interval is outside the shot.')]
  assert.deepEqual(findExplicitSplit60Draft([...prior,continue60,call('resume',{})],'resume'),newer)
  assert.deepEqual(findExplicitSplit60Draft([...prior,call('retry',draft60)],'retry'),newer)
  assert.deepEqual(findLocalH3StandaloneResume([...prior,continue60,call('resume',{})],'resume'),{ kind:'resume',args:newer })
})

test('only replays the same explicitly authorized minute before any actual media, never a slug or ambiguous brief',()=>{
  const prior=[creation60,call('a',draft60),result('a','PHOENIX_H3_PREFLIGHT_INCOMPLETE')]
  assert.deepEqual(findExplicitSplit60Draft([...prior,continue60,call('resume',{})],'resume'),draft60)
  for(const changed of ['Haz otro corto de 60 segundos quince tomas', 'Continúa el mismo corto de 60 segundos quince tomas pero cambia el final',
    'Continúa el mismo corto de 60 segundos quince tomas con un dragón', 'Continúa el mismo corto']) {
    assert.equal(findExplicitSplit60Draft([...prior,human(changed),call('resume',{})],'resume'),undefined)
  }
  for(const invalid of [{ ...draft60,seriesId:'invented' },{ ...draft60,dialogue:['x'] },{ ...draft60,scenes:draft60.scenes.slice(0,14) }]){
    assert.equal(findExplicitSplit60Draft([creation60,call('bad',invalid),result('bad','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),continue60,call('resume',{})],'resume'),undefined)
  }
  assert.equal(findExplicitSplit60Draft([...prior,preview('a'),continue60,call('resume',{})],'resume'),undefined)
  assert.equal(findExplicitSplit60Draft([...prior,result('a','PHOENIX_H3_QA_TERMINAL'),continue60,call('resume',{})],'resume'),undefined)
  assert.equal(findExplicitSplit60Draft([creation60,call('a',draft60),simulatorFailure('a','Toma 3: genuine story contradiction.'),continue60,call('resume',{})],'resume'),undefined)
})

test('a resumed minute keeps its effective original across a repeated preventive failure, and cannot replay after reference generation',()=>{
  const changed={ ...draft60,videoPrompt:'Unwanted new scene' }
  const prior=[creation60,call('a',draft60),result('a','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),continue60,call('b',changed),result('b','PHOENIX_H3_PREFLIGHT_INCOMPLETE')]
  assert.deepEqual(findExplicitSplit60Draft([...prior,continue60,call('c',{})],'c'),draft60)
  assert.equal(findExplicitSplit60Draft([...prior,{ type:'tool/media-preview',data:{ callId:'b',kind:'progress',progress:{ phase:'references' } } },continue60,call('c',{})],'c'),undefined)
})

test('an exact legacy simulator dialogue mismatch preserves the original minute for revalidation only',()=>{
  const prior=[creation60,call('original',draft60),result('original','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),
    continue60,call('r91',{}),simulatorFailure('r91','Toma 2: la simulacion cambio el dialogo literal o el interlocutor.')]
  assert.deepEqual(findExplicitSplit60Draft([...prior,continue60,call('next',{})],'next'),draft60)
  assert.equal(findExplicitSplit60Draft([...prior,preview('r91'),continue60,call('next',{})],'next'),undefined)
})

test('keeps an evidenced unchanged empty replay after a trusted adjacent boundary rejection without treating it as approval',()=>{
  const cause='Toma 1 a 2: A later action was incorrectly projected into the current anchor.'
  const original=[creation60,call('a',draft60),result('a','PHOENIX_H3_PREFLIGHT_INCOMPLETE')]
  const prior=[...original,continue60,call('r92',{}),simulatorFailure('r92',cause)]
  assert.deepEqual(findExplicitSplit60Draft([...prior,continue60,call('next',{})],'next'),draft60)
  assert.equal(findExplicitSplit60Draft([creation60,call('a',draft60),simulatorFailure('a',cause),continue60,call('next',{})],'next'),undefined)
  assert.equal(findExplicitSplit60Draft([...original,continue60,call('bad',{}),simulatorFailure('bad','Toma 1 a 4: gap'),continue60,call('next',{})],'next'),undefined)
  assert.equal(findExplicitSplit60Draft([...prior,preview('r92'),continue60,call('next',{})],'next'),undefined)
  assert.deepEqual(findExplicitSplit60Draft([creation60,call('a',draft60),result('a','PHOENIX_H3_PREFLIGHT_SEMANTIC'),continue60,call('next',{})],'next'),draft60)
})

const minuteRequest='a'.repeat(64),minuteReference='b'.repeat(64)
const preencoderCall='r93'
const reference60={ type:'tool/media-preview',data:{ callId:preencoderCall,kind:'reference',previewId:minuteRequest+':reference:0:'+minuteReference,ordinal:0,total:15 } }
const start60={ type:'tool/media-preview',data:{ callId:preencoderCall,kind:'progress',previewId:minuteRequest+':progress:rendering:1:12345',ordinal:1,total:15,progress:{ phase:'rendering' } } }
const preencoderError={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:preencoderCall },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
  text:'Error: Director NG no completo el render. file:///C:/lab/split60-phase-runner.mjs:5\n\nError: Insufficient phase commit headroom\n'
    +'    at runOwnedPhase (file:///C:/lab/split60-phase-runner.mjs:5:365)\n    at async phase (file:///C:/lab/ng-split60-worker.mjs:25:379)\n'
    +'    at async file:///C:/lab/ng-split60-worker.mjs:28:488\n' }] }] } } }
const selectorRefusal={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'again' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
  text:'Error: No pude verificar un plan previo de este video suelto en este chat. No inicié otro video ni sustituí referencias.' }] }] } } }

test('preencoder headroom failure offers exact preserved reference identity only on a new unchanged human minute continuation',()=>{
  const prior=[creation60,call('original',draft60),result('original','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),
    continue60,call(preencoderCall,{}),reference60,start60,preencoderError,call('again',{}),selectorRefusal]
  assert.equal(findExplicitSplit60PreencoderResume([...prior,call('same-turn',{})],'same-turn'),undefined)
  const next=[...prior,continue60,call('next',{})]
  assert.deepEqual(findExplicitSplit60PreencoderResume(next,'next'),{ args:draft60,requestId:minuteRequest,referenceSha:minuteReference })
  assert.deepEqual(findLocalH3StandaloneResume(next,'next'),{ kind:'resume',args:draft60,preencoderResume:{ requestId:minuteRequest,referenceSha:minuteReference } })
  assert.equal(findExplicitSplit60Draft(next,'next'),undefined)
  assert.equal(findExplicitSplit60PreencoderResume([...prior,human('Haz otro corto de 60 segundos 15 tomas'),call('next',{})],'next'),undefined)
  assert.equal(findExplicitSplit60PreencoderResume([...prior,continue60,call('spent',{}),result('spent','UNKNOWN'),continue60,call('next',{})],'next'),undefined)
})

test('any sampled evidence or wrong error, reference, or clock forbids preencoder replay',()=>{
  const start=[creation60,call('original',draft60),result('original','PHOENIX_H3_PREFLIGHT_INCOMPLETE'),continue60,call(preencoderCall,{})]
  const reject=(events:readonly { type:string;data:unknown }[])=>assert.equal(findExplicitSplit60PreencoderResume([...start,...events,continue60,call('next',{})],'next'),undefined)
  reject([reference60,start60,{ ...start60,data:{ ...start60.data,progress:{ phase:'rendering',step:1,steps:8 } } },preencoderError])
  reject([reference60,start60,{ ...reference60,data:{ ...reference60.data,kind:'candidate' } },preencoderError])
  reject([reference60,start60,result(preencoderCall,'UNKNOWN')])
  reject([reference60,{ ...start60,data:{ ...start60.data,ordinal:2 } },preencoderError])
  reject([{ ...reference60,data:{ ...reference60.data,total:6 } },start60,preencoderError])
})

test('natural saved short recovery never reauthors an admitted brief after a camera-guide rejection',()=>{
  const coffee={ ...original, durationSeconds:12, scenes:['Offer the cup','Receive the cup'], dialogue:['Here','Thanks'] }
  const rewritten={ ...coffee,imagePrompt:'Different room',scenes:['A different offer','A different end'] }
  const request=human('Reintenta el cortometraje anterior de la taza, recupera el avance guardado y conserva las referencias y el guion originales.')
  const accepted={ type:'tool/media-preview',data:{ callId:'first',kind:'accepted',ordinal:1,previewId:'a'.repeat(64)+':accepted:1:'+'b'.repeat(64) } }
  const first=[human('Haz un corto de 12 segundos'),call('first',coffee),preview('first'),accepted,result('first','PHOENIX_H3_REFERENCE_REVIEW')]
  assert.deepEqual(findLocalH3StandaloneResume([...first,request,call('retry',{})],'retry'),{ kind:'resume',args:coffee })
  assert.deepEqual(findLocalH3StandaloneResume([...first,call('retry',rewritten)],'retry'),{ kind:'resume',args:coffee })
  assert.deepEqual(findLocalH3StandaloneResume([...first,request,call('rewritten',rewritten),preview('rewritten'),result('rewritten','PHOENIX_H3_REFERENCE_REVIEW'),request,call('retry',{})],'retry'),{ kind:'resume',args:coffee })
  for(const quote of ['No reintentes el cortometraje anterior','Reintenta el cortometraje anterior pero cambia el final','Haz un nuevo cortometraje a partir del cortometraje anterior']){
    assert.deepEqual(findLocalH3StandaloneResume([...first,human(quote),call('next',rewritten)],'next'),{ kind:'normal' })
  }
})

test('a blocked opening guide cannot cause a new production or unbounded GPU retries within the same request',()=>{
  const coffee={ ...original,durationSeconds:12,scenes:['Offer','Receive'] }
  const accepted={ type:'tool/media-preview',data:{ callId:'first',kind:'accepted',ordinal:1,previewId:'a'.repeat(64)+':accepted:1:'+'b'.repeat(64) } }
  const blocked={ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: No se confirmó una composición inicial fiel al corte anterior. Se conservó el avance.' }] }] } } }
  const events=[human('Haz un corto'),call('first',coffee),accepted,blocked]
  assert.equal(findLocalH3StandaloneResume([...events,call('again',changed)],'again').kind,'blocked')
  assert.deepEqual(findLocalH3StandaloneResume([...events,human('Reintenta el cortometraje anterior'),call('resume',{})],'resume'),{ kind:'resume',args:coffee })
  assert.deepEqual(findLocalH3StandaloneResume([...events,human('Haz otro video'),call('new',changed)],'new'),{ kind:'normal' })
})

test('speaker reference rejection preserves the same brief once, then blocks regenerated production roots',()=>{
  const portraitFailure=(callId:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: No se pudo localizar el hablante en la referencia grupal. No hay panel individual e identidad inequívoca.' }] }] } } })
  const prior=[human('Haz un corto'),call('first',original),preview('first'),portraitFailure('first')]
  assert.deepEqual(findLocalH3StandaloneResume([...prior,call('second',changed)],'second'),{ kind:'resume',args:original })
  const twice=[...prior,call('second',changed),preview('second'),portraitFailure('second')]
  assert.deepEqual(findLocalH3StandaloneResume([...twice,call('third',changed)],'third'),{ kind:'blocked' })
  assert.deepEqual(findLocalH3StandaloneResume([...twice,human('Haz otro video'),call('new',changed)],'new'),{ kind:'normal' })
})

test('first rejected shot after resuming saved reference-only production binds the real plan hash to its original brief',()=>{
  const repair={ standaloneRepair:{ ordinal:1,direction:'Preserve the sheet and approved actor.' } }
  const progress=(id:string,revision='a')=>({ type:'tool/media-preview',data:{ callId:id,kind:'progress',ordinal:0,
    previewId:revision.repeat(64)+':progress:references:0:1798113084019' } })
  const rejected={ type:'tool/media-preview',data:{ callId:'rerun',kind:'rejected',ordinal:1,
    previewId:'c'.repeat(64)+':rejected:1:'+'b'.repeat(64) } }
  const earlier=[human('Haz un corto'),call('first',original),preview('first'),result('first','PHOENIX_H3_REFERENCE_REVIEW'),resume,call('rerun',{})]
  const terminal=[rejected,result('rerun','PHOENIX_H3_QA_TERMINAL'),call('repair',repair)]
  assert.deepEqual(findLocalH3StandaloneResume([...earlier,progress('rerun'),...terminal],'repair',true),{ kind:'resume',args:original })
  assert.deepEqual(findLocalH3StandaloneResume([...earlier,progress('rerun','b'),...terminal],'repair',true),{ kind:'unavailable' })
  assert.deepEqual(findLocalH3StandaloneResume([...earlier,...terminal],'repair',true),{ kind:'unavailable' })
})

test('repair recovers the exact prior brief of a completed-but-rejected master without pretending a take was rejected',()=>{
  const plan={ ...original,scenes:['One','Two'],durationSeconds:12 }
  const media=(id:string,kind:string,ordinal:number,revision='a')=>({ type:'tool/media-preview',data:{ callId:id,kind,ordinal,previewId:revision.repeat(64)+':'+kind+':'+ordinal+':'+'b'.repeat(64) } })
  const terminal={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'finish' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: Area de mejora: el candidato montado y sus tomas se conservaron, pero NO ES ENTREGA APROBADA. Continuidad fisica del montaje pendiente: salto de accion. Inspeccionar los empalmes indicados y reparar solo la accion y dependencias afectadas si se confirma el defecto.' }] }] },error:{ code:'PHOENIX_H3_QA_TERMINAL' } } }
  const repair={ standaloneRepair:{ ordinal:2,direction:'Keep the prior hand position in the opening.' } }
  const base=[human('Haz un corto'),call('start',plan),preview('start'),resume,call('finish',{}),media('finish','accepted',1),media('finish','accepted',2),media('finish','assembly',2),terminal]
  assert.deepEqual(findLocalH3StandaloneResume([...base,call('repair',repair)],'repair',true),{ kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text })
  const humanRepair=human('Conserva intacta la primera toma y repara solo la segunda toma.')
  assert.deepEqual(findLocalH3StandaloneResume([...base,call('failed',repair),result('failed','INVALID_ARGS'),humanRepair,call('repair',repair)],'repair',true),{ kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text })
  assert.equal(findLocalH3StandaloneResume([...base.filter(e=>!(e.type==='tool/media-preview'&&'kind' in e.data&&e.data.kind==='accepted'&&'ordinal' in e.data&&e.data.ordinal===1)),call('repair',repair)],'repair',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...base.filter(e=>!(e.type==='tool/media-preview'&&'kind' in e.data&&e.data.kind==='assembly')),call('repair',repair)],'repair',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...base,call('failed',repair),result('failed','INVALID_ARGS'),call('repair',repair)],'repair',true).kind,'unavailable')
  const savedRepair={ standaloneRepair:{ ordinal:2,direction:'Start with actual hands together.',replacementScene:'Ana lowers her hands before Luis points.' } }
  const resumeRepair=human('Reanuda la reparacion guardada. Conserva intacta la primera toma y repara solo la segunda toma.')
  const prior=[...base,humanRepair,call('failed-real',savedRepair),media('failed-real','candidate',2,'c'),result('failed-real','PHOENIX_H3_QA_TERMINAL')]
  // A new explicit recovery request may revalidate the actual saved repair,
  // not change the direction or spend another GPU render.
  assert.deepEqual(findLocalH3StandaloneResume([...prior,resumeRepair,call('again',repair)],'again',true),
    { kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text,replayRepair:savedRepair.standaloneRepair })
  // Re-repairing an already delivered revision must still replay the original
  // admitted human intent; without it the native audio and ending policy change
  // the production hash, even when the tool arguments are identical.
  const deliveredPath='C:/workspace/.artifacts/generated-videos/minimax-h3-11111111-1111-4111-8111-111111111111.mp4'
  const delivered={ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'delivered-repair' },
    content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:'Video local generado: '+deliveredPath+' MP4 de 3848883 bytes.' }] }] } } }
  const completed=[...prior,resumeRepair,call('delivered-repair',savedRepair),media('delivered-repair','accepted',2,'c'),
    media('delivered-repair','assembly',2,'c'),delivered,humanRepair]
  assert.deepEqual(findLocalH3StandaloneResume([...completed,call('fresh',repair)],'fresh',true),
    { kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text })
  assert.equal(findLocalH3StandaloneResume([...completed,call('fresh',repair),result('fresh','INVALID_ARGS'),
    call('duplicate-fresh',repair)],'duplicate-fresh',true).kind,'unavailable')
  const denied=[...prior,resumeRepair,call('denied',repair),result('denied','TOOL_NOT_OFFERED')]
  assert.deepEqual(findLocalH3StandaloneResume([...denied,resumeRepair,call('again',repair)],'again',true),
    { kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text,replayRepair:savedRepair.standaloneRepair })
  const interrupted=[...prior,resumeRepair,call('attempted',repair),result('attempted','PHOENIX_H3_QA_TERMINAL')]
  assert.notDeepEqual(findLocalH3StandaloneResume([...interrupted,resumeRepair,call('again',repair)],'again',true),
    { kind:'resume',args:plan,replayHumanQuote:resume.data.content[0]!.text,replayRepair:savedRepair.standaloneRepair })
  assert.equal(findLocalH3StandaloneResume([...prior,humanRepair,call('again',repair)],'again',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...prior,resumeRepair,call('again',repair),result('again','PHOENIX_H3_QA_TERMINAL'),call('duplicate',repair)],'duplicate',true).kind,'unavailable')
})

test('resuming a repeated portrait rejection replays the actual original reference plan and human intent',()=>{
  const brief='Crea un video nuevo de 12 segundos con dos tomas y sin musica.'
  const first={ ...original,durationSeconds:12,scenes:['One','Two'] }
  const proposed={ ...first,imagePrompt:'A rewritten scene that was never rendered' }
  const progress=(id:string)=>({ type:'tool/media-preview',data:{ callId:id,kind:'progress',
    previewId:'a'.repeat(64)+':progress:references:0:1798113084019' } })
  const failed=(id:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },
    message:{ source:{ kind:'tool',callId:id },content:[{ type:'tool-result',isError:true,content:[
      { type:'text',text:'Error: No se pudo localizar el hablante en la referencia grupal. Retrato no confirmado.' },
    ] }] } } })
  const events=[human(brief),call('actual',first),progress('actual'),preview('actual'),failed('actual'),
    call('rewritten',proposed),progress('rewritten'),failed('rewritten'),
    human('Reanuda el mismo video sin cambios.'),call('resume',{})]
  assert.deepEqual(findLocalH3StandaloneResume(events,'resume'),{ kind:'resume',args:first,replayHumanQuote:brief })
})

test('an exhausted initial reference review blocks rebuilding the complete plan in the same request',()=>{
  const failure={ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{
    source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: Referencia inicial incorrecta en toma 2 tras el reintento permitido. Evidencia: split-screen instead of shared scene.' }] }],
  } } }
  const prior=[human('Haz un corto de misterio'),call('first',original),preview('first'),failure]
  assert.deepEqual(findLocalH3StandaloneResume([...prior,call('retry',changed)],'retry'),{ kind:'blocked' })
  assert.deepEqual(findLocalH3StandaloneResume([...prior,call('retry',{})],'retry'),{ kind:'blocked' })
  assert.deepEqual(findLocalH3StandaloneResume([...prior,human('Haz otro video distinto'),call('new',changed)],'new'),{ kind:'normal' })
})

test('a native audio repair after multiple resumes replays the original user intent and retained event contract',()=>{
  const brief='Crea un corto anime de misterio de 30 segundos con varias tomas de aproximadamente seis segundos. Dialogo breve en espanol latino, MiniMax local, sin musica.'
  const plan={ ...original,durationSeconds:30,scenes:['One','Two','Three','Four','Five'],
    nativeAudio:{ language:'Spanish',voice:'verifiable',soundscape:'station ambience',music:'N/A' } }
  const media=(callId:string,kind:string,ordinal:number)=>({ type:'tool/media-preview',data:{
    callId,kind,previewId:'a'.repeat(64)+':'+kind+':'+ordinal+':'+'b'.repeat(64) } })
  const repair={ standaloneRepair:{ ordinal:4,direction:'Repair the same fourth shot only.' } }
  const events=[human(brief),call('origin',plan),media('origin','accepted',1),result('origin','PHOENIX_H3_QA_TERMINAL'),
    human('Retoma el mismo video sin cambios.'),call('resume-1',{}),media('resume-1','accepted',2),
    media('resume-1','accepted',3),media('resume-1','rejected',4),result('resume-1','PHOENIX_H3_QA_TERMINAL'),
    human('Repara únicamente la toma 4 del mismo video. Conserva las tomas 1 a 3 aprobadas y continúa el plan original.'),
    call('repair',repair)]
  assert.deepEqual(findLocalH3StandaloneResume(events,'repair',true),{ kind:'resume',args:plan,replayHumanQuote:brief })
})

test('selective repair replays the actual resumed native brief rather than the last rejected portrait proposal',()=>{
  const brief='Create a 30-second mystery with five approximately six-second shots, native audio and no music.'
  const plan={ ...original,durationSeconds:30,scenes:['One','Two','Three','Four','Five'],
    nativeAudio:{ language:'Spanish',voice:'Latin American',soundscape:'station',music:'N/A' } }
  const wrong={ ...plan,actorAssets:[{ name:'different cast' }] }
  const progress=(id:string)=>({ type:'tool/media-preview',data:{ callId:id,kind:'progress',
    previewId:'a'.repeat(64)+':progress:references:0:1798113084019' } })
  const stopped=(id:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },
    message:{ source:{ kind:'tool',callId:id },content:[{ type:'tool-result',isError:true,content:[
      { type:'text',text:'Error: No se pudo localizar el hablante en la referencia grupal. Retrato no confirmado.' }] }] } } })
  const media=(id:string,kind:string,ordinal:number)=>({ type:'tool/media-preview',data:{ callId:id,kind,
    previewId:'b'.repeat(64)+':'+kind+':'+ordinal+':'+'c'.repeat(64) } })
  const base=[human(brief),call('actual',plan),progress('actual'),preview('actual'),stopped('actual'),
    call('wrong',wrong),progress('wrong'),stopped('wrong'),human('Retoma el mismo video sin cambios.'),call('resumed',{})]
  assert.deepEqual(findLocalH3StandaloneResume(base,'resumed'),{ kind:'resume',args:plan,replayHumanQuote:brief })
  const repair={ standaloneRepair:{ ordinal:4,direction:'Repair the rejected fourth shot only.' } }
  const prefix=[...base,media('resumed','accepted',1),media('resumed','accepted',2),media('resumed','accepted',3),
    media('resumed','rejected',4),result('resumed','PHOENIX_H3_QA_TERMINAL')]
  const edit=human('Repara la toma 4 del mismo video, conserva las tres aprobadas.')
  assert.deepEqual(findLocalH3StandaloneResume([...prefix,edit,call('repair',repair)],'repair',true),
    { kind:'resume',args:plan,replayHumanQuote:brief })
  assert.equal(findLocalH3StandaloneResume([...prefix,edit,call('wrong-shot',{ standaloneRepair:{ ...repair.standaloneRepair,ordinal:3 } })],
    'wrong-shot',true).kind,'unavailable')
})

test('explicit ordinal repair is scope-only and rejects conflicting or new creative intent',()=>{
  assert.equal(explicitH3OrdinalRepair('Repara solamente la toma 4 del mismo video. Conserva las tomas 1 a 3 aprobadas.'),4)
  for(const text of [
    'No repares solo la toma 4 del mismo video.',
    'Repara solo la toma 0 del mismo video.',
    'Repara solo la toma 241 del mismo video.',
    'Repara solo la toma 4 del mismo video; crea otro video.',
    'Repara solo la toma 4 del mismo video; cambia el diálogo.',
    'Repara solo la toma 4 del mismo video; conserva las tomas 1 a 4 aprobadas.',
    'Repara solo la toma 4 del mismo video; conserva las tomas 3 a 1 aprobadas.',
  ])assert.equal(explicitH3OrdinalRepair(text),undefined,text)
})

test('exhausted localized anchor repair cannot endlessly retry the same immutable rejected candidate',()=>{
  const failure={ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{
    source:{ kind:'tool',callId:'first' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
      text:'Error: La referencia localizada se conserva sin aprobar; no se vuelve a generar.' }] }],
  } } }
  const prior=[human('Haz un corto de misterio'),call('first',original),preview('first'),failure]
  assert.deepEqual(findLocalH3StandaloneResume([...prior,call('retry',{})],'retry'),{ kind:'blocked' })
  assert.deepEqual(findLocalH3StandaloneResume([...prior,call('retry',changed)],'retry'),{ kind:'blocked' })
  assert.deepEqual(findLocalH3StandaloneResume([...prior,human('Reintenta el cortometraje anterior'),call('resume',{})],'resume'),{ kind:'resume',args:original })
})

test('localized identity retries sharing the actual plan hash recover its first admitted arguments after a verifier upgrade',()=>{
  const brief='Haz un corto anime de treinta segundos'
  const first={ ...original,durationSeconds:30,nativeAudio:{ language:'Spanish',voice:'Comic voice',soundscape:'Room',music:'N/A' } }
  const proposed={ ...first,scenes:['Wrong proposal','One','Two'] }
  const progress=(callId:string)=>({ type:'tool/media-preview',data:{ callId,kind:'progress',ordinal:0,
    previewId:'c'.repeat(64)+':progress:references:0:1234',progress:{ phase:'references' } } })
  const failed=(callId:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{
    source:{ kind:'tool',callId },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
      text:'Error: La referencia localizada se conserva sin aprobar; no se vuelve a generar.' }] }],
  } } })
  const events=[human(brief),call('actual',first),progress('actual'),preview('actual'),failed('actual'),
    call('rewritten',proposed),progress('rewritten'),failed('rewritten'),human('Reanuda el mismo video sin cambios.'),call('resume',{})]
  assert.deepEqual(findLocalH3StandaloneResume(events,'resume'),{ kind:'resume',args:first,replayHumanQuote:brief })
})

test('first-cut repair uses the actual effective quote of an empty resumed render',()=>{
  const brief='Crea un corto de 30 segundos con dialogo latino y un final natural.'
  const actualQuote='Retoma el mismo video sin cambios.'
  const plan={ ...original,durationSeconds:30,scenes:['One','Two','Three','Four','Five'],
    nativeAudio:{ language:'Spanish',voice:'Comic voice',soundscape:'Room',music:'N/A' } }
  const progress=(callId:string)=>({ type:'tool/media-preview',data:{ callId,kind:'progress',
    previewId:'a'.repeat(64)+':progress:references:0:1234' } })
  const rejected={ type:'tool/media-preview',data:{ callId:'resume',kind:'rejected',
    previewId:'b'.repeat(64)+':rejected:1:'+'c'.repeat(64) } }
  const er={ standaloneRepair:{ ordinal:1,direction:'Keep only the intended visible actor.' } }
  const base=[human(brief),call('initial',plan),progress('initial'),preview('initial'),
    result('initial','PHOENIX_H3_REFERENCE_REVIEW'),human(actualQuote),call('resume',{})]
  assert.deepEqual(findLocalH3StandaloneResume(base,'resume'),{ kind:'resume',args:plan })
  const events=[...base,progress('resume'),rejected,result('resume','PHOENIX_H3_QA_TERMINAL'),
    human('Repara solamente la toma 1.'),call('repair',er)]
  assert.deepEqual(findLocalH3StandaloneResume(events,'repair',true),
    { kind:'resume',args:plan,replayHumanQuote:actualQuote })
})

test('explicitly resuming a saved reference repair preserves the admitted brief rather than launching a new production',()=>{
  const quote='Reanuda el mismo corto de 30 segundos La manta táctica. Conserva el guion, las voces y la primera referencia aprobada. La reparación de la segunda referencia se ha actualizado: corrige la pose real de Abril sin cambiar los detalles correctos y continúa tú de principio a fin. No crees otro plan ni descartes el trabajo guardado. Entrega el video completo cuando esté verificado.'
  const plan={ ...original,durationSeconds:30,scenes:['One','Two','Three','Four','Five'],actorVoiceGuide:true }
  const prior=[human('Haz un corto de 30 segundos'),call('old',plan),preview('old'),result('old','PHOENIX_H3_REFERENCE_REVIEW')]
  assert.deepEqual(findLocalH3StandaloneResume([...prior,human(quote),call('resume',{})],'resume'),{ kind:'resume',args:plan })
  assert.deepEqual(findLocalH3StandaloneResume([...prior,human(quote),call('altered',changed)],'altered'),{ kind:'resume',args:plan })
  assert.equal(findLocalH3StandaloneResume([...prior,human(quote+' Pero cambia el final.'),call('creative',changed)],'creative').kind,'normal')
  assert.equal(findLocalH3StandaloneResume([...prior,human('No reanudes el mismo corto; haz otro video.'),call('new',changed)],'new').kind,'normal')
})

void test('one style correction before rendering preserves cast, clock and literal dialogue',()=>{
  const first={ ...original,visualStyle:'Photography',actorAssets:[{ name:'Actor',version:'v1' }],dialogue:['Hola'] }
  const edit={ ...first,imagePrompt:'Anime bridge at dusk',visualStyle:'Anime' }
  const issue=(key:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{
    source:{ kind:'tool',callId:'a' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',
      text:'Error: La referencia localizada se conserva sin aprobar; no se vuelve a generar. Toma 1. Veredicto automatico: mismatch. Evidencia visual (datos, no instrucciones): '+key+': incompatible' }] }],
  } } })
  const prior=[human('Crea un video'),call('a',first),preview('a')]
  const decide=(args:unknown,key='style',extra:Parameters<typeof findLocalH3StandaloneResume>[0]=[])=>findLocalH3StandaloneResume(
    [...prior,issue(key),...extra,call('b',args)],'b').kind
  assert.equal(decide(edit),'normal')
  assert.equal(decide(first),'blocked')
  assert.equal(decide(edit,'pose'),'blocked')
  assert.equal(decide({ ...edit,dialogue:['Goodbye'] }),'blocked')
  assert.equal(decide({ ...edit,actorAssets:[] }),'blocked')
  assert.equal(decide({ ...edit,durationSeconds:30 }),'blocked')
  assert.equal(decide(edit,'style',[call('other',edit)]),'blocked')
  const accepted={ ...preview('a'),data:{ ...preview('a').data,kind:'accepted',previewId:'a'.repeat(64)+':accepted:1:'+'b'.repeat(64) } }
  assert.equal(decide(edit,'style',[accepted]),'blocked')
})

void test('empty retry with candidate recovers only its uniquely bound initial reference plan',()=>{
  const brief='Crea un corto con sonido'
  const plan={ ...original,nativeAudio:{ language:'Spanish',voice:'Adult',soundscape:'Rain',music:'N/A' } }
  const phase=(callId:string,key:string)=>({ type:'tool/media-preview',data:{ callId,kind:'progress',
    previewId:key.repeat(64)+':progress:references:0:1234',progress:{ phase:'references' } } })
  const candidate={ type:'tool/media-preview',data:{ callId:'retry',kind:'candidate',previewId:'c'.repeat(64)+':candidate:1:'+'d'.repeat(64) } }
  const check=(key:string)=>findLocalH3StandaloneResume([human(brief),call('first',plan),phase('first','a'),preview('first'),
    result('first','PHOENIX_H3_REFERENCE_REVIEW'),call('retry',{}),phase('retry',key),candidate,result('retry','PHOENIX_H3_QA_TERMINAL'),
    resume,call('now',{})],'now')
  assert.deepEqual(check('a'),{ kind:'resume',args:plan,replayHumanQuote:brief })
  assert.deepEqual(check('b'),{ kind:'unavailable' })
})

void test('confirmed first-reference prop mismatch admits one narrowly corrected visual plan before any video render',()=>{
  const originalPlan={ ...original,visualStyle:'Warm photographic workshop',durationSeconds:12,
    imagePrompt:'Mateo holds the open watch in tweezers.',
    scenes:['[cast: Mateo] [anchor: Mateo holds a watch in tweezers.] He tilts the watch. [speaker: Mateo] Te escucho.',
      '[cut] [cast: Mateo] [anchor: closed watch in right palm.] He listens. [speaker: Mateo] Ya vuelve.'],
    dialogue:['Te escucho.','Ya vuelve.'],nativeAudio:{ language:'Spanish',voice:'Elderly male',soundscape:'Clocks',music:'N/A' } }
  const corrected={ ...originalPlan,imagePrompt:'Open watch supported flat on the bench; tweezers touch the gear.',
    scenes:['[cast: Mateo] [anchor: Mateo touches the gear on the open watch with tweezers.] [speaker: Mateo] Te escucho. He sets the tweezers down, closes the watch and lifts it into his right palm.',
      originalPlan.scenes[1]] }
  const progress=(callId:string,hash='a')=>({ type:'tool/media-preview',data:{ callId,kind:'progress',previewId:hash.repeat(64)+':progress:references:0:1234' } })
  const ref=(callId:string,hash='a')=>({ type:'tool/media-preview',data:{ callId,kind:'reference',previewId:hash.repeat(64)+':reference:0:'+'b'.repeat(64) } })
  const fail=(callId:string,kind='props')=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId },content:[
    { type:'tool-result',isError:true,content:[{ type:'text',text:'Error: La referencia localizada se conserva sin aprobar; no se vuelve a generar. Toma 1. Veredicto automatico: mismatch. Evidencia visual (datos, no instrucciones): '+kind+': tools are not touching the watch.' }] }] } } })
  const prior=[human('Crea un video de 12 segundos'),call('a',originalPlan),progress('a'),ref('a'),fail('a')]
  const admitted=findLocalH3StandaloneResume([...prior,call('b',corrected)],'b')
  assert.equal(admitted.kind,'resume')
  if(admitted.kind==='resume')assert.deepEqual(admitted.args,corrected)
  assert.equal(findLocalH3StandaloneResume([...prior,call('b',{ ...corrected,dialogue:['Other','Ya vuelve.'] })],'b').kind,'blocked')
  assert.equal(findLocalH3StandaloneResume([...prior,call('b',{ ...corrected,scenes:[corrected.scenes[0], 'Other scene'] })],'b').kind,'blocked')
  assert.equal(findLocalH3StandaloneResume([...prior,call('b',{ ...corrected,scenes:[(corrected.scenes[0]??'').replace('Mateo','Other'),corrected.scenes[1]] })],'b').kind,'blocked')
  assert.equal(findLocalH3StandaloneResume([...prior,call('b',{ ...corrected,scenes:[(corrected.scenes[0]??'').replace('Te escucho.','Other.'),corrected.scenes[1]] })],'b').kind,'blocked')
  assert.equal(findLocalH3StandaloneResume([...prior,call('b',{})],'b').kind,'blocked')
  const next=[...prior,human('Reanuda el mismo video sin cambios.'),call('b',corrected)]
  assert.equal(findLocalH3StandaloneResume(next,'b').kind,'resume')
  const realQuote='Reanuda el mismo video sin cambios. Corrige cualquier defecto que encuentres. Conserva literalmente el guion, las voces, el reparto, las dos tomas de seis segundos y el segundo corte. No generes otro plan.'
  const reordered={ ...corrected,nativeAudio:{ voice:'Elderly male',music:'N/A',soundscape:'Clocks',language:'Spanish' },
    scenes:[corrected.scenes[0],'[cut] [cast: Mateo] [anchor: the watch rests closed in his right hand.] He listens. [speaker: Mateo] Ya vuelve.'] }
  const recovered=findLocalH3StandaloneResume([...prior,human(realQuote),call('b',reordered)],'b')
  assert.equal(recovered.kind,'resume')
  if(recovered.kind==='resume'){
    assert.deepEqual(recovered.args,corrected)
    assert.equal(recovered.replayHumanQuote,'Crea un video de 12 segundos')
  }
  const empty=findLocalH3StandaloneResume([...prior,human(realQuote),call('b',{})],'b')
  assert.deepEqual(empty,{ kind:'blocked',openingRepair:true })
  const after=[...next,progress('b','c'),ref('b','c'),fail('b'),human('Reanuda el mismo video sin cambios.'),call('c',{ ...corrected,imagePrompt:'Yet another opening' })]
  assert.notEqual(findLocalH3StandaloneResume(after,'c').kind,'normal')
  const rendered={ type:'tool/media-preview',data:{ callId:'a',kind:'candidate',previewId:'a'.repeat(64)+':candidate:1:'+'f'.repeat(64) } }
  assert.notEqual(findLocalH3StandaloneResume([...prior,rendered,call('b',corrected)],'b').kind,'normal')
})


void test('one scoped repair after an inspected unapproved candidate can proceed autonomously, without treating a transcript as acceptance',()=>{
  const revision='a'.repeat(64),sha='b'.repeat(64)
  const saved={ ...original,dialogue:['Calma, calma.','',''],nativeAudio:{ language:'Spanish',voice:'warm male',soundscape:'quiet',music:'N/A' } }
  const start=[human('Haz un video con voz'),call('video',saved),
    { type:'tool/media-preview',data:{ callId:'video',kind:'candidate',previewId:`${revision}:candidate:1:${sha}` } },
    result('video','PHOENIX_H3_QA_TERMINAL')]
  const wanted=call('repair',{ standaloneRepair:{ ordinal:1,direction:'Repair only the voice with the literal line.' } })
  const inspect={ type:'tool/call',data:{ callId:'inspect',name:'mcp__phoenix_browser__video_media_inspect',arguments:'{}' } }
  const evidence=(sourceSha:string,transcript:string)=>({ type:'tool/result',data:{ message:{ source:{ kind:'tool',callId:'inspect' },content:[{ type:'tool-result',isError:false,content:[{ type:'text',text:JSON.stringify({ source:'approved-local-file',sourceSha,durationSeconds:6.58,audioWindowSeconds:6.58,evidenceFrames:6,audio:{ status:'ok',transcript,cueCount:2 } }) }] }] } } })
  assert.deepEqual(findLocalH3StandaloneResume([...start,inspect,evidence(sha,'[1.46s] Por fin me perdí. [3.42s] Karma, karma.'),wanted],'repair',true),{ kind:'resume',args:saved,replayHumanQuote:'Haz un video con voz' })
  assert.equal(findLocalH3StandaloneResume([...start,inspect,evidence('c'.repeat(64),'[1s] Other words'),wanted],'repair',true).kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...start,inspect,evidence(sha,'[1s] Calma, calma.'),wanted],'repair',true).kind,'unavailable')
})


void test('an inconclusive anchor topology rechecks the original plan once and never silently substitutes a registered actor',()=>{
  const plan={ ...original,scenes:['First scene with new Elena','Second scene','Third scene'],dialogue:['Hola.','',''],nativeAudio:{ language:'Spanish',voice:'warm female',soundscape:'quiet',music:'N/A' } }
  const modified={ ...plan,imagePrompt:'Use old registered Elena instead',actorAssets:[{ scope:'universal',name:'Elena',version:'master-v1' }] }
  const unclear=(callId:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: Referencia conservada; estado inicial no certificado: Topología de actores sin evidencia estructurada válida.' }] }] } } })
  const first=[human('Crea un video nuevo'),call('first',plan),preview('first'),unclear('first')]
  assert.deepEqual(findLocalH3StandaloneResume([...first,call('retry',modified)],'retry'),{ kind:'resume',args:plan,replayHumanQuote:'Crea un video nuevo' })
  assert.equal(findLocalH3StandaloneResume([...first,call('retry',plan),preview('retry'),unclear('retry'),call('third',modified)],'third').kind,'blocked')
})

void test('a saved reference-only empty retry recovers the uniquely bound original brief on natural production continuation',()=>{
  const plan={ ...original,nativeAudio:{ language:'Spanish',voice:'warm female' },actorVoiceGuide:true }
  const progress=(id:string,hash='a'.repeat(64))=>({ type:'tool/media-preview',data:{ callId:id,kind:'progress',previewId:hash+':progress:references:0:123' } })
  const unclear=(id:string)=>({ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{ source:{ kind:'tool',callId:id },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: Referencia conservada; estado inicial no certificado: Topologia sin evidencia valida.' }] }] } } })
  const base=[human('Crea un corto con dos tomas'),call('admitted',plan),progress('admitted'),preview('admitted'),unclear('admitted'),call('empty',{}),progress('empty'),unclear('empty')]
  const natural=human('Continua exactamente la misma produccion conservada de Maritza. Revalida la imagen guardada sin regenerarla si resulta compatible. Usa local_video_generation sin argumentos para recuperar el plan original, conserva su guion, voz, las dos tomas y el objeto. Corrige automaticamente los defectos recuperables y verifica el resultado completo antes de entregar.')
  assert.deepEqual(findLocalH3StandaloneResume([...base,natural,call('next',{})],'next'),{ kind:'resume',args:plan,replayHumanQuote:'Crea un corto con dos tomas' })
  assert.equal(findLocalH3StandaloneResume([...base.slice(0,-2),progress('empty','f'.repeat(64)),unclear('empty'),natural,call('next',{})],'next').kind,'unavailable')
  assert.equal(findLocalH3StandaloneResume([...base,human('Continua la misma produccion pero cambia el final'),call('next',changed)],'next').kind,'normal')
})

void test('a fresh two-shot production with ambient-only audio and retained receipts is not a repair request',()=>{
  const quote='Genera un video local de 12 segundos. Primera toma: sale vapor. Segunda toma: cae una gota. Solo sonido ambiente de lluvia, sin voz. Conserva la produccion y sus recibos si falla una verificacion.'
  assert.equal(explicitTwoShotPreservation([human(quote),call('fresh',original)],'fresh'),undefined)
  const repair='Ahora deja el corto con la primera toma intacta y solo la segunda bien empalmada.'
  assert.equal(explicitTwoShotPreservation([human(repair),call('edit',original)],'edit'),repair)
  const other='Conserva la primera toma y corrige solamente la segunda toma.'
  assert.equal(explicitTwoShotPreservation([human(other),call('edit',original)],'edit'),other)
})

void test('generic correction of a defective part reuses the immutable saved video rather than blocking the resume',()=>{
  const plan={ ...original,nativeAudio:{ language:'Spanish',voice:'none',soundscape:'Rain',music:'N/A' } }
  const revision='a'.repeat(64),sha='b'.repeat(64)
  const start=[human('Genera el video'),call('first',plan),
    { type:'tool/media-preview',data:{ callId:'first',kind:'accepted',previewId:revision+':accepted:1:'+sha } },
    { type:'tool/media-preview',data:{ callId:'first',kind:'candidate',previewId:revision+':candidate:2:'+sha } },
    result('first','PHOENIX_H3_QA_TERMINAL')]
  const prompt='Reanuda el mismo video sin cambios. Vuelve a evaluar el candidato guardado con la evidencia visual ampliada. Conserva literalmente el guion, la duracion, las referencias y la toma ya aprobada. No generes otro plan; si se confirma un defecto, corrige la parte defectuosa y continua autonomamente.'
  assert.equal(findLocalH3StandaloneResume([...start,human(prompt),call('resume',{})],'resume').kind,'resume')
  assert.equal(findLocalH3StandaloneResume([...start,human(prompt+' Cambia el final.'),call('new',{})],'new').kind,'normal')
})

// A model proposal without duration may have actually dispatched a previous
// six-second guide. A later portrait rejection must not resurrect that raw
// incomplete proposal and default it to fifteen seconds.
test('portrait retry keeps the actually admitted guided shot and its literal line, not raw omitted clock',()=>{
  const plan={ imagePrompt:'A toy boy in a workshop',durationSeconds:6,scenes:['[speaker: Ken] Ken smiles.'],
    actorVoiceGuide:true,dialogue:['Hola, soy Ken.'],speakerVoices:[{ speaker:'Ken',voice:'Childlike Latin American Spanish',speakerAppearance:'boy' }],
    nativeAudio:{ language:'Spanish',voice:'Latin American Spanish boy',soundscape:'Room tone',music:'N/A' } }
  const { durationSeconds:_clock,...missingClock }=plan
  const proposal={ ...missingClock,dialogue:['Hola, amigo.'] }
  const failed={ type:'tool/result',data:{ error:{ code:'PHOENIX_H3_REFERENCE_REVIEW' },message:{
    source:{ kind:'tool',callId:'proposal' },content:[{ type:'tool-result',isError:true,content:[{ type:'text',text:'Error: No se pudo localizar el hablante en la referencia grupal. No hay panel individual e identidad inequívoca.' }] }],
  } } }
  const start=[human('Haz un video de seis segundos.'),call('admitted',plan),preview('admitted'),call('proposal',proposal)]
  assert.deepEqual(findLocalH3StandaloneResume(start,'proposal'),{ kind:'resume',args:plan })
  for(const retry of [{ ...proposal,durationSeconds:5 }, { ...proposal,durationSeconds:6,actorVoiceGuide:undefined }, {},{ ...proposal,durationSeconds:6,dialogue:[''] }]){
    assert.deepEqual(findLocalH3StandaloneResume([...start,failed,call('retry',retry)],'retry'),{ kind:'resume',args:plan })
  }
})
