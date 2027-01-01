import { describe,expect,it,vi } from 'vitest'
import { createMobileSetupTool,mobileSetupStatus } from '../src/mobile-setup-tool.ts'
const server={ host:'127.0.0.1',port:3080 },signal=new AbortController().signal
const url='https://raw.githubusercontent.com/arisnachy/phoenix-harnes/'+'a'.repeat(40)+'/packages/interaction/mobile-access/runtime/PHOENIX-Mobile.apk'
const status={ ready:true,active:false,confirmed:0,privateOverlay:true,sessionAvailable:true,tailscaleInstalled:true,privateKey:'DO-NOT-RETURN',sessions:[{ id:'PRIVATE' }] }
describe('Mobile setup is read-only and owner scoped',()=>{
  it('rejects non-loopback before any operation and never leaks device metadata',async()=>{
    const fetcher=vi.fn(async()=>new Response(JSON.stringify(status))) as unknown as typeof fetch
    expect(await mobileSetupStatus({ host:'0.0.0.0',port:3080 },false,signal,fetcher)).toMatchObject({ available:false })
    expect(fetcher).not.toHaveBeenCalled()
    const projected=await mobileSetupStatus(server,false,signal,fetcher)
    expect(projected).toMatchObject({ available:true,ownerConsole:'http://127.0.0.1:3080/phoenix-mobile',privateOverlay:true })
    expect(JSON.stringify(projected)).not.toMatch(/PRIVATE|DO-NOT-RETURN/u)
    expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:3080/phoenix-mobile/api',expect.objectContaining({ redirect:'error',body:'{"action":"setup-status"}' }))
  })
  it('admits only immutable public downloads, never a pairing or private ticket',async()=>{
    const response=(downloadUrl:string)=>vi.fn(async()=>new Response(JSON.stringify({ ...status,publicDownload:{ url:downloadUrl,sha256:'b'.repeat(64),qr:'data:image/png;base64,aW1hZ2U=' } }))) as unknown as typeof fetch
    expect(await mobileSetupStatus(server,true,signal,response(url))).toMatchObject({ apk:{ url } })
    expect(await mobileSetupStatus(server,true,signal,response('https://100.1.2.3:29443/apk/secret'))).not.toHaveProperty('apk')
    expect(await mobileSetupStatus(server,true,signal,response(url.replace('.apk','Xapk')))).not.toHaveProperty('apk')
    expect(await mobileSetupStatus(server,true,signal,response(url+'?token=bad'))).not.toHaveProperty('apk')
    expect(await mobileSetupStatus(server,false,signal,response(url))).not.toHaveProperty('apk')
    expect(createMobileSetupTool(()=>server).name).toBe('phoenix_mobile_setup')
  })
})

it('projects embedded network availability without exposing private login links or node identities',async()=>{
  const response=vi.fn(async()=>new Response(JSON.stringify({ ...status,embedded:{ available:true,enabled:true,ready:false,state:'NeedsLogin',loginUrl:'PRIVATE_LOGIN_URL',address:'PRIVATE_ADDRESS' } }))) as unknown as typeof fetch
  const result=await mobileSetupStatus(server,false,signal,response)
  expect(result).toMatchObject({ embedded:{ available:true,enabled:true,ready:false,state:'NeedsLogin' } })
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_LOGIN_URL|PRIVATE_ADDRESS/u)
})
