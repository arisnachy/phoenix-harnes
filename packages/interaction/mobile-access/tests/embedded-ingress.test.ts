import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { startEmbeddedIngress } from '../src/embedded-ingress.ts'

function frame(secret:Buffer, peer:number[], magic='PHX1'):Buffer{
  return Buffer.concat([Buffer.from(magic,'ascii'),secret,Buffer.from(peer)])
}
function exchange(port:number, chunks:Buffer[]):Promise<string>{
  return new Promise((resolve,reject)=>{
    const socket=createConnection({ host:'127.0.0.1',port })
    const rows:Buffer[]=[]
    socket.setTimeout(3000,()=>socket.destroy(Error('fixture timeout')))
    socket.on('error',reject)
    socket.on('data',chunk=>rows.push(chunk))
    socket.once('close',()=>resolve(Buffer.concat(rows).toString('utf8')))
    socket.once('connect',()=>{for(const chunk of chunks)socket.write(chunk)})
  })
}
void test('embedded ingress binds only loopback and passes exactly the authenticated peer and remaining TLS bytes',async()=>{
  let admitted=0
  const ingress=await startEmbeddedIngress((socket,peer)=>{
    admitted++
    socket.once('data',chunk=>socket.end(peer+':'+chunk.toString('utf8')))
    socket.resume()
  })
  try{
    const header=frame(ingress.secret,[100,70,1,2])
    const reply=await exchange(ingress.port,[header.subarray(0,13),header.subarray(13),Buffer.from('TLS-fixture')])
    assert.equal(reply,'100.70.1.2:TLS-fixture')
    assert.equal(admitted,1)
    assert.equal(ingress.address,'127.0.0.1')
  }finally{await ingress.close()}
})
void test('bad token, bad prefix and non-tailnet addresses cannot reach the gateway',async()=>{
  let admitted=0
  const ingress=await startEmbeddedIngress((socket)=>{admitted++;socket.end('should not happen')})
  try{
    for(const bad of [
      frame(Buffer.alloc(32),[100,70,1,2]),
      frame(ingress.secret,[8,8,8,8]),
      frame(ingress.secret,[100,128,1,2]),
      frame(ingress.secret,[127,0,0,1]),
      frame(ingress.secret,[100,70,1,2],'BAD!'),
    ]){assert.equal(await exchange(ingress.port,[bad,Buffer.from('TLS-fixture')]),'')}
    assert.equal(admitted,0)
  }finally{await ingress.close()}
})
