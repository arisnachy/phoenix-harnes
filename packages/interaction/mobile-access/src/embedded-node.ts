import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { privateAddress } from './protocol.ts'
import type { EmbeddedGatewayBridge } from './gateway.ts'

export interface EmbeddedNodeStatus {
  state:string
  ready:boolean
  address?:string
  loginUrl?:string
}
const unavailable:EmbeddedNodeStatus={ state:'Unavailable',ready:false }
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)
}

/** Redact peer inventory and identities: only this app's state, address and official sign-in link. */
export function readEmbeddedStatus(value:unknown):EmbeddedNodeStatus{
  if(!record(value))return { ...unavailable }
  const state=typeof value.State==='string'&&/^(?:NoState|InUseOtherUser|NeedsLogin|NeedsMachineAuth|Stopped|Starting|Running)$/u.test(value.State)?value.State:'Unavailable'
  const address=typeof value.Address==='string'&&!privateAddress(value.Address,false)&&privateAddress(value.Address,true)?value.Address:undefined
  let loginUrl:string|undefined
  if((state==='NeedsLogin'||state==='NeedsMachineAuth')&&typeof value.LoginURL==='string'&&value.LoginURL.length<=2048){
    try{
      const u=new URL(value.LoginURL)
      if(u.protocol==='https:'&&u.hostname==='login.tailscale.com'&&!u.port&&!u.username&&!u.password&&!u.hash&&u.pathname.startsWith('/a/')&&u.pathname.length>3)loginUrl=u.href
    }catch{}
  }
  return { state,ready:state==='Running'&&!!address,...(address?{ address }:{}),...(loginUrl?{ loginUrl }:{}) }
}

/** Confirm the exact packaged helper before the Host is allowed to launch it. */
export async function verifyEmbeddedBinary(file:string,sha256:string):Promise<string>{
  if(!isAbsolute(file)||!/^[0-9a-f]{64}$/u.test(sha256))throw Error('Invalid embedded helper receipt')
  const info=await lstat(file)
  if(!info.isFile()||info.isSymbolicLink()||info.size<=0||info.size>64*1024*1024)throw Error('Embedded helper unavailable')
  const bytes=await readFile(file)
  if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Embedded helper digest mismatch')
  return file
}
interface Pending { resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout> }
type Action='start'|'status'|'login'|'attach-gateway'|'stop-gateway'|'close'|'quit'

/** Only an owner-enabled Host can instantiate/start this child. Its management
 * channel is stdin/stdout, never a public socket, shell or external service API.
 */
export class EmbeddedNode implements EmbeddedGatewayBridge {
  private child:ChildProcessWithoutNullStreams|undefined
  private last:EmbeddedNodeStatus={ ...unavailable }
  private readonly pending=new Map<string,Pending>()
  private buffer=''
  private readonly executable:string
  private readonly stateDir:string
  private readonly hostname:string
  private constructor(executable:string,stateDir:string,hostname:string){
    this.executable=executable;this.stateDir=stateDir;this.hostname=hostname
  }
  static async open(executable:string,sha256:string,stateDir:string,hostname:string):Promise<EmbeddedNode>{
    if(!isAbsolute(stateDir)||!/^phoenix-desktop-[a-z0-9]{1,24}$/u.test(hostname))throw Error('Invalid embedded node configuration')
    const info=await lstat(stateDir)
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('Private state directory unavailable')
    return new EmbeddedNode(await verifyEmbeddedBinary(executable,sha256),stateDir,hostname)
  }
  private ensureChild():void{
    if(this.child)return
    const env:NodeJS.ProcessEnv={}
    for(const name of ['SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','HOME']){
      if(process.env[name])env[name]=process.env[name]
    }
    const child=spawn(this.executable,['--state-dir',this.stateDir,'--hostname',this.hostname],{ stdio:'pipe',windowsHide:true,env,shell:false })
    this.child=child;this.buffer=''
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(chunk:string)=>{
      if(this.child!==child)return
      this.buffer+=chunk
      if(this.buffer.length>8192){this.fail(child);child.kill();return}
      let index:number
      while((index=this.buffer.indexOf('\n'))>=0){
        const line=this.buffer.slice(0,index);this.buffer=this.buffer.slice(index+1)
        let response:unknown
        try{response=JSON.parse(line)}catch{this.fail(child);child.kill();return}
        if(!record(response)||typeof response.ID!=='string'||typeof response.OK!=='boolean'){this.fail(child);child.kill();return}
        const pending=this.pending.get(response.ID)
        if(!pending)continue
        this.pending.delete(response.ID);clearTimeout(pending.timer)
        if(response.OK)pending.resolve(response.Status)
        else pending.reject(Error('Private control unavailable'))
      }
    })
    child.stdin.on('error',()=>this.fail(child))
    child.once('error',()=>this.fail(child))
    child.once('exit',()=>this.fail(child))
  }
  private fail(child:ChildProcessWithoutNullStreams):void{
    if(this.child!==child)return
    this.child=undefined;this.last={ ...unavailable }
    for(const value of this.pending.values()){clearTimeout(value.timer);value.reject(Error('Private process unavailable'))}
    this.pending.clear()
  }
  private call(action:Action,fields:Record<string,unknown>={},timeout=8000):Promise<unknown>{
    const child=this.child
    if(!child||child.exitCode!==null||this.pending.size>=4)return Promise.reject(Error('Private process unavailable'))
    const id=randomUUID()
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Private control timed out'))},timeout)
      this.pending.set(id,{ resolve,reject,timer })
      child.stdin.write(JSON.stringify({ id,action,...fields })+'\n',(error)=>{
        if(!error)return
        const current=this.pending.get(id);if(current){clearTimeout(current.timer);this.pending.delete(id);current.reject(Error('Private process unavailable'))}
      })
    })
  }
  async start():Promise<EmbeddedNodeStatus>{this.ensureChild();await this.call('start',{},20000);return this.status()}
  async status():Promise<EmbeddedNodeStatus>{
    if(!this.child)return { ...unavailable }
    try{this.last=readEmbeddedStatus(await this.call('status'))}catch{this.last={ ...unavailable }}
    return { ...this.last }
  }
  async beginLogin():Promise<EmbeddedNodeStatus>{await this.call('login');return this.status()}
  isCurrent(address:string):boolean{return !!this.child&&this.last.ready&&this.last.address===address}
  async attach(port:number,secret:Buffer):Promise<void>{
    if(!this.child||!this.last.ready||secret.length!==32||!Number.isInteger(port)||port<1024||port>65535||port===3080||port===29443)throw Error('Private gateway unavailable')
    await this.call('attach-gateway',{ port,secret:secret.toString('hex') })
  }
  detach():void{if(this.child)void this.call('stop-gateway').catch(()=>{})}
  async close():Promise<void>{
    const child=this.child
    if(!child)return
    try{await this.call('quit',{},3000)}catch{}
    child.stdin.end()
    if(this.child===child){this.fail(child);child.kill()}
  }
}
