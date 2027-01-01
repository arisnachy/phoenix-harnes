import { defineTool, type ToolDefinition } from '@phoenix-ai/dsh-tools'

interface LoopbackServer { host:string;port:number }
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)}
const PUBLIC_APK_PATH='packages/interaction/mobile-access/runtime/PHOENIX-Mobile.apk'
const PUBLIC_APK = new RegExp(
  '^https://raw\\.githubusercontent\\.com/arisnachy/phoenix-harnes/[a-f0-9]{40}/'
  + PUBLIC_APK_PATH.replace(/[.]/gu,'\\.') + '$', 'u',
)

/** Project only observed, non-secret setup data from the exact loopback owner route. */
export async function mobileSetupStatus(server:unknown,download:boolean,signal:AbortSignal,fetcher:typeof fetch=fetch){
  if(!record(server)||server.host!=='127.0.0.1'||typeof server.port!=='number'||!Number.isInteger(server.port)||server.port<1||server.port>65535)
    return { available:false as const,reason:'No local owner console is active.' }
  const origin='http://127.0.0.1:'+server.port
  const ownerConsole=origin+'/phoenix-mobile'
  try{
    const result=await fetcher(ownerConsole+'/api',{ method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),
      headers:{ 'content-type':'application/json','x-phoenix-mini-browser':'1',origin },body:JSON.stringify({ action:download?'setup-download':'setup-status' }) })
    if(!result.ok)return { available:false as const,reason:'The local setup service did not respond.' }
    const value:unknown=await result.json()
    if(!record(value)||typeof value.ready!=='boolean')return { available:false as const,reason:'Invalid setup status.' }
    const publicDownload=record(value.publicDownload)?value.publicDownload:undefined
    const info=record(value.embedded)?value.embedded:undefined
    const embedded=info?{ available:info.available===true,enabled:info.enabled===true,ready:info.ready===true,
      state:typeof info.state==='string'&&/^(?:Unavailable|NoState|InUseOtherUser|NeedsLogin|NeedsMachineAuth|Stopped|Starting|Running)$/u.test(info.state)?info.state:'Unavailable' }:undefined
    const apk=download&&publicDownload&&typeof publicDownload.url==='string'&&PUBLIC_APK.test(publicDownload.url)
      &&typeof publicDownload.sha256==='string'&&/^[a-f0-9]{64}$/u.test(publicDownload.sha256)
      &&typeof publicDownload.qr==='string'&&publicDownload.qr.length<=100000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(publicDownload.qr)
      ?{ url:publicDownload.url,sha256:publicDownload.sha256,qr:publicDownload.qr }:undefined
    return { available:true as const,ownerConsole,ready:value.ready,active:value.active===true,confirmed:typeof value.confirmed==='number'
      &&Number.isSafeInteger(value.confirmed)&&value.confirmed>=0?value.confirmed:0,privateOverlay:value.privateOverlay===true,
    lan:value.lan===true,tailscaleInstalled:value.tailscaleInstalled===true,remembered:value.remembered===true,
    recoveryError:value.recoveryError===true,sessionAvailable:value.sessionAvailable===true,
    ...(embedded?{ embedded }:{}),...(apk?{ apk }:{}) }
  }catch{return { available:false as const,reason:'The local setup service did not respond.' }}
}

/** Read-only guide. The owner console alone controls gateway activation, confirmation and pairing QR. */
export function createMobileSetupTool(server:()=>LoopbackServer|undefined):ToolDefinition{
  return defineTool({ name:'phoenix_mobile_setup',description:'Diagnose PHOENIX Mobile pairing, APK, private Tailscale or LAN readiness on this local Desktop. Use when the owner asks to connect a phone, recover pairing, set up Tailscale, or download the APK. It provides an actual local owner-console link and optional verified public APK download QR; never exposes a device identity, private IP, pairing token or QR. Explain the observed next step, use the console for owner-approved activation and pairing, if embedded.available, guide the owner to the integrated private connection in both apps, with same-account authentication on the official website; no separate Tailscale app download. Only explain legacy external Tailscale if the integrated package is unavailable. Preserve remembered pairing during transient loss. Do not configure public ports, capture credentials, expand device scopes, or claim install/connection before evidence.',
    parameters:{ download:{ type:'boolean',description:'True only when the owner requests the public APK download or download QR.' } },
    output:{ schema:{ type:'object',additionalProperties:true },render:(_args,value)=>{
      const { apk,...status }=value as Awaited<ReturnType<typeof mobileSetupStatus>>&{ apk?:{ url:string;sha256:string;qr:string } }
      return [{ type:'text',text:JSON.stringify({ ...status,...(apk?{ apk:{ url:apk.url,sha256:apk.sha256 } }:{}) }) }]
    },presentationMeta:(_args,value)=>{
      const { apk,artifactId }=value as { artifactId?:string;apk?:{ url:string;qr:string } }
      if(!apk||!artifactId)return null
      return { artifact:{ id:artifactId,mime:'application/vnd.phoenix.canvas+html',title:'PHOENIX Mobile · APK',
        data:'<div style="text-align:center;font:16px system-ui;padding:16px"><h3>PHOENIX Mobile APK</h3><img alt="QR de descarga pública" width="240" height="240" src="'+apk.qr+'"><p>Descarga de versión firmada. No es el QR de vinculación.</p><a href="'+apk.url+'">Descargar APK</a></div>',executable:false } }
    } },
    async execute(args,execution){
      const status=await mobileSetupStatus(server(),args.download===true,execution.signal)
      return { ...status,artifactId:'phoenix-mobile-download:'+String(execution.callId) }
    },
    presentCall(){return { card:'generic',title:'PHOENIX Mobile · conexión privada',kind:'read' }},
  })
}
