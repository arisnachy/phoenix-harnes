import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Socket } from 'node:net'

const MAGIC=Buffer.from('PHX1','ascii')
const PRELUDE=40

export interface EmbeddedIngress {
  readonly address:'127.0.0.1'
  readonly port:number
  /** Per-process secret passed only over the child stdin, never chat, logs or a URL. */
  readonly secret:Buffer
  close():Promise<void>
}

/** Internal loopback ingress accepts only an authenticated native tailnet relay.
 * The signed PHOENIX TLS request is still verified independently on its gateway.
 * @param onAccepted - receives the socket with only its prelude consumed and exact private source address.
 * @returns an ephemeral loopback-only listener and its process-local authentication secret.
 */
export async function startEmbeddedIngress(onAccepted:(socket:Socket,peer:string)=>void):Promise<EmbeddedIngress>{
  const secret=randomBytes(32),shared=Buffer.from(secret),sockets=new Set<Socket>()
  let closed=false
  const server=createServer({ pauseOnConnect:true },(socket)=>{
    if(closed||socket.remoteAddress!=='127.0.0.1'||sockets.size>=16){socket.destroy();return}
    sockets.add(socket)
    socket.on('close',()=>sockets.delete(socket))
    socket.on('error',()=>socket.destroy())
    socket.setTimeout(5000,()=>socket.destroy())
    function authorize():void{
      const header=socket.read(PRELUDE) as Buffer|null
      if(header===null)return
      socket.removeListener('readable',authorize)
      if(closed||!header.subarray(0,4).equals(MAGIC)||!timingSafeEqual(header.subarray(4,36),secret)
        ||header[36]!==100||(header[37]??-1)<64||(header[37]??-1)>127){socket.destroy();return}
      const peer=Array.from(header.subarray(36,40)).join('.')
      socket.setTimeout(0)
      socket.pause()
      try{onAccepted(socket,peer)}catch{socket.destroy()}
    }
    socket.on('readable',authorize)
  })
  server.maxConnections=16
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject)
    server.listen({ host:'127.0.0.1',port:0,exclusive:true },()=>{
      server.off('error',reject);resolve()
    })
  })
  const address=server.address()
  if(!address||typeof address==='string'||address.address!=='127.0.0.1'){server.close();throw Error('Private ingress failed')}
  return { address:'127.0.0.1',port:address.port,secret:shared,async close(){
    if(closed)return
    closed=true;secret.fill(0);shared.fill(0)
    for(const socket of sockets)socket.destroy()
    await new Promise<void>(resolve=>server.close(()=>resolve()))
  } }
}
