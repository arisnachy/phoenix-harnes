/** Reuse the same local Phoenix browser view, even when its managed Host changes. */
const ENDPOINT='/phoenix-desktop-window'
function payload(action:'pulse'|'release',id:string):RequestInit {
  return { method:'POST',headers:{ 'content-type':'application/json','x-phoenix-desktop-window':'1' },
    body:JSON.stringify({ action,id }),cache:'no-store' }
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
  return active instanceof HTMLElement&&active.isContentEditable&&(active.innerText??'').trim().length>0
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
  const timer=window.setInterval(()=>{void tick()},5000)
  window.addEventListener('pagehide',()=>{
    clearInterval(timer)
    window.removeEventListener('input',onInput,true)
    window.removeEventListener('keydown',onInput,true)
    if(!reloading)void fetch(ENDPOINT,{ ...payload('release',id),keepalive:true }).catch(()=>{})
  },{ once:true })
  return true
}
