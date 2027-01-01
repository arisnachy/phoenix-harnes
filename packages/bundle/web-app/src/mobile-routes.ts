import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, lstat, unlink, rmdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, networkInterfaces, tmpdir } from 'node:os'
import { dirname,isAbsolute,join,resolve } from 'node:path'
import { createRequire } from 'node:module'
import type { IncomingMessage,ServerResponse } from 'node:http'
import type { Context } from '@phoenix-ai/cordis'
import { MobileAccess, EmbeddedNetworkManager, LocalAsr, ResidentTts, privateAddress, publicReleaseQr, openRememberedStore,
  rememberedPairingAvailable, rememberedOptIn, enableRemembered, disableRemembered,
  type MobileMediaRef, type EncryptedPairingStore, type RememberedGateway, type PendingGatewayMigration } from '@phoenix-ai/dsh-mobile-access'
import { settingsNamespace } from '@phoenix-ai/dsh-settings'
import { SessionId } from '@phoenix-ai/dsh-session'
import { RpcId } from '@phoenix-ai/dsh-host-apiproxy'
import { AttachmentId } from '@phoenix-ai/dsh-attachment'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type {} from '@phoenix-ai/dsh-agent'
import type {} from '@phoenix-ai/dsh-host-webserver'
import { miniBrowserRequestAllowed,miniBrowserSingleHeader } from './mini-browser.ts'

const run=promisify(execFile)
const home=()=>process.env.PHOENIX_HOME?.trim()||join(homedir(),'.phoenix')
const profileDir=()=>join(home(),'mobile')
const runtimeDir=join(dirname(createRequire(import.meta.url).resolve('@phoenix-ai/dsh-mobile-access/package.json')),'runtime')
type Profile = { apkSha256:string; downloadCommit?:string; voice?:{ asrPython:string;asrModel:string;ttsPython:string;ttsModel:string } }

function record(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v)}
async function localProfile(directory=profileDir()):Promise<Profile>{
  const p=join(directory,'runtime-v1.json')
  const stat=await lstat(p)
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)throw Error()
  const value:unknown=JSON.parse((await readFile(p,'utf8')).replace(/^\uFEFF/u,''))
  if(!record(value)||typeof value.apkSha256!=='string'||!/^([a-f0-9]{64})$/u.test(value.apkSha256))throw Error()
  const downloadCommit=typeof value.downloadCommit==='string'&&/^[a-f0-9]{40}$/u.test(value.downloadCommit)?value.downloadCommit:undefined
  const receipt={ apkSha256:value.apkSha256,...(downloadCommit?{ downloadCommit }:{}) }
  if(!record(value.voice))return receipt
  const { asrPython,asrModel,ttsPython,ttsModel }=value.voice
  if(typeof asrPython!=='string'||typeof asrModel!=='string'||typeof ttsPython!=='string'||typeof ttsModel!=='string'
    || ![asrPython,asrModel,ttsPython,ttsModel].every(isAbsolute)
    || !/(?:^|[\\/])python(?:\.exe)?$/iu.test(asrPython)||!/(?:^|[\\/])python(?:\.exe)?$/iu.test(ttsPython)
    || !/\.onnx$/iu.test(ttsModel))return receipt
  for(const path of [asrPython,ttsPython,ttsModel]){
    const info=await lstat(path).catch(()=>undefined)
    if(!info?.isFile()||info.isSymbolicLink())return receipt
  }
  return { ...receipt,voice:{ asrPython,asrModel,ttsPython,ttsModel } }
}
/**
 * Return only private LAN interfaces and explicitly identified Tailscale overlay interfaces.
 * @param interfaces - current OS network interface inventory.
 * @returns addresses available for an owner-selected mobile listener.
 */
