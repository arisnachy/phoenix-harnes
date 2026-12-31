/** Account-bound, read-only incremental Gmail event feed. No mail sends or body reads. */
import { createHash } from 'node:crypto'
import type { GoogleApiRequest, GoogleApiResponse } from '@phoenix-ai/dsh-authorization/google'
import { MailFile, mailAddress, mailRecord, mailString } from './assistant-mail-store.ts'
import { wakeEvent, type WakeEngine, type WakeTrigger } from './wake-engine.ts'

const MAX_WATCHES=128, MAX_SEEN=512, MAX_PAGES=4, MAX_EVENTS_PER_POLL=8
const HEX=/^[a-f0-9]{64}$/u
const HISTORY_ID=/^(?:0|[1-9]\d{0,31})$/u
const OPAQUE_ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
/** Derive the stable account fingerprint used to bind a Gmail watch without persisting the address in its cursor ledger.
 * @param email - Connected account address.
 * @returns SHA-256 fingerprint of the normalized address.
 */
export function gmailAccountHash(email: string): string {
  const address = mailAddress(email)
  if (/[\p{Cc}\p{Cf}]/u.test(address)) throw Error('invalid Gmail account characters')
  return hash(address)
}
function historyNumber(value:unknown):string {
  if(typeof value!=='string'||!HISTORY_ID.test(value))throw Error('invalid Gmail history cursor')
  return value
}
function digest(value:unknown):string {
  if(typeof value!=='string'||!HEX.test(value))throw Error('invalid Gmail digest')
  return value
}
function opaque(value:unknown):string {
  if(typeof value!=='string'||!OPAQUE_ID.test(value))throw Error('invalid Gmail message or thread identifier')
  return value
}
const ISSUES=[
  'connection-required','account-changed','provider-unavailable','history-expired','delivery-uncertain','page-limit','foreground-busy',
] as const
type FeedIssue=typeof ISSUES[number]
/** Opaque event and history-record IDs for recovering interrupted Gmail delivery.
 */
export interface GmailPendingEvent { readonly eventId:string;readonly recordId:string }
/** Owner-local Gmail watch cursor, account binding, seen IDs and bounded delivery state.
 */
export interface GmailWakeEntry {
  readonly triggerId:string
  readonly accountHash:string
  readonly cursor?:string
  readonly seen:readonly string[]
  readonly pending?:GmailPendingEvent
  readonly issue?:FeedIssue
  readonly lastCheckedAt?:string
}
function parseEntries(raw:unknown):GmailWakeEntry[] {
  if(!Array.isArray(raw)||raw.length>MAX_WATCHES)throw Error('invalid Gmail wake ledger')
  const ids=new Set<string>()
  return raw.map((value)=>{
    const row=mailRecord(value),triggerId=mailString(row.triggerId,256)
    if(ids.has(triggerId)||!Array.isArray(row.seen)||row.seen.length>MAX_SEEN)throw Error('invalid Gmail wake entry')
    ids.add(triggerId)
    const pending=row.pending===undefined?undefined:mailRecord(row.pending)
    if(row.issue!==undefined&&!ISSUES.includes(row.issue as FeedIssue))throw Error('invalid Gmail wake issue')
    if(row.lastCheckedAt!==undefined&&(typeof row.lastCheckedAt!=='string'||!Number.isFinite(Date.parse(row.lastCheckedAt))))
      throw Error('invalid Gmail check time')
    return { triggerId,accountHash:digest(row.accountHash),seen:row.seen.map(digest),
      ...(row.cursor===undefined?{}:{ cursor:historyNumber(row.cursor) }),
      ...(pending===undefined?{}:{ pending:{ eventId:digest(pending.eventId),recordId:historyNumber(pending.recordId) } }),
      ...(row.issue===undefined?{}:{ issue:row.issue as FeedIssue }),
      ...(row.lastCheckedAt===undefined?{}:{ lastCheckedAt:row.lastCheckedAt }),
    }
  })
}
/** Owner-local cursor storage. No subjects, addresses or message bodies are persisted here. */
export class GmailWakeLedger {
  private readonly file:MailFile<GmailWakeEntry[]>
  constructor(path:string){this.file=new MailFile(path,()=>[],parseEntries)}
  /** Read and validate the stored watch cursors.
   * @returns Validated owner-local cursor rows.
   */
  list():Promise<GmailWakeEntry[]>{return this.file.read()}
  /** Persist or replace one trigger's cursor without retaining message contents.
   * @param row - Scoped watch cursor and receipt state.
   */
  async put(row:GmailWakeEntry):Promise<void>{
    await this.file.change(rows=>[...rows.filter(item=>item.triggerId!==row.triggerId),row])
  }
  /** Retain only cursor rows belonging to active authorized rule IDs.
   * @param ids - Current valid trigger identifiers.
   */
  async retain(ids:ReadonlySet<string>):Promise<void>{
    const rows=await this.list()
    if(rows.some(row=>!ids.has(row.triggerId)))await this.file.change(current=>current.filter(row=>ids.has(row.triggerId)))
  }
}
/** Opaque provider message and thread IDs referenced by Gmail history.
 */
