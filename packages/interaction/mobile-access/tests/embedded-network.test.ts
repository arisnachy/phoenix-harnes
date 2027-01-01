import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,writeFile,mkdir,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,dirname,resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { EmbeddedNetworkManager, type EmbeddedNodeFactory } from '../src/embedded-network.ts'

void test('new install stays off, explicit setup persists node identity, restart recovers without another login',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-embedded-network-'))
  try{
    const runtime=join(dir,'runtime'),profile=join(dir,'profile')
    await mkdir(runtime);await mkdir(profile)
    const fixture=Buffer.from('fake helper fixture only')
    await writeFile(join(runtime,'phoenix-private-link.exe'),fixture)
    await writeFile(join(runtime,'private-link-runtime-v1.json'),JSON.stringify({ version:1,sha256:createHash('sha256').update(fixture).digest('hex') }))
    let starts=0,logins=0,closes=0;const names:string[]=[]
    const factory:EmbeddedNodeFactory=async (_p,_sha,stateDir,name)=>{
      names.push(name);assert.ok(stateDir.startsWith(profile))
      return { start:async()=>{starts++;return { state:'Running',ready:true,address:'100.70.1.2' }},status:async()=>({ state:'Running',ready:true,address:'100.70.1.2' }),beginLogin:async()=>{logins++;return { state:'Running',ready:true,address:'100.70.1.2' }},close:async()=>{closes++},isCurrent:a=>a==='100.70.1.2',attach:async()=>{},detach:()=>{} }
    }
    let m=await EmbeddedNetworkManager.open(profile,runtime,factory)
    assert.equal(m.enabled,false)
    assert.equal((await m.reconnect()).ready,false);assert.equal(starts,0)
    assert.equal((await m.enable()).ready,true);assert.equal(starts,1)
    assert.match(names[0]!,/^phoenix-desktop-[a-z0-9]+$/)
    await m.shutdown()
    m=await EmbeddedNetworkManager.open(profile,runtime,factory)
    assert.equal(m.enabled,true);assert.equal((await m.reconnect()).ready,true)
    assert.equal(names[0],names[1]);assert.equal(logins,0)
    await m.disable()
    assert.equal(m.enabled,false);assert.equal(closes,2)
    m=await EmbeddedNetworkManager.open(profile,runtime,factory)
    assert.equal((await m.reconnect()).ready,false);assert.equal(starts,2)
  }finally{if(dirname(resolve(dir))===resolve(tmpdir()))await rm(dir,{ recursive:true,force:true })}
})

void test('private relay is recovered with the same identity and loopback secret after helper failure',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-embedded-relay-recover-'))
  try{
    const runtime=join(dir,'runtime'),profile=join(dir,'profile')
    await mkdir(runtime);await mkdir(profile)
    const fixture=Buffer.from('fake helper fixture only')
    await writeFile(join(runtime,'phoenix-private-link.exe'),fixture)
    await writeFile(join(runtime,'private-link-runtime-v1.json'),JSON.stringify({ version:1,sha256:createHash('sha256').update(fixture).digest('hex') }))
    const attempts:Array<{ name:string;port:number;secret:string }>=[]
    const secret=Buffer.alloc(32,19)
    let instances=0,offline=false,failedRestore=false
    const factory:EmbeddedNodeFactory=async (_p,_s,_d,name)=>{
      const index=++instances
      const ready={ state:'Running',ready:true,address:'100.70.1.2' }
      return { start:async()=>ready,status:async()=>offline&&index===1?{ state:'Unavailable',ready:false }:ready,
        beginLogin:async()=>{throw Error('Must not reauthenticate')},close:async()=>{},isCurrent:a=>a===ready.address,
        attach:async(port,token)=>{attempts.push({ name,port,secret:token.toString('hex') });if(index===2&&!failedRestore){failedRestore=true;throw Error('Synthetic bridge fail')}},detach:()=>{} }
    }
    const m=await EmbeddedNetworkManager.open(profile,runtime,factory)
    await m.enable()
    await m.attach(25129,secret)
    offline=true
    assert.equal((await m.reconnect()).ready,false)
    await m.enable() // Explicit retry resets only backoff; same durable node is recovered.
    assert.equal(instances,2)
    assert.equal(attempts.length,2)
    assert.equal(m.isCurrent('100.70.1.2'),false)
    await m.reconnect()
    assert.equal(instances,2)
    assert.equal(attempts.length,3)
    assert.equal(m.isCurrent('100.70.1.2'),true)
    assert.deepEqual(attempts[2],attempts[0])
    assert.deepEqual(attempts[1],attempts[0])
    m.detach()
    await m.reconnect()
    assert.equal(attempts.length,3)
    await m.shutdown()
  }finally{if(dirname(resolve(dir))===resolve(tmpdir()))await rm(dir,{ recursive:true,force:true })}
})
