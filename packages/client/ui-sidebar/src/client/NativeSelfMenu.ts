/** Native navigation self-model. Only first-party destinations; no scripts, URLs or privileges. */
export const NATIVE_MENU_KEY = 'phoenix.self.navigation.v1'
/** Local storage key for the most recent validated navigation recovery point. */
export const NATIVE_CHECKPOINT_KEY = 'phoenix.self.navigation.checkpoint.v1'
/** Allowed built-in destinations for native navigation entries. */
export const NATIVE_TARGETS = ['home','tasks','connectors','team','library','healthia'] as const
/** Identifier of an allowed built-in destination. */
export type NativeTarget = typeof NATIVE_TARGETS[number]
/** Stable menu entry targeted at an existing destination, with an optional label override. */
export type NativeEntry = { readonly id:string; readonly target:NativeTarget; readonly label?:string }
/** Versioned set of navigation entries used to detect stale updates. */
export type NativeRevision = { readonly revision:number; readonly entries:readonly NativeEntry[] }
type Ledger = { readonly current:NativeRevision; readonly previous?:NativeRevision }
type Store = Pick<Storage,'getItem'|'setItem'>
/** Operations recognized by the native navigation command parser. */
export const NATIVE_ACTIONS = ['inspect','open','rename','move','add','remove','restore'] as const
type NativeAction = typeof NATIVE_ACTIONS[number]
/** Validated navigation operation, carrying the expected revision when edits require it. */
export type NativeCommand = { readonly appId:'general'; readonly operation:'native-menu'; readonly menuAction:NativeAction; readonly sectionId?:string; readonly label?:string; readonly target?:NativeTarget; readonly direction?:'up'|'down'; readonly expectedRevision?:number }
const id = (v:unknown):v is string => typeof v==='string'&&/^[a-z][a-z0-9-]{0,47}$/u.test(v)
const label = (v:unknown):v is string => typeof v==='string'&&v===v.trim()&&v.length>0&&v.length<=60&&!/[<>\u0000-\u001f\u007f]/u.test(v)
const target = (v:unknown):v is NativeTarget => NATIVE_TARGETS.includes(v as NativeTarget)
const revision = (v:unknown):v is number => Number.isSafeInteger(v)&&Number(v)>=0&&Number(v)<Number.MAX_SAFE_INTEGER
const baseIds = NATIVE_TARGETS.slice(0,5)
const defaults = ():NativeRevision => ({ revision:0,entries:baseIds.map(value=>({ id:value,target:value })) })
const record = (v:unknown):v is Record<string,unknown> => !!v&&typeof v==='object'&&!Array.isArray(v)
function validRevision(v:unknown):v is NativeRevision {
  if(!record(v)||!revision(v.revision)||!Array.isArray(v.entries)||v.entries.length<5||v.entries.length>20)return false
  const seen=new Set<string>()
  for(const e of v.entries){
    if(!record(e)||!id(e.id)||seen.has(e.id)||!target(e.target)||(e.label!==undefined&&!label(e.label))||Object.keys(e).some(k=>!['id','target','label'].includes(k)))return false
    if(baseIds.includes(e.id as NativeTarget)?e.id!==e.target:!e.id.startsWith('shortcut-'))return false
    seen.add(e.id)
  }
  return baseIds.every(key=>seen.has(key))
}
function read(store:Store):Ledger {
  const raw=store.getItem(NATIVE_MENU_KEY)
  if(raw===null)return { current:defaults() }
  if(raw.length>20000)throw Error('NATIVE_MENU_STORAGE_INVALID')
  const v:unknown=JSON.parse(raw)
  if(!record(v)||!validRevision(v.current)||(v.previous!==undefined&&!validRevision(v.previous)))throw Error('NATIVE_MENU_STORAGE_INVALID')
  return { current:v.current,...(v.previous?{ previous:v.previous as NativeRevision }:{}) }
}
/**
 * Read the current navigation revision with a safe default on invalid storage.
 * @param store - Local storage interface for the menu ledger.
 * @returns Current valid revision or the built-in default navigation.
 */
