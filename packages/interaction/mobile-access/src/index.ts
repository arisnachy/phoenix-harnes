import { Pairings, type PairingStore } from './protocol.ts'
import { MobileDistribution } from './distribution.ts'
import { certificatePin, startMobileGateway, type EmbeddedGatewayBridge, type MigrationOffer, type MigrationRoutes } from './gateway.ts'
import { recoverMobileReadAgent, sessionDispatch, submitMobileMessage, visibleAssistantText, type NoteAttachment, type PhotoAttachment } from './session-dispatch.ts'
import { pcmWave } from './note.ts'
import { MobileSpeech, type Recognize } from './speech.ts'
import type { ReadMedia } from './media.ts'
import { MobileSpeaker, type Synthesize } from './speaker.ts'
import { MobileVoiceDiagnostics } from './voice-diagnostics.ts'
import { MobileCallRegistry } from './call-lease.ts'
import { MobileTypingPresence } from './typing-presence.ts'
import { randomUUID } from 'node:crypto'
import { mobileLocaleField } from './locale.ts'

export interface MobileConversation { id:string;title:string;updatedAt:number;running:boolean;blank:boolean }

interface HostOptions {
  enabled: boolean
  embedded?: EmbeddedGatewayBridge
  migration?:NonNullable<MigrationRoutes['migration']>
  pairingStore?: PairingStore
  workspace: string
  address: string
  port: number
  overlay: boolean
  cert: string
  key: string
  apk: Buffer
  sha256: string
  recognize?: Recognize
  synthesize?: Synthesize
  closeVoice?: () => void
  prepareVoice?: () => void
  notifyActivity?: (mode: 'typing' | 'voice') => void
  readLocale?: () => 'es' | 'en' | 'zh' | undefined
  readMedia?: ReadMedia
  savePhoto?: (bytes:Buffer)=>Promise<PhotoAttachment>
  saveNote?: (bytes:Buffer)=>Promise<NoteAttachment>
  resume?: (session: string) => Promise<void>
  conversations?: () => Promise<MobileConversation[]>
  createConversation?: (id:string,from:string) => Promise<void>
  resolve: Parameters<typeof sessionDispatch>[1]
  message: Parameters<typeof sessionDispatch>[2]
}

interface Active {
  transport?: 'embedded'
  address: string
  overlay: boolean
  speech?: MobileSpeech
  speaker?: MobileSpeaker
  calls:MobileCallRegistry
  closeVoice?: () => void
  mediaReady: boolean
  noteReady: boolean
  pairs: Pairings
  dispatch:Parameters<typeof startMobileGateway>[0]['dispatch']
  routes:MigrationRoutes
  makeEmbeddedRelease:(address:string,pin:string)=>MobileDistribution
  secondary?:{ offer:MigrationOffer;bridge:EmbeddedGatewayBridge;close:()=>void;routes:MigrationRoutes;release:MobileDistribution }
  voiceDiagnostics: MobileVoiceDiagnostics
  release: MobileDistribution
  close: () => void
  workspace: string
  resolve: HostOptions['resolve']
}

/** Local-only management. Never expose this object through the network handler. */
export class MobileAccess {
  private current?: Active
  private starting = false
  private adding = false
  private generation = 0
  private readonly gatewayFactory:typeof startMobileGateway
  constructor(gatewayFactory:typeof startMobileGateway=startMobileGateway){this.gatewayFactory=gatewayFactory}

