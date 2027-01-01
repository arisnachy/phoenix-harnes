import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MobileAccess } from '../src/index.ts'
import { certificatePin, route, type startMobileGateway } from '../src/gateway.ts'
import { createUserMessage } from '../../../llm/llm/src/message.ts'

void test('signed Mobile service localizes every read, opens/creates only owned chats and survives legacy scopes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'phoenix-mobile-navigation-service-'))
  const certFile=join(dir,'cert.pem'),keyFile=join(dir,'key.pem')
  const address='10.0.2.2'
  const exe=process.platform==='win32'?join(process.env.ProgramFiles??'C:/Program Files','Git','usr','bin','openssl.exe'):'openssl'
  let gateway:Parameters<typeof startMobileGateway>[0]|undefined
  const mobile=new MobileAccess(async (options)=>{gateway=options;return { fingerprint:certificatePin(options.cert),close:()=>{} }})
  try{
    execFileSync(exe,['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1','-keyout',keyFile,'-out',certFile,'-subj','/CN=PHOENIX QA','-addext','subjectAltName=IP:'+address],{ stdio:'ignore',windowsHide:true,timeout:15000 })
    const cert=await readFile(certFile,'utf8'),key=await readFile(keyFile,'utf8'),apk=Buffer.from('synthetic apk payload')
    let lang:'es'|'en'|'zh'|undefined='es',created=0
    const rows=[{ id:'owner-first',title:'Original title',updatedAt:1,running:false,blank:false },{ id:'owner-other',title:'Second original',updatedAt:2,running:false,blank:false }]
    await mobile.start({ enabled:true,workspace:'synthetic-owner',address,port:29529,overlay:false,cert,key,apk,sha256:createHash('sha256').update(apk).digest('hex'),
      readLocale:()=>lang,conversations:async()=>rows,
      createConversation:async(id,from)=>{assert.ok(rows.some(row=>row.id===from));if(!rows.some(row=>row.id===id)){created++;rows.push({ id,title:'',updatedAt:3,running:false,blank:true })}},
      resolve:id=>rows.some(row=>row.id===id)?{ id,status:'idle',options:{ provider:'fixture' },session:{ requestContext:()=>undefined,events:id==='owner-first'?[{ seq:1,type:'assistant/message',surfaceOp:'append',data:{ verifiedNativeNotice:'native-reminder',message:{ source:{ kind:'model',provider:'phoenix-host',model:'native-reminder' },content:[{ type:'text',text:'Original aviso' }] } } }]:[],surface:{ nodes:id==='owner-first'?[1]:[] } } } as never:undefined,
      message:createUserMessage })
    assert.ok(gateway)
    const opt=gateway
    const keys=generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
    const proof=(body:string)=>sign('sha256',Buffer.from(body),keys.privateKey).toString('base64')
    const publicKey=keys.publicKey.export({ type:'spki',format:'der' }).toString('base64')
    const invite=await mobile.invite('owner-first',['session.read'])
    const token=(JSON.parse(invite.manual) as { token:string }).token
    const paired=await route(opt.pairs,'/pair',JSON.stringify({ token,publicKey }),proof(token),opt.dispatch,opt.routes) as { deviceId:string }
    mobile.confirm(paired.deviceId)
    let counter=0
    const command=async(session:string,cmd:Record<string,unknown>)=>{
      const body=JSON.stringify({ version:1,deviceId:paired.deviceId,workspace:'synthetic-owner',session,counter:++counter,timestamp:Date.now(),requestId:randomUUID(),command:cmd })
      return await route(opt.pairs,'/command',body,proof(body),opt.dispatch,opt.routes) as Record<string,unknown>
    }
    const first=await command('owner-first',{ kind:'session.read' })
    assert.equal(first.localePreference,'es');assert.equal(first.navigationAvailable,false)
    await assert.rejects(command('owner-first',{ kind:'session.list' }))
    mobile.setNavigation(paired.deviceId,true)
    const list=await command('owner-first',{ kind:'session.list' })
    assert.deepEqual(list.conversations,rows);assert.equal('localePreference' in list,false)
    lang='en'
    assert.equal((await command('owner-first',{ kind:'session.read',noticesOnly:true })).localePreference,'en')
    lang='zh'
    assert.equal((await command('owner-first',{ kind:'session.read',notificationsOnly:true })).localePreference,'zh')
    const preview=await command('owner-first',{ kind:'session.read',notificationPreviewSeq:1 })
    assert.equal(preview.localePreference,'zh');assert.equal(preview.preview,'Original aviso')
    lang=undefined
    assert.equal((await command('owner-first',{ kind:'session.read' })).localePreference,null)
    await assert.rejects(command('owner-first',{ kind:'session.open',target:'unowned-chat' }))
    const opened=await command('owner-first',{ kind:'session.open',target:'owner-other' })
    assert.equal(opened.replacement,'owner-other');assert.equal(opened.switched,true)
    const previous=await command('owner-first',{ kind:'session.read' })
    assert.equal(previous.switched,true);assert.equal(previous.replacement,'owner-other')
    const newChat=await command('owner-other',{ kind:'session.new' })
    assert.equal(created,1);assert.equal(newChat.switched,true);assert.equal(typeof newChat.replacement,'string')
    const current=String(newChat.replacement)
    assert.equal((await command(current,{ kind:'session.read' })).navigationAvailable,true)
    mobile.setNavigation(paired.deviceId,false)
    await assert.rejects(command(current,{ kind:'session.list' }))
    assert.equal((await command(current,{ kind:'session.read' })).navigationAvailable,false)
  }finally{
    mobile.stop()
    await unlink(certFile).catch(()=>{})
    await unlink(keyFile).catch(()=>{})
    await rmdir(dir).catch(()=>{})
  }
})
