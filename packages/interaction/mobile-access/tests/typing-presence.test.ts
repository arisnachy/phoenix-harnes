import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MobileTypingPresence } from '../src/typing-presence.ts'
import { Pairings } from '../src/protocol.ts'
import { route } from '../src/gateway.ts'
import { generateKeyPairSync,sign } from 'node:crypto'

void test('signed phone typing wakes foreground priority without sending a chat message or retaining draft content',async()=>{
  let now=100000,monotonic=0,live=true
  const pairs=new Pairings(()=>now)
  const key=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const proof=(s:string)=>sign('sha256',Buffer.from(s),key.privateKey).toString('base64')
  const token=pairs.invite('workspace','chat1',['chat.send','session.read'])
  const device=pairs.claim(token,key.publicKey.export({ type:'spki',format:'der' }).toString('base64'),proof(token));pairs.confirm(device)
  const queue:string[]=[]
  const presence=new MobileTypingPresence(()=>monotonic)
  let counter=0
  async function pulse(timestamp=now,session='chat1',command:unknown={ kind:'chat.activity' }){
    const body=JSON.stringify({ version:1,deviceId:device,workspace:'workspace',session,counter:++counter,timestamp,requestId:'activity-'+String(counter),command })
    return route(pairs,'/command',body,proof(body),input=>Promise.resolve(presence.accept(input.deviceId,()=>live&&pairs.permits(input.deviceId,input.workspace,input.session,'chat.send'),()=>queue.push('typing'))))
  }
  assert.deepEqual(await pulse(),{ status:'activity' })
  assert.deepEqual(await pulse(),{ status:'ignored' })
  assert.deepEqual(queue,['typing'])
  monotonic+=3000;now+=3000
  await assert.rejects(pulse(now-5000))
  await assert.rejects(pulse(now,'other'))
  await assert.rejects(pulse(now,'chat1',{ kind:'chat.activity',draft:'secret' }))
  assert.deepEqual(await pulse(),{ status:'activity' })
  assert.deepEqual(queue,['typing','typing'])
  monotonic+=3000;live=false
  await assert.rejects(pulse())
  pairs.revoke(device);await assert.rejects(pulse())
  assert.deepEqual(queue,['typing','typing'])
})