  async start(config: HostOptions): Promise<void> {
    if (config.enabled !== true || this.current || this.starting || !config.workspace) throw new Error('Mobile access unavailable')
    this.starting = true
    const generation = this.generation
    try {
      const { workspace, cert, key, address, port, overlay, resolve, message } = config
      const pairs = new Pairings(Date.now,config.pairingStore)
      const release = new MobileDistribution({ address, port, overlay, fingerprint: certificatePin(cert),...(config.embedded?{ transport:'embedded' as const }:{}) },
        pairs, config.apk, config.sha256)
      const speech = config.recognize ? new MobileSpeech(config.recognize) : undefined
      const speaker=config.synthesize?new MobileSpeaker(config.synthesize):undefined
      const calls=new MobileCallRegistry()
      const dispatch = sessionDispatch(workspace, resolve, message, config.readMedia)
      const voiceDiagnostics=new MobileVoiceDiagnostics()
      const typingPresence=new MobileTypingPresence()
      const execute:Active['dispatch'] = input => voiceDiagnostics.trace(input.command, async () => {
        if(input.replacing){
          const switched=pairs.switched(input.deviceId,input.session)
          const next=await pairs.replace(input.deviceId,input.session)
          return { ...(switched?{ switched:true }:{ deleted:true }),previous:input.session,replacement:next }
        }
        const navigationAllowed=()=>!!config.conversations&&!!config.createConversation&&
          pairs.navigationAllowed(input.deviceId,input.session)
        const prepare=async(target:string,create:boolean)=>{
          if(!navigationAllowed()||calls.get(input.deviceId)||!config.conversations||!config.createConversation){
            throw Error('Conversation navigation unavailable')
          }
          if(create){await config.createConversation(target,input.session);return}
          if(!(await config.conversations()).some(item=>item.id===target))throw Error('Conversation not found')
        }
        if(input.command.kind==='session.list'){
          if(!navigationAllowed()||!config.conversations)throw Error('Conversation navigation unavailable')
          const conversations=await config.conversations()
          if(!navigationAllowed())throw Error('Conversation navigation revoked')
          const visible=conversations.filter(item=>!item.blank||item.id===input.session)
          const offset=input.command.offset??0,end=offset+100
          return { conversations:visible.slice(offset,end),...(end<visible.length&&end<=100000?{ nextOffset:end }:{}) }
        }
        if(input.command.kind==='session.open'||input.command.kind==='session.new'||(input.command.kind==='session.read'&&pairs.pendingNavigation(input.deviceId,input.session))){
          if(!navigationAllowed()||calls.get(input.deviceId))throw Error('Conversation navigation unavailable')
          const requested=input.command.kind==='session.open'?{ target:input.command.target,create:false }:input.command.kind==='session.new'?{ target:`session-${randomUUID()}`,create:true }:undefined
          if(requested?.target===input.session)return { unchanged:true }
          const next=await pairs.navigate(input.deviceId,input.session,requested,prepare)
          return { switched:true,previous:input.session,replacement:next }
        }
        const agent=resolve(input.session) ?? (input.command.kind==='session.read'
          ? await recoverMobileReadAgent(input,resolve,config.resume,()=>pairs.permits(input.deviceId,input.workspace,input.session,'session.read'))
          : undefined)
        const typingAllowed=()=>!!config.notifyActivity&&resolve(input.session)?.id===input.session&&
            pairs.permits(input.deviceId,input.workspace,input.session,'chat.send')
        if(input.command.kind==='chat.activity')return typingPresence.accept(input.deviceId,typingAllowed,()=>config.notifyActivity?.('typing'))
        const local=()=>agent?.id===input.session&&(agent.session.requestContext()?.provider??agent.options.provider)==='phoenix-local'
        const photoAllowed=()=>local() && resolve(input.session)===agent &&
            pairs.permits(input.deviceId,input.workspace,input.session,'chat.photo') &&
            pairs.permits(input.deviceId,input.workspace,input.session,'chat.send')
        if(input.command.kind==='chat.photo'){
          if(!agent||!config.savePhoto||!photoAllowed())throw Error('Image access denied')
          const attachment=await config.savePhoto(Buffer.from(input.command.jpeg,'base64url'))
          if(!photoAllowed())throw Error('Image access revoked')
          return submitMobileMessage(agent,message,input.command.text,undefined,attachment)
        }
        const callReady=()=>!!speech&&!!speaker&&local()&&
            ['voice.start','voice.end','voice.speak','voice.next','voice.frame','voice.cancel','chat.send'].every(action=>
              pairs.permits(input.deviceId,input.workspace,input.session,action as Parameters<Pairings['permits']>[3]))
        const call=calls.get(input.deviceId)
        if(input.command.kind==='voice.start'){
          if(calls.size>=16&&!call)throw Error('Call capacity reached')
          if(!callReady()||!agent)throw Error('Local call unavailable')
          const after=agent.session.events.at(-1)?.seq??0
          const next=calls.start(input.deviceId,input.session,input.command.call,after)
          if(next!==call){
            speech?.cancel(input.deviceId);speaker?.cancel(input.deviceId)
            // Warm up only after an authenticated, explicit call has been accepted.
            config.prepareVoice?.()
          }
          return { status:'listening',after:next.after,earlyVoice:true,...(next.lease?{ call:next.lease }:{}) }
        }
        if(input.command.kind==='voice.end'){
          if(calls.end(input.deviceId,input.session,input.command.call)){speech?.cancel(input.deviceId);speaker?.cancel(input.deviceId)}
          return { status:'ended' }
        }
        if(input.command.kind==='voice.speak'||input.command.kind==='voice.next'){
          if(!callReady()||!agent||!speaker)throw Error('Local call unavailable')
          const currentCall=calls.require(input.deviceId,input.session,input.command.call)
          if(input.command.kind==='voice.next')return speaker.next(input.deviceId,input.command.expected,input.command.batch)
          if(input.command.kind!=='voice.speak')throw Error('Voice output unavailable')
          const seq=input.command.seq
          if(seq===currentCall.spoken&&seq>currentCall.after&&speaker.canResumeStart(input.deviceId))return { status:'speaking',cursor:true,batch:true }
          if(seq<=currentCall.after||seq<=currentCall.spoken)throw Error('Voice response unavailable')
          const text=visibleAssistantText(agent,seq,true)
          if(!text)throw Error('Voice response unavailable')
          speaker.start(input.deviceId,text);currentCall.spoken=seq
          return { status:'speaking', cursor:true,batch:true }
        }
        if (input.command.kind === 'voice.cancel') {
          if (!speech) throw new Error('Voice unavailable')
          if(call||input.command.call!==undefined){
            const current=calls.require(input.deviceId,input.session,input.command.call)
            if(current.voiceInput?.status==='transcribing')current.voiceInput.status='cancelled'
          }
          speech.cancel(input.deviceId);speaker?.cancel(input.deviceId)
          return { status:'cancelled' }
        }
        if (input.command.kind === 'voice.frame' || input.command.kind === 'voice.note') {
          if (!speech) throw new Error('Voice unavailable')
          const kind=input.command.kind
          if(!local()||kind==='voice.frame'&&!callReady())throw Error('Local voice required')
          const voiceCall=kind==='voice.frame'?calls.require(input.deviceId,input.session,input.command.call):undefined
          if(kind==='voice.frame'&&input.command.sequence===0)speaker?.cancel(input.deviceId)
          if(kind==='voice.note'&&(!config.saveNote||call))throw new Error('Voice note storage unavailable')
          const allowed = () => local() && pairs.permits(input.deviceId,input.workspace,input.session,kind) &&
              pairs.permits(input.deviceId,input.workspace,input.session,'chat.send') && resolve(input.session)?.id === input.session
              && (voiceCall?calls.isCurrent(input.deviceId,voiceCall):!calls.get(input.deviceId))
          // This is an authenticated active utterance, not ambient mic
          // monitoring. Publish only a transient priority signal, never PCM.
          if (kind === 'voice.frame' && allowed() && input.command.pcm.length > 0) {
            try { config.notifyActivity?.('voice') } catch { /* Presence never blocks an authorized voice frame. */ }
          }
          const submit=async (text:string,pcm:Buffer) => {
            if(kind==='voice.note') {
              if(!config.saveNote||!allowed())throw new Error('Voice note unavailable')
              const wav=pcmWave(pcm)
              const note=await config.saveNote(wav)
              const agent=resolve(input.session)
              if(!agent||agent.id!==input.session||!allowed())throw new Error('Voice note revoked')
              return submitMobileMessage(agent,message,text,note)
            }
            if(!allowed()||!voiceCall||!agent)throw Error('Call replaced before transcription completed')
            voiceCall.after=agent.session.events.at(-1)?.seq??0;voiceCall.spoken=voiceCall.after
            const result = await dispatch({ ...input, command:{ kind:'chat.send',text } },voiceCall.after)
            if (!('status' in result)) throw new Error('Unexpected mobile submission result')
            return { status:result.status }
          }
          if(voiceCall?.lease!==undefined){
            const receipt=speech.begin(input.deviceId,input.command,allowed,submit)
            if(receipt.status==='receiving')return receipt
            const stream=input.command.stream
            const pending={ id:stream,status:'transcribing' as const }
            voiceCall.voiceInput=pending
            const publish=(status:'queued'|'silent'|'failed')=>{
              if(calls.isCurrent(input.deviceId,voiceCall)&&voiceCall.voiceInput===pending&&voiceCall.voiceInput.status==='transcribing'){
                voiceCall.voiceInput={ id:stream,status };voiceDiagnostics.finishInput(status)
              }
            }
            void receipt.completion.then((result)=>{publish(result.status==='queued'?'queued':result.status==='silent'?'silent':'failed')},
              ()=>{publish('failed')})
            return { status:'accepted',id:stream }
          }
          return speech.accept(input.deviceId,input.command,allowed,submit)
        }
        if(input.command.kind==='chat.send'&&call?.session===input.session&&agent){
          call.after=agent.session.events.at(-1)?.seq??0
          call.spoken=call.after
        }
        const result = await dispatch(input,call&&call.session===input.session?call.after:undefined)
        if(input.command.kind==='attachment.read'&&!pairs.permits(input.deviceId,input.workspace,input.session,'attachment.read'))throw new Error('Attachment access revoked')
        if (input.command.kind === 'session.read' && !pairs.permits(input.deviceId,input.workspace,input.session,'session.read')) {
          throw new Error('Session access revoked')
        }
        const localeField = input.command.kind === 'session.read' ? mobileLocaleField(config.readLocale) : {}
        if (input.command.kind === 'session.read' && (input.command.noticesOnly || input.command.notificationsOnly
            || input.command.notificationPreviewSeq !== undefined)) {
          return { ...result, ...localeField }
        }
        if (input.command.kind === 'session.read') return { ...result, ...localeField, navigationAvailable:navigationAllowed(), ...(call&&call.session===input.session?{ voiceAfter:call.after,...(call.voiceInput?{ voiceInput:call.voiceInput }:{}) }:{}), photoAvailable:!!config.savePhoto&&photoAllowed(),typingAvailable:typingAllowed(),
          mediaAvailable: !!config.readMedia && pairs.permits(input.deviceId,input.workspace,input.session,'attachment.read'), callAvailable:callReady(),voiceAvailable: !!speech && !!config.saveNote && local() &&
            pairs.permits(input.deviceId,input.workspace,input.session,'voice.note') &&
            pairs.permits(input.deviceId,input.workspace,input.session,'voice.cancel') &&
            pairs.permits(input.deviceId,input.workspace,input.session,'chat.send') }
        return result
      })
      const routes:MigrationRoutes=config.migration?{ migration:config.migration }:config.embedded?{ complete:true }:{
        blockPair:()=>this.adding||!!this.current?.secondary,
        offer:()=>{
          const candidate=this.current?.secondary
          return candidate?.bridge.isCurrent(candidate.offer.address)?candidate.offer:undefined
        },
      }
      const makeEmbeddedRelease=(peer:string,pin:string)=>new MobileDistribution({ address:peer,port:29443,fingerprint:pin,overlay:true,transport:'embedded' },
        pairs,config.apk,config.sha256)
      const server = await this.gatewayFactory({
        address,port,cert,key,overlay,pairs,...(config.embedded?{ embedded:config.embedded }:{}),takeApk:path=>release.take(path),
        dispatch:execute,routes,
      })
      if (generation !== this.generation) {
        server.close()
        throw new Error('Mobile access stopped')
      }
      this.current = {
        pairs,dispatch:execute,voiceDiagnostics,release,routes,makeEmbeddedRelease,close:server.close,workspace,resolve,address,overlay,...(config.embedded?{ transport:'embedded' as const }:{}),mediaReady:!!config.readMedia,
        noteReady:!!config.saveNote,calls,...(speaker?{ speaker }:{}),
        ...(config.closeVoice?{ closeVoice:config.closeVoice }:{}),...(speech?{ speech }:{}),
      }
    } finally { this.starting = false }
  }