export function readNativeMenu(store:Store):NativeRevision {
  try{return read(store).current}catch{return defaults()}
}
/** Only validated navigation metadata may become a checkpoint. Never copy corrupt raw data. */
function checkpoint(store:Store,state:NativeRevision):void {
  try {store.setItem(NATIVE_CHECKPOINT_KEY,JSON.stringify(state))}catch{/* main state remains authoritative */}
}
function candidate(raw:string|null):NativeRevision|undefined{
  if(!raw||raw.length>20000)return undefined
  try{const value:unknown=JSON.parse(raw);return validRevision(value)?value:undefined}catch{return undefined}
}
/** Navigation state and outcome from inspecting or recovering its local ledger. */
export type NativeRecovery = { state:NativeRevision;status:'healthy'|'restored'|'defaulted'|'unavailable' }
/**
 * Bounded, local, automatic recovery; never changes permissions, app records or routes.
 * @param store - Local storage interface for the ledger and recovery checkpoint.
 * @param now - Timestamp used as a lower bound for the new revision when valid.
 * @returns Current, restored, or default navigation state plus recovery status.
 */
export function recoverNativeMenu(store:Store,now=Date.now()):NativeRecovery {
  try{
    const raw=store.getItem(NATIVE_MENU_KEY)
    if(raw===null)return { state:defaults(),status:'healthy' }
    try{
      const state=read(store).current
      checkpoint(store,state)
      return { state,status:'healthy' }
    }catch{/* Only the native ledger is damaged. */}
    const valid:NativeRevision[]=[]
    if(raw.length<=20000){
      try{
        const parsed:unknown=JSON.parse(raw)
        if(record(parsed)){
          if(validRevision(parsed.current))valid.push(parsed.current)
          if(validRevision(parsed.previous))valid.push(parsed.previous)
        }
      }catch{/* no trustworthy embedded checkpoint */}
    }
    const backup=candidate(store.getItem(NATIVE_CHECKPOINT_KEY))
    if(backup)valid.push(backup)
    const newest=valid.sort((a,b)=>b.revision-a.revision)[0]
    // A fresh revision invalidates commands approved against the damaged ledger.
    const base=newest??defaults()
    const nextRevision=Math.max(base.revision+1,Number.isSafeInteger(now)&&now>=0?now:0)
    if(!revision(nextRevision))return { state:base,status:'unavailable' }
    const state:NativeRevision={ revision:nextRevision,entries:base.entries }
    store.setItem(NATIVE_MENU_KEY,JSON.stringify({ current:state }))
    if(JSON.stringify(read(store).current)!==JSON.stringify(state))throw Error('NATIVE_RECOVERY_VERIFY_FAILED')
    checkpoint(store,state)
    return { state,status:newest?'restored':'defaulted' }
  }catch{return { state:readNativeMenu(store),status:'unavailable' }}
}
/**
 * Reject malformed operations and unknown action-specific fields.
 * @param value - Untrusted command payload to validate.
 * @returns Validated native navigation command or null.
 */
export function parseNativeMenuCommand(value:unknown):NativeCommand|null {
  if(!record(value)||value.appId!=='general'||value.operation!=='native-menu'||!NATIVE_ACTIONS.includes(value.menuAction as NativeAction))return null
  const action=value.menuAction as NativeAction
  const base=['appId','operation','menuAction']
  const extra:Record<NativeAction,string[]>={ inspect:[],open:['sectionId'],rename:['sectionId','label','expectedRevision'],move:['sectionId','direction','expectedRevision'],add:['sectionId','label','target','expectedRevision'],remove:['sectionId','expectedRevision'],restore:['expectedRevision'] }
  if(Object.keys(value).some(k=>![...base,...extra[action]].includes(k)))return null
  if(!['inspect','restore'].includes(action)&&!id(value.sectionId))return null
  if(!['inspect','open'].includes(action)&&!revision(value.expectedRevision))return null
  if(['rename','add'].includes(action)&&!label(value.label))return null
  if(action==='add'&&(!target(value.target)||!String(value.sectionId).startsWith('shortcut-')))return null
  if(action==='move'&&!['up','down'].includes(String(value.direction)))return null
  return value as unknown as NativeCommand
}
/**
 * Inspect, open, preview, or apply a native menu operation.
 * @param store - Local storage interface for the menu ledger and checkpoint.
 * @param raw - Command payload to validate before handling.
 * @param apply - Whether a valid edit should persist; false performs a preflight.
 * @returns Observed state, any opened destination, and the operation outcome code.
 */
