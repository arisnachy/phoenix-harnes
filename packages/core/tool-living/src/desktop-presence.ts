/** Read only the current user's own PHOENIX browser heartbeat aggregate. */
const URL = 'http://127.0.0.1:3080/phoenix-desktop-window'
const UNAVAILABLE = { status: 'unavailable', note: 'No se pudo comprobar el registro local de pestañas de PHOENIX.' } as const
interface Options {
  platform?: string
  supervised?: boolean
  fetcher?: (url: string, init: RequestInit) => Promise<Response>
}
function record(value:unknown):Record<string,unknown>|undefined{
  return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined
}
function count(value:unknown):value is number{
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=128
}
async function boundedBody(response:Response):Promise<unknown>{
  if(!response.ok||!response.body)throw Error('local desktop presence unavailable')
  const reader=response.body.getReader(),decoder=new TextDecoder()
  let size=0,body=''
  try{
    while(true){
      const next=await reader.read()
      if(next.done)break
      size+=next.value.length
      if(size>4096){await reader.cancel();throw Error('local desktop presence response is too large')}
      body+=decoder.decode(next.value,{ stream:true })
    }
    body+=decoder.decode()
    return JSON.parse(body) as unknown
  }finally{reader.releaseLock()}
}

/** Query fixed loopback only, rejecting unverified counts and never returning raw payloads.
 * @param options - Optional safe fixture overrides.
 * @returns An explicitly bounded local observation or an unavailable status.
 */
export async function readDesktopPresence(options:Options={}){
  if((options.platform??process.platform)!=='win32'||!(options.supervised??(process.env.PHOENIX_UPDATE_SUPERVISED==='1')))return UNAVAILABLE
  try{
    const response=await (options.fetcher??fetch)(URL,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(2000),
      headers:{ 'content-type':'application/json',origin:'http://127.0.0.1:3080','x-phoenix-desktop-window':'1' },
      body:JSON.stringify({ action:'status' }),
    })
    const row=record(await boundedBody(response)), browsers=record(row?.byBrowser)
    if(!row||row.schema!=='phoenix.desktop-presence.v1'||!browsers
      ||!count(row.recentViews)||!count(row.primaryViews)||!count(row.duplicateViews)
      ||row.primaryViews>1||row.primaryViews+row.duplicateViews!==row.recentViews
      ||!count(browsers.chrome)||!count(browsers.edge)||!count(browsers.other)
      ||browsers.chrome+browsers.edge+browsers.other!==row.recentViews
      ||row.physicalWindowCount!==null||row.exactTotal!==false||row.recentSeconds!==90)return UNAVAILABLE
    return { schema:'phoenix.desktop-presence.v1',status:'observed_recently',recentViews:row.recentViews,
      primaryViews:row.primaryViews,duplicateViews:row.duplicateViews,
      byBrowser:{ chrome:browsers.chrome,edge:browsers.edge,other:browsers.other },
      physicalWindowCount:null,exactTotal:false,recentSeconds:90,
      note:'Solo pestañas PHOENIX que se registraron recientemente; no confirma el total físico de Chrome ni pestañas suspendidas.' } as const
  }catch{return UNAVAILABLE}
}