  /** Attach a new, certified private listener to the exact same pairing and dispatch registry. */
  async addEmbeddedMigration(config:{ address:string;cert:string;key:string;bridge:EmbeddedGatewayBridge;migration:NonNullable<MigrationRoutes['migration']> }):Promise<void>{
    const active=this.active()
    if(active.transport==='embedded'||active.address===config.address||!config.bridge.isCurrent(config.address)||this.adding)throw Error('Migration unavailable')
    if(active.secondary){
      if(active.secondary.offer.address===config.address&&active.secondary.offer.offer===config.migration.offer)return
      throw Error('Migration already prepared')
    }
    this.adding=true
    try{
      const routes:MigrationRoutes={ migration:config.migration }
      const release=active.makeEmbeddedRelease(config.address,certificatePin(config.cert))
      const server=await this.gatewayFactory({ address:config.address,port:29443,overlay:true,cert:config.cert,key:config.key,
        pairs:active.pairs,dispatch:active.dispatch,embedded:config.bridge,routes,takeApk:path=>release.take(path) })
      if(this.current!==active){server.close();throw Error('Migration stopped')}
      active.secondary={ offer:{ address:config.address,port:29443,pin:server.fingerprint,overlay:true,transport:'embedded',offer:config.migration.offer },
        bridge:config.bridge,close:server.close,routes,release }
    }finally{this.adding=false}
  }
  /** Called by the owner Host only after the encrypted store atomically promotes
   * every confirmed grant. Keep the established registry and call state; no
   * additional QR or Host restart is necessary.
   */
  promoteEmbeddedMigration(offer:string):boolean{
    const active=this.current
    if(!active)return false
    const secondary=active.secondary
    if(secondary&&secondary.offer.offer===offer){
      active.pairs.discardUnconfirmed()
      const previousClose=active.close
      // Existing old invitations can never admit a new device on the retired route.
      active.routes.blockPair=()=>true
      delete active.routes.offer
      delete secondary.routes.migration
      secondary.routes.complete=true
      active.address=secondary.offer.address;active.overlay=true;active.transport='embedded'
      active.release=secondary.release;active.routes=secondary.routes;active.close=secondary.close
      delete active.secondary
      previousClose()
      return true
    }
    if(active.transport==='embedded'&&active.routes.migration?.offer===offer){
      active.pairs.discardUnconfirmed()
      delete active.routes.migration
      active.routes.complete=true
      return true
    }
    return false
  }
  stopEmbeddedMigration():void{
    const active=this.current
    if(active?.secondary){active.secondary.close();delete active.secondary}
  }
  private active(): Active {
    if (!this.current) throw new Error('Mobile access is disabled')
    return this.current
  }

