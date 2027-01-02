import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { sessionDispatch } from '../src/session-dispatch.ts'
import { createUserMessage } from '../../../llm/llm/src/message.ts'

const html='<html><body><h1>Bruma Café</h1><img alt="Café" src="data:image/png;base64,iVBORw0KGgo="></body></html>'
const call={ seq:1,type:'tool/call',data:{ name:'phoenix_canvas',callId:'canvas-fixture',arguments:'private-canary' } }
const result={ seq:2,type:'tool/result',sourceEventSeqs:[1],data:{ turn:1,
  message:{ source:{ kind:'tool',callId:'canvas-fixture' },content:[{ type:'tool-result',toolCallId:'canvas-fixture',isError:false,content:[] }] },
  meta:{ private:'metadata-canary',artifact:{ id:'phoenix-canvas:canvas-fixture',mime:'application/vnd.phoenix.website+html',title:'Bruma Café',data:html,executable:true } },
} }
const base={ workspace:'w',session:'s',deviceId:'d',requestId:'12345678' }
const id='sha256:'+createHash('sha256').update(html).digest('hex')
function fixture(rows:unknown[],visible=[2]){
  const agent={ id:'s',status:'idle',session:{ events:rows,surface:{ nodes:visible } } }
  return sessionDispatch('w',()=>agent as never,createUserMessage,async()=>{throw Error('artifact bytes must not use filesystem reader')})
}
const read={ ...base,command:{ kind:'session.read' as const } }
const fetch={ ...base,command:{ kind:'attachment.read' as const,id,offset:0 } }

void test('publishes only visible website receipt and fetches exact embedded HTML over existing attachment transport',async()=>{
  const run=fixture([call,result])
  const projection=await run(read)
  const snapshot=JSON.stringify(projection)
  assert.ok(snapshot.includes(id))
  assert.ok(snapshot.includes('application/vnd.phoenix.website+html'))
  assert.ok(!snapshot.includes('private-canary')&&!snapshot.includes('metadata-canary')&&!snapshot.includes('data:image'))
  const answer=await run(fetch)
  assert.equal((answer as { base64:string }).base64,Buffer.from(html).toString('base64'))
})
void test('hidden, errored, uncorrelated and foreign website artifacts cannot be read',async()=>{
  for (const [rows,visible] of [
    [[call,result],[]],
    [[call,{ ...result,data:{ ...result.data,error:true } }],[2]],
    [[{ ...call,data:{ ...call.data,name:'foreign-tool' } },result],[2]],
    [[call,{ ...result,sourceEventSeqs:[7] }],[2]],
    [[call,{ ...result,data:{ ...result.data,message:{ ...result.data.message,
      content:[{ ...result.data.message.content[0],toolCallId:'other' }] } } }],[2]],
    [[call,{ ...result,data:{ ...result.data,message:{ ...result.data.message,
      content:[{ ...result.data.message.content[0],isError:true }] } } }],[2]],
    [[call,{ ...result,data:{ ...result.data,meta:{ artifact:{ ...result.data.meta.artifact,id:'phoenix-canvas:other' } } } }],[2]],
    [[call,{ ...result,data:{ ...result.data,meta:{ artifact:{ ...result.data.meta.artifact,data:'x'.repeat(16*1024*1024+1) } } } }],[2]],
  ] as [unknown[],number[]][]){
    const run=fixture(rows,visible)
    const projection=JSON.stringify(await run(read))
    assert.ok(!projection.includes('website+html'))
    await assert.rejects(run(fetch))
  }
  await assert.rejects(fixture([call,result])({ ...fetch,session:'other' }))
  await assert.rejects(fixture([call,result])({ ...fetch,command:{ ...fetch.command,id:'sha256:'+'a'.repeat(64) } }))
})

void test('native website-preview tool and Canvas share standard HTML transport but keep exact artifact MIME',async()=>{
  for(const [name,prefix,mime] of [
    ['phoenix_website_preview','phoenix-website','application/vnd.phoenix.website+html'],
    ['phoenix_canvas','phoenix-canvas','application/vnd.phoenix.canvas+html'],
  ] as const){
    const rows=[{ ...call,data:{ ...call.data,name } },
      { ...result,data:{ ...result.data,meta:{ artifact:{ ...result.data.meta.artifact,id:prefix+':canvas-fixture',mime } } } }]
    const run=fixture(rows)
    const projection=JSON.stringify(await run(read))
    assert.ok(projection.includes(mime)&&projection.includes('"mediaType":"text/html"'))
    assert.equal((await run(fetch) as { mediaType:string }).mediaType,'text/html')
  }
})

void test('multi-chunk HTML stays content-addressed and hidden receipt is rejected even during a transfer',async()=>{
  const payload=html+'<p>'+('café '.repeat(120000))+'</p>'
  const artifact=Object.freeze({ ...result.data.meta.artifact,data:payload })
  const row=Object.freeze({ ...result,data:{ ...result.data,meta:{ artifact } } })
  const nodes=[2]
  const run=fixture([call,row],nodes)
  const attachmentId='sha256:'+createHash('sha256').update(payload).digest('hex')
  const command={ ...fetch.command,id:attachmentId }
  const parts:Buffer[]=[]
  let offset:number|null=0
  while(offset!==null){
    const piece=await run({ ...fetch,command:{ ...command,offset } }) as { base64:string;next:number|null }
    parts.push(Buffer.from(piece.base64,'base64'))
    offset=piece.next
  }
  assert.ok(parts.length>1)
  assert.equal(Buffer.concat(parts).toString('utf8'),payload)
  await run({ ...fetch,command })
  nodes.splice(0,nodes.length)
  await assert.rejects(run({ ...fetch,command:{ ...command,offset:256*1024 } }))
})

void test('notification cursor and private preview announce title, never embedded HTML or metadata',async()=>{
  const run=fixture([call,result,{ seq:3,type:'turn/end',data:{ turn:1,reason:{ kind:'completed' } } }])
  const cursor=await run({ ...read,command:{ kind:'session.read',notificationsOnly:true } })
  assert.deepEqual(cursor,{ status:'idle',latestNativeNoticeSeq:0,latestReplySeq:0,latestDeliverySeq:2 })
  const notice=await run({ ...read,command:{ kind:'session.read',notificationPreviewSeq:2 } })
  assert.deepEqual(notice,{ kind:'delivery',seq:2,preview:'Bruma Café' })
})
