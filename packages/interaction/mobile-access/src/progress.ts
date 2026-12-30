export type Activity = 'idle' | 'preparing' | 'thinking' | 'searching' | 'searching-tools' | 'browsing' | 'reading' | 'writing' | 'executing' | 'generating-image' | 'verifying' | 'running-tools'
interface Summary { title:string; paragraph:string }
function record(value:unknown): value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value)
}
function activity(name:unknown): Activity {
  if(typeof name!=='string')return 'running-tools'
  const n=name.toLowerCase().replace(/[_.:/-]+/gu,' ')
  if(name.toLowerCase()==='tool_search')return 'searching-tools'
  if(/\b(image|paint|draw)\b/u.test(n)&&/\b(generate|generation|render|create|edit)\b/u.test(n))return 'generating-image'
  if(/\b(verify|validate|inspect|test)\b/u.test(n))return 'verifying'
  if(/\b(search|lookup|find|grep|glob|research)\b/u.test(n))return 'searching'
  if(/\b(browser|web|url)\b/u.test(n))return 'browsing'
  if(/\b(read|reader|fetch|open)\b/u.test(n))return 'reading'
  if(/\b(write|edit|patch|create)\b/u.test(n))return 'writing'
  if(/\b(bash|shell|terminal|exec|execute|run|pwsh|powershell|spawn|npm|pnpm|node)\b/u.test(n))return 'executing'
  return 'running-tools'
}

/** Mirrors the Desktop's public-only reasoning disclosure, never its underlying thinking blocks. */
export function projectProgress(events:readonly unknown[],status:string):
{ activity:Activity; operations:number; summary?: { title:string; paragraph:string } } | undefined {
  let began=false
  let ended=false
  let turn:unknown
  let last:Activity='preparing'
  let summary:Summary|undefined
  let operations=0
  const active = new Map<unknown,Activity>()
  for(const event of events) {
    if(!record(event)||!record(event.data))continue
    const data=event.data
    if(event.type==='turn/start') {
      began=true;ended=false;turn=data.turn;last='preparing';summary=undefined;operations=0;active.clear()
      continue
    }
    if(!began || data.turn!==turn || ended)continue
    if(event.type==='turn/end'){ended=true;summary=undefined;active.clear();continue}
    if(event.type==='tool/call') {
      operations++
      active.set(data.callId,activity(data.name))
    } else if(event.type==='tool/result') {
      active.delete(data.callId)
      last='thinking'
    } else if(event.type==='assistant/chunk'&&record(data.chunk)) {
      const chunk=data.chunk
      last='thinking'
      if(chunk.type==='reasoning-delta'&&chunk.text===''&&record(chunk.publicSummary)) {
        const { title,paragraph }=chunk.publicSummary
        if(typeof title==='string'&&typeof paragraph==='string'&&title.length<=200&&paragraph.length<=2000&&title.trim()&&paragraph.trim())
          summary={ title,paragraph }
      }
    }
  }
  if(!began)return undefined
  const idle=status==='idle'||ended
  return { activity:idle?'idle':([...active.values()].at(-1)??last),operations,...(!idle&&summary?{ summary }:{}) }
}
