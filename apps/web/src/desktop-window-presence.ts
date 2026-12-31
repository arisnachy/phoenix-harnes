/** Reuse the same local Phoenix browser view, even when its managed Host changes. */
const ENDPOINT='/phoenix-desktop-window'
function browserFamily():'chrome'|'edge'|'other'{
  const agent=typeof navigator==='undefined'?'':navigator.userAgent
  return /Edg\//u.test(agent)?'edge':/Chrome\//u.test(agent)?'chrome':'other'
}
function payload(action:'pulse'|'release',id:string):RequestInit {
  return { method:'POST',headers:{ 'content-type':'application/json','x-phoenix-desktop-window':'1' },
    body:JSON.stringify({ action,id,...(action==='pulse'?{ browser:browserFamily() }:{}) }),cache:'no-store' }
}
function localDesktop():boolean {
  return location.protocol==='http:'&&location.port==='3080'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname)
}
function tabId():string{
  try{
    const previous=sessionStorage.getItem('phoenix-desktop-tab')
    const nav=(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined)?.type
    if(previous&&/^[a-f0-9-]{36}$/iu.test(previous)&&(nav==='reload'||nav==='back_forward'))return previous
    const id=crypto.randomUUID();sessionStorage.setItem('phoenix-desktop-tab',id);return id
  }catch{return crypto.randomUUID()}
}
interface Pulse{ primary:boolean;generation:string;refresh:string }
async function pulse(id:string):Promise<Pulse|undefined>{
  try{
    const res=await fetch(ENDPOINT,{ ...payload('pulse',id),signal:AbortSignal.timeout(900) })
    if(!res.ok)return undefined
    const value:unknown=await res.json()
    if(!value||typeof value!=='object')return undefined
    const row=value as Partial<Pulse>
    if(typeof row.primary!=='boolean'||typeof row.generation!=='string'||typeof row.refresh!=='string')return undefined
    return row as Pulse
  }catch{return undefined}
}
function unsavedText():boolean{
  if([...document.querySelectorAll('textarea')].some(el=>el.getClientRects().length>0&&el.value.trim().length>0))return true
  const active=document.activeElement
  if(active instanceof HTMLTextAreaElement||active instanceof HTMLInputElement)return active.value.trim().length>0
  return active instanceof HTMLElement&&active.isContentEditable&&active.innerText.trim().length>0
}
/** Reserve the current local browser tab and refresh it on a Host generation change.
 * @param root - Web application mount element before user work is loaded.
 * @returns Whether this browser tab should mount the application.
 */
export async function startDesktopWindowPresence(root:HTMLElement):Promise<boolean>{
  if(!localDesktop())return true
  const id=tabId()
  let state=await pulse(id)
  if(state?.primary===false){
    // This newly created duplicate never mounted a user workspace. Closing it
    // is best-effort; browsers may disallow closing a user-opened tab.
    root.textContent='PHOENIX ya está abierto en otra ventana.'
    // Some user-opened tabs cannot close themselves. Track only this empty
    // duplicate, without mounting ChatView or reading any user conversation.
    let timer:number|undefined,checking=false,reloading=false
    const tick=async()=>{
      if(checking||reloading)return
      checking=true
      try{
        const next=await pulse(id)
        if(next?.primary){reloading=true;window.location.reload()}
      }finally{checking=false}
    }
    const wake=()=>{
      if(reloading)return
      if(timer===undefined)timer=window.setInterval(()=>{void tick()},5000)
      void tick()
    }
    const hide=(event?:PageTransitionEvent)=>{
      clearInterval(timer);timer=undefined
      if(event?.persisted)return
      window.removeEventListener('pageshow',wake)
      window.removeEventListener('pagehide',hide)
      window.removeEventListener('focus',wake)
      if(!reloading)void fetch(ENDPOINT,{ ...payload('release',id),keepalive:true }).catch(()=>{})
    }
    timer=window.setInterval(()=>{void tick()},5000)
    window.addEventListener('pageshow',wake)
    window.addEventListener('pagehide',hide)
    window.addEventListener('focus',wake)
    try{window.close()}catch{/* preserve the existing user window */}
    return false
  }
  let checking=false,reloading=false,lastInput=0
  const onInput=()=>{lastInput=Date.now()}
  window.addEventListener('input',onInput,true)
  window.addEventListener('keydown',onInput,true)
  const tick=async()=>{
    if(checking||reloading)return
    checking=true
    try{
      const next=await pulse(id)
      if(!next?.primary)return
      if(state!==undefined&&(next.generation!==state.generation||next.refresh!==state.refresh)){
        if(unsavedText()||Date.now()-lastInput<3000)return
        state=next;reloading=true;window.location.reload();return
      }
      state=next
    }finally{checking=false}
  }
  let timer:number|undefined
  const startTimer=()=>{if(timer===undefined)timer=window.setInterval(()=>{void tick()},5000)}
  const wake=()=>{if(!reloading){startTimer();void tick()}}
  const visible=()=>{if(document.visibilityState==='visible')wake()}
  const hide=(event?:PageTransitionEvent)=>{
    clearInterval(timer);timer=undefined
    // Back/forward cache suspends the page, not the tab. Retain the lease and
    // re-establish presence immediately when the same page is restored.
    if(event?.persisted)return
    window.removeEventListener('input',onInput,true)
    window.removeEventListener('keydown',onInput,true)
    window.removeEventListener('pageshow',wake)
    window.removeEventListener('focus',wake)
    window.removeEventListener('online',wake)
    window.removeEventListener('pagehide',hide)
    document.removeEventListener('visibilitychange',visible)
    if(!reloading)void fetch(ENDPOINT,{ ...payload('release',id),keepalive:true }).catch(()=>{})
  }
  startTimer()
  window.addEventListener('pageshow',wake)
  window.addEventListener('focus',wake)
  window.addEventListener('online',wake)
  window.addEventListener('pagehide',hide)
  document.addEventListener('visibilitychange',visible)
  return true
}