type MobileAddress={ address:string;overlay:boolean;transport?:'embedded' }
export function mobileAddresses(interfaces=networkInterfaces()):MobileAddress[]{
  return Object.entries(interfaces).flatMap(([name,list])=>(list??[])
    .filter(n=>n.family==='IPv4'&&!n.internal&&(privateAddress(n.address,false)
      ||(/^(?:tailscale(?: tunnel)?|tailscale0)$/iu.test(name)&&privateAddress(n.address,true))))
    .map(n=>({ address:n.address,overlay:!privateAddress(n.address,false) })))
}
/** Resume only the explicitly approved interface and a still-valid pinned certificate. */
export function rememberedInterface(gateway:RememberedGateway,addresses=mobileAddresses(),now=Date.now()):boolean{
  if(!addresses.some(item=>item.address===gateway.address&&item.overlay===gateway.overlay&&item.transport===gateway.transport))return false
  try{
    const cert=new X509Certificate(gateway.cert)
    return !!cert.checkIP(gateway.address)&&Date.parse(cert.validFrom)<=now&&now<Date.parse(cert.validTo)
  }catch{return false}
}
function owner(req:IncomingMessage,post:boolean):boolean{
  if(!miniBrowserRequestAllowed({ remoteAddress:req.socket.remoteAddress,host:req.headers.host,origin:req.headers.origin,
    marker:post?miniBrowserSingleHeader(req.headers['x-phoenix-mini-browser']):'1',fetchSite:req.headers['sec-fetch-site'] }))return false
  const host=req.headers.host
  return !post || typeof host==='string'&&(req.headers.origin==='http://'+host||req.headers.origin==='https://'+host)&&req.headers['content-type']==='application/json'
}
function json(res:ServerResponse,code:number,data:unknown){res.writeHead(code,{ 'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff' });res.end(JSON.stringify(data))}
async function body(req:IncomingMessage){let size=0;const parts:Buffer[]=[];for await(const c of req as AsyncIterable<Buffer>){size+=c.length;if(size>4096)throw Error();parts.push(c)}const value:unknown=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!record(value))throw Error();return value}

async function certificate(address:string,durable=false,embedded?:EmbeddedNetworkManager){
  if(embedded?(!embedded.isCurrent(address)||privateAddress(address,false)||!privateAddress(address,true))
    :!mobileAddresses().some(v=>v.address===address))throw Error()
  const exe=process.platform==='win32'?join(process.env.ProgramFiles||'C:\\Program Files','Git','usr','bin','openssl.exe'):'openssl'
  const dir=await mkdtemp(join(tmpdir(),'phoenix-mobile-tls-'))
  const cert=join(dir,'cert.pem'),key=join(dir,'key.pem')
  try{
    await run(exe,['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days',durable?'3650':'7','-keyout',key,'-out',cert,
      '-subj','/CN=PHOENIX Mobile','-addext','subjectAltName=IP:'+address],{ windowsHide:true,timeout:15000,maxBuffer:16384 })
    return { cert:await readFile(cert,'utf8'),key:await readFile(key,'utf8') }
  }finally{await unlink(cert).catch(()=>{});await unlink(key).catch(()=>{});await rmdir(dir).catch(()=>{})}
}

async function release(){
  const packaged=await localProfile(runtimeDir).catch(()=>undefined)
  const local=await localProfile().catch(()=>undefined)
  const profile=packaged ? { ...packaged,...(local?.voice?{ voice:local.voice }:{}) }:local
  if(!profile)throw Error()
  const path=join(packaged?runtimeDir:profileDir(),'PHOENIX-Mobile.apk')
  const stat=await lstat(path)
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<100||stat.size>32*1024*1024)throw Error()
  const apk=await readFile(path)
  if(createHash('sha256').update(apk).digest('hex')!==profile.apkSha256)throw Error()
  return { profile,apk }
}

