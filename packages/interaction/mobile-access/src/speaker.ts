export interface VoiceAudioChunk { wav:Buffer;endPart:boolean }
export type Synthesize = (text:string,signal:AbortSignal)=>AsyncIterable<VoiceAudioChunk>
interface Job{
  abort:AbortController
  queue:VoiceAudioChunk[]
  sequence:number
  done:boolean
  error:boolean
  previous?:VoiceAudioChunk
  expiry:NodeJS.Timeout
}
/** A bounded, device-specific audio queue. Never plays on Desktop or stores call audio. */
export class MobileSpeaker{
  private readonly jobs=new Map<string,Job>()
  private readonly synth:Synthesize
  private inFlight=0
  constructor(synth:Synthesize){this.synth=synth}

  start(device:string,text:string):void{
    if(!text.trim()||text.length>32000||this.inFlight>=2)throw Error('Voice output unavailable')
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
      for (const sentence of speechParts(text)) {
        job.abort.signal.throwIfAborted()
        for await(const part of this.synth(sentence,job.abort.signal)){
          job.abort.signal.throwIfAborted()
          if(part.wav.length<1||part.wav.length>12288||typeof part.endPart!=='boolean')throw Error()
          while(job.queue.length>=64){
            await new Promise<void>(resolve=>setTimeout(resolve,25))
            job.abort.signal.throwIfAborted()
          }
          job.queue.push({ wav:Buffer.from(part.wav),endPart:part.endPart })
        }
      }
    }catch {job.error=true}
    finally{this.inFlight--;job.done=true}
  }
  /** An initial acknowledgement may be lost; only unconsumed audio can resume. */
  canResumeStart(device:string):boolean{
    const job=this.jobs.get(device)
    return !!job&&!job.error&&!job.abort.signal.aborted&&job.sequence===0
  }
  next(device:string, expected?:number,batch=false) {
    const job=this.jobs.get(device)
    if(!job)return { kind:'idle' as const }
    if(job.error){this.cancel(device);return { kind:'error' as const }}
    if(expected!==undefined && expected!==job.sequence){
      if(expected===job.sequence-1 && job.previous)
        return { kind:'audio' as const,wav:job.previous.wav.toString('base64'),sequence:expected,endPart:job.previous.endPart }
      throw Error('Invalid voice cursor')
    }
    job.previous?.wav.fill(0)
    delete job.previous
    let chunk=job.queue.shift()
    if(chunk){
      // One cursor acknowledges a whole packet. Never cross a WAV boundary.
      if(batch && expected!==undefined && !chunk.endPart && job.queue.length){
        const parts=[chunk.wav]
        let bytes=chunk.wav.length
        while(!chunk.endPart && job.queue[0] && bytes+job.queue[0].wav.length<=98304){
          chunk=job.queue.shift()!
          parts.push(chunk.wav)
          bytes+=chunk.wav.length
        }
        chunk={ wav:Buffer.concat(parts),endPart:chunk.endPart }
        for(const part of parts)part.fill(0)
      }
      const wav=chunk.wav.toString('base64')
      job.expiry.refresh()
      job.previous=chunk
      return { kind:'audio' as const,wav,sequence:job.sequence++,endPart:chunk.endPart }
    }
    if(job.done){this.cancel(device);return { kind:'done' as const }}
    return { kind:'pending' as const }
  }
  cancel(device:string):void{
    const job=this.jobs.get(device)
    if(!job)return
    this.jobs.delete(device);clearTimeout(job.expiry);job.abort.abort()
    for(const chunk of job.queue)chunk.wav.fill(0)
    job.previous?.wav.fill(0)
    job.queue.length=0
  }
  close():void{for(const device of this.jobs.keys())this.cancel(device)}
}

function* speechParts(text:string){
  let remaining=text.replace(/\bPHOENIX\b/gu,'Fénix').replace(/[#*0-9]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D]+/gu,' ')
    .replace(/\s+/gu,' ').trim()
  if(!/[\p{L}\p{N}]/u.test(remaining))remaining='Recibiste una respuesta visual en el chat.'
  while(remaining){
    const head=remaining.slice(0,320)
    const pause=/[.!?…](?=\s|$)/u.exec(remaining.slice(0,321))
    let end=pause ? pause.index+1 : remaining.length<=320 ? remaining.length : head.lastIndexOf(' ')
    if(end<=0)end=320
    if(end<remaining.length && /[\uD800-\uDBFF]/u.test(remaining.charAt(end-1)))end--
    const part=remaining.slice(0,end).trim()
    if(part)yield part
    remaining=remaining.slice(end).trimStart()
  }
}
