import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp,readFile,rm } from 'node:fs/promises'
import { tmpdir,networkInterfaces } from 'node:os'
import { join,dirname,resolve } from 'node:path'
import { createConnection } from 'node:net'
import { connect as tlsConnect,checkServerIdentity } from 'node:tls'
import { once } from 'node:events'
import { createHash,generateKeyPairSync,randomBytes,sign,randomUUID } from 'node:crypto'
import { MobileAccess } from '../src/index.ts'
import { EncryptedPairingStore,type PendingGatewayMigration } from '../src/pairing-store.ts'
import { certificatePin,startMobileGateway,type EmbeddedGatewayBridge } from '../src/gateway.ts'
import { createUserMessage } from '../../../llm/llm/src/message.ts'

type FixtureTls={ address:string;overlay:true;cert:string;key:string }
async function certificate(dir:string,name:string,address:string):Promise<FixtureTls>{
  const certFile=join(dir,name+'.pem'),keyFile=join(dir,name+'.key')
  const exe=process.platform==='win32'?join(process.env.ProgramFiles??'C:/Program Files','Git','usr','bin','openssl.exe'):'openssl'
  execFileSync(exe,['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1','-keyout',keyFile,'-out',certFile,
    '-subj','/CN=PHOENIX QA','-addext','subjectAltName=IP:'+address],{ stdio:'ignore',windowsHide:true,timeout:15000 })
  return { address,overlay:true,cert:await readFile(certFile,'utf8'),key:await readFile(keyFile,'utf8') }
}
/** The relay is simulated. TLS, certificates, signed requests and storage use production code. */
function fixtureBridge(address:string){
  let port=0,secret:Buffer|undefined
  const bridge:EmbeddedGatewayBridge={
    isCurrent:peer=>peer===address,
    attach:async (p,auth)=>{assert.equal(port,0);port=p;secret=Buffer.from(auth)},
    detach:()=>{secret?.fill(0);secret=undefined;port=0},
  }
  const post=async(tls:FixtureTls,path:string,body:string,proof:string,pin=certificatePin(tls.cert))=>{
    assert.ok(port>1024&&secret?.length===32,'isolated relay attached')
    const raw=createConnection({ host:'127.0.0.1',port })
    await once(raw,'connect')
    raw.write(Buffer.concat([Buffer.from('PHX1'),secret,Buffer.from([100,70,4,5])]))
    const socket=tlsConnect({ socket:raw,ca:tls.cert,minVersion:'TLSv1.3',checkServerIdentity:(_,peer)=>{
      const actual=peer.fingerprint256.replaceAll(':','').toLowerCase()
      return actual!==pin?Error('Wrong pin'):checkServerIdentity(address,peer)
    } })
    socket.setTimeout(3000,()=>socket.destroy(Error('TLS fixture timeout')))
    await once(socket,'secureConnect')
    const rows:Buffer[]=[]
    socket.on('data',chunk=>rows.push(chunk))
    const ended=once(socket,'end')
    socket.write('POST '+path+' HTTP/1.1\r\nHost: '+address+':29443\r\nContent-Type: application/json\r\nX-Phoenix-Signature: '+proof+
      '\r\nContent-Length: '+Buffer.byteLength(body)+'\r\nConnection: close\r\n\r\n'+body)
    await ended
    const response=Buffer.concat(rows).toString('utf8')
    const status=Number(/^HTTP\/1\.1 (\d+) /u.exec(response)?.[1])
    const split=response.indexOf('\r\n\r\n'),headers=response.slice(0,split),payload=response.slice(split+4)
    if(status===403){
      assert.ok(payload==='{}'||(/^transfer-encoding: chunked$/imu.test(headers)&&payload==='2\r\n{}\r\n0\r\n\r\n'))
      return { status,result:{} as Record<string,unknown> }
    }
    return { status,result:JSON.parse(payload) as Record<string,unknown> }
  }
  return { bridge,post,attached:()=>port!==0 }
}
function phone(){
  const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  let count=0
  return { publicKey:keys.publicKey.export({ type:'spki',format:'der' }).toString('base64'),
    proof:(body:string)=>sign('sha256',Buffer.from(body),keys.privateKey).toString('base64'),
    body:(deviceId:string,command:Record<string,unknown>)=>JSON.stringify({ version:1,deviceId,workspace:'private',session:'chat1',
      counter:++count,timestamp:Date.now(),requestId:randomUUID(),command }) }
}
for(const cold of [false,true]){
  void test('signed dual route preserves both remembered grants '+(cold?'across cold restore':'during hot promotion'),async()=>{
    const dir=await mkdtemp(join(tmpdir(),'phoenix-dual-route-fixture-'))
    const key=randomBytes(32),file=join(dir,'store.sqlite')
    let store:EncryptedPairingStore|undefined,mobile:MobileAccess|undefined
    try{
      const old=await certificate(dir,'old','100.127.255.250'),next=await certificate(dir,'next','100.127.255.251')
      const assigned=Object.values(networkInterfaces()).flatMap(interfaces=>(interfaces??[]).map(item=>item.address))
      assert.ok(!assigned.includes(old.address)&&!assigned.includes(next.address))
      const oldRelay=fixtureBridge(old.address),newRelay=fixtureBridge(next.address)
      const factory:typeof startMobileGateway=options=>startMobileGateway({ ...options,embedded:options.embedded??oldRelay.bridge })
      const apk=Buffer.from('synthetic signed APK placeholder'),sha256=createHash('sha256').update(apk).digest('hex')
      const agent={ id:'chat1',status:'idle',session:{ events:[],surface:{ nodes:[] } } }
      const config={ enabled:true,workspace:'private',port:29443,apk,sha256,resolve:()=>agent as never,message:createUserMessage }
      store=new EncryptedPairingStore(file,key);store.setGateway(old)
      mobile=new MobileAccess(factory)
      await mobile.start({ ...config,...old,pairingStore:store })
      async function link(relay:ReturnType<typeof fixtureBridge>,tls:FixtureTls,p:ReturnType<typeof phone>){
        const invitation=await mobile!.invite('chat1',['session.read']),manual=JSON.parse(invitation.manual) as { token:string;address:string;transport?:string }
        assert.equal(manual.address,tls.address)
        const claim=JSON.stringify({ token:manual.token,publicKey:p.publicKey })
        const response=await relay.post(tls,'/pair',claim,p.proof(manual.token))
        assert.equal(response.status,200)
        const id=response.result.deviceId;assert.equal(typeof id,'string')
        mobile!.confirm(id as string);return id as string
      }
      const one=phone(),two=phone(),id1=await link(oldRelay,old,one),id2=await link(oldRelay,old,two)
      const pending=store.prepareMigration({ ...next,transport:'embedded' })
      const control=(state:PendingGatewayMigration)=>({ offer:state.offer,acknowledge:(id:string,offer:string)=>{
        const required=mobile!.status().devices.filter(row=>row.confirmed).map(row=>row.id)
        const promoted=store!.acknowledgeMigration(id,offer,required)
        if(promoted)mobile!.promoteEmbeddedMigration(offer)
      } })
      await mobile.addEmbeddedMigration({ ...next,bridge:newRelay.bridge,migration:control(pending) })
      async function request(relay:ReturnType<typeof fixtureBridge>,tls:FixtureTls,
        p:ReturnType<typeof phone>,id:string,command:Record<string,unknown>){
        const body=p.body(id,command)
        const result=await relay.post(tls,'/command',body,p.proof(body))
        return { ...result,body }
      }
      const firstRead=await request(oldRelay,old,one,id1,{ kind:'session.read',includeNotificationCursor:true })
      assert.equal(firstRead.status,200)
      assert.deepEqual(firstRead.result.routeOffer,{ address:next.address,port:29443,pin:certificatePin(next.cert),overlay:true,transport:'embedded',offer:pending.offer })
      assert.throws(()=>mobile!.invite('chat1',['session.read']))
      const oldProbe=await request(oldRelay,old,one,id1,{ kind:'session.read',routeProbe:pending.offer })
      assert.equal(oldProbe.status,403)
      const probeOne=await request(newRelay,next,one,id1,{ kind:'session.read',routeProbe:pending.offer })
      assert.equal(probeOne.status,200);assert.equal(probeOne.result.routeVerified,pending.offer)
      const replay=await oldRelay.post(old,'/command',probeOne.body,one.proof(probeOne.body))
      assert.equal(replay.status,403)
      assert.deepEqual(store.pendingMigration()?.proven,[])
      const ackOne=await request(newRelay,next,one,id1,{ kind:'session.read',routeAck:pending.offer })
      assert.equal(ackOne.status,200);assert.deepEqual(store.gateway(),old)
      assert.deepEqual(store.pendingMigration()?.proven,[id1])
      if(cold){
        mobile.suspend();assert.ok(!oldRelay.attached()&&!newRelay.attached())
        store.close();store=new EncryptedPairingStore(file,key)
        const recovered=store.pendingMigration();assert.ok(recovered)
        assert.deepEqual(recovered.proven,[id1])
        mobile=new MobileAccess(factory)
        await mobile.start({ ...config,...next,embedded:newRelay.bridge,migration:control(recovered),pairingStore:store })
        assert.ok(!oldRelay.attached())
      }
      const probeTwo=await request(newRelay,next,two,id2,{ kind:'session.read',routeProbe:pending.offer })
      assert.equal(probeTwo.status,200)
      const ackTwo=await request(newRelay,next,two,id2,{ kind:'session.read',routeAck:pending.offer })
      assert.equal(ackTwo.status,200)
      assert.deepEqual(store.gateway(),{ ...next,transport:'embedded' });assert.equal(store.pendingMigration(),undefined)
      assert.equal(mobile.status().transport,'embedded')
      assert.ok(!oldRelay.attached()&&newRelay.attached())
      const after=await request(newRelay,next,one,id1,{ kind:'session.read',includeNotificationCursor:true })
      assert.equal(after.status,200);assert.equal(after.result.routeMigrationComplete,true);assert.equal(after.result.routeOffer,undefined)
      assert.equal((await newRelay.post(next,'/command',after.body,one.proof(after.body))).status,403)
      const id3=await link(newRelay,next,phone())
      assert.ok(mobile.status().devices.some(row=>row.id===id3&&row.confirmed))
      mobile.suspend();store.close();store=new EncryptedPairingStore(file,key)
      mobile=new MobileAccess(factory)
      await mobile.start({ ...config,...next,embedded:newRelay.bridge,pairingStore:store })
      assert.deepEqual(mobile.status().devices.filter(row=>row.confirmed).map(row=>row.id).sort(),[id1,id2,id3].sort())
      assert.equal((await request(newRelay,next,two,id2,{ kind:'session.read' })).status,200)
    }finally{mobile?.suspend();store?.close();if(dirname(resolve(dir))===resolve(tmpdir()))await rm(dir,{ recursive:true,force:true })}
  })
}