function ownerPage(nonce:string):string{return '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
'<title>PHOENIX Mobile</title><style>body{font:16px system-ui;background:#faf8f4;color:#302820;max-width:720px;margin:40px auto;padding:0 20px}section{background:white;border:1px solid #ddd5c9;border-radius:20px;padding:22px;margin:16px 0}button,select{font:inherit;border-radius:12px;padding:11px 14px;margin:5px;border:1px solid #ded7cd}button{background:#ad4528;color:white;border:0;cursor:pointer}button:disabled{opacity:.5}img{max-width:100%;height:auto}pre{white-space:pre-wrap;word-break:break-word}small{color:#706861}</style>'+
'<h1>✦ PHOENIX Mobile</h1><p>Conecta este equipo con tu teléfono mediante una sesión privada. No se abre ningún puerto público.</p><section id="embeddedNetwork" hidden><h2>Conexión privada integrada</h2><p>PHOENIX incorpora el motor de Tailscale. No necesitas instalar una app adicional.</p><p id="embeddedState" role="status">Consultando estado.</p><button id="embeddedEnable">Activar red integrada</button><button id="embeddedCheck">Comprobar</button><button id="embeddedLogin">Autenticar</button><button id="embeddedDisable">Desactivar red integrada</button><a id="embeddedSignIn" hidden target="_blank" rel="noopener noreferrer">Abrir autenticación oficial</a><p><small>Usa la misma cuenta en Desktop y Mobile. El vínculo anterior permanece hasta verificar la nueva conexión.</small></p></section><section><h2>1 · Sesión e interfaz privada</h2><label>Conversación <select id="session"></select></label><br><label>Dirección <select id="address"></select></label><br><label><input id="remember" type="checkbox" checked> Recordar este dispositivo hasta revocar el acceso (también al reiniciar)</label><br><button id="start">Activar acceso privado</button><button id="stop">Desactivar</button><p id="status">Consultando estado…</p></section>'+
'<section><h2>2 · Instalar y vincular</h2><button id="download">QR de descarga</button><button id="pair">QR de vinculación</button><p><small>La descarga y la vinculación tienen códigos distintos. Verifica la huella y confirma el dispositivo en ambos lados.</small></p><img id="qr" hidden alt="Código QR temporal"><pre id="receipt"></pre></section><section><h2>3 · Dispositivos</h2><div id="devices"></div></section>'+
'<script nonce="'+nonce+'">'+
"const el=id=>document.getElementById(id);const query=new URLSearchParams(location.search);let priorActive=false,qrKind='';async function invoke(action,other={}){const r=await fetch('/phoenix-mobile/api',{method:'POST',headers:{'content-type':'application/json','x-phoenix-mini-browser':'1'},body:JSON.stringify({action,...other})});if(!r.ok)throw Error('No disponible. Comprueba perfil, sesión y permisos.');return r.json()}" +
"async function refresh(){try{const d=await invoke('status');updateEmbedded(d);if(d.migrationPending&&qrKind==='pair'){el('qr').hidden=true;el('receipt').textContent='';qrKind=''}el('status').textContent=d.active?(d.remembered?'Acceso privado activo · vínculo permanente':'Acceso privado activo · vínculo temporal'):d.remembered?'Recuperando el vínculo guardado':d.ready?'Disponible · no activado':'APK verificada y perfil local pendientes';for(const [id,values] of [['session',d.sessions],['address',d.addresses]]){const select=el(id),previous=select.value;select.replaceChildren();for(const v of values){const opt=document.createElement('option');opt.value=v.id||v.address;opt.textContent=v.label||v.address+(v.overlay?' · red privada':'');select.append(opt)}if([...select.options].some(o=>o.value===previous))select.value=previous;else if(id==='session'&&query.has('sessionId'))select.value=query.get('sessionId');else if(id==='address'&&values.some(v=>v.transport==='embedded'))select.value=values.find(v=>v.transport==='embedded').address}const box=el('devices');box.replaceChildren();for(const v of d.devices){const row=document.createElement('div');row.textContent=v.id.slice(0,8)+(v.confirmed?' · vinculado':' · pendiente');const b=document.createElement('button');b.disabled=!v.confirmed&&d.migrationPending===true;b.textContent=v.confirmed?'Revocar':'Confirmar';b.onclick=()=>act(v.confirmed?'revoke':'confirm',{id:v.id});row.append(b);if(v.confirmed){const navigation=document.createElement('button');navigation.textContent=v.navigation?'Desactivar conversaciones':'Permitir conversaciones';navigation.onclick=()=>{if(v.navigation||confirm('¿Permitir que este dispositivo vea, cree y cambie tus conversaciones de PHOENIX Desktop? No incluye agentes secundarios.'))act('navigation',{id:v.id,enabled:!v.navigation})};row.append(navigation)}box.append(row)}el('start').disabled=d.active||d.remembered||d.recoveryError||!d.ready;if(d.active)el('remember').checked=!!d.remembered;else if(priorActive)el('remember').checked=true;priorActive=d.active;el('remember').disabled=!d.rememberAvailable||d.active;el('stop').disabled=!d.active&&!d.remembered&&!d.recoveryError;el('pair').disabled=!d.active||d.migrationPending===true;el('download').disabled=!d.ready}catch(e){el('status').textContent=e.message}}" +
"async function act(action,other={}){try{const d=await invoke(action,other);if(d.qr){qrKind=action;el('qr').src=d.qr;el('qr').hidden=false;el('receipt').textContent=d.sha256?'SHA-256: '+d.sha256:d.manual||'Comprueba la huella en Android.'}else if(action==='stop'){el('qr').hidden=true;el('receipt').textContent=''}await refresh()}catch(e){el('status').textContent=e.message}}el('start').onclick=()=>{const persist=!el('remember').disabled&&el('remember').checked;if(confirm('Activar acceso privado solo en esta interfaz y conversación?'+(persist?' Hasta que revoques, se conservará la autorización y se reconectará al reiniciar.':'')))act('start',{session:el('session').value,address:el('address').value,remember:persist})};el('stop').onclick=()=>act('stop');el('pair').onclick=()=>act('pair',{session:el('session').value});el('download').onclick=()=>act('download');function updateEmbedded(d){const e=d.embedded;el('embeddedNetwork').hidden=!e?.available;if(!e?.available)return;el('embeddedState').textContent=d.migrationPending?'Migrando el vínculo existente…':e.ready?'Red integrada lista':e.enabled?'Pendiente de autenticación':'Desactivada';el('embeddedEnable').hidden=e.enabled;el('embeddedCheck').hidden=!e.enabled;el('embeddedLogin').hidden=!e.enabled||e.ready;el('embeddedDisable').hidden=!e.enabled;if(e.ready||!e.enabled){el('embeddedSignIn').hidden=true;el('embeddedSignIn').removeAttribute('href')}}function official(u){try{const v=new URL(u);return v.protocol==='https:'&&v.hostname==='login.tailscale.com'&&!v.port&&!v.username&&!v.password&&!v.hash&&v.pathname.startsWith('/a/')&&v.pathname.length>3?v.href:null}catch{return null}}async function embeddedAct(action){if(action==='embedded-enable'&&!confirm('¿Activar la red privada integrada? Tu vínculo actual se conserva.'))return;if(action==='embedded-disable'&&!confirm('¿Desactivar la red integrada? El vínculo guardado se conserva.'))return;try{const d=await invoke(action,{confirm:true});const url=official(d.loginUrl),link=el('embeddedSignIn');link.hidden=!url;if(url)link.href=url;else link.removeAttribute('href');if(d.ready&&!d.active&&!d.existingBinding)el('address').value='';await refresh()}catch(e){el('embeddedState').textContent=e.message}}el('embeddedEnable').onclick=()=>embeddedAct('embedded-enable');el('embeddedCheck').onclick=()=>embeddedAct('embedded-status');el('embeddedLogin').onclick=()=>embeddedAct('embedded-login');el('embeddedDisable').onclick=()=>embeddedAct('embedded-disable');refresh();setInterval(refresh,4000);</script>"}

