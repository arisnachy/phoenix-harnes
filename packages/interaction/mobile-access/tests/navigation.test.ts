import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { Pairings,parseCommand } from '../src/protocol.ts'
import { EncryptedPairingStore } from '../src/pairing-store.ts'

test('navigation is opt-in, cannot be invited, is scoped to the exact device and preserves prior read only',async()=>{
  const pairs=new Pairings()
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const publicKey=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
  const proof=(value:string)=>sign('sha256',Buffer.from(value),keys.privateKey).toString('base64')
  assert.throws(()=>pairs.invite('workspace','old',['session.read','session.list']))
  const token=pairs.invite('workspace','old',['session.read','chat.send'])
  const id=pairs.claim(token,publicKey,proof(token));pairs.confirm(id)
  const send=(counter:number,session:string,command:unknown)=>{
    const body=JSON.stringify({ version:1,deviceId:id,workspace:'workspace',session,counter,timestamp:Date.now(),requestId:`request-${counter}`,command })
    return pairs.authorize(body,proof(body))
  }
  assert.throws(()=>parseCommand({ kind:'session.open',target:'',path:'private' }))
  assert.throws(()=>send(1,'old',{ kind:'session.list' }))
  pairs.setNavigation(id,true)
  assert.equal(send(1,'old',{ kind:'session.list' }).command.kind,'session.list')
  assert.equal(send(2,'old',{ kind:'session.open',target:'other' }).command.kind,'session.open')
  assert.equal(await pairs.navigate(id,'old',{ target:'other',create:false },async()=>{}),'other')
  assert.equal(pairs.switched(id,'old'),true)
  assert.equal(send(3,'old',{ kind:'session.read' }).replacing,true)
  assert.throws(()=>send(4,'old',{ kind:'chat.send',text:'blocked' }))
  assert.equal(send(4,'other',{ kind:'chat.send',text:'allowed' }).command.kind,'chat.send')
  pairs.setNavigation(id,false)
  assert.throws(()=>send(5,'other',{ kind:'session.new' }))
  assert.equal(send(5,'other',{ kind:'session.read' }).command.kind,'session.read')
})

test('pending creation and signed transition survive reopen without new keys or new IDs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-mobile-nav-'))
  const file=join(dir,'pairings.sqlite'),key=randomBytes(32)
  let store=new EncryptedPairingStore(file,key)
  try{
    let pairs=new Pairings(Date.now,store)
    const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' }),pub=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
    const proof=(value:string)=>sign('sha256',Buffer.from(value),keys.privateKey).toString('base64')
    const token=pairs.invite('workspace','old',['session.read','chat.send']),id=pairs.claim(token,pub,proof(token));pairs.confirm(id)
    pairs.setNavigation(id,true)
    await assert.rejects(pairs.navigate(id,'old',{ target:'fresh',create:true },async()=>{throw Error('process interruption')}))
    store.close();store=new EncryptedPairingStore(file,key);pairs=new Pairings(Date.now,store)
    assert.equal(pairs.pendingNavigation(id,'old'),true)
    let seen='';assert.equal(await pairs.navigate(id,'old',undefined,async(target,create)=>{assert.equal(create,true);seen=target}),'fresh');assert.equal(seen,'fresh')
    store.close();store=new EncryptedPairingStore(file,key);pairs=new Pairings(Date.now,store)
    assert.equal(pairs.list()[0]?.id,id);assert.equal(pairs.list()[0]?.session,'fresh');assert.equal(pairs.switched(id,'old'),true)
    assert.deepEqual(store.load()[0]?.actions,['session.read','chat.send'])
    pairs.revoke(id);assert.equal(store.loadNavigation(id),undefined)
  }finally{store.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})
