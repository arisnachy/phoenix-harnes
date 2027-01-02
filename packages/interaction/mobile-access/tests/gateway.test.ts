import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindAllowed, route, certificatePin } from '../src/gateway.ts'
import { Pairings } from '../src/protocol.ts'
import { generateKeyPairSync, sign } from 'node:crypto'
import { rootCertificates } from 'node:tls'

void test('no wildcard, stale, public, loopback or host listener', () => {
  for (const ip of ['0.0.0.0','8.8.8.8','127.0.0.1','10.0.0.4']) assert.throws(() => { bindAllowed(ip, 9443, ['10.0.0.3']) })
  for (const port of [3080, 80, 0, 70000]) assert.throws(() => { bindAllowed('10.0.0.3', port, ['10.0.0.3']) })
  bindAllowed('10.0.0.3', 9443, ['10.0.0.3'])
  assert.match(certificatePin(rootCertificates[0]!), /^[a-f0-9]{64}$/u)
})

void test('strict routes and signed dispatch only after local approval', async () => {
  const pairs = new Pairings()
  const token = pairs.invite('private','only',['session.read'])
  const keys = generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const proof = (s:string) => sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const publicKey = keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
  const call = (path:string, body:string, signature = proof(body)) =>
    route(pairs,path,body,signature,async req => ({ session:req.session }))
  for (const path of ['/api','/confirm','/../command','/command?x=1']) await assert.rejects(call(path,'{}'))
  const claim = JSON.stringify({ token,publicKey })
  const pending = await call('/pair',claim,proof(token)) as { deviceId:string }
  await assert.rejects(call('/pair',claim,proof(token)))
  const body = JSON.stringify({ version:1,deviceId:pending.deviceId,workspace:'private',session:'only',counter:1,
    timestamp:Date.now(),requestId:'request-1',command:{ kind:'session.read' } })
  await assert.rejects(call('/command',body))
  pairs.confirm(pending.deviceId)
  assert.deepEqual(await call('/command',body),{ session:'only' })
  await assert.rejects(call('/command',body))
})

void test('signed notices-only snapshot retains read scope, never carries bodies and rejects replay or revocation',async()=>{
  const { sessionDispatch }=await import('../src/session-dispatch.ts')
  const { createUserMessage }=await import('../../../llm/llm/src/message.ts')
  const pairs=new Pairings(),token=pairs.invite('private','only',['session.read'])
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const signBody=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const key=keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
  const agent={ id:'only',status:'idle',session:{ surface:{ nodes:[1,2] },events:[
    { seq:1,type:'assistant/message',surfaceOp:'append',data:{ verifiedNativeNotice:'native-reminder',
      message:{ source:{ kind:'model',provider:'phoenix-host',model:'native-reminder' },content:[{ type:'text',text:'synthetic secret' }] } } },
    { seq:2,type:'assistant/message',surfaceOp:'append',data:{ message:{ source:{ kind:'model',provider:'mock',model:'mock' },
      content:[{ type:'text',text:'not a notice' }] } } },
  ] } }
  const dispatch=sessionDispatch('private',()=>agent as never,createUserMessage)
  const device=pairs.claim(token,key,signBody(token))
  const body=(counter:number,session='only')=>JSON.stringify({ version:1,deviceId:device,workspace:'private',session,counter,
    timestamp:Date.now(),requestId:`notice-${counter}`,command:{ kind:'session.read',noticesOnly:true } })
  const request=(data:string)=>route(pairs,'/command',data,signBody(data),dispatch)
  await assert.rejects(request(body(1)))
  pairs.confirm(device)
  const first=body(1)
  assert.deepEqual(await request(first),{ status:'idle',latestNativeNoticeSeq:1 })
  await assert.rejects(request(first))
  await assert.rejects(request(body(2,'foreign')))
  pairs.revoke(device)
  await assert.rejects(request(body(2)))
})

