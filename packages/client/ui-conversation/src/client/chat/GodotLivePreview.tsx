import { useEffect, useRef, useState } from 'react'
import type { HardnessArtifactValue } from '../artifact.ts'
import { isRecord } from './visual-value.ts'
import styles from './HardnessArtifactNodeView.module.css'

interface LiveFrame {
  readonly sha256: string
  readonly renderFrame: number
  readonly status: 'running' | 'paused' | 'stopped' | 'stale'
  readonly capturedAt: number
}

function liveUrl(payload: HardnessArtifactValue): string | undefined {
  let value: unknown = payload
  if(typeof payload==='string') {
    try {value=JSON.parse(payload) as unknown}catch{return undefined}
  }
  if(!isRecord(value)||value.engine!=='godot'||typeof value.url!=='string')return undefined
  return /^\/phoenix-games\/live\/[a-f0-9]{48}\/status\.json$/u.test(value.url)?value.url:undefined
}

function parseFrame(value: unknown): LiveFrame | undefined {
  if(!isRecord(value)||value.engine!=='godot'||typeof value.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(value.sha256)
    ||typeof value.renderFrame!=='number'||!Number.isSafeInteger(value.renderFrame)
    ||typeof value.capturedAt!=='number'||!Number.isFinite(value.capturedAt)
    ||(value.status!=='running'&&value.status!=='paused'&&value.status!=='stopped'&&value.status!=='stale'))return undefined
  return { sha256:value.sha256,renderFrame:value.renderFrame,capturedAt:value.capturedAt,status:value.status }
}

export function GodotLivePreview({ payload,title }:{ readonly payload:HardnessArtifactValue;readonly title:string }) {
  const url=liveUrl(payload)
  const view=useRef<HTMLDivElement>(null)
  const [frame,setFrame]=useState<LiveFrame>()
  const [failed,setFailed]=useState(false)
  useEffect(()=>{
    setFrame(undefined)
    setFailed(false)
    if(url===undefined)return
    const abort=new AbortController()
    let timeout: ReturnType<typeof setTimeout>|undefined
    async function poll(){
      if(abort.signal.aborted)return
      try {
        const response=await fetch(url??'',{ cache:'no-store',signal:abort.signal })
        if(!response.ok)throw Error('Capture unavailable')
        const next=parseFrame(await response.json())
        if(next===undefined)throw Error('Capture receipt invalid')
        if(!abort.signal.aborted){setFrame(next);setFailed(false)}
      }catch{if(!abort.signal.aborted)setFailed(true)}
      if(!abort.signal.aborted)timeout=setTimeout(()=>{void poll()},1800)
    }
    void poll()
    return ()=>{abort.abort();if(timeout!==undefined)clearTimeout(timeout)}
  },[url])
  if(url===undefined)return <p className={styles.gameError} role="alert">Dirección de vista Godot Live inválida.</p>
  const label=failed?'Captura interrumpida; intentando recuperar':
    frame?.status==='running'?'Vista en vivo':frame?.status==='stale'?'Captura desactualizada':
      frame?.status==='paused'?'Captura pausada':frame?.status==='stopped'?'Juego detenido':'Esperando captura nativa'
  return <section className={styles.gameStudio} data-phoenix-game-studio="godot-live">
    <header className={styles.gameHeader}>
      <h2 className={styles.gameTitle}>{title}</h2>
      <div className={styles.gameActions}>
        <span role="status" className={styles.note}>{label}{frame?' · Fotograma '+String(frame.renderFrame):''}</span>
        <button type="button" className={styles.gameAction} onClick={()=>{void view.current?.requestFullscreen?.().catch(()=>{})}}>Pantalla completa</button>
      </div>
    </header>
    <div ref={view} className={styles.gameViewport} style={{ background:'#10141d',display:'grid',placeItems:'center',minHeight:240 }}>
      {frame?<img alt={title} src={url.replace('status.json','frame.png')+'?v='+frame.sha256}
        style={{ display:'block',width:'100%',maxHeight:'80vh',objectFit:'contain' }}/>:
        <p className={styles.note}>{failed?'No hay una captura disponible.':'Esperando a Godot...'}</p>}
    </div>
    <p className={styles.note}>Fotogramas reales de verificación. No es el juego final ni una certificación artística.</p>
  </section>
}
