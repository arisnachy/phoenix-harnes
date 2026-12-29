import { describe,it,expect } from 'vitest'
import { registerMobileRoutes } from '../src/mobile-routes.ts'

describe('Mobile owner routes',()=>{
  it('registers only on loopback and does not enable the private listener at boot',async()=>{
    let handler:((req:unknown,res:unknown)=>Promise<void>)|undefined
    const ctx={ webServer:{ host:'127.0.0.1',register:(definition:{ handler:typeof handler })=>{handler=definition.handler;return()=>{}} },effect:()=>{},agents:{ list:()=>[] } }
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
    await handler?.({ method:'POST',url:'/phoenix-mobile/api',socket:{ remoteAddress:'127.0.0.1' },headers:{ host:'127.0.0.1:3080',origin:'https://untrusted.example','content-type':'application/json','x-phoenix-mini-browser':'1' } },res)
    expect(code).toBe(403)
    handler=undefined
    registerMobileRoutes({ ...ctx,webServer:{ ...ctx.webServer,host:'0.0.0.0' } } as never)
    expect(handler).toBeUndefined()
  })
})
