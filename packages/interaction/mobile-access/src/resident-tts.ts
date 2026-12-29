import { spawn,type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Readable,Writable } from 'node:stream'
import type { Synthesize,VoiceAudioChunk } from './speaker.ts'
type Worker=ChildProcessByStdio<Writable,Readable,null>
interface Job{
  id:string
  text:string
  queue:VoiceAudioChunk[]
  size:number
  sequence:number
  endPart:boolean
  done:boolean
  failed:boolean
  wake?:()=>void
}
/** One warm local TTS process with bounded output and no external network route. */
export class ResidentTts{
  private child?:Worker
  private job?:Job
  private ready=false
  private idle?:NodeJS.Timeout
  private readonly executable:string
  private readonly args:readonly string[]
  private readonly timeoutMs:number
  constructor(executable:string,args:readonly string[],timeoutMs=20000){this.executable=executable;this.args=args;this.timeoutMs=timeoutMs}

  /** Prepare the private CPU voice worker after an authorized call starts. */
  warm(): void {
    if(this.child)return
    this.start()
    this.idle=setTimeout(()=>this.close(),120000)
    this.idle.unref()
  }

  readonly synthesize:Synthesize=async function*(this:ResidentTts,text:string,signal:AbortSignal){
    if(this.job||!text.trim()||text.length>4000||signal.aborted)throw Error('Voice unavailable')
    clearTimeout(this.idle)
    const job:Job={ id:randomUUID(),text,queue:[],size:0,sequence:0,endPart:false,done:false,failed:false }
    this.job=job
    const stop=()=>this.close()
    signal.addEventListener('abort',stop,{ once:true })
    const timeout=setTimeout(stop,this.timeoutMs);timeout.unref()
    try{
      if(!this.child)this.start()
      else if(this.ready)this.request()
      while(!job.done||job.queue.length){
        if(job.failed||signal.aborted)throw Error('Voice unavailable')
        const chunk=job.queue.shift()
        if(chunk){job.size-=chunk.wav.length;yield chunk;continue}
        await new Promise<void>((resolve)=>{job.wake=resolve})
      }
      if(job.failed||signal.aborted||!job.endPart)throw Error('Voice incomplete')
    } finally{
      clearTimeout(timeout);signal.removeEventListener('abort',stop)
      if(!job.done||job.failed||signal.aborted)this.close()
      if(this.job===job)delete this.job
      if(this.child){this.idle=setTimeout(()=>this.close(),120000);this.idle.unref()}
    }
  }.bind(this)
  private request(){if(this.job&&this.child)this.child.stdin.write(JSON.stringify({ type:'speak',id:this.job.id,text:this.job.text })+'\n')}
  private start(){
    const child=spawn(this.executable,[...this.args],{ windowsHide:true,stdio:['pipe','pipe','ignore'],shell:false })
    this.child=child;this.ready=false;let buffer=''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(part:string)=>{
      if(this.child!==child)return
      buffer+=part
      if(buffer.length>524288){this.close();return}
      try{
        for(;;){
          const end=buffer.indexOf('\n');if(end<0)break
          const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
          if(line.length>32768)throw Error()
          const frame=JSON.parse(line)
          if(frame.type==='ready'&&!this.ready){this.ready=true;this.request();continue}
          const job=this.job
          if(!job||!this.ready||frame.id!==job.id)throw Error()
          if(frame.type==='done'){job.done=true;job.wake?.();continue}
          if(frame.type!=='audio'||frame.sequence!==job.sequence++||typeof frame.wav!=='string'||typeof frame.endPart!=='boolean')throw Error()
          const wav=Buffer.from(frame.wav,'base64')
          if(wav.length<1||wav.length>12288||wav.toString('base64')!==frame.wav||job.size+wav.length>8*1024*1024)throw Error()
          job.size+=wav.length;job.endPart=frame.endPart;job.queue.push({ wav,endPart:frame.endPart });job.wake?.()
        }
      }catch{this.close()}
    })
    child.on('error',()=>{if(this.child===child)this.close()})
    child.on('exit',()=>{if(this.child===child)this.close()})
    child.stdin.on('error',()=>{if(this.child===child)this.close()})
  }
  close(){
    clearTimeout(this.idle)
    if(this.job){
      this.job.failed=true;this.job.done=true
      for(const item of this.job.queue)item.wav.fill(0)
      this.job.queue.length=0;this.job.wake?.()
    }
    const child=this.child;delete this.child;this.ready=false
    if(child){child.stdin.end();const timeout=setTimeout(()=>{if(child.exitCode===null)child.kill()},1000);timeout.unref()}
  }
}
