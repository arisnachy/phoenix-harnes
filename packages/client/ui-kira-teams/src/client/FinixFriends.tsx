import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import styles from './FinixFriends.module.css'

export const FRIENDS = [
  { id: 'finix', name: 'Finix', sex: '♂', role: 'Coordinación', light: '#fff0c5', mid: '#f4ad47', dark: '#b75827', ink: '#41241d' },
  { id: 'lulu', name: 'Lulú', sex: '♀', role: 'Investigación', light: '#eaf5ff', mid: '#88b9ed', dark: '#526fae', ink: '#263a69' },
  { id: 'timo', name: 'Timo', sex: '♂', role: 'Programación', light: '#e4f9d7', mid: '#75cda8', dark: '#278576', ink: '#173f43' },
  { id: 'nubi', name: 'Nubi', sex: '♀', role: 'Razonamiento', light: '#f4e6ff', mid: '#bca3eb', dark: '#7963be', ink: '#463370' },
  { id: 'milo', name: 'Milo', sex: '♂', role: 'Creatividad', light: '#fff0db', mid: '#eab183', dark: '#b66d4b', ink: '#51302a' },
  { id: 'pipa', name: 'Pipa', sex: '♀', role: 'Verificación', light: '#ffffff', mid: '#c4e0f6', dark: '#76a5cf', ink: '#294b70' },
] as const
type Friend = typeof FRIENDS[number]
export type FriendId = Friend['id']
export const FRIEND_GESTURES = [
  ['idle','Disponible'],
  ['greet','Saludar'],
  ['listen','Escuchar'],
  ['think','Pensar'],
  ['work','Trabajar'],
  ['success','Celebrar'],
  ['error','Preocupación'],
  ['sleep','Descansar'],
  ['blink','Parpadear'],
  ['wink','Guiñar'],
  ['look-left','Mirar a la izquierda'],
  ['look-right','Mirar a la derecha'],
  ['look-up','Mirar arriba'],
  ['look-down','Mirar abajo'],
  ['nod','Asentir'],
  ['disagree','Disentir'],
  ['curious','Curiosidad'],
  ['surprise','Sorpresa'],
  ['focus','Concentración'],
  ['relief','Alivio'],
  ['wave','Saludo con patita'],
  ['stretch','Estirar extremidades'],
  ['ears','Mover orejas'],
  ['tail','Mover cola'],
  ['point','Señalar'],
  ['read','Leer'],
  ['page','Pasar página'],
  ['type','Teclear'],
  ['repair','Reparar'],
  ['calculate','Calcular'],
  ['compare','Comparar'],
  ['inspect','Inspeccionar'],
  ['scan','Escanear'],
  ['paint','Pintar'],
  ['sketch','Bocetar'],
  ['idea','Descubrimiento'],
  ['question','Preguntar'],
  ['explain','Explicar'],
  ['laugh','Reír'],
  ['thanks','Agradecer'],
] as const
export type FriendState = typeof FRIEND_GESTURES[number][0]
const KEY = 'phoenix.team.avatar-style.v2:'
const DEFAULT_KEY = 'phoenix.team.avatar-style.default.v1'
const EVENT = 'phoenix:team-avatar-style'
export type TeamAvatarStyle = 'kira' | 'comic' | 'finix' | 'aurora'
let fallback: TeamAvatarStyle | undefined
let activeSession: string | undefined
export function setFinixActiveSession(id: string | undefined): void {
  if (activeSession === id) return
  activeSession = id
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT))
}
export function readTeamAvatarStyle(id = activeSession): TeamAvatarStyle {
  if (typeof window === 'undefined') return 'kira'
  try {
    const preferred = window.localStorage.getItem(DEFAULT_KEY)
    if (preferred === 'kira' || preferred === 'comic' || preferred === 'finix' || preferred === 'aurora') return preferred
    // Preserve earlier per-chat choices until the user makes a new global choice.
    const value = id === undefined ? null : window.localStorage.getItem(KEY + id)
    return value === 'finix' || value === 'comic' || value === 'aurora' ? value : 'kira'
  } catch { return fallback ?? 'kira' }
}
export function readFinixAvatarStyle(id = activeSession): boolean {
  return readTeamAvatarStyle(id) === 'finix'
}
function subscribe(fn: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(EVENT, fn)
  window.addEventListener('storage', fn)
  return () => { window.removeEventListener(EVENT, fn); window.removeEventListener('storage', fn) }
}
export function useFinixAvatarStyle(id?: string): boolean {
  return useSyncExternalStore(subscribe, () => readFinixAvatarStyle(id), () => false)
}
export function useTeamAvatarStyle(id?: string): TeamAvatarStyle {
  return useSyncExternalStore(subscribe, () => readTeamAvatarStyle(id), () => 'kira' as const)
}
export function setTeamAvatarStyle(value: TeamAvatarStyle, id = activeSession): void {
  if (typeof window === 'undefined') return
  fallback = value
  try {
    window.localStorage.setItem(DEFAULT_KEY, value)
    if (id !== undefined) window.localStorage.setItem(KEY + id, value)
  } catch { /* private storage unavailable */ }
  window.dispatchEvent(new Event(EVENT))
}
export function setFinixAvatarStyle(value: boolean, id = activeSession): void {
  setTeamAvatarStyle(value ? 'finix' : 'kira', id)
}
export function finixNameKey(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
export function finixFriendName(value: string): typeof FRIENDS[number] | undefined {
  return FRIENDS.find(friend => friend.id === finixNameKey(value))
}
/** Visual mapping only; never changes the runtime identity, model or permission scope. */
export function friendFor(kind: string): FriendId {
  if (kind === 'kira') return 'finix'
  if (['aurora','lumen','senda','orbita'].includes(kind)) return 'lulu'
  if (['atlas','helix','nexo','cobalto'].includes(kind)) return 'timo'
  if (['nova','orion','astra','quasar','sol','terra'].includes(kind)) return 'nubi'
  if (['prisma','vega','lyra','solaria'].includes(kind)) return 'milo'
  return 'pipa'
}
export function friendState(input: {
  running: boolean
  pending: boolean
  phase: string
  emotion?: string | undefined
  speaking?: boolean | undefined
  listening?: boolean | undefined
}): FriendState {
  if (!input.running && !input.pending && !input.speaking && !input.listening) return 'idle'
  if (input.emotion === 'concerned' && !input.pending) return 'error'
  if (input.pending) return 'listen'
  if (input.emotion === 'happy') return 'success'
  if (input.listening) return 'listen'
  if (input.speaking) return 'greet'
  if (!input.running || input.phase === 'idle') return 'idle'
  if (/verif|review|test/i.test(input.phase)) return 'inspect'
  return /tool|execut|work|search|run/i.test(input.phase) ? 'work' : 'think'
}
export function FinixFriend({ id, state = 'idle', motion = true }: { id: FriendId; state?: FriendState; motion?: boolean }) {
  const node = useRef<SVGSVGElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const element = node.current
    if (element === null || typeof document === 'undefined') return
    let intersecting = typeof IntersectionObserver === 'undefined'
    const refresh = () => { setVisible(intersecting && !document.hidden) }
    const observer = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
      intersecting = entries.some(entry => entry.isIntersecting)
      refresh()
    })
    observer?.observe(element)
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  const p = FRIENDS.find(f => f.id === id) ?? FRIENDS[0]
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const [loaded, setLoaded] = useState(false)
  const cell = FRIENDS.indexOf(p)
  const fur = 'url(#' + uid + 'fur)'
  const bird = id === 'finix' || id === 'lulu' || id === 'pipa'
  const wings = bird || id === 'timo'
  return <svg ref={node} className={styles.friend} data-friend={id} data-gesture={state} data-motion={motion && visible && state !== 'idle' ? 'on' : 'off'} viewBox="0 0 160 151" aria-hidden="true">
    <g className={styles.head}>
      <svg x="5" y="1" width="150" height="150" overflow="hidden"
        viewBox={[cell % 3 * 512, Math.floor(cell / 3) * 512, 512, 512].join(' ')}>
        <image href="/assets/kira-agents/finix-team.png" width="1536" height="1024"
          onLoad={() => { setLoaded(true) }} onError={() => { setLoaded(false) }}/>
      </svg>
    </g>
    {!loaded && <>
      <defs>
        <radialGradient id={uid + 'fur'} cx=".37" cy=".28" r=".73">
          <stop stopColor={p.light}/>
          <stop offset=".34" stopColor={p.mid}/>
          <stop offset=".83" stopColor={p.dark}/>
          <stop offset=".96" stopColor={p.ink}/>
          <stop offset="1" stopColor={p.mid}/>
        </radialGradient>
        <radialGradient id={uid + 'halo'}>
          <stop stopColor={p.dark} stopOpacity=".46"/>
          <stop offset="1" stopColor={p.dark} stopOpacity="0"/>
        </radialGradient>
        <radialGradient id={uid + 'velvet'} cx=".42" cy=".3" r=".72">
          <stop stopColor="white"/>
          <stop offset=".6" stopColor={p.light}/>
          <stop offset="1" stopColor={p.mid}/>
        </radialGradient>
        <radialGradient id={uid + 'glass'} cx=".55" cy=".95" r=".92">
          <stop stopColor={p.mid}/>
          <stop offset=".42" stopColor={p.ink}/>
          <stop offset=".83" stopColor="#180f25"/>
          <stop offset="1" stopColor="#423353"/>
        </radialGradient>
        <radialGradient id={uid + 'blush'}>
          <stop stopColor="#ff8174" stopOpacity=".72"/>
          <stop offset="1" stopColor="#ff8174" stopOpacity="0"/>
        </radialGradient>
      </defs>

      <ellipse cx="80" cy="141" rx="56" ry="10" fill={'url(#' + uid + 'halo)'}/>
      {id !== 'lulu' && <g className={styles.tail}><path d={id === 'finix' ? 'M101 113 Q151 121 140 83 Q132 100 116 94 Q148 63 126 54 Q129 78 101 92' : 'M107 126 Q158 143 150 95 Q146 76 135 88 Q128 99 138 109 Q133 121 113 110'} fill={fur}/><path d="M128 108 Q140 111 143 97" stroke={p.light} strokeWidth="5" strokeLinecap="round" fill="none"/></g>}
      <ellipse cx="80" cy="109" rx="38" ry="31" fill={fur} stroke={p.dark} strokeWidth=".7"/><ellipse cx="80" cy="114" rx="25" ry="23" fill={'url(#' + uid + 'velvet)'}/>
      {wings && <><g className={styles.leftWing}><path d={id === 'timo' ? 'M47 102 Q17 58 12 75 L20 113 Q30 104 39 118Z' : 'M51 88 C14 58 5 83 21 108 Q33 127 59 109'} fill={fur}/><path d="M22 89 Q34 103 49 107 M30 105 Q38 114 49 114" stroke={p.mid} strokeWidth="5" strokeLinecap="round" fill="none"/></g><g className={styles.rightWing}><path d={id === 'timo' ? 'M113 102 Q143 58 148 75 L140 113 Q130 104 121 118Z' : 'M109 88 C146 58 155 83 139 108 Q127 127 101 109'} fill={fur}/><path d="M138 89 Q126 103 111 107 M130 105 Q122 114 111 114" stroke={p.mid} strokeWidth="5" strokeLinecap="round" fill="none"/></g></>}
      <ellipse cx="80" cy="99" rx="42" ry="15" fill={'url(#' + uid + 'halo)'}/>
      <g className={styles.head}>
        {id === 'finix' ? <><path d="M43 42 Q17 12 58 24 Q77 13 66 0 Q98 8 100 34 Q121 13 119 43" fill={fur}/><path d="M56 34 Q43 12 72 23 Q86 13 80 9 Q97 16 93 36" fill="#ffdc81"/></> : id === 'nubi' ? <path d="M31 46 Q13 30 32 17 Q43 8 55 19 Q63 -2 82 11 Q100 -3 112 15 Q137 9 139 33 Q154 45 140 58 Q150 81 128 88 Q120 109 99 98 Q78 113 60 99 Q34 110 25 88 Q7 73 25 58Z" fill={fur}/> : <><g className={styles.leftEar}><path d="M42 40 Q19 12 28 9 Q43 10 58 30Z" fill={fur}/><path d="M38 31 L31 16 Q44 18 49 32Z" fill={id === 'milo' ? '#f4b5b6' : p.light}/></g><g className={styles.rightEar}><path d="M118 40 Q141 12 132 9 Q117 10 102 30Z" fill={fur}/><path d="M122 31 L129 16 Q116 18 111 32Z" fill={id === 'milo' ? '#f4b5b6' : p.light}/></g></>}
        <ellipse cx="80" cy="62" rx="47" ry="40" fill={fur} stroke={p.dark} strokeWidth=".65"/><path d="M43 44 Q60 21 86 28" fill="none" stroke={p.light} strokeWidth="3" strokeLinecap="round" opacity=".52"/>
        {bird ? <path d="M36 63 Q54 42 80 60 Q106 42 124 63 Q124 98 80 99 Q36 98 36 63" fill={'url(#' + uid + 'velvet)'}/> : <ellipse cx="80" cy="77" rx="36" ry="22" fill={'url(#' + uid + 'velvet)'}/>}
        {id === 'lulu' && <path d="M40 46 Q57 33 72 48 M88 48 Q103 33 120 46" fill="none" stroke={p.dark} strokeWidth="3" strokeLinecap="round" opacity=".7"/>}
        {id === 'milo' && <path d="M40 65 Q51 88 80 95 Q109 88 120 65 Q108 72 80 76 Q52 72 40 65Z" fill={p.light} opacity=".9"/>}
        {id === 'timo' && <path d="M70 43 L80 36 90 43 80 48Z" fill={p.dark} opacity=".65"/>}
        {id === 'nubi' && <path d="M42 39 Q80 12 118 39" fill="none" stroke={p.light} strokeWidth="2" strokeDasharray="2 5" strokeLinecap="round"/>}
        {id === 'finix' && <path d="M36 49 Q45 37 55 36 M105 36 Q115 37 124 49" fill="none" stroke={p.light} strokeWidth="2.5" strokeLinecap="round" opacity=".7"/>}
        {id === 'pipa' && <path d="M41 47 Q52 36 64 39 M96 39 Q108 36 119 47" fill="none" stroke={p.dark} strokeWidth="2" strokeLinecap="round" opacity=".6"/>}
        {[48,112].map(x => <ellipse key={x} cx={x} cy="76" rx="11" ry="6" fill={'url(#' + uid + 'blush)'}/>)}
        <g className={styles.openEyes}>
          {[59,101].map(x => <g key={x} transform={'translate(' + x + ' 61)'}>
            <ellipse cy="-1" rx="12" ry="15" fill={p.ink}/>
            <ellipse cy="1" rx="12" ry="14.5" fill="white"/>
            <g className={styles.pupils}>
              <ellipse rx="10" ry="13.5" fill={'url(#' + uid + 'glass)'}/>
              <ellipse cx="-3.5" cy="-5" rx="3.7" ry="4.4" fill="white"/>
              <circle cx="4" cy="5" r="2" fill="white"/>
              <path d="M-5 8 Q-2 11 2 10" stroke={p.light} opacity=".7" strokeWidth="1.5" fill="none"/>
            </g>
          </g>)}
        </g>
        <g className={styles.closedEyes} stroke={p.ink} strokeWidth="3" strokeLinecap="round" fill="none"><path d="M50 64 Q58 52 66 64 M94 64 Q102 52 110 64"/></g>
        <g className={styles.brows} stroke={p.ink} strokeWidth="2" strokeLinecap="round" fill="none"><path d="M50 47 L64 49 M96 49 L110 47"/></g>
        <ellipse cx="43" cy="76" rx="8" ry="4.5" fill={p.mid} opacity=".35"/><ellipse cx="117" cy="76" rx="8" ry="4.5" fill={p.mid} opacity=".35"/>
        <g className={styles.normalMouth}>{bird ? <path d="M71 75 Q80 68 89 75 L80 87Z" fill="#d68e45"/> : <path d="M73 77 Q80 86 87 77" fill="none" stroke={p.ink} strokeWidth="2.5" strokeLinecap="round"/>}</g>
        <g className={styles.happyMouth}><path d="M70 77 Q80 81 90 77 Q89 91 80 92 Q71 91 70 77" fill={p.ink}/><ellipse cx="80" cy="87" rx="5" ry="3" fill="#f5a6ab"/></g>
        {id === 'lulu' && <><g fill="none" stroke="#a88b5c" strokeWidth="2.2"><circle cx="58" cy="62" r="19"/><circle cx="102" cy="62" r="19"/><path d="M77 62 Q80 58 83 62"/></g><path d="M108 24 Q83 6 91 4 Q100 0 110 15 Q132 1 137 12 Q139 28 112 26Z" fill="#a597df"/><circle cx="110" cy="20" r="5" fill="#ffe4a1"/></>}
        {id === 'timo' && <g stroke="#26474f" strokeWidth="3.5"><path d="M37 27 H123"/><rect x="42" y="16" width="32" height="21" rx="8" fill="#a7e5e3"/><rect x="86" y="16" width="32" height="21" rx="8" fill="#a7e5e3"/></g>}
        {id === 'nubi' && <><path d="M39 43 Q38 15 68 18 Q86 17 85 32 Q80 42 69 35 Q65 26 76 27" stroke="#b49ada" strokeWidth="3" fill="none" strokeLinecap="round"/><path d="M35 10 L40 23 53 26 43 35 45 48 35 41 24 48 27 35 17 26 30 23Z" fill="#ffdb85"/></>}
        {id === 'milo' && <g transform="rotate(-16 59 24)"><ellipse cx="59" cy="23" rx="28" ry="13" fill="#a55152"/><ellipse cx="58" cy="10" rx="4" ry="3" fill="#b96776"/><circle cx="59" cy="23" r="4" fill="#f4c2a5"/></g>}
        {id === 'pipa' && <path d="M118 29 L122 17 126 31 136 30 128 39 119 35 110 39 113 30Z" fill="#eac576"/>}
      </g>
      {id === 'finix' && <path d="M65 102 L80 112 95 102 89 119 80 115 71 119Z" fill="#b65e2b"/>}
      <g className={styles.leftPaw}><ellipse cx="54" cy="116" rx="12" ry="16" fill={fur}/></g>
      <g className={styles.rightPaw}><ellipse cx="106" cy="116" rx="12" ry="16" fill={fur}/></g>
      <ellipse cx="62" cy="136" rx="13" ry="7" fill={bird ? '#d7a05e' : p.light}/><ellipse cx="98" cy="136" rx="13" ry="7" fill={bird ? '#d7a05e' : p.light}/>
    </>}
    <g className={styles.accessory}>
      {id === 'finix' && <g transform="translate(112 108) rotate(-12)"><rect x="-13" y="-19" width="26" height="35" rx="4" fill="#c99459"/><rect x="-10" y="-15" width="20" height="27" rx="2" fill="#fff2d8"/><path d="M-7 -6 L-4 -3 0 -9 M-7 3 L-4 6 0 0 M3 -5 H7 M3 4 H7" stroke="#7c9e84" strokeWidth="2" fill="none"/></g>}
      {id === 'lulu' && <g><path d="M39 103 Q61 94 80 108 Q99 94 121 103 L119 133 Q100 126 80 138 Q60 126 41 133Z" fill="#647bb3"/><path d="M43 101 Q62 95 80 107 Q98 95 117 101 L116 125 Q98 122 80 133 Q62 122 44 125Z" fill="#f9f4df"/><path d="M80 107 V133 M50 107 L70 113 M90 113 L110 107" stroke="#c5bcae" strokeWidth="2"/></g>}
      {id === 'timo' && <g><rect x="50" y="98" width="60" height="34" rx="4" fill="#254c5b"/><path d="M71 106 L64 112 71 118 M89 106 L96 112 89 118 M84 104 L76 120" stroke="#a8edcc" strokeWidth="3" fill="none"/><path d="M43 132 H117 L113 136 H47Z" fill="#9cbdc8"/></g>}
      {id === 'nubi' && <g transform="translate(125 22)"><circle r="14" fill="#e9d7fb"/><path d="M0 -10 L3 -3 10 0 3 3 0 10 -3 3 -10 0 -3 -3Z" fill="#b69ada"/></g>}
      {id === 'milo' && <g><ellipse cx="111" cy="118" rx="19" ry="13" fill="#f4dfb1"/><circle cx="103" cy="114" r="4" fill="#ed9f9e"/><circle cx="114" cy="112" r="4" fill="#9dbfe3"/><circle cx="119" cy="121" r="4" fill="#a4ca9c"/><path d="M44 127 L66 90" stroke="#8e6a57" strokeWidth="4" strokeLinecap="round"/><path d="M62 94 Q63 77 74 80 Q79 93 62 94Z" fill="#e9a0a7"/></g>}
      {id === 'pipa' && <g transform="translate(113 111)"><path d="M0 -22 L21 -15 17 4 Q12 16 0 22 Q-12 16 -17 4 L-21 -15Z" fill="#e5b976"/><path d="M0 -17 L16 -11 13 3 Q9 13 0 17 Q-9 13 -13 3 L-16 -11Z" fill="#6caed7"/><path d="M-9 0 L-3 6 10 -8" stroke="white" strokeWidth="4" fill="none" strokeLinecap="round"/></g>}
    </g>
    <g className={styles.spark} fill="#edbc5e"><path d="M20 20 L23 30 33 33 23 36 20 46 17 36 7 33 17 30Z"/><path d="M140 12 L143 21 152 24 143 27 140 36 137 27 128 24 137 21Z"/></g>
    <g className={styles.alert}><circle cx="139" cy="22" r="10" fill="#e6a277"/><text x="139" y="27" textAnchor="middle" fontSize="14" fill="white">!</text></g>
    <g className={styles.sleep} fill={p.dark}><text x="119" y="17" fontSize="12">z</text><text x="132" y="8" fontSize="15">Z</text></g>
  </svg>
}
