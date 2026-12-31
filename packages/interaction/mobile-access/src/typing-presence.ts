/** Content-free presence from an already authenticated device. No conversation
 * state, persistent draft, or execution permission. */
export class MobileTypingPresence {
  private readonly last = new Map<string,number>()
  private readonly clock:()=>number
  constructor(clock:()=>number=()=>performance.now()){this.clock=clock}

  accept(device:string,allowed:()=>boolean,notify:()=>void):{ status:'activity'|'ignored' } {
    if(!allowed())throw Error('Mobile activity access denied')
    const now=this.clock()
    const previous=this.last.get(device)
    if(previous!==undefined&&now-previous<2000)return { status:'ignored' }
    this.last.delete(device)
    this.last.set(device,now)
    if(this.last.size>128){const first=this.last.keys().next();if(!first.done)this.last.delete(first.value)}
    try{notify();return { status:'activity' }}catch{return { status:'ignored' }}
  }
}
