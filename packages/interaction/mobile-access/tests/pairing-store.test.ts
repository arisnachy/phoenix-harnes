import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { Pairings } from '../src/protocol.ts'
import { EncryptedPairingStore } from '../src/pairing-store.ts'
import { openRememberedStore, rememberedOptIn, enableRemembered, disableRemembered } from '../src/remembered.ts'

test('durable encrypted store preserves exact grants and rejects request replay after reopening',()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-pairing-'))
  const key=randomBytes(32)
  let store:EncryptedPairingStore|undefined
  try {
    const file=join(dir,'pairs.sqlite')
    store=new EncryptedPairingStore(file,key)
    let pairs=new Pairings(Date.now,store)
    const k=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
    const proof=(text:string)=>sign('sha256',Buffer.from(text),k.privateKey).toString('base64')
    const token=pairs.invite('workspace','chat1',['session.read','chat.send'])
    const id=pairs.claim(token,k.publicKey.export({ type:'spki',format:'der' }).toString('base64'),proof(token))
    pairs.confirm(id)
    const body=(counter:number,requestId:string)=>JSON.stringify({ version:1,deviceId:id,workspace:'workspace',session:'chat1',
      counter,timestamp:Date.now(),requestId,command:{ kind:'chat.send',text:'hello' } })
    const raw=body(1,'request-01')
    pairs.authorize(raw,proof(raw))
    store.setGateway({ address:'192.168.1.30',overlay:false,cert:'synthetic-cert',key:'synthetic-private-key' })
    store.close();store=undefined
    assert.throws(()=>{const wrong=new EncryptedPairingStore(file,randomBytes(32));try{wrong.load()}finally{wrong.close()}})
    store=new EncryptedPairingStore(file,key)
    assert.deepEqual(store.gateway(),{ address:'192.168.1.30',overlay:false,cert:'synthetic-cert',key:'synthetic-private-key' })
    pairs=new Pairings(Date.now,store)
    assert.equal(pairs.list()[0]?.id,id)
    assert.throws(()=>pairs.authorize(raw,proof(raw)))
    const duplicate=body(2,'request-01')
    assert.throws(()=>pairs.authorize(duplicate,proof(duplicate)))
    const second=body(2,'request-02')
    pairs.authorize(second,proof(second))
    pairs.revoke(id)
    store.close();store=new EncryptedPairingStore(file,key)
    assert.equal(new Pairings(Date.now,store).list().length,0)
    store.clearGateway()
    assert.equal(store.gateway(),undefined)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})


test('Windows DPAPI opt-in store survives reopen without writing a clear certificate key', { skip:process.platform!=='win32' }, async()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-dpapi-pairing-'))
  let store:EncryptedPairingStore|undefined
  try {
    assert.equal(await openRememberedStore(dir),undefined)
    assert.equal(existsSync(join(dir,'remembered-v1')),false)
    store=await openRememberedStore(dir,true)
    assert.ok(store)
    const gateway={ address:'192.168.1.10',overlay:false,cert:'synthetic-certificate',key:'synthetic-private-key-never-clear' }
    store.setGateway(gateway);assert.equal(rememberedOptIn(dir),false);enableRemembered(dir);assert.equal(rememberedOptIn(dir),true)
    store.close();store=undefined
    const db=join(dir,'remembered-v1','pairings.sqlite')
    for(const file of [db,db+'-wal',join(dir,'remembered-v1','key.dpapi')])if(existsSync(file))
      assert.ok(!readFileSync(file).includes(Buffer.from(gateway.key)))
    store=await openRememberedStore(dir)
    assert.ok(store);assert.deepEqual(store.gateway(),gateway)
    disableRemembered(dir);assert.equal(rememberedOptIn(dir),false)
    store.clearGateway();store.close();store=await openRememberedStore(dir)
    assert.equal(store?.gateway(),undefined)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})

