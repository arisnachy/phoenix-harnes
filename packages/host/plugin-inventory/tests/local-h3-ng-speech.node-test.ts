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