export function nativeMenuOperation(store:Store,raw:unknown,apply=false):{ state:NativeRevision;opened?:NativeTarget;reason:string }{
  const cmd=parseNativeMenuCommand(raw)
  if(!cmd)throw Error('INVALID_NATIVE_MENU_COMMAND')
  const ledger=read(store), current=ledger.current, entries=[...current.entries]
  const i=entries.findIndex(e=>e.id===cmd.sectionId)
  const entry=entries[i]
  if(cmd.menuAction==='inspect')return { state:current,reason:'NATIVE_MENU_INVENTORY' }
  if(cmd.menuAction==='open'){
    if(!entry)throw Error('UNKNOWN_NATIVE_MENU')
    return { state:current,opened:entry.target,reason:'NATIVE_NAVIGATION' }
  }
  if(cmd.expectedRevision!==current.revision)throw Error('STALE_NATIVE_MENU_REVISION')
  if(cmd.menuAction==='restore'){
    if(!ledger.previous)throw Error('NATIVE_MENU_NO_ROLLBACK')
    entries.splice(0,entries.length,...ledger.previous.entries)
  }else if(cmd.menuAction==='add'){
    if(i>=0||entries.length>=20)throw Error('DUPLICATE_OR_LIMIT')
    if(cmd.sectionId===undefined||cmd.target===undefined||cmd.label===undefined)throw Error('INVALID_NATIVE_MENU_COMMAND')
    entries.push({ id:cmd.sectionId,target:cmd.target,label:cmd.label })
  }else{
    if(!entry)throw Error('UNKNOWN_NATIVE_MENU')
    if(cmd.menuAction==='rename'){
      if(cmd.label===undefined)throw Error('INVALID_NATIVE_MENU_COMMAND')
      entries[i]={ ...entry,label:cmd.label }
    }
    if(cmd.menuAction==='remove'){
      if(!entry.id.startsWith('shortcut-'))throw Error('PROTECTED_NATIVE_MENU')
      entries.splice(i,1)
    }
    if(cmd.menuAction==='move'){
      const j=i+(cmd.direction==='up'?-1:1)
      if(j<0||j>=entries.length)throw Error('NATIVE_MENU_EDGE')
      entries.splice(i,1)
      entries.splice(j,0,entry)
    }
  }
  const next={ revision:current.revision+1,entries }
  if(!validRevision(next))throw Error('INVALID_NATIVE_MENU_RESULT')
  if(apply){
    // Critical local change: require an independently readable recovery point.
    const before=store.getItem(NATIVE_MENU_KEY)
    const backup=JSON.stringify(current)
    store.setItem(NATIVE_CHECKPOINT_KEY,backup)
    if(store.getItem(NATIVE_CHECKPOINT_KEY)!==backup)throw Error('NATIVE_MENU_CHECKPOINT_FAILED')
    if(store.getItem(NATIVE_MENU_KEY)!==before)throw Error('STALE_NATIVE_MENU_REVISION')
    const payload=JSON.stringify({ current:next,previous:current })
    try{
      store.setItem(NATIVE_MENU_KEY,payload)
      const observed=read(store).current
      if(JSON.stringify(observed)!==JSON.stringify(next))throw Error('NATIVE_MENU_VERIFY_FAILED')
      checkpoint(store,observed)
    }catch{
      // Never overwrite a valid, unrelated revision from another window.
      const raw=store.getItem(NATIVE_MENU_KEY)
      if(raw===before)throw Error('NATIVE_MENU_WRITE_FAILED_UNCHANGED')
      if(raw!==payload){
        try{read(store);throw Error('NATIVE_MENU_CONCURRENT_CHANGE')}
        catch(error){if(error instanceof Error&&error.message==='NATIVE_MENU_CONCURRENT_CHANGE')throw error}
      }
      const restored:NativeRevision={ revision:next.revision+1,entries:current.entries }
      if(!validRevision(restored))throw Error('NATIVE_MENU_ROLLBACK_FAILED')
      try{
        store.setItem(NATIVE_MENU_KEY,JSON.stringify({ current:restored,previous:current }))
        if(JSON.stringify(read(store).current)!==JSON.stringify(restored))throw Error('verify')
        checkpoint(store,restored)
      }catch{throw Error('NATIVE_MENU_ROLLBACK_FAILED')}
      throw Error('NATIVE_MENU_CHANGE_REVERTED')
    }
  }
  return { state:apply?next:current,reason:apply?'NATIVE_MENU_SAVED':'NATIVE_MENU_PREFLIGHT' }
}
