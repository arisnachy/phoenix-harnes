import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { EmbeddedNode, verifyEmbeddedBinary, type EmbeddedNodeStatus } from './embedded-node.ts'
import type { EmbeddedGatewayBridge } from './gateway.ts'

interface NodeControl extends EmbeddedGatewayBridge{
  start():Promise<EmbeddedNodeStatus>
  status():Promise<EmbeddedNodeStatus>
  beginLogin():Promise<EmbeddedNodeStatus>
  close():Promise<void>
}
export type EmbeddedNodeFactory=(executable:string,digest:string,stateDir:string,hostname:string)=>Promise<NodeControl>
interface Config{ version:1;enabled:boolean;hostname:string }
const off:EmbeddedNodeStatus={ state:'Stopped',ready:false }
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)}
async function loadJson(path:string):Promise<unknown>{
  const info=await lstat(path)
  if(!info.isFile()||info.isSymbolicLink()||info.size>4096)throw Error('Invalid private connection file')
  return JSON.parse(await readFile(path,'utf8')) as unknown
}
function missing(cause:unknown):boolean{return record(cause)&&cause.code==='ENOENT'}

/** Durable owner-side setting for the app-scoped engine; no install/configuration
 * action is performed just by checking whether the packaged binary is available.
 */
export class EmbeddedNetworkManager implements EmbeddedGatewayBridge{
  private readonly profile:string
  private readonly executable:string
  private readonly factory:EmbeddedNodeFactory
  private readonly receipt:string|undefined
  private config:Config|undefined
  private node:NodeControl|undefined
  private inflight:Promise<EmbeddedNodeStatus>|undefined
  private retryAt=0
  private relay:{ address:string;port:number;secret:Buffer;attachedTo?:NodeControl;attaching:boolean }|undefined
  private current:EmbeddedNodeStatus={ ...off }
  private constructor(profile:string,runtime:string,receipt:string|undefined,config:Config|undefined,factory:EmbeddedNodeFactory){
    this.profile=profile;this.executable=join(runtime,'phoenix-private-link.exe');this.receipt=receipt;this.config=config;this.factory=factory
  }
  static async open(profile:string,runtime:string,factory:EmbeddedNodeFactory=EmbeddedNode.open):Promise<EmbeddedNetworkManager>{
    if(!isAbsolute(profile)||!isAbsolute(runtime))throw Error('Invalid embedded network directory')
    let digest:string|undefined
    try{
      const value=await loadJson(join(runtime,'private-link-runtime-v1.json'))
      if(record(value)&&value.version===1&&typeof value.sha256==='string'&&/^[a-f0-9]{64}$/u.test(value.sha256)){
        await verifyEmbeddedBinary(join(runtime,'phoenix-private-link.exe'),value.sha256);digest=value.sha256
      }
    }catch{}
    let config:Config|undefined
    try{
      const value=await loadJson(join(profile,'embedded-network-v1.json'))
      if(!record(value)||value.version!==1||typeof value.enabled!=='boolean'||typeof value.hostname!=='string'||!/^phoenix-desktop-[a-z0-9]{1,24}$/u.test(value.hostname))throw Error('Invalid private network opt-in')
      config={ version:1,enabled:value.enabled,hostname:value.hostname }
    }catch(cause){if(!missing(cause))throw cause}
    return new EmbeddedNetworkManager(profile,runtime,digest,config,factory)
  }
  get available():boolean{return this.receipt!==undefined}
  get enabled():boolean{return this.config?.enabled===true}
  snapshot():EmbeddedNodeStatus{return { ...this.current }}
  private async save(config:Config):Promise<void>{
    await mkdir(this.profile,{ recursive:true,mode:0o700 })
    const info=await lstat(this.profile)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('Private network directory unavailable')
    const file=join(this.profile,'embedded-network-v1.json'),temp=join(this.profile,'embedded-network-'+randomUUID()+'.tmp')
    try{await writeFile(temp,JSON.stringify(config),{ mode:0o600,flag:'wx' });await rename(temp,file)}
    finally{await unlink(temp).catch(()=>{})}
    this.config=config
  }
  async enable():Promise<EmbeddedNodeStatus>{
    if(!this.available)throw Error('Embedded Tailscale binary not installed')
    if(!this.enabled)await this.save({ version:1,enabled:true,hostname:this.config?.hostname??'phoenix-desktop-'+randomBytes(6).toString('hex') })
    this.retryAt=0
    return this.reconnect()
  }
  async reconnect():Promise<EmbeddedNodeStatus>{
    if(!this.enabled||!this.receipt){this.current={ ...off };return this.snapshot()}
    if(this.inflight)return this.inflight
    this.inflight=this.reconnectOnce().finally(()=>{this.inflight=undefined})
    return this.inflight
  }
  private async reconnectOnce():Promise<EmbeddedNodeStatus>{
    if(this.node){
      this.current=await this.node.status()
      if(this.current.state==='Unavailable'){
        if(this.relay)delete this.relay.attachedTo
        await this.node.close();this.node=undefined
      }else if(this.current.ready)await this.restoreRelay()
      return this.snapshot()
    }
    if(Date.now()<this.retryAt)return this.snapshot()
    this.retryAt=Date.now()+10000
    const dir=join(this.profile,'embedded-tailnet')
    try{
      await mkdir(dir,{ recursive:true,mode:0o700 })
      const digest=this.receipt,config=this.config
      if(!digest||!config?.enabled)return { ...off }
      const node=await this.factory(this.executable,digest,dir,config.hostname)
      if(!this.enabled){await node.close();return { ...off }}
      this.node=node
      this.current=await node.start()
      if(!this.enabled){await node.close();this.node=undefined;this.current={ ...off }}
      else if(this.current.ready)await this.restoreRelay()
    }catch{
      if(this.relay)delete this.relay.attachedTo
      if(this.node){await this.node.close().catch(()=>{});this.node=undefined}
      this.current={ state:'Unavailable',ready:false }
    }
    return this.snapshot()
  }
  async login():Promise<EmbeddedNodeStatus>{
    if(!this.enabled)throw Error('Private connection not enabled')
    await this.reconnect()
    if(!this.node)throw Error('Private connection unavailable')
    if(!this.current.ready&&!this.current.loginUrl)this.current=await this.node.beginLogin()
    return this.snapshot()
  }
  /** Reattach only the prior authenticated loopback ingress after a helper restart.
   * Preserve the original certified address; never silently switch endpoints.
   */
  private async restoreRelay():Promise<void>{
    const relay=this.relay,node=this.node
    if(!relay||!node||relay.attaching||relay.attachedTo===node||!node.isCurrent(relay.address))return
    relay.attaching=true
    try{
      await node.attach(relay.port,relay.secret)
      if(this.relay===relay&&this.node===node&&this.enabled)relay.attachedTo=node
      else node.detach()
    }catch{
      // Keep the desired ingress for the next bounded reconnect; do not
      // claim that the gateway is reachable until attaching succeeds.
      if(this.relay===relay)delete relay.attachedTo
    }finally{relay.attaching=false}
  }
  isCurrent(address:string):boolean{
    return this.enabled&&!!this.node&&this.node.isCurrent(address)&&
      (!this.relay||this.relay.address===address&&this.relay.attachedTo===this.node)
  }
  async attach(port:number,secret:Buffer):Promise<void>{
    const node=this.node,address=this.current.address
    if(!this.enabled||!node||!address||!node.isCurrent(address)||this.relay||secret.length!==32)throw Error('Private connection unavailable')
    const relay={ address,port,secret:Buffer.from(secret),attaching:true }
    this.relay=relay
    try{
      await node.attach(port,relay.secret)
      if(this.relay!==relay||this.node!==node||!this.enabled){node.detach();throw Error('Private connection changed')}
      this.relay.attachedTo=node
    }catch(error){if(this.relay===relay)this.detach();throw error}finally{relay.attaching=false}
  }
  detach():void{
    const relay=this.relay;this.relay=undefined
    relay?.secret.fill(0)
    this.node?.detach()
  }
  async shutdown():Promise<void>{
    this.detach()
    await this.inflight?.catch(()=>{})
    const node=this.node;this.node=undefined;this.current={ ...off }
    if(node)await node.close()
  }
  async disable():Promise<void>{
    if(this.config&&this.enabled)await this.save({ ...this.config,enabled:false })
    await this.shutdown()
  }
}
