export interface VoiceAudioChunk { wav:Buffer;endPart:boolean }
export type Synthesize = (text:string,signal:AbortSignal)=>AsyncIterable<VoiceAudioChunk>
interface Job{
  abort:AbortController
  queue:VoiceAudioChunk[]
  sequence:number
  done:boolean
  error:boolean
  expiry:NodeJS.Timeout
}
/** A bounded, device-specific audio queue. Never plays on Desktop or stores call audio. */
export class MobileSpeaker{
  private readonly jobs=new Map<string,Job>()
  private readonly synth:Synthesize
  private inFlight=0
  constructor(synth:Synthesize){this.synth=synth}

  start(device:string,text:string):void{
    if(!text.trim()||text.length>4000||this.inFlight>=2)throw Error('Voice output unavailable')
    this.cancel(device)
    const abort=new AbortController()
    const expiry=setTimeout(()=>this.cancel(device),90000)
    expiry.unref()
    const job:Job={ abort,queue:[],sequence:0,done:false,error:false,expiry }
    this.jobs.set(device,job)
    this.inFlight++
    void this.produce(job,text)
  }
  private async produce(job:Job,text:string):Promise<void>{
    try{
      for await(const part of this.synth(text,job.abort.signal)){
        job.abort.signal.throwIfAborted()
        if(part.wav.length<1||part.wav.length>12288||typeof part.endPart!=='boolean')throw Error()
        while(job.queue.length>=64){
          await new Promise<void>(resolve=>setTimeout(resolve,25))
          job.abort.signal.throwIfAborted()
        }
        job.queue.push({ wav:Buffer.from(part.wav),endPart:part.endPart })
      }
    }catch {job.error=true}
    finally{this.inFlight--;job.done=true}
  }
  next(device:string) {
    const job=this.jobs.get(device)
    if(!job)return { kind:'idle' as const }
    if(job.error){this.cancel(device);return { kind:'error' as const }}
    const chunk=job.queue.shift()
    if(chunk){const wav=chunk.wav.toString('base64');chunk.wav.fill(0);return { kind:'audio' as const,wav,sequence:job.sequence++,endPart:chunk.endPart }}
    if(job.done){this.cancel(device);return { kind:'done' as const }}
    return { kind:'pending' as const }
  }
  cancel(device:string):void{
    const job=this.jobs.get(device)
    if(!job)return
    this.jobs.delete(device);clearTimeout(job.expiry);job.abort.abort()
    for(const chunk of job.queue)chunk.wav.fill(0)
    job.queue.length=0
  }
  close():void{for(const device of this.jobs.keys())this.cancel(device)}
}
