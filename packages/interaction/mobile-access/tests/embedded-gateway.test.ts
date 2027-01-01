import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { connect as tlsConnect, checkServerIdentity } from 'node:tls'
import { once } from 'node:events'
import { generateKeyPairSync, sign } from 'node:crypto'
import { Pairings } from '../src/protocol.ts'
import { startMobileGateway } from '../src/gateway.ts'

void test('embedded gateway uses a private virtual address and only the authenticated relay can reach pinned HTTPS',async()=>{
  const address='100.70.1.2'
  const dir=await mkdtemp(join(tmpdir(),'phoenix-embedded-gateway-fixture-'))
  const certFile=join(dir,'cert.pem'),keyFile=join(dir,'key.pem')
  const exe=process.platform==='win32'?join(process.env.ProgramFiles??'C:/Program Files','Git','usr','bin','openssl.exe'):'openssl'
  try{
    execFileSync(exe,['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1','-keyout',keyFile,'-out',certFile,'-subj','/CN=PHOENIX Fixture','-addext','subjectAltName=IP:'+address],{ stdio:'ignore',windowsHide:true,timeout:15000 })
    const cert=await readFile(certFile,'utf8'),key=await readFile(keyFile,'utf8')
    const pairs=new Pairings(),token=pairs.invite('private','only',['session.read'])
    const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
    const proof=(s:string)=>sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
    const pub=keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
    const claim=pairs.claim(token,pub,proof(token))
    pairs.confirm(claim)
    let attachedPort=0,secret:Buffer|undefined,detached=false,dispatched=0
    const gateway=await startMobileGateway({ address,port:29443,overlay:true,cert,key,pairs,
      dispatch:async (input)=>{dispatched++;return { session:input.session }},
      embedded:{ isCurrent:peer=>peer===address&&!detached,
        attach:async (port,auth)=>{attachedPort=port;secret=Buffer.from(auth)},detach:()=>{detached=true} } })
    try{
      assert.ok(attachedPort>1024&&secret?.length===32)
      const raw=createConnection({ host:'127.0.0.1',port:attachedPort })
      await once(raw,'connect')
      raw.write(Buffer.concat([Buffer.from('PHX1'),secret!,Buffer.from([100,70,4,5])]))
      const socket=tlsConnect({ socket:raw,ca:cert,checkServerIdentity:(_,peer)=>checkServerIdentity(address,peer),minVersion:'TLSv1.3' })
      socket.setTimeout(3000,()=>socket.destroy(Error('TLS fixture timeout')))
      await once(socket,'secureConnect')
      const body=JSON.stringify({ version:1,deviceId:claim,workspace:'private',session:'only',counter:1,timestamp:Date.now(),requestId:'request-1',command:{ kind:'session.read' } })
      const rows:Buffer[]=[]
      socket.on('data',chunk=>rows.push(chunk))
      const ended=once(socket,'end')
      socket.write('POST /command HTTP/1.1\r\nHost: '+address+':29443\r\nContent-Type: application/json\r\nX-Phoenix-Signature: '+proof(body)+'\r\nContent-Length: '+Buffer.byteLength(body)+'\r\nConnection: close\r\n\r\n'+body)
      await ended
      assert.match(Buffer.concat(rows).toString('utf8'),/HTTP\/1\.1 200/)
      assert.match(Buffer.concat(rows).toString('utf8'),/"session":"only"/)
      assert.equal(dispatched,1)
    }finally{gateway.close();assert.equal(detached,true)}
  }finally{
    await unlink(certFile).catch(()=>{});await unlink(keyFile).catch(()=>{});await rmdir(dir).catch(()=>{})
  }
})