  status() { return { active: !!this.current, devices: this.current?.pairs.list() ?? [],
    ...(this.current?{ address:this.current.address,overlay:this.current.overlay,
      ...(this.current.transport?{ transport:this.current.transport }:{}),
      ...(this.adding||this.current.secondary||this.current.routes.migration?{ migrationPending:true as const }:{}),
      voiceDiagnostics:{ asrReady:!!this.current.speech,ttsReady:!!this.current.speaker,activeCalls:this.current.calls.size,
        ...this.current.voiceDiagnostics.snapshot() } }:{}) } }
  download() { return this.active().release.download() }
  invite(id: string, actions: Parameters<Pairings['invite']>[2]) {
    const current=this.active()
    if(this.adding||current.secondary||current.routes.migration)throw Error('Private route migration in progress')
    const { workspace, resolve, release } = current
    if (!id || resolve(id)?.id !== id) throw new Error('No active session')
    if (actions.includes('voice.note')&&!this.active().noteReady)throw new Error('Voice note storage unavailable')
    if (actions.includes('attachment.read')&&!this.active().mediaReady) throw new Error('Attachment reader unavailable')
    if (actions.some(action => action.startsWith('voice.')) && !this.active().speech) throw new Error('Voice unavailable')
    return release.pair(workspace, id, actions)
  }