/** Read only the public presentation preference from the Host-owned locale section.
 * @param ctx - The local Host context; the settings service is optional.
 * @returns An explicit shipped language, or undefined to follow device settings.
 */
export function readMobileLocalePreference(ctx:Context):'es'|'en'|'zh'|undefined{
  const section=ctx.get('settings')?.get(settingsNamespace('locale')) as { preference?:unknown }|undefined
  const value=section?.preference
  return value==='es'||value==='en'||value==='zh'?value:undefined
}

/** Loopback-only owner controls; on boot resume only previously opted-in private access. */
export function registerMobileRoutes(ctx:Context):void{
  if(ctx.webServer.host!=='127.0.0.1')return
  const mobile=new MobileAccess()
  // Read the durable opt-in and verify the packaged helper without activating it.
  const embeddedManager=EmbeddedNetworkManager.open(profileDir(),runtimeDir).catch(()=>undefined)
  async function embeddedStatus(){
    const manager=await embeddedManager
    const snapshot=manager?.snapshot()
    return { available:manager?.available===true,enabled:manager?.enabled===true,ready:snapshot?.ready===true,state:snapshot?.state??'Unavailable' }
  }
  async function availableAddresses():Promise<MobileAddress[]>{
    const legacy=mobileAddresses(),manager=await embeddedManager
    const state=manager?.snapshot()
    if(state?.ready&&state.address&&manager?.isCurrent(state.address)&&!legacy.some(x=>x.address===state.address))
      return [...legacy,{ address:state.address,overlay:true,transport:'embedded' }]
    return legacy
  }
  async function refreshEmbedded(){
    const manager=await embeddedManager
    if(manager?.enabled){await manager.reconnect();await ensureMigration().catch(()=>{})}
  }
  ctx.on('session/durably-deleted',(id,createEmpty)=>{mobile.deleted(id,createEmpty)})
  const resolveAgent=(id:string)=>ctx.agents.get(SessionId(id))
  const resumeAgent=async(id:string):Promise<void>=>{
    const lookup=ctx.get('typert')?.lookups.get('agent')
    if(!lookup)throw Error('Session resolver unavailable')
    await lookup.resolve(SessionId(id))
    if(!resolveAgent(id))throw Error('Session unavailable')
  }
  const trustedRead=async(ref:MobileMediaRef)=>{
    const common={ attachmentId:AttachmentId(ref.attachmentId),bytes:ref.bytes,name:ref.name,mediaType:ref.mediaType }
    if(ref.width&&ref.height&&['image/png','image/jpeg','image/webp','image/gif'].includes(ref.mediaType)){
      const stored=await ctx.attachments.readImage({ ...common,mediaType:ref.mediaType as 'image/png'|'image/jpeg'|'image/webp'|'image/gif',width:ref.width,height:ref.height })
      return stored.data
    }
    return (await ctx.attachments.readFile(common)).data
  }
  let store:EncryptedPairingStore|undefined
  let remembered:RememberedGateway|undefined
  let restoreInFlight:Promise<void>|undefined
  let recoveryError=false
  let disposed=false
  let disabled=false
  let migrating:Promise<void>|undefined
  // Owner stop/disposal and migration may change while an awaited operation is pending.
  const stopping=():boolean=>disposed||disabled
  const currentMigration=():Promise<void>|undefined=>migrating
  function migrationControl(pending:PendingGatewayMigration,persist:EncryptedPairingStore){
    return { offer:pending.offer,acknowledge:(device:string,offer:string)=>{
      if(store!==persist||disabled||disposed)throw Error('Migration stopped')
      const current=persist.gateway()
      // An ACK may be repeated after promotion but before the old listener closes.
      if(current?.transport==='embedded'&&current.address===pending.target.address&&current.cert===pending.target.cert)return
      const confirmed=mobile.status().devices.filter(item=>item.confirmed).map(item=>item.id)
      const promoted=persist.acknowledgeMigration(device,offer,confirmed)
      if(promoted){remembered=promoted;mobile.promoteEmbeddedMigration(offer)}
    } }
  }
  function promoteIfComplete(pending:PendingGatewayMigration,persist:EncryptedPairingStore){
    if(disposed||disabled||store!==persist)return
    const required=mobile.status().devices.filter(item=>item.confirmed).map(item=>item.id)
    const completed=persist.completeMigrationIfReady(pending.offer,required)
    if(completed){remembered=completed;mobile.promoteEmbeddedMigration(pending.offer)}
  }
  async function ensureMigration():Promise<void>{
    const existing=currentMigration()
    if(existing)return existing
    const persist=store,source=remembered
    if(stopping()||!persist||!source||source.transport==='embedded'||!mobile.status().active||mobile.status().transport==='embedded')return
    const canMigrate=():boolean=>!stopping()&&store===persist&&remembered===source
    const manager=await embeddedManager
    const address=manager?.snapshot().address
    if(!manager?.enabled||!address||!manager.isCurrent(address)||source.address===address)return
    const ongoing=currentMigration()
    if(ongoing)return ongoing
    migrating=(async()=>{
      if(!canMigrate())return
      let pending=persist.pendingMigration()
      if(!pending){
        const tls=await certificate(address,true,manager)
        if(!canMigrate()||!manager.isCurrent(address))return
        pending=persist.prepareMigration({ address,overlay:true,transport:'embedded',...tls })
      }
      if(pending.target.address!==address||!manager.isCurrent(address))return
      await mobile.addEmbeddedMigration({ address,cert:pending.target.cert,key:pending.target.key,bridge:manager,
        migration:migrationControl(pending,persist) })
      promoteIfComplete(pending,persist)
    })().finally(()=>{migrating=undefined})
    return migrating
  }
  async function startGateway(selected:MobileAddress,tls:{ cert:string;key:string },
    persist?:EncryptedPairingStore,embedded?:EmbeddedNetworkManager,migration?:PendingGatewayMigration,
    canStart:()=>boolean=()=>true):Promise<boolean>{
    if(!canStart())return false
    const { profile,apk }=await release()
    // Do not reopen a private listener if the owner stopped or disposed while checking the APK.
    if(!canStart())return false
    const local=profile.voice
    const asr=local?new LocalAsr(local.asrPython,['-I',resolve(runtimeDir,'local-asr.py'),local.asrModel]):undefined
    const tts=local?new ResidentTts(local.ttsPython,['-I',resolve(runtimeDir,'local-piper.py'),local.ttsModel]):undefined
    try{
      await mobile.start({ enabled:true,workspace:'phoenix-desktop',address:selected.address,port:29443,overlay:selected.overlay,
        ...tls,apk,sha256:profile.apkSha256,...(embedded?{ embedded }:{}),
        ...(migration&&persist?{ migration:migrationControl(migration,persist) }:{}),
        resolve:resolveAgent,resume:resumeAgent,message:createUserMessage,readMedia:trustedRead,
        conversations:async()=>{
          const proxy=ctx.get('apiProxy');if(!proxy)throw Error('Session list unavailable')
          const reply=await proxy.sessions.list({ rpcId:RpcId(randomUUID()),payload:{} })
          if(!reply.result.ok)throw Error('Session list unavailable')
          return reply.result.value.items.filter(item=>item.origin!=='subagent').map((item)=>{
            const values=item.projections?.values as Record<string,unknown>|undefined
            const title=values?.title
            return { id:item.sessionId,title:typeof title==='string'?title.slice(0,180):'',updatedAt:item.updatedAt,running:item.running,blank:item.blank }
          })
        },
        createConversation:async(id,from)=>{
          const proxy=ctx.get('apiProxy');if(!proxy)throw Error('Session creation unavailable')
          const list=await proxy.sessions.list({ rpcId:RpcId(randomUUID()),payload:{} })
          if(!list.result.ok)throw Error('Session list unavailable')
          const current=list.result.value.items.find(item=>item.sessionId===from&&item.origin!=='subagent')
          const existing=list.result.value.items.find(item=>item.sessionId===id)
          if(existing){if(existing.origin==='subagent')throw Error('Session unavailable');return}
          if(!current)throw Error('Session unavailable')
          const reply=await proxy.sessions.create({ rpcId:RpcId(randomUUID()),payload:{ sessionId:SessionId(id),
            ...(current.cwd?{ cwd:current.cwd }:{}),...(current.agentPreset?{ agentPreset:current.agentPreset }:{}) } })
          if(!reply.result.ok||reply.result.value.sessionId!==id)throw Error('Session creation unavailable')
        },
        readLocale:()=>readMobileLocalePreference(ctx),
        ...(persist?{ pairingStore:persist }:{}),
        savePhoto:bytes=>ctx.attachments.saveImage({ data:bytes,mediaType:'image/jpeg' }),
        saveNote:bytes=>ctx.attachments.saveFile({ data:bytes,mediaType:'audio/wav',name:'Nota de voz.wav' }),
        notifyActivity:(mode)=>{ ctx.emit('phoenix/user-activity',{ mode }) },
        ...(asr&&tts?{ recognize:asr.recognize,synthesize:tts.synthesize,prepareVoice:()=>{asr.warm();tts.warm()},
          closeVoice:()=>{asr.close();tts.close()} }:{}) })
    }catch(error){asr?.close();tts?.close();throw error}
    return true
  }
  async function restore():Promise<void>{
    if(stopping()||mobile.status().active||!rememberedOptIn(profileDir()))return
    if(!store){
      store=await openRememberedStore(profileDir())
      if(!store)throw Error('Saved mobile store unavailable')
      remembered=store.gateway()
      if(!remembered)throw Error('Saved mobile gateway unavailable')
    }
    const persist=store,source=remembered
    if(!source||stopping())return
    const canRestore=():boolean=>!stopping()&&store===persist&&remembered===source
    const manager=source.transport==='embedded'?await embeddedManager:undefined
    if(!canRestore()||(source.transport==='embedded'&&!manager?.enabled))return
    if(manager)await manager.reconnect()
    if(!canRestore())return
    const addresses=await availableAddresses()
    if(!canRestore())return
    let started=false
    if(rememberedInterface(source,addresses)){
      started=await startGateway(source,source,persist,manager,undefined,canRestore)
      if(started&&!source.transport&&canRestore())await ensureMigration().catch(()=>{})
    }else if(source.transport===undefined){
      // A phone which already proved the embedded route can recover even if
      // the system Tailscale interface is unavailable during a reboot.
      const pending=persist.pendingMigration(),privateManager=await embeddedManager
      if(!canRestore()||!pending||!privateManager?.enabled||!privateManager.isCurrent(pending.target.address)
        ||!rememberedInterface(pending.target,addresses))return
      started=await startGateway(pending.target,pending.target,persist,privateManager,pending,canRestore)
      if(started)promoteIfComplete(pending,persist)
    }
    if(!started)return
    recoveryError=false
    if(stopping())mobile.suspend()
  }
  function scheduleRestore(){
    if(restoreInFlight||disposed||disabled||mobile.status().active)return
    restoreInFlight=restore().catch(()=>{
      recoveryError=true
      mobile.suspend()
      store?.close()
      store=undefined
    }).finally(()=>{restoreInFlight=undefined})
  }
  const dispose=ctx.webServer.register({ kind:'prefix',path:'/phoenix-mobile',handler:async(req,res)=>{
    try{
      if(req.method==='GET'&&new URL(req.url??'/','http://localhost').pathname==='/phoenix-mobile'&&owner(req,false)){
        const nonce=randomBytes(18).toString('base64')
        res.writeHead(200,{ 'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; frame-ancestors 'none'" })
        res.end(ownerPage(nonce));return
      }
      if(req.method!=='POST'||req.url!=='/phoenix-mobile/api'||!owner(req,true)){json(res,403,{});return}
      const data=await body(req)
      if(data.action==='setup-status'||data.action==='setup-download'){
        const published=await release().catch(()=>undefined)
        const state=mobile.status()
        const addresses=await availableAddresses()
        const tailscaleInstalled=process.platform==='win32'&&existsSync(join(process.env.ProgramFiles??'C:\\Program Files','Tailscale','tailscale.exe'))
        const result={ ready:!!published,active:state.active,confirmed:state.devices.filter(device=>device.confirmed).length,
          privateOverlay:addresses.some(item=>item.overlay),lan:addresses.some(item=>!item.overlay),tailscaleInstalled,
          remembered:!!remembered,recoveryError,sessionAvailable:ctx.agents.list().length>0,embedded:await embeddedStatus() }
        // This read-only setup surface never emits a pairing token, device ID, local IP or temporary private download.
        const download=published?.profile.downloadCommit && data.action==='setup-download'
          ? await publicReleaseQr(published.profile.downloadCommit,published.profile.apkSha256):undefined
        json(res,200,{ ...result,...(download?{ publicDownload:download }:{}) });return
      }
      if(data.action==='status'){
        const ready=await release().then(()=>true,()=>false)
        json(res,200,{ ...mobile.status(),ready,rememberAvailable:rememberedPairingAvailable(),remembered:!!remembered,recoveryError,
          embedded:await embeddedStatus(),addresses:await availableAddresses(),sessions:ctx.agents.list().map(a=>({ id:a.id,label:String(a.id).slice(0,16)+' · '+a.status })) });return
      }
      if(data.action==='embedded-status'||data.action==='embedded-enable'||data.action==='embedded-login'||data.action==='embedded-disable'){
        const manager=await embeddedManager
        if(!manager?.available)throw Error()
        if(data.action!=='embedded-status'&&data.confirm!==true)throw Error()
        if(data.action==='embedded-enable')await manager.enable()
        else if(data.action==='embedded-login')await manager.login()
        else if(data.action==='embedded-disable'){
          await migrating?.catch(()=>{})
          mobile.stopEmbeddedMigration()
          if(mobile.status().transport==='embedded')mobile.suspend()
          await manager.disable()
        }else if(manager.enabled)await manager.reconnect()
        if(data.action!=='embedded-disable')await ensureMigration().catch(()=>{})
        // Only this explicit local-owner configuration action reveals the official login URL.
        const status=manager.snapshot()
        json(res,200,{ ...await embeddedStatus(),...(status.loginUrl?{ loginUrl:status.loginUrl }:{}),
          existingBinding:!!remembered,active:mobile.status().active });return
      }
      if(data.action==='start'&&typeof data.session==='string'&&typeof data.address==='string'){
        await restoreInFlight
        if(mobile.status().active||disposed||rememberedOptIn(profileDir()))throw Error()
        const selected=(await availableAddresses()).find(x=>x.address===data.address)
        if(!selected||!resolveAgent(data.session)||(data.remember!==undefined&&typeof data.remember!=='boolean'))throw Error()
        disabled=true
        disableRemembered(profileDir())
        if(store){store.clearGateway();store.close();store=undefined;remembered=undefined}
        const persist=data.remember===true?await openRememberedStore(profileDir(),true):undefined
        if(data.remember===true&&!persist)throw Error()
        try{
          persist?.clearGateway()
          const manager=selected.transport==='embedded'?await embeddedManager:undefined
          if(selected.transport==='embedded'&&!manager?.isCurrent(selected.address))throw Error()
          const tls=await certificate(selected.address,!!persist,manager)
          await startGateway(selected,tls,persist,manager)
          if(persist){
            const gateway={ address:selected.address,overlay:selected.overlay,
              ...(selected.transport?{ transport:selected.transport }:{}),...tls }
            persist.setGateway(gateway);enableRemembered(profileDir());store=persist;remembered=gateway
          }
          disabled=false;recoveryError=false
        }catch(error){try{disableRemembered(profileDir());mobile.stop();persist?.clearGateway()}finally{persist?.close()}throw error}
        json(res,200,mobile.status());return
      }
      if(data.action==='stop'){
        disabled=true;await restoreInFlight;await migrating?.catch(()=>{})
        try{disableRemembered(profileDir());store?.clearGateway();mobile.stop()}
        finally{mobile.suspend();store?.close();store=undefined;remembered=undefined}
        recoveryError=false;json(res,200,mobile.status());return
      }
      if(data.action==='download'){
        const { profile }=await release()
        json(res,200,profile.downloadCommit?await publicReleaseQr(profile.downloadCommit,profile.apkSha256):await mobile.download());return
      }
      if(data.action==='pair'&&typeof data.session==='string'){
        const { profile }=await release()
        const agent=resolveAgent(data.session)
        const voice=!!profile.voice&&!!agent&&(agent.session.requestContext()?.provider??agent.options.provider)==='phoenix-local'
        const actions:Array<Parameters<MobileAccess['invite']>[1][number]>=voice?
          ['session.read','chat.send','session.stop','attachment.read','voice.note','voice.frame','voice.cancel','voice.start','voice.speak','voice.next','voice.end']:
          ['session.read','chat.send','session.stop','attachment.read']
        if(agent&&(agent.session.requestContext()?.provider??agent.options.provider)==='phoenix-local')actions.push('chat.photo')
        json(res,200,await mobile.invite(data.session,actions));return
      }
      if((data.action==='confirm'||data.action==='revoke')&&typeof data.id==='string'){
        if(data.action==='confirm')mobile.confirm(data.id);else mobile.revoke(data.id)
        json(res,200,mobile.status());return
      }
      if(data.action==='navigation'&&typeof data.id==='string'&&typeof data.enabled==='boolean'){
        mobile.setNavigation(data.id,data.enabled);json(res,200,mobile.status());return
      }
      json(res,400,{})
    }catch{json(res,409,{})}
  } })
  ctx.effect(()=>{
    scheduleRestore()
    void refreshEmbedded()
    const retry=setInterval(()=>{void refreshEmbedded();if(!mobile.status().active&&!disabled)scheduleRestore()},15000)
    retry.unref()
    return ()=>{
      disposed=true;disabled=true;clearInterval(retry);mobile.suspend();dispose();void embeddedManager.then(manager=>manager?.shutdown())
      const releaseStore=()=>{store?.close();store=undefined}
      if(restoreInFlight)void restoreInFlight.finally(releaseStore);else releaseStore()
    }
  },'PHOENIX private mobile owner controls')
}
