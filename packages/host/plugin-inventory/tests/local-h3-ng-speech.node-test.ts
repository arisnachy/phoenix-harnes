import { resolveStrictH3Speech, independentH3WordTrace } from '../src/local-h3-dialogue.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alignNgShotSpeech, findNgVerifiedSeamGap, type NgSpeechTrace } from '../src/local-h3-ng-speech.ts'
const trace=(entries:readonly [string,number,number][]):NgSpeechTrace=>({ words:entries.map(([word,start,end])=>({ word,start,end })) })
const shots=[{ speaker:'Mira',line:'Buenas estrellas',firstFrame:0,lastExclusive:96 },{ speaker:'Mira',line:'Qué extraño',firstFrame:96,lastExclusive:192 }]
const a=trace([['Buenas',.4,.8],['estreras',.9,1.4],['Qué',4.3,4.7],['extraño',4.7,5.4]])
const b=trace([['Buenas',.3,.9],['estrellas',.9,1.5],['Qué',4.2,4.6],['extraño',4.6,5.5]])
test('wrong pronunciation does not conceal independent evidence of the next shot',()=>{
  const result=alignNgShotSpeech(shots,a,b,'Spanish')
  assert.equal(result[0],undefined)
  assert.deepEqual(result[1],{ speaker:'Mira',startFrame:104,endFrame:129,latestEndFrame:132 })
})
test('rejects a line crossing its planned shot or repeated ambiguously',()=>{
  const crossed=trace([['Qué',3.8,4.1],['extraño',4.1,4.8]])
  assert.equal(alignNgShotSpeech(shots,crossed,b,'Spanish')[1],undefined)
  const repeated=trace([['Qué',4.2,4.4],['extraño',4.4,4.8],['Qué',5,5.2],['extraño',5.2,5.7]])
  assert.equal(alignNgShotSpeech(shots,repeated,b,'Spanish')[1],undefined)
})
test('no audio, unidentified speaker or uncorroborated time cannot certify mouth samples',()=>{
  assert.equal(alignNgShotSpeech(shots,a,undefined,'Spanish')[1],undefined)
  assert.equal(alignNgShotSpeech([{ ...shots[1]!,speaker:'' }],a,b,'Spanish')[0],undefined)
})
test('repair requires both independent speech-free windows and 25ms guard',()=>{
  const a=trace([['last',4,4.42],['next',5.56,6]])
  const b=trace([['last',3,3.44],['next',4.78,5]])
  assert.deepEqual(findNgVerifiedSeamGap([107,108],a,b),[4.42,4.78])
  assert.equal(findNgVerifiedSeamGap([107,108],a,trace([['last',4,4.47],['next',5,6]])),undefined)
  assert.equal(findNgVerifiedSeamGap([107,109],a,b),undefined)
  assert.equal(findNgVerifiedSeamGap([107,108],a,undefined),undefined)
})

test('independent third exact reading resolves token splitting without guessing timestamps',()=>{
  const text='Gracias, don Ramos, hasta luego'
  const tiny={ text:'Gracias de un ramos hasta luego',bounds:{ start:5.72,end:7.56 },
    ...trace([['Gracias',5.72,5.9],['de',5.91,6],['un',6,6.1],['ramos',6.11,6.4],['hasta',6.5,6.8],['luego',7,7.56]]) }
  const large={ text:'Gracias Don Ramos, hasta luego',bounds:{ start:5.78,end:7.34 },
    ...trace([['Gracias',5.78,5.95],['Don',6,6.1],['Ramos',6.11,6.4],['hasta',6.5,6.8],['luego',7,7.34]]) }
  assert.equal(resolveStrictH3Speech(text,tiny,large,null,'Spanish').textVerified,false)
  assert.equal(resolveStrictH3Speech(text,tiny,large,'Gracias, don Ramos, hasta mañana','Spanish').textVerified,false)
  assert.deepEqual(resolveStrictH3Speech(text,tiny,large,text,'Spanish'),{ textVerified:true,bounds:{ start:5.72,end:7.56 } })
  const shot={ speaker:'Lucia',line:text,firstFrame:96,lastExclusive:192 }
  assert.equal(alignNgShotSpeech([shot],tiny,large,'Spanish')[0],undefined)
  assert.deepEqual(alignNgShotSpeech([shot],tiny,large,'Spanish',text)[0],
    { speaker:'Lucia',startFrame:139,endFrame:176,latestEndFrame:182,evidence:'independent-text-and-timed-endpoints' })
  assert.deepEqual(resolveStrictH3Speech(text,{ text:tiny.text,bounds:tiny.bounds },large,text,'Spanish'),{ textVerified:true })
  assert.equal(alignNgShotSpeech([shot],{},large,'Spanish',text)[0],undefined)
  assert.equal(alignNgShotSpeech([shot],tiny,large,'Spanish',text+' '+text)[0],undefined)
})

