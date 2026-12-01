import { useEffect, useState } from 'react'
import type { TurnProgress } from './turn-progress.ts'
import css from './ChatView.module.css'

export type MascotPose = 'ready' | 'thinking' | 'search' | 'browse' | 'read' | 'code' | 'tools' | 'verify' | 'paint' | 'calculate' | 'plan' | 'listen' | 'talk' | 'settled' | 'welcome' | 'idea' | 'coffee' | 'sleep' | 'celebrate' | 'respectful'

/** Use only the observed activity and tool identity, never prompt or reasoning text. */
export function mascotPose(progress: TurnProgress): MascotPose {
  const name = (progress.detail ?? '').toLowerCase().replace(/[_.:/-]+/g, ' ')
  if (progress.activity === 'generating-image') return 'paint'
  if (progress.phase === 'running-tools') {
    if (/\b(calculator|calculate|calculation)\b/.test(name)) return 'calculate'
    if (/\b(transcribe|listen|speech recognition)\b/.test(name)) return 'listen'
    if (/\b(tts|speak|text to speech)\b/.test(name)) return 'talk'
    if (/\b(plan|planning|todo)\b/.test(name)) return 'plan'
    if (/\b(repair|fix|diagnose)\b/.test(name)) return 'tools'
  }
  switch (progress.activity) {
    case 'preparing': return 'ready'
    case 'thinking': return 'thinking'
    case 'searching': return 'search'
    case 'browsing': return 'browse'
    case 'reading': return 'read'
    case 'writing':
    case 'executing': return 'code'
    case 'verifying': return 'verify'
    default: return 'tools'
  }
}

/** Decorative gestures only: never change the observed activity or tool pose. */
export const THINKING_GESTURES = ['ponder', 'glance', 'chin', 'focus', 'scratch', 'stretch', 'spark', 'coffee', 'notes', 'puzzle', 'hourglass', 'orbit', 'paper', 'abacus', 'idea-board', 'flower', 'book', 'magnifier', 'blocks', 'globe', 'top', 'bubbles', 'watering', 'telescope', 'lantern', 'gears', 'stamp', 'compass', 'paint-doodle', 'music-box'] as const
export type ThinkingGesture = typeof THINKING_GESTURES[number]

/** Choose a different gesture, even with a repeated random sample. */
export function nextThinkingGesture(previous: ThinkingGesture, sample = Math.random()): ThinkingGesture {
  const choices = THINKING_GESTURES.filter(gesture => gesture !== previous)
  return choices[Math.max(0, Math.min(choices.length - 1, Math.floor(sample * choices.length)))] ?? 'ponder'
}

/** Vary long thinking animations locally, without model calls or a new activity event. */
function useThinkingGesture(pose: MascotPose): ThinkingGesture {
  const [gesture, setGesture] = useState<ThinkingGesture>('ponder')
  useEffect(() => {
    if (pose !== 'thinking') return
    const motion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let remaining: ThinkingGesture[] = []
    let previous: ThinkingGesture = 'ponder'
    const clear = (): void => { if (timer !== undefined) clearTimeout(timer); timer = undefined }
    const schedule = (delay: number): void => {
      timer = setTimeout(() => {
        if (remaining.length === 0) remaining = THINKING_GESTURES.filter(value => value !== previous)
        const index = Math.floor(Math.random() * remaining.length)
        const next = remaining.splice(index, 1)[0] ?? nextThinkingGesture(previous)
        previous = next
        setGesture(next)
        schedule(5500 + Math.floor(Math.random() * 2500))
      }, delay)
    }
    const reset = (): void => {
      clear()
      previous = 'ponder'
      remaining = THINKING_GESTURES.filter(value => value !== previous)
      setGesture('ponder')
      if (!motion?.matches) schedule(3500)
    }
    reset()
    motion?.addEventListener?.('change', reset)
    return () => { clear(); motion?.removeEventListener?.('change', reset) }
  }, [pose])
  return gesture
}