export interface GmailHistoryMessage { readonly id:string;readonly threadId:string }
/** One provider history record containing bounded eligible message references.
 */
export interface GmailHistoryRecord { readonly id:string;readonly messages:readonly GmailHistoryMessage[] }
/** Validated history page with pagination metadata, or an explicit expired cursor.
 */
export type GmailHistoryPage={ readonly expired:true }|{
  readonly expired:false
  readonly historyId:string
  readonly records:readonly GmailHistoryRecord[]
  readonly next?:string
}
/** Bounded metadata needed to match one received message; never includes body or attachments.
 */
export interface GmailMessageMetadata extends GmailHistoryMessage {
  readonly eligible:boolean
  readonly sender?:string
  readonly subject?:string
  readonly automatic:boolean
  readonly occurredAt?:string
}
/** Authenticated read-only provider adapter for profile, history and message metadata.
 */
export interface GmailFeedSource {
  profile(signal?:AbortSignal):Promise<{ email:string;historyId:string }>
  history(account:string,start:string,token?:string,signal?:AbortSignal):Promise<GmailHistoryPage>
  metadata(account:string,id:string,signal?:AbortSignal):Promise<GmailMessageMetadata|undefined>
}
function eligibleRule(rule:WakeTrigger):boolean {
  return rule.gmailAccountHash!==undefined&&rule.source==='gmail'&&rule.eventType==='email.received'
    &&rule.mode==='notify'&&rule.createdBy==='user'&&rule.targetAgentId!==undefined
}
function isTerminalIssue(issue:FeedIssue|undefined):boolean{return issue==='history-expired'||issue==='delivery-uncertain'}
function withoutIssue(entry:GmailWakeEntry):GmailWakeEntry {
  const { issue:_issue,...rest }=entry;return rest
}
function finishPending(entry:GmailWakeEntry,eventId:string):GmailWakeEntry {
  const { pending:_pending,...rest }=withoutIssue(entry)
  return { ...rest,seen:[...new Set([...entry.seen,eventId])].slice(-MAX_SEEN) }
}
function eventKey(accountHash:string,id:string):string{return hash(JSON.stringify([accountHash,id]))}

