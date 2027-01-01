import { describe,it,expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { registerMobileRoutes,mobileAddresses,rememberedInterface,readMobileLocalePreference } from '../src/mobile-routes.ts'

describe('Mobile owner routes',()=>{
  it('reads only the explicit supported language from durable Host settings',()=>{
    for(const preference of ['es','en','zh','fr',undefined]){
      const ctx={ get:(key:string)=>key==='settings'?{ get:(namespace:string)=>{expect(namespace).toBe('locale');return { preference,private:'not returned' }} }:undefined } as never
      expect(readMobileLocalePreference(ctx)).toBe(preference==='fr'?undefined:preference)
    }
    expect(readMobileLocalePreference({ get:()=>undefined } as never)).toBeUndefined()
  })
  it('does not advertise unrelated carrier-grade NAT as a trusted overlay',()=>{
    const ipv4=(address:string)=>({ address,family:'IPv4' as const,internal:false,netmask:'255.255.255.0',mac:'00:00:00:00:00:00',cidr:null })
    expect(mobileAddresses({ 'Wi-Fi':[ipv4('10.0.0.68')],Carrier:[ipv4('100.64.9.3')],Tailscale:[ipv4('100.69.1.2')] }))
      .toEqual([{ address:'10.0.0.68',overlay:false },{ address:'100.69.1.2',overlay:true }])
  })
  it('requires the session and attachment service injection before mounting the routes',()=>{
    const source=readFileSync(new URL('../src/index.ts',import.meta.url),'utf8')
    expect(source).toContain("ctx.inject(['webServer', 'agents', 'attachments']")
    expect(source).toContain('registerMobileRoutes(mobileCtx)')
    expect(source).not.toContain('registerMobileRoutes(ctx)')
  })
  it('registers only on loopback and does not enable the private listener without remembered consent',async()=>{
    let handler:((req:unknown,res:unknown)=>Promise<void>)|undefined
    const ctx={ webServer:{ host:'127.0.0.1',register:(definition:{ handler:typeof handler })=>{handler=definition.handler;return()=>{}} },effect:()=>{},on:()=>{},agents:{ list:()=>[] } }
    registerMobileRoutes(ctx as never)
    expect(handler).toBeDefined()
    let code=0, response=''
    const res={ writeHead:(c:number)=>{code=c},end:(s:string)=>{response=s} }
    await handler?.({ method:'GET',url:'/phoenix-mobile',socket:{ remoteAddress:'192.168.0.20' },headers:{ host:'127.0.0.1:3080' } },res)
    expect(code).toBe(403)
    await handler?.({ method:'GET',url:'/phoenix-mobile',socket:{ remoteAddress:'127.0.0.1' },headers:{ host:'127.0.0.1:3080' } },res)
    expect(code).toBe(200)
    expect(response).toContain('Activar acceso privado')
    expect(response).toContain('QR de vinculación')
    expect(response).toContain('id="remember"')
    expect(response).toContain('id="remember" type="checkbox" checked')
    expect(response).toContain('Hasta que revoques')
    expect(response).toContain('id="embeddedNetwork" hidden')
    expect(response).toContain('Activar red integrada')
    const script=/<script nonce="[^"]+">([\s\S]*)<\/script>/u.exec(response)?.[1]
    expect(script).toBeDefined()
    expect(()=>new Script(script??'')).not.toThrow()
    await handler?.({ method:'POST',url:'/phoenix-mobile/api',socket:{ remoteAddress:'127.0.0.1' },headers:{ host:'127.0.0.1:3080',origin:'https://untrusted.example','content-type':'application/json','x-phoenix-mini-browser':'1' } },res)
    expect(code).toBe(403)
    const post={ method:'POST',url:'/phoenix-mobile/api',socket:{ remoteAddress:'127.0.0.1' },headers:{
      host:'127.0.0.1:3080',origin:'http://127.0.0.1:3080','content-type':'application/json','x-phoenix-mini-browser':'1',
    },async *[Symbol.asyncIterator]() { yield Buffer.from('{"action":"status"}') } }
    await handler?.(post,res)
    expect(code).toBe(200)
    expect(JSON.parse(response)).toMatchObject({ active:false,sessions:[],remembered:false,recoveryError:false })
    expect(JSON.parse(response)).toMatchObject({ embedded:{ enabled:false,ready:false } })
    const download={ ...post,async *[Symbol.asyncIterator]() { yield Buffer.from('{"action":"download"}') } }
    await handler?.(download,res)
    expect(code).toBe(200)
    expect(JSON.parse(response)).toMatchObject({
      url:expect.stringMatching(/^https:\/\/raw\.githubusercontent\.com\/arisnachy\/phoenix-harnes\/[0-9a-f]{40}\//u),
      sha256:expect.stringMatching(/^[0-9a-f]{64}$/u),qr:expect.stringMatching(/^data:image\/png;base64,/u),
    })
    handler=undefined
    registerMobileRoutes({ ...ctx,webServer:{ ...ctx.webServer,host:'0.0.0.0' } } as never)
    expect(handler).toBeUndefined()
  })
})


it('never resumes a gateway on a different or untrusted interface or invalid certificate',()=>{
  const gateway={ address:'100.69.1.2',overlay:true,cert:'invalid',key:'not-a-certificate' }
  expect(rememberedInterface(gateway,[])).toBe(false)
  expect(rememberedInterface(gateway,[{ address:'100.69.1.2',overlay:false }])).toBe(false)
  expect(rememberedInterface(gateway,[{ address:'100.69.1.3',overlay:true }])).toBe(false)
  expect(rememberedInterface(gateway,[{ address:'100.69.1.2',overlay:true }])).toBe(false)
})
