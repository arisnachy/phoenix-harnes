import { test } from 'node:test'
import assert from 'node:assert/strict'
import { privateAddress, parseCommand, Pairings, type PersistedPairing, type PairingStore } from '../src/protocol.ts'
import { generateKeyPairSync, sign } from 'node:crypto'

void test('LAN only by default, explicit private overlay, no loopback or host ports', () => {
  for (const ip of ['192.168.1.20','10.0.1.9','172.31.4.1']) assert.ok(privateAddress(ip))
  for (const ip of ['127.0.0.1','0.0.0.0','8.8.8.8','169.254.1.2','172.32.1.1','100.72.0.1','10.01.2.3','::1']) assert.ok(!privateAddress(ip))
  assert.ok(privateAddress('100.72.0.1', true))
})

void test('rejects arbitrary control, extra fields and wrong scope', () => {
  for (const kind of ['shell.exec','dom.evaluate','screen.pointer','__proto__']) assert.throws(() => parseCommand({ kind }))
  assert.throws(() => parseCommand({ kind:'session.stop', path:'../files' }))
  assert.throws(() => parseCommand({ kind:'chat.send', text:'' }))
  assert.deepEqual(parseCommand({ kind:'session.stop' }), { kind:'session.stop' })
})

void test('typing pulse has no text, inherits existing confirmed chat.send scope, is fresh and replay protected',()=>{
  const now=100000
  const advanced:Array<{ counter:number;read:boolean }>=[]
  const store:PairingStore={
    load:()=>[],put:()=>{},advance:(_id,counter,_requestId,read)=>{advanced.push({ counter,read })},
    remove:()=>{},clear:()=>{},
  }
  const pairs=new Pairings(()=>now,store)
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const proof=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const connect=(actions:Parameters<Pairings['invite']>[2])=>{const token=pairs.invite('workspace','chat1',actions);const id=pairs.claim(token,pub,proof(token));pairs.confirm(id);return id}
  const writer=connect(['chat.send','session.read']),reader=connect(['session.read'])
  const body=(deviceId:string,counter:number,session='chat1',timestamp=now,command:unknown={ kind:'chat.activity' })=>JSON.stringify({ version:1,deviceId,workspace:'workspace',session,counter,timestamp,requestId:'typing-pulse-'+String(counter),command })
  const accept=(s:string)=>pairs.authorize(s,proof(s))
  assert.deepEqual(parseCommand({ kind:'chat.activity' }),{ kind:'chat.activity' })
  assert.throws(()=>parseCommand({ kind:'chat.activity',text:'private draft' }))
  assert.throws(()=>accept(body(reader,1)))
  assert.throws(()=>accept(body(writer,1,'other')))
  assert.throws(()=>accept(body(writer,1,'chat1',now-5000)))
  assert.equal(accept(body(writer,1)).command.kind,'chat.activity')
  assert.deepEqual(advanced.at(-1),{ counter:1,read:true })
  assert.throws(()=>accept(body(writer,1)))
  assert.equal(pairs.permits(writer,'workspace','chat1','chat.activity'),true)
  pairs.revoke(writer);assert.throws(()=>accept(body(writer,2)))
})

void test('short-lived pairing, signed session scope, replay and revocation', () => {
  let now = 100000
  const pairs = new Pairings(() => now)
  const keys = generateKeyPairSync('ec', { namedCurve:'prime256v1' })
  const pub = keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const proof = (s:string) => sign('sha256', Buffer.from(s), keys.privateKey).toString('base64')
  const invite = () => pairs.invite('workspace','chat1',['chat.send'])
  const old = invite()
  now += 61000
  assert.throws(() => pairs.claim(old,pub,proof(old)))
  const secret = invite()
  const id = pairs.claim(secret,pub,proof(secret))
  assert.throws(() => pairs.claim(secret,pub,proof(secret)))
  const body = (counter:number,session='chat1',kind='chat.send') => JSON.stringify({
    version:1,deviceId:id,workspace:'workspace',session,counter,timestamp:now,requestId:'request-'+String(counter),
    command: kind === 'chat.send' ? { kind,text:'Hola' } : { kind },
  })
  const accept = (s:string) => pairs.authorize(s,proof(s))
  assert.throws(() => accept(body(1)))
  now += 120000 // QR is consumed; confirmation remains available for five minutes.
  assert.equal(pairs.list().length, 1)
  assert.throws(() => accept(body(1)))
  pairs.confirm(id)
  assert.throws(() => pairs.authorize(body(1),proof(body(2))))
  assert.throws(() => accept(body(1,'chat2')))
  assert.throws(() => accept(body(1,'chat1','session.stop')))
  assert.equal(accept(body(1)).session,'chat1')
  assert.throws(() => accept(body(1)))
  pairs.revoke(id)
  assert.throws(() => accept(body(2)))
})