/** Serial host-owned incremental polling. Only active, specifically approved rules read Gmail. */
export class GmailWakeFeed {
  private active:Promise<void>|undefined
  private readonly controller=new AbortController()
  constructor(private readonly engine:WakeEngine,private readonly ledger:GmailWakeLedger,private readonly source:GmailFeedSource){}
  /** Run or join one serialized authorized mailbox polling cycle.
   */
  poll():Promise<void>{
    if(this.controller.signal.aborted)return Promise.resolve()
    if(this.active!==undefined)return this.active
    this.active=this.run().finally(()=>{this.active=undefined})
    return this.active
  }
  /** Abort the active poll and wait for its owned asynchronous work to settle.
   */
  async stop():Promise<void>{this.controller.abort();await this.active?.catch(()=>undefined)}
  private async save(entry:GmailWakeEntry):Promise<GmailWakeEntry>{
    const next={ ...entry,lastCheckedAt:new Date().toISOString() };await this.ledger.put(next);return next
  }
  private async run():Promise<void>{
    const rules=(await this.engine.list()).filter(eligibleRule)
    await this.ledger.retain(new Set(rules.filter(rule=>rule.status==='active'||rule.status==='paused').map(rule=>rule.id)))
    const rows=await this.ledger.list(),active=rules.filter((rule)=>{
      if(rule.status!=='active')return false
      const row=rows.find(item=>item.triggerId===rule.id)
      return !isTerminalIssue(row?.issue)||(row?.issue==='delivery-uncertain'&&row.pending!==undefined
        &&rule.history.some(item=>item.eventId===row.pending?.eventId&&item.status==='completed'))
    })
    if(active.length===0||this.controller.signal.aborted)return
    if(active.length>MAX_WATCHES)throw Error('too many active Gmail wake rules')
    let profile:{ email:string;historyId:string }
    const interrupted=()=>this.controller.signal.aborted
    try{profile=await this.source.profile(this.controller.signal);historyNumber(profile.historyId);gmailAccountHash(profile.email)}
    catch {
      if(interrupted())return
      for(const rule of active)await this.save({ ...this.rowFor(rule,rows),issue:'connection-required' })
      return
    }
    const actual=gmailAccountHash(profile.email),budget={ remaining:MAX_EVENTS_PER_POLL }
    const checked=(rule:WakeTrigger)=>rows.find(row=>row.triggerId===rule.id)?.lastCheckedAt??''
    active.sort((a,b)=>checked(a).localeCompare(checked(b)))
    for(const rule of active){
      if(budget.remaining<=0)return
      if(interrupted())return
      let row=this.rowFor(rule,rows)
      if(actual!==row.accountHash){await this.save({ ...row,issue:'account-changed' });continue}
      if(row.cursor===undefined){await this.save({ ...withoutIssue(row),cursor:profile.historyId });continue}
      try{
        if(row.pending!==undefined){
          const live=await this.engine.get(rule.id)
          if(live?.history.some(item=>item.eventId===row.pending?.eventId&&item.status==='completed')){
            row=await this.save(finishPending(row,row.pending.eventId))
          }else{await this.save({ ...row,issue:'delivery-uncertain' });continue}
        }
        if(BigInt(profile.historyId)<BigInt(historyNumber(row.cursor))){await this.save({ ...row,issue:'history-expired' });continue}
        if(BigInt(profile.historyId)===BigInt(historyNumber(row.cursor))){await this.save(withoutIssue(row));continue}
        await this.catchUp(rule,row,mailAddress(profile.email),budget)
      }catch{
        if(interrupted())return
        const current=(await this.ledger.list()).find(item=>item.triggerId===rule.id)??row
        await this.save({ ...current,issue:current.pending===undefined?'provider-unavailable':'delivery-uncertain' })
      }
    }
  }
  private rowFor(rule:WakeTrigger,rows:readonly GmailWakeEntry[]):GmailWakeEntry{
    const accountHash=digest(rule.gmailAccountHash),previous=rows.find(row=>row.triggerId===rule.id)
    if(previous!==undefined&&previous.accountHash!==accountHash)throw Error('Gmail watch identity changed')
    return previous??{ triggerId:rule.id,accountHash,seen:[] }
  }
  private async catchUp(rule:WakeTrigger,initial:GmailWakeEntry,account:string,budget:{ remaining:number }):Promise<void>{
    let row=initial,token:string|undefined
    const start=historyNumber(row.cursor),tokens=new Set<string>(),signal=this.controller.signal
    for(let pageIndex=0;pageIndex<MAX_PAGES;pageIndex++){
      signal.throwIfAborted()
      const page=await this.source.history(account,start,token,signal)
      if(page.expired){await this.save({ ...row,issue:'history-expired' });return}
      const final=historyNumber(page.historyId)
      if(page.records.length>100||BigInt(final)<BigInt(historyNumber(row.cursor)))throw Error('invalid Gmail history page')
      let preceding=BigInt(historyNumber(row.cursor))
      for(const record of page.records){
        const id=BigInt(historyNumber(record.id))
        if(id<=preceding||id>BigInt(final))throw Error('non-monotonic Gmail history page')
        preceding=id
      }
      for(const record of page.records){
        const id=historyNumber(record.id)
        if(BigInt(id)<=BigInt(historyNumber(row.cursor)))continue
        if(BigInt(id)>BigInt(final)||record.messages.length>100)throw Error('invalid Gmail history record')
        for(const message of record.messages){
          signal.throwIfAborted()
          const key=eventKey(row.accountHash,opaque(message.id))
          if(row.seen.includes(key))continue
          if(budget.remaining<=0){await this.save({ ...row,issue:'page-limit' });return}
          const live=await this.engine.get(rule.id)
          if(live?.status!=='active'||live.gmailAccountHash!==row.accountHash)return
          budget.remaining--
          const meta=await this.source.metadata(account,message.id,signal)
          signal.throwIfAborted()
          if(meta!==undefined&&(meta.id!==message.id||meta.threadId!==opaque(message.threadId)))
            throw Error('Gmail metadata identity mismatch')
          if(meta?.eligible){
            const event=wakeEvent({ id:key,source:'gmail',eventType:'email.received',summary:'New Gmail inbox message',
              ...(meta.occurredAt===undefined?{}:{ occurredAt:meta.occurredAt }),attributes:{
                message_id:meta.id,thread_id:meta.threadId,account_email:account,automatic:meta.automatic,sender_verified:false,
                ...(meta.sender===undefined?{}:{ sender:meta.sender }),...(meta.subject===undefined?{}:{ subject:meta.subject }),
              } })
            if(!await this.engine.matchesGmail(event,rule.id,row.accountHash)) {
              row=await this.save(finishPending(row,key));continue
            }
            row=await this.save({ ...withoutIssue(row),pending:{ eventId:key,recordId:id } })
            const result=await this.engine.emitGmail(event,rule.id,row.accountHash)
            if(result.failed>0){await this.save({ ...row,issue:'delivery-uncertain' });return}
            if((result.deferred??0)>0){
              const { pending:_pending,...rest }=row
              await this.save({ ...rest,issue:'foreground-busy' });return
            }
          }
          row=await this.save(finishPending(row,key))
        }
        row=await this.save({ ...withoutIssue(row),cursor:id })
      }
      if(page.next===undefined){await this.save({ ...withoutIssue(row),cursor:final });return}
      token=mailString(page.next,4096)
      if(tokens.has(token))throw Error('Gmail history repeated a page token')
      tokens.add(token)
    }
    await this.save({ ...row,issue:'page-limit' })
  }
}
/** Existing authenticated Host broker used for scoped Gmail API reads.
 */
