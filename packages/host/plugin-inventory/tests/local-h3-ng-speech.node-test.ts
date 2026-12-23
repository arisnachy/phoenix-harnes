import { resolveStrictH3Speech } from '../src/local-h3-dialogue.ts'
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