void test('only a signed read through the new private listener proves or acknowledges a migration',async()=>{
  const pairs=new Pairings(),token=pairs.invite('private','only',['session.read'])
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const signBody=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const key=keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
  const device=pairs.claim(token,key,signBody(token))
  pairs.confirm(device)
  const offer='a'.repeat(43)
  let counter=0,dispatches=0
  const acknowledged:string[]=[]
  const dispatch=async()=>{dispatches++;return { status:'idle' }}
  const command=(field:string,value:string)=>{const sequence=++counter;return JSON.stringify({ version:1,deviceId:device,workspace:'private',
    session:'only',counter:sequence,timestamp:Date.now(),requestId:'migration-'+String(sequence),command:{ kind:'session.read',[field]:value } })}
  const migration={ offer,acknowledge:(id:string,receipt:string)=>{assert.equal(receipt,offer);acknowledged.push(id)} }
  const call=(body:string,options?:Parameters<typeof route>[5])=>route(pairs,'/command',body,signBody(body),dispatch,options)
  await assert.rejects(call(command('routeProbe',offer))) // Old route is never proof.
  await assert.rejects(call(command('routeAck','b'.repeat(43)),{ migration }))
  assert.deepEqual(await call(command('routeProbe',offer),{ migration }),{ routeVerified:offer })
  assert.deepEqual(acknowledged,[])
  assert.deepEqual(await call(command('routeAck',offer),{ migration }),{ routeAcknowledged:offer })
  assert.deepEqual(acknowledged,[device])
  assert.equal(dispatches,0)
  pairs.revoke(device)
  await assert.rejects(call(command('routeAck',offer),{ migration }))
})
void test('legacy route offers only the public candidate to confirmed full reads, never background notices',async()=>{
  const pairs=new Pairings(),token=pairs.invite('private','only',['session.read'])
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const signBody=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const key=keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
  const device=pairs.claim(token,key,signBody(token))
  let counter=0
  const offer={ address:'100.70.1.2',port:29443 as const,pin:'b'.repeat(64),overlay:true as const,transport:'embedded' as const,offer:'a'.repeat(43) }
  const full=(command:unknown)=>{const sequence=++counter;const body=JSON.stringify({ version:1,deviceId:device,workspace:'private',
    session:'only',counter:sequence,timestamp:Date.now(),requestId:'migration-offer-'+String(sequence),command })
  return route(pairs,'/command',body,signBody(body),async()=>({ status:'idle' }),{ offer:()=>offer })}
  await assert.rejects(full({ kind:'session.read' }))
  pairs.confirm(device)
  assert.deepEqual(await full({ kind:'session.read',notificationsOnly:true }),{ status:'idle' })
  assert.deepEqual(await full({ kind:'session.read' }),{ status:'idle',routeOffer:offer })
  assert.deepEqual(await full({ kind:'session.read',includeNotificationCursor:true }),{ status:'idle',routeOffer:offer })
  pairs.revoke(device)
  await assert.rejects(full({ kind:'session.read' }))
})

void test('copy pages include the whole public session in order without private blocks or hidden rows', async () => {
  const { sessionDispatch }=await import('../src/session-dispatch.ts')
  const { createUserMessage }=await import('../../../llm/llm/src/message.ts')
  const { parseCommand }=await import('../src/protocol.ts')
  const events=Array.from({ length:127 },(_,i)=>({
    seq:i+1,type:'assistant/message',surfaceOp:'append',data:{ message:{ source:{kind:'model',provider:'mock',model:'mock'},
      content:[{type:'reasoning',text:'private'},{type:'text',text:'public-'+String(i+1)}] } },
  }))
  const nodes=events.map(row=>row.seq).filter(seq=>seq!==30)
  const dispatch=sessionDispatch('private',()=>({id:'only',status:'idle',session:{surface:{nodes},events}}) as never,createUserMessage)
  const read=(copyBefore:number,session='only')=>dispatch({
    workspace:'private',session,command:parseCommand({kind:'session.read',copyBefore}),
  } as never)
  const seen:number[]=[]
  let cursor=0
  do {
    const page=await read(cursor) as { copyPage:{seq:number}[];copyBefore:number }
    assert.ok(page.copyPage.length<=25)
    assert.doesNotMatch(JSON.stringify(page),/private/u)
    seen.unshift(...page.copyPage.map(row=>row.seq))
    cursor=page.copyBefore
  }while(cursor&&seen.length<=127)
  assert.deepEqual(seen,nodes)
  await assert.rejects(read(0,'other'))
  assert.throws(()=>parseCommand({kind:'session.read',copyBefore:-1}))
  assert.throws(()=>parseCommand({kind:'session.read',copyBefore:1,notificationsOnly:true}))
})