/** Local SVG rig: fixed canvas and independent eyes, head, wings, tail and props. */
export function LivingMascot({ pose, large = false }: { readonly pose: MascotPose; readonly large?: boolean }) {
  const gesture = useThinkingGesture(pose)
  return (
    <svg viewBox="0 0 120 108" className={css.livingMascot} data-mascot-pose={pose}
      data-thinking-gesture={pose === 'thinking' ? gesture : undefined}
      data-large={large ? 'true' : undefined} aria-hidden="true" focusable="false">
      <ellipse className={css.mascotShadow} cx="60" cy="101" rx="32" ry="3" fill="#9d582d" opacity=".12" />
      <g className={css.mascotBody}>
        <g className={css.mascotTail}>
          <path d="M43 73C17 75 9 57 12 50 0 79 19 95 43 88 29 99 49 102 63 86" fill="#f47728"/>
          <path d="M39 83C20 83 15 74 12 67 13 89 31 96 48 85" fill="#ffc044"/>
          <path d="M44 86Q29 103 51 99L62 83" fill="#ffab35"/>
        </g>
        <g fill="#e98a25">
          <ellipse className={css.mascotFootLeft} cx="47" cy="96" rx="8" ry="4"/>
          <ellipse className={css.mascotFootRight} cx="71" cy="96" rx="8" ry="4"/>
        </g>
        <ellipse cx="60" cy="73" rx="25" ry="26" fill="#ed7027"/>
        <ellipse cx="63" cy="75" rx="17" ry="20" fill="#ffe2ac"/>
        <g className={css.mascotWingLeft}>
          <path d="M40 62Q20 58 25 74 29 89 45 85 52 73 40 62" fill="#ff912d"/>
          <path d="M28 70Q31 80 42 81" stroke="#ffc252" strokeWidth="3" strokeLinecap="round" fill="none"/>
        </g>
        <g className={css.mascotWingRight}>
          <path d="M80 62Q100 58 95 74 91 89 75 85 68 73 80 62" fill="#ff912d"/>
          <path d="M92 70Q89 80 78 81" stroke="#ffc252" strokeWidth="3" strokeLinecap="round" fill="none"/>
        </g>
        <g className={css.mascotHead}>
          <g className={css.mascotCrest}>
          <path d="M39 28Q13 7 28 6 30 20 48 18 32 4 55 1 48 13 63 17 69 3 82 7 74 20 87 27" fill="#f77a24"/>
          <path d="M48 18Q32 4 55 1 48 13 63 17" fill="#ffc34a"/>
          </g>
          <ellipse cx="60" cy="43" rx="36" ry="31" fill="#ff902d"/>
          <ellipse cx="60" cy="49" rx="30" ry="23" fill="#fff0cd"/>
          <path d="M33 32Q42 24 50 29M70 29Q78 24 87 32" fill="none" stroke="#b75a2a" strokeWidth="2" strokeLinecap="round"/>
          <g className={css.mascotEyes}>
            <ellipse cx="43" cy="42" rx="12" ry="14" fill="#fffaf1"/>
            <ellipse cx="77" cy="42" rx="12" ry="14" fill="#fffaf1"/>
            <g className={css.mascotPupils}>
              <ellipse cx="45" cy="43" rx="8" ry="11" fill="#60301d"/>
              <ellipse cx="75" cy="43" rx="8" ry="11" fill="#60301d"/>
              <ellipse cx="45" cy="48" rx="6" ry="4" fill="#ba7136"/>
              <ellipse cx="75" cy="48" rx="6" ry="4" fill="#ba7136"/>
              <circle cx="47" cy="38" r="3.2" fill="white"/>
              <circle cx="77" cy="38" r="3.2" fill="white"/>
            </g>
          </g>
          {pose === 'sleep' && <g className={css.mascotClosedEyes} stroke="#60301d" strokeWidth="2.4" fill="none" strokeLinecap="round"><path d="M35 43q8 7 16 0M69 43q8 7 16 0"/></g>}
          <ellipse cx="35" cy="55" rx="7" ry="3.5" fill="#ed9778" opacity=".8"/>
          <ellipse cx="85" cy="55" rx="7" ry="3.5" fill="#ed9778" opacity=".8"/>
          <path className={css.mascotBeak} d="M53 55Q60 68 67 55Z" fill="#86351c"/>
          <path d="M51 55Q60 45 69 55 60 60 51 55" fill="#ffb931"/>
        </g>
        {(pose === 'ready' || (pose === 'thinking' && ['ponder', 'glance', 'chin', 'focus', 'scratch', 'stretch', 'spark'].includes(gesture))) && <g className={css.mascotProp}>
          <path d="M77 71Q85 52 71 61L65 68" fill="#ffad36"/>
          <g opacity={pose === 'thinking' && gesture === 'spark' ? 0 : 1} fill="#df8b39"><circle cx="95" cy="19" r="2"/><circle cx="103" cy="13" r="3"/><circle cx="113" cy="8" r="3.5"/></g>
        </g>}
        {(pose === 'code' || pose === 'browse') && <g>
          <rect x="29" y="65" width="63" height="34" rx="4" fill="#8e9baa"/>
          <rect x="33" y="69" width="55" height="26" rx="2" fill="#253344"/>
          {pose === 'code' ? <g strokeWidth="2" strokeLinecap="round" fill="none">
            <path d="M38 75h10m4 0h19M42 81h13" stroke="#f8bf62"/>
            <path d="M59 81h23M42 87h20" stroke="#9fdfcb"/>
            <path className={css.mascotProp} d="M65 85v5" stroke="#fff"/>
          </g> : <g stroke="#a9d8f0" fill="none" strokeWidth="1.5">
            <circle cx="60" cy="82" r="10"/><ellipse cx="60" cy="82" rx="4" ry="10"/><path d="M50 82h20M52 77h16M52 87h16"/>
          </g>}
          <path d="M25 98h71l-4 4H29Z" fill="#b6c2ce"/>
          <g className={css.mascotTyping} fill="#ffae36"><ellipse cx="32" cy="98" rx="7" ry="3.5"/><ellipse cx="88" cy="98" rx="7" ry="3.5"/></g>
        </g>}
        {pose === 'search' && <g className={css.mascotProp}>
          <path d="M87 72l17 21" stroke="#95694d" strokeWidth="7" strokeLinecap="round"/>
          <circle cx="82" cy="63" r="15" fill="#c2e8fb" fillOpacity=".45" stroke="#687e91" strokeWidth="4"/>
          <path d="M73 59q3-8 10-7" stroke="#fff" strokeWidth="2.5" fill="none" strokeLinecap="round"/>
        </g>}
        {pose === 'read' && <g className={css.mascotProp}>
          <path d="M25 69Q43 64 60 74 77 64 95 69V98Q77 93 60 101 43 93 25 98Z" fill="#a96b48"/>
          <path d="M28 67Q44 63 60 73 76 63 92 67V94Q76 89 60 97 44 89 28 94Z" fill="#fff5df"/>
          <path d="M60 73v24M34 74l19 5m-19 3 19 5m14-8 19-5m-19 13 19-5" stroke="#c6a88a" strokeWidth="1.5" fill="none"/>
          <path className={css.mascotPage} opacity="0" d="M60 73Q76 63 92 67V94Q76 89 60 97Z" fill="#fffcf0"/>
        </g>}
        {(pose === 'verify' || pose === 'plan') && <g>
          <rect x="42" y="65" width="38" height="37" rx="3" fill="#ad8054"/>
          <rect x="46" y="69" width="30" height="29" rx="1" fill="#fff5dd"/>
          <rect x="54" y="62" width="14" height="8" rx="2" fill="#8193a2"/>
          <path className={css.mascotProp} d="M49 77l3 3 5-6m-8 13 3 3 5-6" stroke="#519b76" strokeWidth="2" fill="none"/>
          <path d="M60 77h12m-12 10h12" stroke="#b9a58c" strokeWidth="2"/>
        </g>}
        {pose === 'calculate' && <g>
          <rect x="43" y="64" width="35" height="38" rx="4" fill="#738497"/>
          <rect x="47" y="68" width="27" height="9" rx="2" fill="#cee4b7"/>
          <path d="M50 73h6m3 0h10" stroke="#4e6845" strokeWidth="1.5"/>
          <g fill="#e5edf2"><rect x="47" y="81" width="7" height="5" rx="1"/><rect x="57" y="81" width="7" height="5" rx="1"/><rect x="67" y="81" width="7" height="5" rx="1"/><rect x="47" y="90" width="7" height="5" rx="1"/><rect x="57" y="90" width="7" height="5" rx="1"/></g>
          <rect className={css.mascotProp} x="67" y="89" width="7" height="7" rx="1" fill="#ffbb48"/>
        </g>}
        {pose === 'paint' && <g>
          <ellipse cx="40" cy="85" rx="16" ry="11" fill="#e0b881"/>
          <circle cx="31" cy="81" r="3" fill="#dd6869"/><circle cx="40" cy="77" r="3" fill="#75b1db"/><circle cx="49" cy="83" r="3" fill="#73ad80"/>
          <g className={css.mascotProp}><path d="M83 92l20-34" stroke="#9c6847" strokeWidth="4" strokeLinecap="round"/><path d="M101 62q-5-10 7-15 2 9-7 15" fill="#669ed5"/></g>
        </g>}
        {pose === 'tools' && <g>
          <rect x="26" y="82" width="31" height="17" rx="3" fill="#b86447"/><path d="M35 82v-6h13v6" fill="none" stroke="#90523d" strokeWidth="3"/>
          <g className={css.mascotProp}><path d="M80 91l20-31" stroke="#8494a3" strokeWidth="7" strokeLinecap="round"/><path d="M94 63q-9-9 0-17l3 9 7 3 7-8q4 15-11 17Z" fill="#a6b1be"/></g>
        </g>}
        {pose === 'listen' && <g fill="#8495a5" stroke="#8495a5" strokeWidth="4"><path d="M26 47a34 34 0 0 1 68 0" fill="none"/><rect x="22" y="42" width="9" height="18" rx="4"/><rect x="89" y="42" width="9" height="18" rx="4"/></g>}
        {pose === 'talk' && <g className={css.mascotProp} fill="none" stroke="#d68d40" strokeWidth="2.5" strokeLinecap="round"><path d="M99 43q10 8 0 16M106 38q15 13 0 26"/></g>}
        {(pose === 'idea' || (pose === 'thinking' && gesture === 'spark')) && <g className={css.mascotProp}><circle cx="105" cy="18" r="9" fill="#ffce52"/><path d="M102 26h6m-5 3h4" stroke="#9e7850" strokeWidth="2" strokeLinecap="round"/></g>}
        {pose === 'coffee' && <g><path d="M84 75q14-2 12 8-1 7-12 7" fill="none" stroke="#b78960" strokeWidth="3"/><rect x="64" y="72" width="23" height="22" rx="5" fill="#fff5df"/><ellipse cx="75.5" cy="73" rx="10" ry="3" fill="#98633c"/><path className={css.mascotProp} d="M72 66q-4-5 0-10M80 66q-4-5 0-10" fill="none" stroke="#ac9887" strokeWidth="1.8" strokeLinecap="round"/></g>}
        {pose === 'thinking' && gesture === 'coffee' && <g className={css.mascotThoughtAction}>
          <path d="M93 79Q82 93 67 87" fill="none" stroke="#df7029" strokeWidth="12" strokeLinecap="round"/>
          <path d="M93 77Q82 87 72 84" fill="none" stroke="#ffab36" strokeWidth="8" strokeLinecap="round"/>
          <path d="M83 68h5a7 7 0 0 1 0 14h-5" fill="none" stroke="#9b704f" strokeWidth="3"/>
          <rect x="59" y="64" width="25" height="24" rx="6" fill="#fff5df" stroke="#b78960" strokeWidth="1.5"/>
          <ellipse cx="71.5" cy="65" rx="11" ry="3.5" fill="#98633c"/>
          <path className={css.mascotSipSteam} d="M66 57q-5-5 0-11M76 57q-5-5 0-11" fill="none" stroke="#ac9887" strokeWidth="2" strokeLinecap="round"/>
        </g>}
        {pose === 'thinking' && gesture === 'notes' && <g>
          <rect x="24" y="72" width="68" height="29" rx="3" fill="#fff5df" stroke="#ad8054" strokeWidth="2"/>
          <path d="M32 79h48m-48 8h48m-48 8h48" stroke="#dfcfb8" strokeWidth="1.2"/>
          <path className={css.mascotInk} pathLength="1" d="M33 79l5-3 4 3 5-3 4 3 5-3 4 3 5-3 4 3 5-3" fill="none" stroke="#546d85" strokeWidth="2" strokeLinecap="round"/>
          <g className={css.mascotThoughtAction}>
            <path d="M81 65l-29 23" stroke="#c38a3e" strokeWidth="6" strokeLinecap="round"/><path d="M50 91l2-7 5 5Z" fill="#4c3d31"/>
            <path d="M86 72Q78 80 68 76" fill="none" stroke="#df7029" strokeWidth="10" strokeLinecap="round"/>
            <path d="M85 71Q77 77 69 75" fill="none" stroke="#ffac36" strokeWidth="6" strokeLinecap="round"/>
          </g>
        </g>}
        {pose === 'thinking' && gesture === 'puzzle' && <g>
          <path d="M26 79h27v8a5 5 0 1 1 0 10v4H26Z" fill="#79a9c6" stroke="#547e9b" strokeWidth="1.4"/>
          <g className={css.mascotThoughtAction}>
            <path d="M53 79h27v22H53v-4a5 5 0 1 0 0-10Z" fill="#f6bd56" stroke="#c58b39" strokeWidth="1.4"/>
            <path d="M82 73q-6-6-13 5" stroke="#e8792b" strokeWidth="11" fill="none" strokeLinecap="round"/>
            <path d="M81 72q-5-3-10 5" stroke="#ffb443" strokeWidth="6" fill="none" strokeLinecap="round"/>
          </g>
          <g className={css.mascotContactSpark} stroke="#e0a533" strokeWidth="2" strokeLinecap="round"><path d="M54 73v-5m-7 7-5-4m19 4 5-4"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'hourglass' && <g className={css.mascotThoughtAction}>
          <path d="M87 79q-10 10-16 3" stroke="#ed7027" strokeWidth="12" fill="none" strokeLinecap="round"/>
          <rect x="45" y="61" width="31" height="5" rx="2" fill="#98633c"/><rect x="45" y="96" width="31" height="5" rx="2" fill="#98633c"/>
          <path d="M48 66h25L60 81l13 15H48l12-15Z" fill="#e6f0ef" stroke="#a6b1be" strokeWidth="1.5"/>
          <path className={css.mascotSand} d="M52 69h17l-9 10Z" fill="#e6ae4d"/><path d="M52 94l8-7 9 7Z" fill="#e6ae4d"/><path d="M60 81v8" stroke="#e6ae4d" strokeWidth="1.6"/>
        </g>}
        {pose === 'thinking' && gesture === 'orbit' && <g transform="translate(91 18)">
          <circle r="3" fill="#f6bd56"/><ellipse rx="13" ry="6" fill="none" stroke="#a7b7bf" strokeWidth="1.2"/>
          <g className={css.mascotThoughtAction}><circle cx="13" r="3" fill="#76b6ce"/><circle cx="-13" r="2" fill="#ef9a68"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'paper' && <g>
          <path d="M35 75h37v25H35Z" fill="#fff5df" stroke="#c5a27b" strokeWidth="1.5"/><path d="M41 82h23m-23 5h17" stroke="#b9a58c" strokeWidth="1.5"/>
          <g className={css.mascotThrowWing}><path d="M89 72q-10 9-19 4" stroke="#ed7027" strokeWidth="12" strokeLinecap="round" fill="none"/></g><g className={css.mascotThoughtAction}><path d="M72 69l32-10-14 27-7-11Z" fill="#d7e7ec" stroke="#83a6b7" strokeWidth="1.3"/><path d="M83 75l21-16" stroke="#83a6b7" strokeWidth="1.3"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'abacus' && <g>
          <rect x="36" y="73" width="49" height="28" rx="4" fill="#fff0cd" stroke="#98633c" strokeWidth="2"/>
          <path d="M43 81h35m-35 8h35m-35 8h35" stroke="#b9a58c" strokeWidth="1.5"/>
          <g className={css.mascotThoughtAction} fill="#75a9be"><circle cx="49" cy="81" r="4.5"/><circle cx="58" cy="89" r="4.5"/><circle cx="49" cy="97" r="4.5"/><path d="M76 69Q68 76 58 81" stroke="#ed7027" strokeWidth="9" fill="none" strokeLinecap="round"/></g><g fill="#ed902f"><circle cx="73" cy="81" r="3.5"/><circle cx="73" cy="97" r="3.5"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'idea-board' && <g>
          <rect x="34" y="70" width="52" height="31" rx="4" fill="#fff5df" stroke="#ad8054" strokeWidth="1.5"/>
          <path d="M46 82h27M46 91h27" stroke="#c6a88a" strokeWidth="1.5"/>
          <path className={css.mascotInk} pathLength="1" d="M39 80l3 3 4-6m-7 13 3 3 4-6" fill="none" stroke="#64a78b" strokeWidth="2.5" strokeLinecap="round"/><g className={css.mascotThoughtAction}><path d="M71 66L43 83" stroke="#547e9b" strokeWidth="5" strokeLinecap="round"/><path d="M80 67q-9 9-20 6" stroke="#ed7027" strokeWidth="10" strokeLinecap="round" fill="none"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'flower' && <g>
          <path d="M89 78q-10 12-5 16" fill="none" stroke="#ed7027" strokeWidth="11" strokeLinecap="round"/><path d="M84 94Q82 76 94 61" fill="none" stroke="#729e6f" strokeWidth="2.5"/><path d="M86 84q-11-9-13 0 6 5 13 0" fill="#83b17a"/>
          <g className={css.mascotThoughtAction} fill="#ffd05b"><circle cx="94" cy="54" r="5"/><circle cx="101" cy="61" r="5"/><circle cx="94" cy="68" r="5"/><circle cx="87" cy="61" r="5"/><circle cx="94" cy="61" r="4" fill="#d98838"/></g>
        </g>}
        {pose === 'thinking' && gesture === 'book' && <g className={css.mascotObjectScene}><path d="M23 75Q42 66 60 78 78 66 97 75V99Q79 93 60 103 41 93 23 99Z" fill="#aa7250"/><path d="M26 73Q43 66 60 77 77 66 94 73V96Q77 91 60 100 43 91 26 96Z" fill="#fff4d9"/><path d="M60 77v23M32 78l19 5m-19 2 19 5M68 82l19-5m-19 12 19-5" stroke="#bba58c" strokeWidth="1.5" fill="none"/><g className={css.mascotSceneEffect}><path d="M60 77Q77 66 94 73V96Q77 91 60 100Z" fill="#fffcf0" stroke="#d9c6a8"/></g><g className={css.mascotSceneGrip}><path d="M83 71Q80 83 66 85" fill="none" stroke="#ed7027" strokeWidth="12" strokeLinecap="round"/></g></g>}
        {pose === 'thinking' && gesture === 'magnifier' && <g className={css.mascotObjectScene}><rect x="24" y="79" width="52" height="21" rx="3" fill="#fff4d9" stroke="#ad8054"/><path d="M31 85h37m-37 7h29" stroke="#9daeb6" strokeWidth="2" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M84 70Q83 82 72 82" stroke="#ed7027" strokeWidth="12" fill="none" strokeLinecap="round"/><path d="M61 73l19 17" stroke="#9a6e4e" strokeWidth="6" strokeLinecap="round"/><circle cx="53" cy="64" r="14" fill="#d4eff9" fillOpacity=".8" stroke="#618da2" strokeWidth="3"/><path d="M45 59q2-6 8-7" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></g></g>}
        {pose === 'thinking' && gesture === 'blocks' && <g className={css.mascotObjectScene}><rect x="25" y="87" width="26" height="15" rx="2" fill="#7fb2c3"/><rect x="51" y="87" width="26" height="15" rx="2" fill="#e7a950"/><g className={css.mascotSceneGrip}><path d="M85 69q-11 6-22 3" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><rect x="37" y="71" width="27" height="16" rx="2" fill="#80b58a"/><path d="M42 75h16" stroke="#d3ecd5" strokeWidth="2"/></g><g className={css.mascotSceneEffect} stroke="#efb94f" strokeWidth="2"><path d="M36 66v-5M31 67l-5-3m42 3 5-4"/></g></g>}
        {pose === 'thinking' && gesture === 'globe' && <g className={css.mascotObjectScene}><path d="M60 86v13m-14 2h28" stroke="#986a45" strokeWidth="4" strokeLinecap="round"/><circle cx="60" cy="70" r="23" fill="#78b8d9" stroke="#527f99" strokeWidth="2"/><g className={css.mascotSceneEffect} fill="#8cc583"><path d="M48 55l10-6 10 5-4 10-8 3-4 10-8-4 1-11Z"/><path d="M70 69l10-4 2 9-8 11-7-5Z"/></g><g className={css.mascotSceneGrip}><path d="M87 65q-1 10-10 12" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
        {pose === 'thinking' && gesture === 'top' && <g className={css.mascotObjectScene}><ellipse cx="58" cy="100" rx="19" ry="3" fill="#a58b6b" opacity=".2"/><g className={css.mascotSceneEffect}><path d="M42 78h32l-16 21Z" fill="#6cabc0"/><ellipse cx="58" cy="78" rx="16" ry="7" fill="#f6c357"/><path d="M58 72V63" stroke="#996c49" strokeWidth="5" strokeLinecap="round"/><path d="M45 78h26" stroke="#d48343" strokeWidth="3"/></g><g className={css.mascotSceneGrip}><path d="M84 65q-9 9-23 3" stroke="#ed7027" strokeWidth="12" fill="none" strokeLinecap="round"/></g></g>}
        {pose === 'thinking' && gesture === 'bubbles' && <g className={css.mascotObjectScene}><g className={css.mascotSceneGrip}><path d="M87 68Q76 72 72 63" fill="none" stroke="#ed7027" strokeWidth="12" strokeLinecap="round"/><path d="M72 78l-5-17" stroke="#71a4b8" strokeWidth="4" strokeLinecap="round"/><circle cx="65" cy="53" r="8" stroke="#71a4b8" strokeWidth="3" fill="none"/></g><g className={css.mascotSceneEffect} fill="#d4eff9" fillOpacity=".55" stroke="#80b6ce" strokeWidth="1.5"><circle cx="85" cy="45" r="7"/><circle cx="102" cy="29" r="10"/><circle cx="108" cy="55" r="5"/><path d="M98 25q1-3 4-3" stroke="white" strokeWidth="2" fill="none"/></g></g>}
        {pose === 'thinking' && gesture === 'watering' && <g className={css.mascotObjectScene}><path d="M29 88h30l-5 14H34Z" fill="#bd805a"/><path d="M44 89V70m0 9q-12-12-15-2 8 7 15 2m0-5q11-12 15-4-6 7-15 4" stroke="#639a6c" strokeWidth="2.5" fill="#8bbe84"/><g className={css.mascotSceneGrip}><path d="M88 72q-7 12-18 9" stroke="#ed7027" strokeWidth="12" strokeLinecap="round" fill="none"/><rect x="65" y="70" width="23" height="20" rx="5" fill="#8cb9c8"/><path d="M65 76L47 66l-3 5 21 13m23-10q11-3 9 9-4 7-9 4" fill="#8cb9c8" stroke="#5c95a8" strokeWidth="2"/></g><g className={css.mascotSceneEffect} fill="#6bb7d9"><circle cx="47" cy="72" r="2"/><circle cx="43" cy="79" r="2"/><circle cx="48" cy="85" r="2"/></g></g>}
        {pose === 'thinking' && gesture === 'telescope' && <g className={css.mascotObjectScene}><path d="M72 79l-12 21m12-21 13 21M72 79v22" stroke="#9b7354" strokeWidth="3" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M85 70Q77 81 66 78" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><g transform="rotate(-28 72 68)"><rect x="47" y="61" width="47" height="14" rx="5" fill="#7494ad"/><rect x="83" y="59" width="12" height="18" rx="3" fill="#425f76"/><rect x="47" y="64" width="9" height="8" rx="2" fill="#334c61"/></g></g><g className={css.mascotSceneEffect} fill="#efc45b"><path d="M105 15l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/><circle cx="92" cy="12" r="2"/></g></g>}
        {pose === 'thinking' && gesture === 'lantern' && <g className={css.mascotObjectScene}><g className={css.mascotSceneGrip}><path d="M89 64q-10 4-17 1" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M72 57v-6h13v6" stroke="#9c7654" strokeWidth="2.5" fill="none"/><rect x="66" y="57" width="25" height="33" rx="5" fill="#b78960"/><rect x="70" y="61" width="17" height="22" rx="3" fill="#fff1ad"/><path d="M78 80q-9-5 0-15 9 10 0 15" fill="#eaa642"/></g><g className={css.mascotSceneEffect} fill="#fcd264" fillOpacity=".5"><circle cx="79" cy="73" r="24"/><path d="M49 48l-5-5m58 5 5-5m-5 48 5 5" stroke="#ebc459" strokeWidth="2" fill="none"/></g></g>}
        {pose === 'thinking' && gesture === 'gears' && <g className={css.mascotObjectScene}><g className={css.mascotSceneEffect} stroke="#62889b" strokeWidth="6" strokeDasharray="5 4"><circle cx="47" cy="83" r="13" fill="#accbd2"/><circle cx="73" cy="71" r="10" fill="#e9b65d" stroke="#bd863e"/></g><circle cx="47" cy="83" r="4" fill="#567483"/><circle cx="73" cy="71" r="3.5" fill="#9d6c3b"/><g className={css.mascotSceneGrip}><path d="M87 67q-11 3-18 13" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M74 76l-14 20" stroke="#728999" strokeWidth="5" strokeLinecap="round"/></g></g>}
        {pose === 'thinking' && gesture === 'stamp' && <g className={css.mascotObjectScene}><rect x="24" y="77" width="58" height="24" rx="3" fill="#fff4d9" stroke="#ad8054"/><g className={css.mascotSceneEffect} fill="none" stroke="#6c9e87" strokeWidth="2.5"><circle cx="56" cy="89" r="8"/><path d="M51 89l4 4 6-8"/></g><g className={css.mascotSceneGrip}><path d="M89 68Q80 72 65 65" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><rect x="46" y="72" width="20" height="10" rx="3" fill="#976b50"/><rect x="51" y="57" width="10" height="17" rx="5" fill="#b88c62"/></g></g>}
        {pose === 'thinking' && gesture === 'compass' && <g className={css.mascotObjectScene}><circle cx="58" cy="79" r="21" fill="#fff5df" stroke="#b88a56" strokeWidth="3"/><path d="M58 61v5m0 27v5M40 79h5m26 0h5" stroke="#9f8a73" strokeWidth="2"/><g className={css.mascotSceneEffect}><path d="M58 63l5 16-5 16-5-16Z" fill="#d97b53"/><path d="M58 79l5 0-5 16-5-16Z" fill="#719ab2"/></g><g className={css.mascotSceneGrip}><path d="M87 71Q81 82 76 82" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
        {pose === 'thinking' && gesture === 'paint-doodle' && <g className={css.mascotObjectScene}><rect x="23" y="69" width="58" height="31" rx="3" fill="#fff8e8" stroke="#b28c66" strokeWidth="2"/><path className={css.mascotSceneEffect} pathLength="1" d="M32 88q9-17 17 0t17 0l6-11" fill="none" stroke="#71adbc" strokeWidth="4" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M87 66q-8 10-21 8" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><path d="M74 63L46 87" stroke="#986a45" strokeWidth="5" strokeLinecap="round"/><path d="M46 87l-5 5 2-8Z" fill="#71adbc"/></g></g>}
        {pose === 'thinking' && gesture === 'music-box' && <g className={css.mascotObjectScene}><rect x="30" y="80" width="48" height="21" rx="4" fill="#b98760"/><rect x="34" y="76" width="40" height="7" rx="2" fill="#ebc58b"/><g className={css.mascotSceneGrip}><path d="M87 73q-8 13-13 16" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M77 89h10v-8h5" stroke="#74899a" strokeWidth="3" fill="none" strokeLinecap="round"/></g><g className={css.mascotSceneEffect} fill="#76a9bc"><path d="M83 56v-17l14-4v17a4 4 0 1 1-4-4V42l-7 2v12a4 4 0 1 1-3 0Z"/><path d="M104 37V23l9-3v14a3 3 0 1 1-3-3v-6l-3 1v11a3 3 0 1 1-3 0Z" fill="#e6aa54"/></g></g>}
        {pose === 'sleep' && <g className={css.mascotProp} fill="#c09469" fontSize="10" fontWeight="bold"><text x="95" y="27">z</text><text x="105" y="16">z</text></g>}
        {(pose === 'settled' || pose === 'celebrate') && <g className={css.mascotProp} fill="#fbc34c"><path d="M99 10l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z"/><path d="M13 25l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/></g>}
      </g>
    </svg>
  )
}
