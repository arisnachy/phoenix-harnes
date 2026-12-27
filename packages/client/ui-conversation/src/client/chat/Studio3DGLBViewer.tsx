import { useEffect, useRef, useState } from 'react'
import type { ModelViewerElement } from '@google/model-viewer'
import styles from './Studio3DGLBViewer.module.css'

interface Studio3DGLBViewerProps {
  readonly modelUrl: string
  readonly title: string
  readonly onError?: () => void
}

export function Studio3DGLBViewer({ modelUrl,title,onError }:Studio3DGLBViewerProps) {
  const host = useRef<HTMLDivElement>(null)
  const player = useRef<ModelViewerElement | null>(null)
  const error = useRef(onError)
  error.current = onError
  const [clips,setClips] = useState<string[]>([])
  const [ready,setReady] = useState(false)
  const [playing,setPlaying] = useState(false)
  const [spin,setSpin] = useState(false)
  const [light,setLight] = useState(false)
  const [time,setTime] = useState(0)
  const [duration,setDuration] = useState(0)
  const [expanded,setExpanded] = useState(false)
  useEffect(()=>{
    const root = host.current
    if (!root) return
    const abort = new AbortController()
    const { signal } = abort
    let timer: number | undefined
    const fail = () => { if (!signal.aborted) error.current?.() }
    document.addEventListener('fullscreenchange',()=>{setExpanded(document.fullscreenElement === root.parentElement)},{ signal })
    void import('@google/model-viewer').then(()=>{
      if (signal.aborted) return
      const model = document.createElement('model-viewer')
      player.current = model
      model.setAttribute('camera-controls','')
      model.setAttribute('interaction-prompt','none')
      model.setAttribute('shadow-intensity','0.85')
      model.setAttribute('shadow-softness','0.9')
      model.setAttribute('environment-image','neutral')
      model.setAttribute('alt',title)
      model.style.cssText='display:block;width:100%;height:100%;--progress-bar-color:#ffab69'
      model.addEventListener('error',fail,{ signal })
      model.addEventListener('load',()=>{
        if (signal.aborted) return
        setReady(true)
        const names = model.availableAnimations
        setClips(names)
        if (names.length) {
          model.animationName = names[0]
          if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) model.play()
          timer = window.setInterval(()=>{
            if (!document.hidden) {
              setTime(model.currentTime)
              setDuration(model.duration)
              setPlaying(!model.paused)
            }
          },100)
        }
      },{ signal,once:true })
      root.replaceChildren(model)
      model.src = modelUrl
    }).catch(fail)
    return ()=>{
      abort.abort()
      window.clearInterval(timer)
      player.current?.pause()
      player.current = null
      root.replaceChildren()
    }
  },[modelUrl,title])
  return <section className={styles['viewer']} aria-label={'Visor 3D: '+title}>
    <div className={styles['bar']}>
      <strong>{!ready?'Cargando 3D…':clips.length?'Animación 3D':'Modelo estático'}</strong>
      <button type="button" onClick={()=>{setLight(!light)}}>{light?'Fondo oscuro':'Fondo claro'}</button>
      <button type="button" disabled={!ready} aria-pressed={spin} onClick={()=>{
        if(player.current) player.current.autoRotate=!spin
        setSpin(!spin)
      }}>Girar cámara</button>
      <button type="button" disabled={!ready} onClick={()=>{
        const m=player.current
        if (!m) return
        m.autoRotate=false
        setSpin(false)
        m.resetTurntableRotation()
        m.cameraOrbit='auto auto auto'
        m.cameraTarget='auto auto auto'
        m.fieldOfView='auto'
        m.jumpCameraToGoal()
      }}>Reencuadrar</button>
      {document.fullscreenEnabled && <button type="button" onClick={(e)=>{
        const root=e.currentTarget.closest('section')
        if(expanded) void document.exitFullscreen().catch(()=>{})
        else void root?.requestFullscreen().catch(()=>{})
      }}>{expanded?'Salir':'Ampliar'}</button>}
    </div>
    <div ref={host} className={styles['stage']} data-light={light}/>
    {clips.length>0 && <div className={styles['bar']}>
      <button type="button" onClick={()=>{
        const m=player.current
        if(m?.paused) m.play()
        else m?.pause()
      }}>{playing?'Pausar':'Reproducir'}</button>
      <select aria-label="Animación" onChange={(e)=>{
        const m=player.current
        if(m){m.animationName=e.target.value;m.currentTime=0;m.play()}
      }}>{clips.map((clip,i)=><option key={i} value={clip}>{clip || 'Clip '+String(i+1)}</option>)}</select>
      <input type="range" aria-label="Tiempo de animación" min={0} max={duration} step={0.01} value={time}
        onChange={(e)=>{const m=player.current;if(m){m.pause();m.currentTime=e.target.valueAsNumber;setTime(m.currentTime)}}}/>
      <output>{time.toFixed(1)} / {duration.toFixed(1)} s</output>
      <select aria-label="Velocidad" defaultValue="1" onChange={(e)=>{if(player.current)player.current.timeScale=Number(e.target.value)}}>
        {[0.25,0.5,1,1.5,2].map(rate=><option key={rate} value={rate}>{rate}×</option>)}
      </select>
    </div>}
  </section>
}
