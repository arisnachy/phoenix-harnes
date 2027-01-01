import { useCallback, useEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import css from './MobileConnectionSection.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings'>
type MobileStatus = {
  ready: boolean
  active: boolean
  rememberAvailable?: boolean
  remembered?: boolean
  migrationPending?:boolean
  recoveryError?: boolean
  address?: string
  transport?:'embedded'
  embedded?:{ available:boolean;enabled:boolean;ready:boolean;state:string }
  addresses: { address: string; overlay: boolean; transport?:'embedded' }[]
  sessions: { id: string; label: string }[]
  devices: { id: string; confirmed: boolean }[]
}
type QrReceipt = { qr: string; sha256?: string; manual?: string; expiresAt?: number; url?: string }
async function invoke(action:string,extra:Record<string,unknown>={}) {
  const response=await fetch('/phoenix-mobile/api',{
    method:'POST',headers:{ 'content-type':'application/json','x-phoenix-mini-browser':'1' },
    body:JSON.stringify({ action,...extra }),cache:'no-store',credentials:'same-origin',
  })
  if(!response.ok)throw Error('mobile-host-rejected')
  return response.json()
}

function officialSignIn(value:unknown):string|undefined{
  if(typeof value!=='string'||value.length>2048)return undefined
  try{
    const u=new URL(value)
    return u.protocol==='https:'&&u.hostname==='login.tailscale.com'&&!u.port&&!u.username&&!u.password&&!u.hash&&u.pathname.startsWith('/a/')&&u.pathname.length>3?u.href:undefined
  }catch{return undefined}
}

/** Local-owner controls inside the themed Settings shell. Never auto-activates access. */
export function MobileConnectionSection({ t }:Props) {
  const [status,setStatus]=useState<MobileStatus>()
  const [session,setSession]=useState(''),[address,setAddress]=useState('')
  const [remember,setRemember]=useState(true)
  const [receipt,setReceipt]=useState<QrReceipt>(),[busy,setBusy]=useState(false),[error,setError]=useState(false)
  const [remaining,setRemaining]=useState(0)
  const [loginUrl,setLoginUrl]=useState<string>()
  const mounted=useRef(true)
  const refresh=useCallback(async()=>{
    try{
      const data=await invoke('status') as MobileStatus
      if(!mounted.current)return
      setStatus(data)
      if(data.migrationPending)setReceipt(previous=>previous?.manual?undefined:previous)
      if(data.embedded?.ready)setLoginUrl(undefined)
      setSession(previous=>data.sessions.some(x=>x.id===previous)?previous:data.sessions[0]?.id??'')
      setAddress(previous=>data.address??(data.addresses.some(x=>x.address===previous)?previous:data.addresses.find(x=>x.transport==='embedded')?.address??data.addresses[0]?.address??''))
    }catch{if(mounted.current)setError(true)}
  },[])
  useEffect(()=>{
    mounted.current=true;void refresh()
    const timer=window.setInterval(()=>void refresh(),4000)
    return()=>{mounted.current=false;window.clearInterval(timer)}
  },[refresh])
  useEffect(()=>{
    const expiresAt=receipt?.expiresAt
    if(!expiresAt)return
    const tick=()=>{
      const seconds=Math.max(0,Math.ceil((expiresAt-Date.now())/1000))
      setRemaining(seconds)
      if(!seconds)setReceipt(undefined)
    }
    tick();const timer=window.setInterval(tick,500)
    return()=>window.clearInterval(timer)
  },[receipt])
  async function act(action:string,extra:Record<string,unknown>={}) {
    setBusy(true);setError(false)
    try{
      const data=await invoke(action,extra)
      if(!mounted.current)return
      if(typeof data.qr==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u.test(data.qr)&&data.qr.length<500_000){
        setReceipt({ qr:data.qr,...(typeof data.sha256==='string'?{ sha256:data.sha256 }:{}),
          ...(typeof data.manual==='string'?{ manual:data.manual }:{}),...(action==='pair'?{ expiresAt:Date.now()+60_000 }:{}) ,
          ...(action==='download'&&typeof data.url==='string'&&/^https:\/\/raw\.githubusercontent\.com\/arisnachy\/phoenix-harnes\/[a-f0-9]{40}\/packages\/interaction\/mobile-access\/runtime\/PHOENIX-Mobile\.apk$/u.test(data.url)?{ url:data.url }:{}) })
      }else if(action==='stop'||action==='revoke')setReceipt(undefined)
      await refresh()
    }catch{if(mounted.current)setError(true)}
    finally{if(mounted.current)setBusy(false)}
  }
  async function actEmbedded(action:'embedded-enable'|'embedded-login'|'embedded-status'|'embedded-disable'){
    if(action==='embedded-enable'&&!window.confirm(t('mobile.embeddedConfirm')))return
    if(action==='embedded-disable'&&!window.confirm(t('mobile.embeddedDisableConfirm')))return
    setBusy(true);setError(false)
    try{
      const response=await invoke(action,{ confirm:true })
      if(!mounted.current)return
      setLoginUrl(officialSignIn(response.loginUrl))
      if(response.ready===true&&!status?.active&&!status?.remembered)setAddress('')
      await refresh()
    }catch{if(mounted.current)setError(true)}
    finally{if(mounted.current)setBusy(false)}
  }
  function activate(){
    const persist=!!status?.rememberAvailable&&remember
    if(window.confirm(t('mobile.confirmStart')+(persist?'\n'+t('mobile.remember'):'')))void act('start',{ session,address,remember:persist })
  }
  return <div className={css.root}>
    <div className={css.heading}><div><h2>{t('mobile.title')}</h2><p>{t('mobile.description')}</p></div>
      <span className={css.badge} data-active={status?.active===true}>{status?.active?t(status.remembered?'mobile.linkRemembered':'mobile.linkTemporary'):t('mobile.inactive')}</span></div>
    {error&&<p role="alert" className={css.alert}>{t('mobile.error')}</p>}
    {status?.embedded?.available&&<section className={css.card} data-phoenix-embedded-network="">
      <div className={css.heading}><div><h3>{t('mobile.embeddedTitle')}</h3><p>{t('mobile.embeddedDescription')}</p></div>
        <span className={css.badge} data-active={status.embedded.ready}>{t(status.embedded.ready?'mobile.embeddedReady':status.embedded.enabled?'mobile.embeddedPending':'mobile.embeddedOff')}</span></div>
      {status.migrationPending?<p role='status'>{t('mobile.embeddedMigrating')}</p>:status.active&&status.transport!=='embedded'&&<p>{t('mobile.embeddedLegacyPreserved')}</p>}
      <div className={css.buttons}>
        {!status.embedded.enabled?<button type="button" className={css.primary} disabled={busy} onClick={()=>{void actEmbedded('embedded-enable')}}>{t('mobile.embeddedActivate')}</button>:
          <><button type="button" disabled={busy} onClick={()=>{void actEmbedded('embedded-status')}}>{t('mobile.embeddedCheck')}</button>
            {!status.embedded.ready&&<button type="button" className={css.primary} disabled={busy} onClick={()=>{void actEmbedded('embedded-login')}}>{t('mobile.embeddedContinue')}</button>}
            <button type="button" disabled={busy} onClick={()=>{void actEmbedded('embedded-disable')}}>{t('mobile.embeddedDeactivate')}</button></>}
      </div>
      {loginUrl&&<div className={css.links}><a href={loginUrl} target="_blank" rel="noopener noreferrer">{t('mobile.embeddedLogin')}</a></div>}
    </section>}
    <section className={css.card}>
      <h3>{t('mobile.guide')}</h3>
      <ol className={css.guide}>
        <li>{t('mobile.step1')}</li>
        {status?.embedded?.available?<li>{t('mobile.embeddedGuide')}</li>:<li>{t('mobile.step2')}
          <div className={css.links}>
            <a href="https://tailscale.com/download/windows" target="_blank" rel="noopener noreferrer">{t('mobile.pcDownload')}</a>
            <a href="https://play.google.com/store/apps/details?id=com.tailscale.ipn" target="_blank" rel="noopener noreferrer">{t('mobile.androidDownload')}</a>
            <a href="https://tailscale.com/docs/install/windows" target="_blank" rel="noopener noreferrer">{t('mobile.officialGuide')}</a>
          </div>
          <span className={css.badge}>{status?.addresses.some(x=>x.overlay)?t('mobile.tailscaleReady'):t('mobile.tailscalePending')}</span>
        </li>}
        <li>{t('mobile.step3')}</li><li>{t('mobile.step4')}</li><li>{t('mobile.step5')}</li>
        <li><a href='/phoenix-mobile' target='_blank' rel='noopener noreferrer'>{t('mobile.openConsole')}</a></li>
      </ol>
    </section>
    <section className={css.card}>
      <h3>{t('mobile.network')}</h3><p>{t('mobile.remoteHint')}</p>
      <label>{t('mobile.session')}<select value={session} onChange={e=>setSession(e.target.value)} disabled={busy}>
        {!status?.sessions.length&&<option value="">{t('mobile.noSessions')}</option>}
        {status?.sessions.map(x=><option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
      <label>{t('mobile.interface')}<select value={address} onChange={e=>setAddress(e.target.value)} disabled={busy||status?.active}>
        {!status?.addresses.length&&<option value="">{t('mobile.noNetwork')}</option>}
        {status?.addresses.map(x=><option key={x.address} value={x.address}>{x.address} · {x.transport==='embedded'?t('mobile.embeddedRoute'):x.overlay?t('mobile.overlay'):t('mobile.lan')}</option>)}</select></label>
      {status?.rememberAvailable&&<label><input type="checkbox" checked={status.active?!!status.remembered:remember}
        disabled={busy||status.active} onChange={event=>setRemember(event.target.checked)} /> {t('mobile.remember')}</label>}
      {status?.remembered&&!status.active&&<p>{t('mobile.recoveryPending')}</p>}
      {status?.recoveryError&&<p role="alert">{t('mobile.recoveryError')}</p>}
      <div className={css.buttons}>
        <button type="button" className={css.primary} disabled={busy||!status?.ready||status.active||status.remembered||status.recoveryError||!address||!session} onClick={activate}>{t('mobile.start')}</button>
        <button type="button" disabled={busy||(!status?.active&&!status?.remembered&&!status?.recoveryError)} onClick={()=>void act('stop')}>{t('mobile.stop')}</button>
      </div>
    </section>
    <section className={css.card}><h3>{t('mobile.install')}</h3><p>{t('mobile.installHint')}</p>
      <div className={css.buttons}>
        <button type="button" disabled={busy||!status?.ready} onClick={()=>void act('download')}>{t('mobile.downloadQr')}</button>
        <button type="button" className={css.primary} disabled={busy||!status?.active||status.migrationPending||!session} onClick={()=>void act('pair',{ session })}>{t('mobile.pairQr')}</button>
      </div>
      {receipt&&<div className={css.qr}><img src={receipt.qr} alt={t('mobile.qrAlt')}/>
        {receipt.sha256&&<p className={css.hash}>SHA-256: {receipt.sha256}</p>}
        {receipt.url&&<p><a href={receipt.url} target='_blank' rel='noopener noreferrer'>{t('mobile.directDownload')}</a></p>}
        {receipt.expiresAt&&<p aria-live="polite">{t('mobile.expires')} {remaining}s</p>}
        {receipt.manual&&<button type="button" onClick={()=>{if(receipt.manual)void navigator.clipboard.writeText(receipt.manual).catch(()=>setError(true))}}>{t('mobile.copy')}</button>}
      </div>}
    </section>
    <section className={css.card}><h3>{t('mobile.devices')}</h3>
      {!status?.devices.length&&<p>{t('mobile.noDevices')}</p>}
      {status?.devices.map(device=><div className={css.device} key={device.id}>
        <span><strong>{device.id.slice(0,8)}</strong> · {device.confirmed?t('mobile.confirmed'):t('mobile.pending')}</span>
        <button type="button" disabled={busy||!device.confirmed&&status.migrationPending===true} onClick={()=>{
          if(window.confirm(device.confirmed?t('mobile.confirmRevoke'):t('mobile.confirmDevice')))
            void act(device.confirmed?'revoke':'confirm',{ id:device.id })
        }}>{device.confirmed?t('mobile.revoke'):t('mobile.confirm')}</button>
      </div>)}
    </section>
  </div>
}