export interface GmailBroker { request(request:GoogleApiRequest):Promise<GoogleApiResponse> }
function jsonResponse(response:GoogleApiResponse,limit=256*1024):Record<string,unknown>{
  if(!response.ok||response.body.length>limit)throw Error('Gmail metadata request unavailable')
  return mailRecord(JSON.parse(response.body))
}
function cleanHeader(value:unknown,max:number):string|undefined{
  if(typeof value!=='string')return undefined
  const clean=value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,max)
  return clean||undefined
}
/** Use the existing authenticated Host broker. Explicit userId on all history and
 * message reads prevents accidentally querying a different mailbox after reconnect.
 * @param resolve - Resolve the current authenticated broker lazily.
 * @returns Read-only Gmail history source with explicit account-scoped requests.
 */
export function createGmailBrokerFeedSource(resolve:()=>GmailBroker|undefined):GmailFeedSource{
  const get=async(path:string,signal?:AbortSignal)=>{
    const broker=resolve();if(!broker)throw Error('Gmail is not connected')
    return broker.request({ service:'gmail',path,...signal===undefined?{}:{ signal } })
  }
  return {
    async profile(signal){
      const data=jsonResponse(await get('users/me/profile?fields=emailAddress,historyId',signal),32*1024)
      return { email:mailAddress(mailString(data.emailAddress,320)),historyId:historyNumber(data.historyId) }
    },
    async history(account,start,token,signal){
      const params=new URLSearchParams({ startHistoryId:historyNumber(start),historyTypes:'messageAdded',labelId:'INBOX',maxResults:'50',
        fields:'history(id,messagesAdded(message(id,threadId))),nextPageToken,historyId' })
      if(token!==undefined)params.set('pageToken',mailString(token,4096))
      const response=await get('users/'+encodeURIComponent(mailAddress(account))+'/history?'+params.toString(),signal)
      if(response.status===404)return { expired:true }
      const data=jsonResponse(response),history=data.history??[]
      if(!Array.isArray(history)||history.length>100)throw Error('invalid Gmail history response')
      const records=history.map((raw)=>{
        const record=mailRecord(raw),added=record.messagesAdded??[]
        if(!Array.isArray(added)||added.length>100)throw Error('invalid Gmail message-added history')
        const messages=added.map((value)=>{
          const message=mailRecord(mailRecord(value).message)
          return { id:opaque(message.id),threadId:opaque(message.threadId) }
        })
        return { id:historyNumber(record.id),messages }
      })
      return { expired:false,historyId:historyNumber(data.historyId),records,
        ...(data.nextPageToken===undefined?{}:{ next:mailString(data.nextPageToken,4096) }) }
    },
    async metadata(account,id,signal){
      const params=new URLSearchParams({ format:'metadata',fields:'id,threadId,labelIds,internalDate,payload(headers(name,value))' })
      for(const name of ['From','Subject','Auto-Submitted'])params.append('metadataHeaders',name)
      const target='users/'+encodeURIComponent(mailAddress(account))+'/messages/'+encodeURIComponent(opaque(id))
      const response=await get(target+'?'+params.toString(),signal)
      if(response.status===404)return undefined
      const data=jsonResponse(response,128*1024),labels=data.labelIds,payload=mailRecord(data.payload??{}),headers=payload.headers??[]
      if(!Array.isArray(labels)||labels.some(label=>typeof label!=='string')||!Array.isArray(headers)||headers.length>100)
        throw Error('invalid Gmail metadata response')
      const selected=new Map<string,string[]>()
      for(const raw of headers){
        const header=mailRecord(raw),name=typeof header.name==='string'?header.name.toLowerCase():''
        if(!['from','subject','auto-submitted'].includes(name))continue
        const value=cleanHeader(header.value,512)
        if(value!==undefined)selected.set(name,[...(selected.get(name)??[]),value])
      }
      const from=selected.get('from'),subjects=selected.get('subject'),automatic=selected.get('auto-submitted')??[]
      let sender:string|undefined
      const fromValue=from?.length===1?from[0]:undefined
      if(fromValue!==undefined)try{sender=mailAddress(fromValue)}catch{/* Header is untrusted; do not invent an address. */}
      const subject=subjects?.length===1?subjects[0]?.slice(0,240):undefined
      const stamp=typeof data.internalDate==='string'&&/^\d{1,16}$/u.test(data.internalDate)?Number(data.internalDate):NaN
      const occurredAt=Number.isFinite(stamp)&&stamp>0&&stamp<8.64e15?new Date(stamp).toISOString():undefined
      return { id:opaque(data.id),threadId:opaque(data.threadId),eligible:labels.includes('INBOX')
        &&!['SPAM','TRASH','DRAFT','SENT'].some(label=>labels.includes(label)),automatic:automatic.some(value=>value.toLowerCase()!=='no'),
      ...(sender===undefined?{}:{ sender }),...(subject===undefined?{}:{ subject }),...(occurredAt===undefined?{}:{ occurredAt }) }
    },
  }
}
/** One lightweight Host poller; it never queries a mailbox without a bound rule.
 * @param feed - Authorized Gmail watch feed.
 * @param onFailure - Callback for a failed polling cycle.
 * @param pollMs - Poll interval in milliseconds, bounded to at least thirty seconds.
 * @returns Disposer that stops polling and aborts the active cycle.
 */
export function installGmailWakeFeed(feed:GmailWakeFeed,onFailure:()=>void,pollMs=30_000):()=>void{
  if(!Number.isInteger(pollMs)||pollMs<30_000)throw Error('Gmail wake poll interval must be at least 30 seconds')
  const tick=()=>{void feed.poll().catch(()=>{onFailure()})}
  const timer=setInterval(tick,pollMs);timer.unref();tick()
  return ()=>{clearInterval(timer);void feed.stop()}
}
