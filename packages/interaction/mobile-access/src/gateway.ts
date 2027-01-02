import { X509Certificate } from 'node:crypto'
import { createServer } from 'node:https'
import { networkInterfaces } from 'node:os'
import { Pairings, privateAddress } from './protocol.ts'
import { startEmbeddedIngress, type EmbeddedIngress } from './embedded-ingress.ts'

type Dispatch = (input: ReturnType<Pairings['authorize']>) => Promise<unknown>
export interface MigrationOffer { address:string; port:29443; pin:string; overlay:true; transport:'embedded'; offer:string }
export interface MigrationRoutes {
  migration?:{ offer:string;acknowledge:(device:string,offer:string)=>void }
  offer?:()=>MigrationOffer|undefined
  complete?:true
  blockPair?:()=>boolean
}

/** Owner-enabled app-scoped relay. Its control process is private to the Host. */
export interface EmbeddedGatewayBridge {
  isCurrent(address:string):boolean
  attach(port:number,secret:Buffer):Promise<void>
  detach():void
}

export function certificatePin(cert: string): string {
  return new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase()
}

export function bindAllowed(address: string, port: number, assigned: readonly string[], overlay = false): void {
  if (!privateAddress(address, overlay) || !assigned.includes(address) || !Number.isInteger(port)
    || port < 1024 || port > 65535 || port === 3080) throw new Error('Private mobile listener required')
}

export async function route(pairs: Pairings, path: string, body: string, signature: string,
  dispatch: Dispatch, routes?:MigrationRoutes): Promise<unknown> {
  if(path==='/command'){
    const input=pairs.authorize(body,signature),command=input.command
    if(command.kind==='session.read'&&(command.routeProbe||command.routeAck)){
      const migration=routes?.migration,offer=command.routeProbe??command.routeAck
      if(!migration||offer!==migration.offer||input.replacing||!pairs.permits(input.deviceId,input.workspace,input.session,'session.read'))throw Error('Rejected')
      if(command.routeProbe)return { routeVerified:offer }
      migration.acknowledge(input.deviceId,migration.offer)
      return { routeAcknowledged:offer }
    }
    const result=await dispatch(input)
    if(command.kind==='session.read'&&command.copyBefore===undefined&&!input.replacing&&!command.noticesOnly&&!command.notificationsOnly&&command.notificationPreviewSeq===undefined&&
      pairs.permits(input.deviceId,input.workspace,input.session,'session.read')){
      const offer=routes?.offer?.()
      if(result&&typeof result==='object'&&!Array.isArray(result)){
        if(offer)return { ...result,routeOffer:offer }
        if(routes?.complete)return { ...result,routeMigrationComplete:true }
      }
    }
    return result
  }
  if (path !== '/pair' || body.length > 1024 || routes?.migration || routes?.blockPair?.()) throw new Error('Rejected')
  const data = JSON.parse(body) as { token?: unknown; publicKey?: unknown }
  if (typeof data.token !== 'string' || typeof data.publicKey !== 'string' || Object.keys(data).length !== 2) throw new Error('Rejected')
  return { deviceId: pairs.claim(data.token, data.publicKey, signature), pending: true }
}

function assignedAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap(list => (list ?? []).filter(n => !n.internal && n.family === 'IPv4').map(n => n.address))
}

/** Explicit opt-in only. Never delegate an arbitrary URL or path to Desktop. */
export async function startMobileGateway(options: {
  address: string
  port: number
  overlay?: boolean
  cert: string
  key: string
  pairs: Pairings
  dispatch: Dispatch
  takeApk?: (path: string) => Buffer | undefined
  embedded?: EmbeddedGatewayBridge
  routes?:MigrationRoutes
}) {
  const { address, port, overlay, cert, key, pairs, dispatch } = options
  const embedded=options.embedded
  if(options.routes?.migration&&!embedded)throw Error('Migration requires embedded private listener')
  if(embedded){
    if(!overlay||port!==29443||privateAddress(address,false)||!privateAddress(address,true)||!embedded.isCurrent(address))throw Error('Private embedded listener required')
  }else bindAllowed(address, port, assignedAddresses(), overlay)
  const sourceAllowed=(remote:string)=>embedded
    ?remote==='127.0.0.1'&&embedded.isCurrent(address)
    :privateAddress(remote,overlay)&&assignedAddresses().includes(address)
  if (!new X509Certificate(cert).checkIP(address)) throw new Error('Certificate does not cover interface')
  const server = createServer({ cert, key, minVersion: 'TLSv1.3', maxHeaderSize: 4096, requestTimeout: 10000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    async function handle(): Promise<void> {
      if (req.method === 'GET' && req.headers.origin === undefined && req.headers.cookie === undefined
        && req.headers.host === address + ':' + String(port) && sourceAllowed(req.socket.remoteAddress ?? '')) {
        const bytes = options.takeApk?.(req.url ?? '')
        if (!bytes) throw new Error('Rejected')
        res.setHeader('Content-Type', 'application/vnd.android.package-archive')
        res.setHeader('Content-Disposition', 'attachment; filename="PHOENIX.apk"')
        res.end(bytes)
        return
      }
      if (req.method !== 'POST' || req.headers.origin !== undefined || req.headers.cookie !== undefined
        || req.headers.host !== address + ':' + String(port) || req.headers['content-type'] !== 'application/json'
        || !sourceAllowed(req.socket.remoteAddress ?? '')) throw new Error('Rejected')
      const signature = req.headers['x-phoenix-signature']
      if (typeof signature !== 'string' || signature.length > 128) throw new Error('Rejected')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length
        if (size > 65536) throw new Error('Rejected')
        chunks.push(chunk)
      }
      const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
      const result = await route(pairs, req.url ?? '', body, signature, async (input) => {
        const command = input.command
        const finalSpeech = (command.kind === 'voice.frame' || command.kind === 'voice.note') && command.end
        // A valid signed final speech frame may wait for the local ASR worker to warm up.
        if (finalSpeech) req.socket.setTimeout(95_000)
        try { return await dispatch(input) }
        finally { if (finalSpeech) req.socket.setTimeout(15_000) }
      },options.routes)
      res.end(JSON.stringify(result))
    }
    void handle().catch(() => { res.writeHead(403); res.end('{}') })
  })
  server.maxConnections = 16
  server.setTimeout(15000, socket => socket.destroy())
  let ingress:EmbeddedIngress|undefined
  if(embedded){
    ingress=await startEmbeddedIngress((socket)=>{
      if(!embedded.isCurrent(address)){socket.destroy();return}
      // This HTTPS server is intentionally not listening on a TCP interface.
      // Only sockets admitted by the authenticated bridge enter its TLS stack.
      server.emit('connection',socket)
    })
    try{await embedded.attach(ingress.port,ingress.secret)}
    catch(error){void ingress.close();embedded.detach();throw error}
  }else await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: address, port, exclusive: true }, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    fingerprint: certificatePin(cert),
    close: () => {
      if(ingress){void ingress.close();embedded?.detach()}else server.close()
      server.closeAllConnections()
    },
  }
}