test('remembered phone authenticates after two independent Windows Host processes, without a new QR', { skip:process.platform!=='win32' }, async()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-cold-pairing-'))
  let store:EncryptedPairingStore|undefined
  try{
    store=await openRememberedStore(dir,true);assert.ok(store)
    const pairs=new Pairings(Date.now,store)
    const phone=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
    const proof=(text:string)=>sign('sha256',Buffer.from(text),phone.privateKey).toString('base64')
    const token=pairs.invite('workspace','chat1',['session.read'])
    const id=pairs.claim(token,phone.publicKey.export({ type:'spki',format:'der' }).toString('base64'),proof(token))
    pairs.confirm(id)
    store.setGateway({ address:'192.168.1.10',overlay:false,cert:'synthetic-cert',key:'synthetic-key' })
    enableRemembered(dir);pairs.suspend();store.close();store=undefined
    const protocol=new URL('../src/protocol.ts',import.meta.url).href
    const remembered=new URL('../src/remembered.ts',import.meta.url).href
    const program=`import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
      import {Pairings} from ${JSON.stringify(protocol)};
      import {openRememberedStore,rememberedOptIn} from ${JSON.stringify(remembered)};
      const p=JSON.parse(readFileSync(0,'utf8'));assert.ok(rememberedOptIn(p.dir));
      const store=await openRememberedStore(p.dir);assert.ok(store);const pairs=new Pairings(Date.now,store);
      assert.equal(pairs.list()[0].id,p.id);assert.equal(pairs.list()[0].confirmed,true);
      if(p.replay)assert.throws(()=>pairs.authorize(p.replay.raw,p.replay.signature));
      pairs.authorize(p.raw,p.signature);pairs.suspend();store.close();`
    const request=(counter:number)=>{const raw=JSON.stringify({ version:1,deviceId:id,workspace:'workspace',session:'chat1',counter,timestamp:Date.now(),requestId:`cold-request-${counter}`,command:{ kind:'session.read' } });return { raw,signature:proof(raw) }}
    const first=request(1)
    for(const [current,replay] of [[first,undefined],[request(2),first]] as const){
      const run=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',program],{
        input:JSON.stringify({ dir,id,...current,replay }),encoding:'utf8',timeout:20000,windowsHide:true })
      assert.equal(run.status,0,run.stderr||String(run.error??''))
    }
    store=await openRememberedStore(dir);assert.ok(store)
    const final=new Pairings(Date.now,store);final.revoke(id);final.suspend();store.close();store=undefined
    store=await openRememberedStore(dir);assert.ok(store);assert.equal(new Pairings(Date.now,store).list().length,0)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})

test('embedded gateway marker survives encrypted store reopen and cannot describe LAN',()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-embedded-gateway-'))
  const k=randomBytes(32),file=join(dir,'pairs.sqlite')
  let store:EncryptedPairingStore|undefined
  try{
    store=new EncryptedPairingStore(file,k)
    const embedded={ address:'100.70.1.2',overlay:true,cert:'fixture-cert',key:'fixture-key',transport:'embedded' as const }
    store.setGateway(embedded)
    store.close();store=new EncryptedPairingStore(file,k)
    assert.deepEqual(store.gateway(),embedded)
    assert.throws(()=>store!.setGateway({ ...embedded,address:'192.168.0.2' }))
    assert.deepEqual(store.gateway(),embedded)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})

