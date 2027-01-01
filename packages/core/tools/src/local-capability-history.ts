type HistoryEvent = { readonly type:string;readonly data:unknown }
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
function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'string' || value.length > 16_384) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return record(parsed)
  } catch { return undefined }
}

/** Historical routing hints only: a session's temporary tools may expire or
 * disappear after Host restart. Never infer authority or successful execution
 * from this collection. Parse only the native factory's exact public receipts. */
export function recentSessionNumericTools(events: readonly HistoryEvent[]): readonly string[] {
  const receipts = new Map<string, unknown>()
  const seen = new Set<string>()
  const available: string[] = []
  let humans = 0
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event === undefined) continue
    const data = record(event.data)
    if (event.type === 'user/message' && record(data?.source)?.kind === 'user' && ++humans > 12) break
    if (event.type === 'tool/result') {
      const message = record(data?.message), source = record(message?.source)
      if (source?.kind === 'tool' && typeof source.callId === 'string' && (receipts.has(source.callId) || receipts.size < 256)) {
        // Ambiguous duplicate IDs are not evidence, and unsuccessful results cannot seed a recipe.
        receipts.set(source.callId, receipts.has(source.callId) || data?.error ? undefined : message?.content)
      }
      continue
    }
    if (event.type !== 'tool/call' || typeof data?.callId !== 'string') continue
    const content = receipts.get(data.callId)
    receipts.delete(data.callId)
    if (data.name !== 'phoenix_tool_factory' || !Array.isArray(content) || content.length !== 1) continue
    const block = record(content[0])
    if (block?.type !== 'tool-result' || block.isError === true || !Array.isArray(block.content) || block.content.length !== 1) continue
    const item = record(block.content[0])
    const receipt = item?.type === 'text' ? jsonRecord(item.text) : undefined
    const args = jsonRecord(data.arguments)
    if (!args || (args.payload !== undefined && args.input_json !== undefined)) continue
    const payload = args.payload === undefined ? jsonRecord(args.input_json) : record(args.payload)
    const id = payload?.id
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/u.test(id) || receipt?.id !== id || seen.has(id)) continue
    if (args.operation === 'remove' && typeof receipt.removed === 'boolean') {
      seen.add(id)
      continue
    }
    if (args.operation !== 'create' || receipt.deterministic !== true || receipt.persistent !== false
      || receipt.externalPermissions !== false || typeof receipt.fixturesPassed !== 'number'
      || !Number.isInteger(receipt.fixturesPassed) || receipt.fixturesPassed < 3 || receipt.fixturesPassed > 8) continue
    seen.add(id)
    available.push(id)
    if (available.length >= 16) break
  }
  return available
}