void test('unconfirmed device expires five minutes after claiming a still-valid invitation',()=>{
  let now=100000
  const pairs=new Pairings(()=>now)
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const invite=pairs.invite('workspace','chat1',['chat.send'])
  const id=pairs.claim(invite,pub,sign('sha256',Buffer.from(invite),keys.privateKey).toString('base64'))
  now+=299000; assert.equal(pairs.list().length,1)
  now+=1000; assert.deepEqual(pairs.list(),[]); assert.throws(()=>pairs.confirm(id))
})

void test('audio cursor must be a nonnegative integer, legacy devices remain supported',()=>{
  for(const expected of [-1,1.5,null,'0'])assert.throws(()=>parseCommand({ kind:'voice.next',expected }))
  for(const cmd of [{ kind:'voice.next' },{ kind:'voice.next',expected:0 }])assert.deepEqual(parseCommand(cmd),cmd)
})

void test('only confirmed deletion rotates a binding, lost receipts retry safely, old writes and foreign chats fail',async()=>{
  const pairs=new Pairings()
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const proof=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const token=pairs.invite('workspace','old',['chat.send','session.read'])
  const deviceId=pairs.claim(token,pub,proof(token))
  pairs.confirm(deviceId)
  let counter=0
  const send=(session:string,command:unknown={ kind:'session.read' })=>{
    const body=JSON.stringify({ version:1,deviceId,workspace:'workspace',session,counter:++counter,
      timestamp:Date.now(),requestId:'request-'+String(counter),command })
    return pairs.authorize(body,proof(body))
  }
  assert.equal(send('old').replacing,undefined)
  await assert.rejects(pairs.replace(deviceId,'old'))
  let launches=0
  const fresh=async()=>{launches++;return 'fresh'}
  assert.deepEqual(pairs.deleted('unrelated',fresh),[])
  assert.deepEqual(pairs.deleted('old',fresh),[deviceId])
  assert.deepEqual(pairs.deleted('old',fresh),[])
  assert.equal(send('old').replacing,true)
  const write={ kind:'chat.send',text:'hello' }
  assert.throws(()=>send('old',write))
  assert.throws(()=>send('other'))
  const next=()=>pairs.replace(deviceId,'old')
  assert.deepEqual(await Promise.all([next(),next()]),['fresh','fresh'])
  assert.equal(send('old').replacing,true)
  assert.equal(await next(),'fresh')
  assert.equal(launches,1)
  assert.throws(()=>send('old',write))
  assert.equal(send('fresh',write).session,'fresh')
  pairs.revoke(deviceId)
  await assert.rejects(next())
  assert.throws(()=>send('fresh'))
})

void test('image uploads reject files, unexpected paths, oversize and untrusted metadata',()=>{
  const jpeg=Buffer.concat([Buffer.from([255,216]),Buffer.alloc(40),Buffer.from([255,217])]).toString('base64url')
  const cmd={ kind:'chat.photo',text:'Describe',jpeg }
  assert.deepEqual(parseCommand(cmd),cmd)
  for(const bad of [{ path:'x' },{ text:' ' },{ jpeg:'abc' },{ jpeg:'A'.repeat(55000) },{ width:1 }]){
    assert.throws(()=>parseCommand({ ...cmd,...bad }))
  }
})


