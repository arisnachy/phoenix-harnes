type HistoryEvent = {readonly type:string;readonly data:unknown}
const record=(value:unknown):Record<string,unknown>|undefined=>value!==null&&typeof value==='object'&&!Array.isArray(value)
  ?value as Record<string,unknown>:undefined

/** Prefer durable receipts to an arbitrary raw event count: streamed reasoning
 * fragments are not turns. No tool arguments or reasoning text are inspected.
 */
export function recentCapabilityReceipt(events:readonly HistoryEvent[],toolName:string):boolean {
  const proof=new Set<string>()
  let humans=0
  for(let i=events.length-1;i>=0;i--){
    const event=events[i]
    if(!event)continue
    const data=record(event.data)
    if(event.type==='user/message'&&record(data?.source)?.kind==='user'&&++humans>12)break
    if(event.type==='tool/result'){
      const message=record(data?.message),source=record(message?.source)
      if(source?.kind==='tool'&&typeof source.callId==='string'&&!data?.error
        &&!(Array.isArray(message?.content)&&message.content.some(block=>record(block)?.isError===true)))proof.add(source.callId)
    }else if(event.type==='tool/media-preview'&&data?.kind==='accepted'&&typeof data.callId==='string')proof.add(data.callId)
    else if(event.type==='tool/call'&&data?.name===toolName&&typeof data.callId==='string'&&proof.has(data.callId))return true
  }
  return false
}