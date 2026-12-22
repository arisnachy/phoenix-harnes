import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findLocalH3StandaloneResume } from '../src/local-h3-standalone-resume.ts'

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
