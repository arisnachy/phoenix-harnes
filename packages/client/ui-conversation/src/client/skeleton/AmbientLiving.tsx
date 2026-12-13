import { useEffect, useId, useState } from 'react'
import { useCalendarDay } from '../chat/use-calendar-day.ts'

export type AmbientSeason = 'none' | 'christmas' | 'eve' | 'day' | 'new-year-eve' | 'new-year' | 'kings'
const KEY = 'phoenix.ambient.preference.v1'
const EVENT = 'phoenix:ambient-change'
let disabled = false
let initialized = false

/** Resolve the local civil date without a provider or inference request. */
export function ambientSeason(now: Date, off = false): AmbientSeason {
  if (off || !Number.isFinite(now.getTime())) return 'none'
  const m = now.getMonth(), d = now.getDate()
  if (m === 11) {
    if (d === 24) return 'eve'
    if (d === 25) return 'day'
    if (d === 31) return 'new-year-eve'
    return 'christmas'
  }
  if (m === 0 && d <= 6) return d === 1 ? 'new-year' : d >= 5 ? 'kings' : 'christmas'
  return 'none'
}
function readDisabled(): boolean {
  if (typeof window === 'undefined') return false
  if (!initialized) {
    try { disabled = window.localStorage.getItem(KEY) === 'off' } catch { /* memory fallback */ }
    initialized = true
  }
  return disabled
}
export function ambientCommand(text: string): boolean | undefined {
  const value = text.trim().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
    .replace(/^@?(?:finix(?:-local)?|fenix|phoenix|kira)[,:]?\s+/u, '').replace(/[.!?]+$/u, '').trim()
  if (/^(?:quita|retira|elimina|desactiva|apaga) (?:la )?(?:decoracion(?: navidena)?|ambientacion(?: navidena)?|navidad)$/u.test(value)
    || /^(?:vuelve|regresa|restaura) (?:al |el )?(?:diseno|tema|estilo) original$/u.test(value)) return false
  if (/^(?:activa|reactiva|enciende|restaura) (?:la )?(?:decoracion(?: navidena)?|ambientacion(?: navidena)?|navidad)$/u.test(value)
    || /^decora (?:nuevamente )?(?:nuestro|el) espacio$/u.test(value)) return true
  return undefined
}
export function applyAmbientPreference(enabled: boolean): void {
  disabled = !enabled
  initialized = true
  try { window.localStorage.setItem(KEY, disabled ? 'off' : 'auto') } catch { /* memory fallback */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: enabled }))
}
export function useAmbientSeason(): AmbientSeason {
  const day = useCalendarDay()
  const [off, setOff] = useState(readDisabled)
  useEffect(() => {
    const refresh = (): void => { setOff(readDisabled()) }
    const storage = (event: StorageEvent): void => {
      if (event.key === KEY || event.key === null) { initialized = false; refresh() }
    }
    window.addEventListener(EVENT, refresh)
    window.addEventListener('storage', storage)
    refresh()
    return () => { window.removeEventListener(EVENT, refresh); window.removeEventListener('storage', storage) }
  }, [])
  return ambientSeason(new Date(day), off)
}
export function AmbientStatus() {
  const [message, setMessage] = useState('')
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = (event: Event): void => {
      const enabled = (event as CustomEvent<boolean>).detail
      setMessage(enabled ? 'Finix · Ambientación automática activada. Los adornos aparecen en Inicio cuando corresponda.' : 'Finix · Diseño original restaurado.')
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { setMessage('') }, 6000)
    }
    window.addEventListener(EVENT, update)
    return () => { window.removeEventListener(EVENT, update); if (timer !== undefined) clearTimeout(timer) }
  }, [])
  return message ? <div role="status" style={{ textAlign: 'center', fontSize: 12, padding: '6px 12px', color: 'var(--dsw-alias-label-secondary)' }}>{message}</div> : null
}
export function AmbientHat({ season }: { readonly season: AmbientSeason }) {
  const hat = useId().replace(/:/gu, '')
  if (season === 'none') return null
  if (season === 'kings') return <g data-ambient-hat="kings"><path d="M34 23 30 5 47 13 60 0 73 13 90 5 86 23Z" fill="#d7af54" stroke="#a87e34"/><rect x="33" y="20" width="54" height="6" rx="2" fill="#f4d681"/><circle cx="60" cy="17" r="3" fill="#ad493e"/></g>
  if (season === 'new-year' || season === 'new-year-eve') return <g data-ambient-hat="new-year"><path d="M39 24 59 1 80 24Z" fill="#40516d"/><path d="M42 21h35" stroke="#e7c675" strokeWidth="5"/><circle cx="59" cy="3" r="4" fill="#e7c675"/></g>
  return <g data-ambient-hat="christmas">
    <defs>
      <radialGradient id={`cap-${hat}`} cx=".32" cy=".22" r=".84">
        <stop stopColor="#ff8e72"/><stop offset=".52" stopColor="#ec423c"/><stop offset="1" stopColor="#a41c38"/>
      </radialGradient>
      <radialGradient id={`fur-${hat}`} cx=".35" cy=".25" r=".8">
        <stop stopColor="#fff"/><stop offset=".68" stopColor="#fff5e5"/><stop offset="1" stopColor="#ecc6ae"/>
      </radialGradient>
    </defs>
    <path d="M30 24Q34 4 54 3C78 -1 88 9 95 22L79 17 76 26Z" fill={`url(#cap-${hat})`}/>
    <path d="M78 12Q87 13 93 21L82 21Z" fill="#9f1b38"/>
    <path d="M39 15Q44 8 54 7" stroke="#ffb69c" strokeWidth="2" strokeLinecap="round" fill="none"/>
    <path d="M32 24Q56 19 80 24" stroke="#8c3728" opacity=".22" strokeWidth="10" strokeLinecap="round" fill="none"/>
    <path d="M32 22Q56 17 80 22" stroke={`url(#fur-${hat})`} strokeWidth="10" strokeLinecap="round" fill="none"/>
    <circle cx="94" cy="23" r="7" fill={`url(#fur-${hat})`}/>
  </g>
}
function Tree() {
  return <g><rect x="41" y="102" width="12" height="19" rx="2" fill="#8c684c"/><path d="M47 10 20 53H31L10 85H24L0 111H94L70 85H84L63 53H74Z" fill="#4b6954"/><path d="M23 64Q47 79 71 64M13 94Q47 110 81 94" fill="none" stroke="#d9b86f" strokeWidth="2"/><path d="m47 0 3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1Z" fill="#d9b86f"/><g fill="#c76351"><circle cx="38" cy="46" r="4"/><circle cx="60" cy="75" r="4"/><circle cx="33" cy="95" r="4"/></g></g>
}
function Gifts() {
  return <g><rect x="0" y="18" width="31" height="27" rx="3" fill="#ab5340"/><path d="M15 18v27M0 30h31" stroke="#ecd197" strokeWidth="3"/><rect x="36" y="8" width="34" height="37" rx="3" fill="#c6a366"/><path d="M53 8v37M36 22h34" stroke="#fff1c8" strokeWidth="3"/></g>
}
export function AmbientWelcome({ season }: { readonly season: AmbientSeason }) {
  if (season === 'none') return null
  const yearEnd = season === 'new-year-eve' || season === 'new-year'
  const kings = season === 'kings'
  return <div data-ambient-welcome={season} aria-hidden="true" className="phoenix-ambient-welcome">
    <style>{'.phoenix-ambient-welcome{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:0}.phoenix-ambient-welcome svg{display:block;position:absolute}.phoenix-ambient-top{top:0;left:0;width:100%;height:52px}.phoenix-ambient-corner{bottom:8px;right:12px;width:clamp(48px,9%,118px);height:auto}.phoenix-ambient-left{top:66px;left:12px;width:clamp(30px,6%,78px);height:auto}.phoenix-ambient-glow{animation:phoenixAmbientGlow 3.5s ease-in-out infinite alternate}@keyframes phoenixAmbientGlow{from{opacity:.45}to{opacity:1}}@media(max-width:700px){.phoenix-ambient-corner,.phoenix-ambient-left{display:none!important}.phoenix-ambient-top{height:26px}}@media(prefers-reduced-motion:reduce){.phoenix-ambient-glow{animation:none}}'}</style>
    <svg className="phoenix-ambient-top" viewBox="0 0 800 60" preserveAspectRatio="none">
      {yearEnd ? Array.from({ length: 28 }, (_, i) => <path key={i} d={`M${i * 30} 0l${i % 2 ? 8 : -8} ${12 + i % 4 * 7}`} stroke={i%2?'#d7b66b':'#9aa6bc'} strokeWidth="2" />)
        : <>{Array.from({ length: 4 }, (_, i) => <path key={i} d={`M${i * 200} 0q100 62 200 0`} fill="none" stroke={kings?'#c6a15a':'#4c6b51'} strokeWidth={kings?1.5:5}/>)}
          {Array.from({ length: 39 }, (_, i) => { const x = i*21, t = x%200/200, y = 124*t*(1-t); return <g key={i} transform={`translate(${x} ${y})`}>{!kings && <path d="M-12 -5Q-5 -15 0 0Q8 12 13 3Q5 -2 0 0Z" fill="#698567"/>}<circle className="phoenix-ambient-glow" cy="5" r={i%3===0?3:1.6} fill="#d9b66a" style={{ animationDelay: `${(i % 5) * .4}s` }}/></g> })}
        </>}
    </svg>
    <svg className="phoenix-ambient-corner" viewBox="0 0 120 160">
      {yearEnd ? <g className="phoenix-ambient-glow" stroke="#c8a454" fill="none" strokeWidth="2"><path d="M60 52V8M60 52l36-35M60 52h50M60 52l37 35M60 52v45M60 52 24 87M60 52H10M60 52 24 17"/><circle cx="60" cy="52" r="9"/></g>
        : kings ? <><path d="m60 2 5 15 16 1-13 10 5 15-13-9-13 9 5-15-13-10 16-1Z" fill="#d7b457"/><path d="m12 87-5-26 20 13 17-20 17 20 20-13-5 26Z" fill="#d1a650"/><g transform="translate(20 99)"><Gifts/></g></>
          : season === 'eve' ? <><g fill="#dec79c"><rect x="15" y="66" width="24" height="73" rx="4"/><rect x="45" y="40" width="28" height="99" rx="4" fill="#ae5948"/><rect x="80" y="77" width="24" height="62" rx="4"/></g><g className="phoenix-ambient-glow" fill="#e5b64d"><path d="M27 45q14 14 0 20-13-6 0-20M59 12q16 20 0 27-15-7 0-27M92 55q14 15 0 21-13-6 0-21"/></g></>
            : <><g transform="translate(12 1)"><Tree/></g><g transform="translate(20 111)"><Gifts/></g></>}
    </svg>
    {season === 'day' && <svg className="phoenix-ambient-left" viewBox="0 0 80 52"><Gifts/></svg>}
  </div>
}