  confirm(id: string) {
    const active=this.active()
    if(this.adding||active.secondary||active.routes.migration)throw Error('Private route migration in progress')
    active.pairs.confirm(id)
  }
  setNavigation(id:string,allowed:boolean){this.active().pairs.setNavigation(id,allowed)}
  deleted(session:string, createEmpty:()=>Promise<string>){
    const active=this.current
    if(!active)return
    for(const id of active.pairs.deleted(session,createEmpty)){
      active.calls.delete(id)
      active.speech?.cancel(id)
      active.speaker?.cancel(id)
    }
  }
  revoke(id: string) {
    const active = this.active()
    active.pairs.revoke(id)
    active.speech?.cancel(id)
    active.speaker?.cancel(id)
    active.calls.delete(id)
  }
  stop(): void { this.shutdown(true) }
  /** Host disposal preserves only confirmed, explicitly remembered grants. */
  suspend():void{this.shutdown(false)}
  private shutdown(revoke:boolean):void{
    this.generation++
    const active=this.current
    delete this.current
    if(!active)return
    try{if(revoke)active.pairs.clear();else active.pairs.suspend()}
    finally{
      active.speech?.close();active.speaker?.close();active.calls.clear()
      active.closeVoice?.();active.secondary?.close();active.close()
    }
  }
}

export { LocalAsr } from './asr.ts'
export { ResidentTts } from './resident-tts.ts'
export type { MobileMediaRef } from './media.ts'
export { privateAddress } from './protocol.ts'

export { publicReleaseQr } from './distribution.ts'

export { openRememberedStore, rememberedPairingAvailable, rememberedOptIn, enableRemembered, disableRemembered } from './remembered.ts'
export type { EncryptedPairingStore, RememberedGateway, PendingGatewayMigration } from './pairing-store.ts'

export { EmbeddedNetworkManager } from './embedded-network.ts'
