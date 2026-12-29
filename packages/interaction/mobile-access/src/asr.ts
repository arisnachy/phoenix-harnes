import { spawn, type ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import type { Recognize } from './speech.ts'

type Worker = ChildProcessByStdio<Writable,Readable,null>
interface Pending {
  pcm: Buffer
  resolve: (text:string)=>void
  reject: (reason:Error)=>void
  signal: AbortSignal
  abort: ()=>void
  timer: NodeJS.Timeout
}

/** Owns one local recognition worker; no shell, remote endpoints or audio files. */
export class LocalAsr {
  private child?: Worker
  private pending?: Pending
  private ready = false
  private idle?: NodeJS.Timeout
  private readonly executable: string
  private readonly args: readonly string[]
  private readonly timeoutMs: number

  constructor(executable: string,args: readonly string[],options: { timeoutMs?:number } = {}) {
    this.executable = executable
    this.args = args
    this.timeoutMs = options.timeoutMs ?? 30_000
  }

  /** Warm only after the owner starts an authorized call; no audio is supplied. */
  warm(): void {
    if (this.child) return
    this.start()
    this.idle=setTimeout(()=>this.close(),120000)
    this.idle.unref()
  }

  readonly recognize: Recognize = async (pcm,signal) => {
    if (this.pending || pcm.length < 640 || pcm.length > 960000 || pcm.length % 2 || signal.aborted)
      throw new Error('Local speech unavailable')
    clearTimeout(this.idle)
    return new Promise<string>((resolve,reject) => {
      const abort = () => this.close()
      const timer = setTimeout(abort,this.timeoutMs)
      timer.unref()
      this.pending = { pcm,resolve,reject,signal,abort,timer }
      signal.addEventListener('abort',abort,{ once:true })
      try {
        if (!this.child) this.start()
        else if (this.ready) this.send()
      } catch { this.close() }
    })
  }

  private start(): void {
    const child = spawn(this.executable,[...this.args],{ windowsHide:true,stdio:['pipe','pipe','ignore'],shell:false })
    this.child = child
    this.ready = false
    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',(part:string)=>{
      if (this.child !== child) return
      buffer += part
      if (buffer.length > 65536) { this.close(); return }
      for (;;) {
        const end = buffer.indexOf('\n')
        if (end < 0) break
        const line = buffer.slice(0,end)
        buffer = buffer.slice(end+1)
        try {
          const value:unknown = JSON.parse(line)
          if (!value || typeof value !== 'object') throw Error()
          if (!this.ready) {
            if (!('ready' in value) || value.ready !== true) throw Error()
            this.ready = true
            if(this.pending)this.send()
          } else {
            if (!this.pending || !('text' in value) || typeof value.text !== 'string' || value.text.length > 16000) throw Error()
            const pending = this.pending
            this.finish()
            pending.resolve(value.text)
            this.idle = setTimeout(()=>this.close(),120000)
            this.idle.unref()
          }
        } catch { this.close(); return }
      }
    })
    child.on('error',()=>{if(this.child===child)this.close()})
    child.on('exit',()=>{if(this.child===child)this.close()})
    child.stdin.on('error',()=>{if(this.child===child)this.close()})
  }

  private send(): void {
    if (!this.child || !this.pending || this.pending.signal.aborted) throw Error('Voice unavailable')
    const header = Buffer.alloc(4)
    header.writeUInt32LE(this.pending.pcm.length)
    this.child.stdin.write(header)
    this.child.stdin.write(this.pending.pcm)
  }

  private finish(): void {
    const pending = this.pending
    delete this.pending
    if (!pending) return
    clearTimeout(pending.timer)
    pending.signal.removeEventListener('abort',pending.abort)
  }

  close(): void {
    clearTimeout(this.idle)
    const child=this.child
    delete this.child
    this.ready=false
    const pending=this.pending
    this.finish()
    child?.kill()
    pending?.reject(new Error('Local speech cancelled or unavailable'))
  }
}
