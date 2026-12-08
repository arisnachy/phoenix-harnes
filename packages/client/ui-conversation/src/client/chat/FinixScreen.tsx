import { useEffect, useState } from 'react'
import css from './ChatView.module.css'
import { faviconSource, type ScreenScene } from './finix-galleries.ts'

const icons = new Map<string, Promise<string | undefined>>()
const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon'])
const MAX_ICON_BYTES = 128 * 1024

/** Anonymous, direct-origin request only. CORS/format failures use the local globe. */
function faviconData(source: string): Promise<string | undefined> {
  const cached = icons.get(source)
  if (cached !== undefined) return cached
  const pending = (async () => {
    try {
      const response = await fetch(source, { credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(3000) })
      const mime = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
      if (!response.ok || !allowedTypes.has(mime) || Number(response.headers.get('content-length')) > MAX_ICON_BYTES || response.body === null) return undefined
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > MAX_ICON_BYTES) { await reader.cancel(); return undefined }
          chunks.push(value)
        }
      } finally { reader.releaseLock() }
      if (total === 0) return undefined
      const bytes = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return 'data:' + mime + ';base64,' + btoa(binary)
    } catch { return undefined }
  })()
  if (icons.size >= 32) {
    const oldest = icons.keys().next().value
    if (oldest !== undefined) icons.delete(oldest)
  }
  icons.set(source, pending)
  return pending
}

function useSiteIcon(observedUrl: string | undefined): string | undefined {
  const source = faviconSource(observedUrl)
  const [loaded, setLoaded] = useState<{ source: string; data: string } | undefined>()
  useEffect(() => {
    if (source === undefined) return
    let active = true
    void faviconData(source).then((data) => { if (active && data !== undefined) setLoaded({ source, data }) })
    return () => { active = false }
  }, [source])
  return loaded?.source === source ? loaded?.data : undefined
}

function ScreenGlyph({ scene }: { readonly scene: ScreenScene }) {
  switch (scene) {
    case 'screen-search': return <g fill="none" stroke="#557d95" strokeWidth="2.5"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6" strokeLinecap="round"/></g>
    case 'screen-image':
    case 'screen-canvas': return <g><rect x="2" y="3" width="21" height="18" rx="2" fill="#b9dbea"/><circle cx="17" cy="8" r="3" fill="#f2bd56"/><path d="m3 20 8-10 5 6 3-4 4 8Z" fill="#78a98a"/></g>
    case 'screen-table': return <g stroke="#6f9d91" strokeWidth="1.4" fill="none"><rect x="2" y="3" width="21" height="18" rx="2" fill="#e2efdc"/><path d="M2 9h21M2 15h21M9 3v18M16 3v18"/></g>
    case 'screen-chart': return <g><path d="M3 3v19h20" stroke="#708b9c" fill="none" strokeWidth="1.5"/><rect x="6" y="14" width="4" height="7" fill="#7caec0"/><rect x="12" y="9" width="4" height="12" fill="#efb658"/><rect x="18" y="4" width="4" height="17" fill="#80b395"/></g>
    case 'screen-code':
    case 'screen-terminal': return <g><rect x="1" y="3" width="23" height="18" rx="2" fill="#354c61"/><path d="m8 8-4 4 4 4m7-8 4 4-4 4m-2-9-3 10" stroke="#b0d7dd" strokeWidth="1.7" fill="none" strokeLinecap="round"/></g>
    case 'screen-colors': return <g><circle cx="7" cy="8" r="5" fill="#d87965"/><circle cx="17" cy="8" r="5" fill="#7bb0c6"/><circle cx="12" cy="17" r="5" fill="#e7b64e"/></g>
    case 'screen-layers': return <g stroke="#638ba2" strokeWidth="1.4" fill="#d7e9ef"><path d="m2 8 10-5 11 5-11 6Z"/><path d="m2 13 10 5 11-5M2 18l10 5 11-5" fill="none"/></g>
    case 'screen-folder': return <path d="M2 6h8l3 4h10v12H2Z" fill="#e8bf6b" stroke="#ab844b" strokeWidth="1.3"/>
    case 'screen-cursor': return <path d="m5 2 15 13-7 1-3 7Z" fill="#799db1" stroke="#456b82" strokeWidth="1.5"/>
    case 'screen-tabs':
    case 'screen-window':
    case 'screen-compare': return <g stroke="#7796a9" strokeWidth="1.3"><rect x="2" y="3" width="17" height="15" rx="2" fill="#c2d9e5"/><rect x="6" y="7" width="17" height="15" rx="2" fill="#edf5f7"/><path d="M7 11h15m-12 5h8" fill="none"/></g>
    case 'screen-document': return <g><path d="M5 2h12l5 5v16H5Z" fill="#fff4d9" stroke="#bba07e"/><path d="M9 11h9m-9 4h9m-9 4h6" stroke="#a3927c" strokeWidth="1.5"/></g>
    default: return <g fill="none" stroke="#729cb5" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20M4 7h16M4 17h16"/></g>
  }
}

/** A single fixed SVG stage; the icon travels from the laptop, not outside the avatar. */
export function FinixScreen({ scene, observedUrl }: { readonly scene: ScreenScene; readonly observedUrl?: string | undefined }) {
  const icon = useSiteIcon(observedUrl)
  const [broken, setBroken] = useState<string | undefined>()
  return <g data-finix-screen={scene}>
    <rect x="29" y="65" width="63" height="34" rx="4" fill="#526f80" stroke="#365366" strokeWidth="1.5"/>
    <rect x="33" y="69" width="55" height="26" rx="2" fill="#e1f0f3"/>
    <rect x="33" y="69" width="55" height="5" rx="2" fill="#a0c1d0"/>
    <circle cx="37" cy="71.5" r="1.3" fill="#d98061"/>
    <g transform="translate(49 72) scale(.85)"><ScreenGlyph scene={scene}/></g>
    <path d="M25 98h71l-4 4H29Z" fill="#b6c2ce"/>
    <g className={css.mascotTyping} fill="#ffae36"><ellipse cx="32" cy="98" rx="7" ry="3.5"/><ellipse cx="88" cy="98" rx="7" ry="3.5"/></g>
    <g key={scene} className={css.finixScreenFlight}>
      <rect x="89" y="30" width="29" height="29" rx="5" fill="#f6fbfc" stroke="#83a5b6" strokeWidth="1.2"/>
      <g transform="translate(91 32)"><ScreenGlyph scene={scene}/></g>
    </g>
    {observedUrl !== undefined && <g key={observedUrl} className={css.finixSiteFlight}>
      <rect x="94" y="7" width="24" height="24" rx="5" fill="#fff" stroke="#9fb6c0"/>
      {icon !== undefined && broken !== icon
        ? <image href={icon} x="98" y="11" width="16" height="16" onError={() => { setBroken(icon) }}/>
        : <g transform="translate(97 10) scale(.75)"><ScreenGlyph scene="screen-page"/></g>}
    </g>}
  </g>
}