test('six-shot qualified clock permits independently matched late speech but ordinary 16s clock does not',()=>{
  const a=trace([['Hasta',21.1,21.4],['luego',21.5,22]])
  const last={ speaker:'Mira',line:'Hasta luego',firstFrame:481,lastExclusive:576 }
  assert.equal(alignNgShotSpeech([last],a,a,'Spanish')[0],undefined)
  assert.ok(alignNgShotSpeech([last],a,a,'Spanish',undefined,24)[0])
  const t={ text:'Hasta luego',bounds:{ start:21.1,end:22 },words:a.words??[] }
  assert.equal(resolveStrictH3Speech('Hasta luego',t,t,null,'Spanish').bounds,undefined)
  assert.deepEqual(resolveStrictH3Speech('Hasta luego',t,t,null,'Spanish',24).bounds,{ start:21.1,end:22 })
})

test('two exact real timed readers recover merged word and physical seam uncertainty without guessing',()=>{
  const a={ text:'Estudio? No, abrelo.',bounds:{ start:8.46,end:14.44 },words:[{ word:'Estudio?',start:8.46,end:9.86 },{ word:'No',start:11.98,end:13.38 },{ word:'abrelo',start:13.88,end:14.44 }] }
  const b={ text:'Es tuyo? No, ábrelo.',bounds:{ start:8.36,end:14.10 },words:[{ word:'Es',start:8.36,end:9.32 },{ word:'tuyo',start:9.32,end:9.66 },{ word:'No',start:12.18,end:13.14 },{ word:'ábrelo',start:13.32,end:14.10 }] }
  const third='Es tuyo, no, ábrelo.'
  const clock=[[' Es',8.96,9.20],[' tu',9.44,9.68],['y',9.68,9.92],['o',9.92,10.24],[',',10.24,10.56],[' no',12.96,13.28],[',',13.44,13.68],[' á',13.68,13.84],['br',13.84,14],['elo',14.16,14.48],['.',15.12,15.44]].map(([token,start,end])=>({ token:String(token),start:Number(start),end:Number(end) }))
  const expected='¿Es tuyo? No, ábrelo.'
  assert.deepEqual(independentH3WordTrace(third,clock,24)?.bounds,{ start:8.96,end:14.48 })
  assert.deepEqual(resolveStrictH3Speech(expected,a,b,third,'Spanish',24.5,clock),{ textVerified:true,bounds:{ start:8.36,end:14.48 } })
  const shots=[{ speaker:'Julia',line:'¿Es tuyo?',firstFrame:209,lastExclusive:294 },{ speaker:'Hombre',line:'No, ábrelo.',firstFrame:294,lastExclusive:396 }]
  assert.equal(alignNgShotSpeech(shots,a,b,'Spanish',third,24)[0],undefined)
  const current={ ...b,words:[...b.words.slice(0,2),{ word:'No',start:12.5,end:13.3 },{ word:'ábrelo',start:13.3,end:14.1 }] }
  const aligned=alignNgShotSpeech(shots,a,current,'Spanish',third,24,clock)
  assert.equal(aligned[0]?.evidence,'independent-exact-timed-pair')
  assert.equal(aligned[0]?.startFrame,216)
  assert.ok(aligned[1])
  assert.equal(independentH3WordTrace('No es tuyo',clock,24),undefined)
  assert.equal(independentH3WordTrace(third,[...clock.slice(0,1),{ token:'tu yo',start:9.44,end:10.24 }],24),undefined)
  assert.equal(alignNgShotSpeech([shots[0]!],a,b,'Spanish',third,24,clock.map(t=>({ ...t,start:t.start+2,end:t.end+2 })))[0],undefined)
  assert.equal(alignNgShotSpeech([{ ...shots[0]!,firstFrame:240 }],a,b,'Spanish',third,24,clock)[0],undefined)
})

test('strict master checks and aligns a Latin American spelling ambiguity only from three measured timelines',()=>{
  const line='Muchas gracias, mocita. Justo lo que necesitaba.'
  const heard=['Muchas','gracias','mosita','Justo','lo','que','necesitaba']
  const timing=heard.map((word,i)=>({ word,start:8+i*.5,end:8.4+i*.5 }))
  const first={ text:heard.join(' ').replace('mosita','mozita'),bounds:{ start:8,end:11.4 },words:timing.map(w=>({ ...w,word:w.word==='mosita'?'mozita':w.word })) }
  const second={ text:heard.join(' '),bounds:{ start:8,end:11.4 },words:timing }
  const clock=timing.map(w=>({ token:' '+w.word,start:w.start+.02,end:w.end+.02 }))
  const third=heard.join(' ')
  const shot={ speaker:'Senor',line,firstFrame:144,lastExclusive:302 }
  assert.deepEqual(resolveStrictH3Speech(line,first,second,third,'es-419',16,clock),{ textVerified:true,bounds:{ start:8,end:11.42 } })
  const result=alignNgShotSpeech([shot],first,second,'es-419',third,16,clock)[0]
  assert.ok(result);assert.equal(result.evidence,'independent-seseo-timed-triple')
  assert.equal(alignNgShotSpeech([shot],first,second,'es-ES',third,16,clock)[0],undefined)
  assert.equal(alignNgShotSpeech([shot],first,second,'es-419',third,16)[0],undefined)
  assert.equal(alignNgShotSpeech([{ ...shot,lastExclusive:270 }],first,second,'es-419',third,16,clock)[0],undefined)
})
