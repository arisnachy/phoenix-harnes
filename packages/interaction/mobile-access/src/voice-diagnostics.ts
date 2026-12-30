type Command={ kind:string;end?:boolean }
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)}
/** Bounded, owner-only counters. No transcript, sound, keys or device identity. */
export class MobileVoiceDiagnostics {
  private counts={ start:0,started:0,end:0,frames:0,finalFrames:0,submitted:0,silent:0,
    speak:0,synthesisAccepted:0,audioChunks:0,done:0,failed:0,cancelled:0 }
  private lastFailure:string|undefined
  async trace<T>(command:Command,run:()=>Promise<T>):Promise<T>{
    const kind=command.kind
    if(!kind.startsWith('voice.'))return run()
    if(kind==='voice.start')this.counts.start++
    if(kind==='voice.end')this.counts.end++
    if(kind==='voice.frame'){this.counts.frames++;if(command.end===true)this.counts.finalFrames++}
    if(kind==='voice.speak')this.counts.speak++
    if(kind==='voice.cancel')this.counts.cancelled++
    try{
      const result=await run()
      if(record(result)){
        if(kind==='voice.start'&&result.status==='listening')this.counts.started++
        if(kind==='voice.frame'&&command.end===true){if(result.status==='queued')this.counts.submitted++;if(result.status==='silent')this.counts.silent++}
        if(kind==='voice.speak'&&result.status==='speaking')this.counts.synthesisAccepted++
        if(kind==='voice.next'){
          if(result.kind==='audio')this.counts.audioChunks++
          if(result.kind==='done')this.counts.done++
          if(result.kind==='error'){this.counts.failed++;this.lastFailure='voice.synthesis'}
        }
      }
      return result
    }catch(error){this.counts.failed++;this.lastFailure=kind;throw error}
  }
  finishInput(status:'queued'|'silent'|'failed'):void{
    if(status==='queued')this.counts.submitted++
    if(status==='silent')this.counts.silent++
    if(status==='failed'){this.counts.failed++;this.lastFailure='voice.frame'}
  }
  snapshot(){return { ...this.counts,...(this.lastFailure?{ lastFailure:this.lastFailure }:{}) }}
}
