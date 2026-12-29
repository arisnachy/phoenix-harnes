import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mediaForSession, readMediaChunk } from '../src/media.ts'
test('only visible user/assistant or successful tool attachments may be read',async()=>{
  const data=Buffer.from('test-media'),id='sha256:'+createHash('sha256').update(data).digest('hex')
  const ref={ attachmentId:id,mediaType:'application/pdf',bytes:data.length,name:'test.pdf' }
  const rows=[
    { seq:1,type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'file',attachment:ref }] } },
    { seq:2,type:'user/message',data:{ source:{ kind:'plugin' },content:[{ type:'file',attachment:{ ...ref,attachmentId:'sha256:'+'b'.repeat(64) } }] } },
    { seq:3,type:'tool/result',data:{ error:true,message:{ content:[{ type:'tool-result',content:[{ type:'file',attachment:{ ...ref,attachmentId:'sha256:'+'c'.repeat(64) } }] }] } } },
  ]
  const media=mediaForSession(rows,new Set([1,2,3]))
  assert.deepEqual([...media.keys()],[id])
  assert.equal(mediaForSession(rows,new Set([2,3])).size,0)
  assert.equal((await readMediaChunk(media,id,0,async()=>data)).base64,data.toString('base64'))
  await assert.rejects(readMediaChunk(media,'../../secret',0,async()=>data))
  await assert.rejects(readMediaChunk(media,id,0,async()=>Buffer.from('wrong')))
  await assert.rejects(readMediaChunk(media,id,data.length,async()=>data))
})