test('embedded migration persists the old grant, requires same device and offer, and rejects stale routes',()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-route-migration-'))
  const k=randomBytes(32),file=join(dir,'pairs.sqlite')
  let store:EncryptedPairingStore|undefined
  try{
    store=new EncryptedPairingStore(file,k)
    const pairs=new Pairings(Date.now,store)
    const phone=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
    const proof=(raw:string)=>sign('sha256',Buffer.from(raw),phone.privateKey).toString('base64')
    const token=pairs.invite('workspace','chat1',['session.read'])
    const id=pairs.claim(token,phone.publicKey.export({ type:'spki',format:'der' }).toString('base64'),proof(token))
    pairs.confirm(id)
    const legacy={ address:'100.70.1.1',overlay:true,cert:'legacy-cert',key:'legacy-key' }
    const embedded={ address:'100.70.1.2',overlay:true,cert:'new-cert',key:'new-key',transport:'embedded' as const }
    store.setGateway(legacy)
    const pending=store.prepareMigration(embedded)
    assert.deepEqual(store.gateway(),legacy)
    assert.equal(pending.target.address,embedded.address)
    assert.deepEqual(pending.proven,[])
    assert.equal(store.prepareMigration(embedded).offer,pending.offer)
    assert.throws(()=>store!.prepareMigration({ ...embedded,address:'192.168.0.2' }))
    assert.throws(()=>store!.proveMigration('00000000-0000-0000-0000-000000000000',pending.offer))
    assert.throws(()=>store!.proveMigration(id,'wrong-offer'))
    store.close();store=new EncryptedPairingStore(file,k)
    assert.deepEqual(store.pendingMigration(),pending)
    assert.equal(new Pairings(Date.now,store).list()[0]?.id,id)
    store.proveMigration(id,pending.offer)
    assert.deepEqual(store.pendingMigration()?.proven,[id])
    assert.deepEqual(store.gateway(),legacy) // Never retire the old route merely on a probe.
    store.proveMigration(id,pending.offer)
    assert.deepEqual(store.pendingMigration()?.proven,[id])
    store.setGateway({ ...legacy,address:'100.70.1.9' })
    assert.equal(store.pendingMigration(),undefined)
    assert.equal(new Pairings(Date.now,store).list()[0]?.id,id)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})

test('migration ACK promotion is atomic and cannot omit another confirmed device',()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-migration-all-'))
  const key=randomBytes(32),file=join(dir,'pairings.sqlite')
  let store:EncryptedPairingStore|undefined
  try{
    store=new EncryptedPairingStore(file,key)
    const pairs=new Pairings(Date.now,store)
    const add=()=>{const phone=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
      const token=pairs.invite('workspace','chat1',['session.read'])
      const id=pairs.claim(token,phone.publicKey.export({ type:'spki',format:'der' }).toString('base64'),
        sign('sha256',Buffer.from(token),phone.privateKey).toString('base64'))
      pairs.confirm(id);return id}
    const one=add(),two=add()
    const legacy={ address:'100.70.1.1',overlay:true,cert:'legacy-cert',key:'legacy-key' }
    const embedded={ address:'100.70.1.2',overlay:true,cert:'new-cert',key:'new-key',transport:'embedded' as const }
    store.setGateway(legacy)
    const pending=store.prepareMigration(embedded)
    assert.equal(store.acknowledgeMigration(one,pending.offer,[one]),undefined)
    assert.deepEqual(store.gateway(),legacy)
    assert.deepEqual(store.pendingMigration()?.proven,[one])
    store.close();store=new EncryptedPairingStore(file,key)
    assert.deepEqual(store.acknowledgeMigration(two,pending.offer,[one,two]),embedded)
    assert.deepEqual(store.gateway(),embedded)
    assert.equal(store.pendingMigration(),undefined)
    store.close();store=new EncryptedPairingStore(file,key)
    assert.deepEqual(store.gateway(),embedded)
    assert.deepEqual(new Pairings(Date.now,store).list().map(row=>row.id).sort(),[one,two].sort())
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})
test('a remembered gateway with no confirmed phone can move without waiting for an impossible ACK',()=>{
  const dir=mkdtempSync(join(tmpdir(),'phoenix-empty-migration-'))
  let store:EncryptedPairingStore|undefined
  try{
    store=new EncryptedPairingStore(join(dir,'pairs.sqlite'),randomBytes(32))
    store.setGateway({ address:'100.70.1.1',overlay:true,cert:'legacy',key:'old' })
    const target={ address:'100.70.1.2',overlay:true,cert:'new',key:'new-key',transport:'embedded' as const }
    const pending=store.prepareMigration(target)
    assert.equal(store.completeMigrationIfReady('wrong-offer',[]),undefined)
    assert.deepEqual(store.completeMigrationIfReady(pending.offer,[]),target)
    assert.deepEqual(store.gateway(),target)
  }finally{store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))rmSync(dir,{ recursive:true,force:true })}
})
