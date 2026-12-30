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

/** Extract only the explicitly published, bounded summary. Never project thinking text. */
function readPublicSummary(chunk:unknown):Summary|undefined {
  if(!record(chunk)||chunk.type!=='reasoning-delta'||chunk.text!==''||!record(chunk.publicSummary))return undefined
  const { title,paragraph }=chunk.publicSummary
  return typeof title==='string'&&typeof paragraph==='string'&&title.length<=200&&paragraph.length<=2000&&!!title.trim()&&!!paragraph.trim()
    ? { title,paragraph }:undefined
}

/** Retain the last public advance actually cited by each visible materialized answer. */
export function projectAnswerProgress(events:readonly unknown[],visible:ReadonlySet<number>):Map<number,Summary> {
  const summaries=new Map<number,{ turn:number;step:number;summary:Summary }>()
  const retries=new Map<string,number>()
  const answers=new Map<number,Summary>()
  for(const event of events) {
    if(!record(event)||typeof event.seq!=='number'||!Number.isSafeInteger(event.seq)||event.seq<0||!record(event.data))continue
    const { seq,data }=event
    const { turn,step }=data
    if(typeof turn!=='number'||typeof step!=='number'||!Number.isSafeInteger(turn)||!Number.isSafeInteger(step))continue
    const key=turn+':'+step
    if(event.type==='llm/retry') {
      retries.set(key,seq)
    } else if(event.type==='assistant/chunk') {
      const summary=readPublicSummary(data.chunk)
      if(summary)summaries.set(seq,{ turn,step,summary })
    } else if(event.type==='assistant/message'&&event.surfaceOp==='append'&&visible.has(seq)&&Array.isArray(event.sourceEventSeqs)) {
      let latest=retries.get(key)??-1
      let chosen:Summary|undefined
      for(const source of event.sourceEventSeqs) {
        if(typeof source!=='number'||!Number.isSafeInteger(source)||source<=latest||source>=seq)continue
        const entry=summaries.get(source)
        if(entry?.turn===turn&&entry.step===step){latest=source;chosen=entry.summary}
      }
      if(chosen)answers.set(seq,chosen)
    }
  }
  return answers
}

/** Mirrors the Desktop's public-only reasoning disclosure, never its underlying thinking blocks. */
export function projectProgress(events:readonly unknown[],status:string):
{ activity:Activity; operations:number; summary?: { title:string; paragraph:string } } | undefined {
  let began=false
  let ended=false
  let turn:unknown
  let last:Activity='preparing'
  let summary:Summary|undefined
  let summaryStep:unknown
  let operations=0
  const active = new Map<unknown,Activity>()
  for(const event of events) {
    if(!record(event)||!record(event.data))continue
    const data=event.data
    if(event.type==='turn/start') {
      began=true;ended=false;turn=data.turn;last='preparing';summary=undefined;summaryStep=undefined;operations=0;active.clear()
      continue
    }
    if(!began || data.turn!==turn || ended)continue
    if(event.type==='turn/end'){ended=true;summary=undefined;active.clear();continue}
    if(event.type==='llm/retry'&&summaryStep===data.step){summary=undefined;summaryStep=undefined}
    if(event.type==='tool/call') {
      operations++
      active.set(data.callId,activity(data.name))
    } else if(event.type==='tool/result') {
      active.delete(data.callId)
      last='thinking'
    } else if(event.type==='assistant/chunk'&&record(data.chunk)) {
      const chunk=data.chunk
      last='thinking'
      const nextSummary=readPublicSummary(chunk)
      if(nextSummary){summary=nextSummary;summaryStep=data.step}
    }
  }
  if(!began)return undefined
  const idle=status==='idle'||ended
  return { activity:idle?'idle':([...active.values()].at(-1)??last),operations,...(!idle&&summary?{ summary }:{}) }
}