void test('confirmed pairing survives Host reconstruction without replay or new permissions', () => {
  const rows=new Map<string,PersistedPairing>()
  let fail=false
  const store:PairingStore={
    load:()=>[...rows.values()].map(row=>structuredClone(row)),
    put:(row)=>{if(fail)throw Error('disk unavailable');rows.set(row.id,structuredClone(row))},
    advance:(id,counter,requestId,read)=>{
      if(fail)throw Error('disk unavailable')
      const row=rows.get(id)
      if(!row||counter<=row.counter||row.requests.includes(requestId)||row.reads.includes(requestId))throw Error('replay')
      rows.set(id,{ ...row,counter,requests:read?row.requests:[...row.requests,requestId],reads:read?[...row.reads,requestId]:row.reads })
    },
    remove:(id)=>{rows.delete(id)},clear:()=>{rows.clear()},
  }
  let now=100000
  let pairs=new Pairings(()=>now,store)
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const signature=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const token=pairs.invite('workspace','chat1',['session.read','chat.send'])
  const id=pairs.claim(token,pub,signature(token))
  assert.equal(rows.size,0,'unconfirmed devices must not survive restart')
  pairs.confirm(id)
  const body=(counter:number,requestId:string,kind='chat.send')=>JSON.stringify({ version:1,deviceId:id,workspace:'workspace',session:'chat1',counter,timestamp:now,requestId,command:kind==='chat.send'?{ kind,text:'test' }:{ kind } })
  const accept=(raw:string)=>pairs.authorize(raw,signature(raw))
  const first=body(1,'request-01')
  accept(first)
  pairs=new Pairings(()=>now,store)
  assert.equal(pairs.list().length,1)
  assert.throws(()=>accept(first))
  assert.throws(()=>accept(body(2,'request-01')))
  assert.throws(()=>accept(body(3,'request-03','chat.photo')))
  fail=true
  assert.throws(()=>accept(body(2,'request-02')),'storage failure must deny dispatch')
  fail=false
  accept(body(2,'request-02'))
  pairs=new Pairings(()=>now,store)
  assert.throws(()=>accept(body(2,'request-02')))
  now+=365*86400000
  pairs=new Pairings(()=>now,store)
  assert.equal(pairs.list().length,1)
  accept(body(3,'request-03'))
  assert.throws(()=>accept(body(3,'request-03')))
  pairs=new Pairings(()=>now,store)
  pairs.revoke(id)
  assert.equal(rows.size,0)
  assert.equal(new Pairings(()=>now,store).list().length,0)
})

void test('a temporary phone grant still expires even after successful confirmation',()=>{
  let now=100000
  const pairs=new Pairings(()=>now)
  const k=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const token=pairs.invite('workspace','chat1',['session.read'])
  const id=pairs.claim(token,k.publicKey.export({ type:'spki',format:'der' }).toString('base64'),
    sign('sha256',Buffer.from(token),k.privateKey).toString('base64'))
  pairs.confirm(id)
  now+=86400001
  assert.equal(pairs.list().length,0)
})

void test('notices-only is a strict minimal option of the existing session.read action',()=>{
  assert.deepEqual(parseCommand({ kind:'session.read',noticesOnly:true }),{ kind:'session.read',noticesOnly:true })
  assert.deepEqual(parseCommand({ kind:'session.read' }),{ kind:'session.read' })
  for(const noticesOnly of [false,1,'true',null])assert.throws(()=>parseCommand({ kind:'session.read',noticesOnly }))
  assert.throws(()=>parseCommand({ kind:'session.read',noticesOnly:true,session:'foreign' }))
  assert.throws(()=>parseCommand({ kind:'session.stop',noticesOnly:true }))
})

void test('migration probes use a read-only exact offer and cannot smuggle a second command',()=>{
  const offer='a'.repeat(43)
  for(const field of ['routeProbe','routeAck']){
    assert.deepEqual(parseCommand({ kind:'session.read',[field]:offer }),{ kind:'session.read',[field]:offer })
    assert.throws(()=>parseCommand({ kind:'session.read',[field]:'wrong' }))
    assert.throws(()=>parseCommand({ kind:'session.read',[field]:offer,notificationsOnly:true }))
    assert.throws(()=>parseCommand({ kind:'chat.send',[field]:offer,text:'x' }))
  }
  assert.throws(()=>parseCommand({ kind:'session.read',routeProbe:offer,routeAck:offer }))
})

void test('retiring a route discards only unfinished invitations, not confirmed devices',()=>{
  const pairs=new Pairings()
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const proof=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const claim=()=>{const token=pairs.invite('workspace','chat1',['session.read']);return pairs.claim(token,pub,proof(token))}
  const confirmed=claim();pairs.confirm(confirmed)
  const pending=claim(),token=pairs.invite('workspace','chat1',['session.read'])
  pairs.discardUnconfirmed()
  assert.deepEqual(pairs.list().map(item=>item.id),[confirmed])
  assert.throws(()=>pairs.confirm(pending))
  assert.throws(()=>pairs.claim(token,pub,proof(token)))
})
