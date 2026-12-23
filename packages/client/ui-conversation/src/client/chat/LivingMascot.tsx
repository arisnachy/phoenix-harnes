import { useEffect, useId, useRef, useState } from 'react'
import { FINIX_GALLERIES, galleryFor, isScreenScene, type FinixGallery, type GalleryScene } from './finix-galleries.ts'
import { FinixScreen } from './FinixScreen.tsx'
import type { TurnActivity, TurnProgress } from './turn-progress.ts'
import css from './ChatView.module.css'
import { AmbientHat, useAmbientSeason } from '../skeleton/AmbientLiving.tsx'

export type FinixMediaPhase = 'video' | 'references' | 'rendering' | 'review' | 'assembly'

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
export const THINKING_GESTURES = ['ponder', 'glance', 'chin', 'focus', 'scratch', 'stretch', 'spark', 'weigh-options', 'notes', 'puzzle', 'timeline', 'connect-ideas', 'revise-draft', 'abacus', 'idea-board', 'compare-cards', 'book', 'magnifier', 'blocks', 'globe', 'chart', 'question-cards', 'evidence-files', 'telescope', 'lantern', 'gears', 'stamp', 'compass', 'paint-doodle', 'calculator', 'sort-notes', 'decision-tree', 'highlight-text', 'test-tubes', 'measure', 'sort-evidence', 'debug', 'sequence', 'cross-reference', 'assemble-model'] as const
export type ThinkingGesture = typeof THINKING_GESTURES[number]

/** Choose a different gesture, even with a repeated random sample. */
export function nextThinkingGesture(previous: ThinkingGesture, sample = Math.random()): ThinkingGesture {
  const choices = THINKING_GESTURES.filter(gesture => gesture !== previous)
  return choices[Math.max(0, Math.min(choices.length - 1, Math.floor(sample * choices.length)))] ?? 'ponder'
}

/** Each observed activity has a shuffled deck; changes discard the old deck immediately. */
function useGalleryScene(gallery: FinixGallery): GalleryScene {
  const opening = FINIX_GALLERIES[gallery][0]
  const [selection, setSelection] = useState<{ gallery: FinixGallery; scene: GalleryScene }>({ gallery, scene: opening })
  useEffect(() => {
    const scenes: readonly GalleryScene[] = FINIX_GALLERIES[gallery]
    let previous: GalleryScene = opening
    let remaining = scenes.filter(scene => scene !== previous)
    let timer: ReturnType<typeof setTimeout> | undefined
    const motion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined
    const clear = (): void => { if (timer !== undefined) clearTimeout(timer); timer = undefined }
    const schedule = (delay: number): void => {
      timer = setTimeout(() => {
        if (remaining.length === 0) remaining = scenes.filter(scene => scene !== previous)
        const index = Math.floor(Math.random() * remaining.length)
        const next = remaining.splice(index, 1)[0] ?? opening
        previous = next
        setSelection({ gallery, scene: next })
        schedule(5500 + Math.floor(Math.random() * 2500))
      }, delay)
    }
    const reset = (): void => {
      clear()
      previous = opening
      remaining = scenes.filter(scene => scene !== previous)
      setSelection({ gallery, scene: opening })
      if (!motion?.matches && scenes.length > 1) schedule(3500)
    }
    reset()
    motion?.addEventListener('change', reset)
    return () => { clear(); motion?.removeEventListener('change', reset) }
  }, [gallery, opening])
  return selection.gallery === gallery ? selection.scene : opening
}

/** Small props drawn on the avatar's own stage, independent of the SVG/WebGL body. */
function FinixMediaProps({ phase }:{ phase: FinixMediaPhase }) {
  return <g data-finix-media-prop={phase} className={css.finixMediaProps} pointerEvents="none">
    {phase==='references' && <>
      <rect x="54" y="71" width="46" height="26" rx="4" transform="rotate(8 77 84)" fill="#f49c4f" stroke="#a54823" strokeWidth="1.8" />
      <rect x="39" y="68" width="48" height="32" rx="4" fill="#fff5df" stroke="#aa673f" strokeWidth="1.8" />
      <path d="M44 93l12-10 7 5 7-8 12 13z" fill="#548c7a" />
      <circle cx="55" cy="76" r="3.5" fill="#f7a448" />
      <path className={css.finixMediaGlint} d="M44 71h28" stroke="#f4bd62" strokeWidth="2" strokeLinecap="round" />
    </>}
    {phase==='rendering' && <>
      <path d="M76 77l20-10v27l-20-8z" fill="#697a8b" stroke="#374656" strokeWidth="2" />
      <rect x="32" y="72" width="50" height="28" rx="6" fill="#425466" stroke="#273747" strokeWidth="2" />
      <path d="M43 71v-6h21v6" fill="none" stroke="#526779" strokeWidth="3" />
      <circle cx="43" cy="81" r="3.5" fill="#f5a951" className={css.finixMediaGlint} />
      <circle cx="61" cy="86" r="8" fill="#7393a8" />
      <circle cx="61" cy="86" r="4" fill="#30465c" />
    </>}
    {phase==='review' && <>
      <rect x="31" y="69" width="57" height="31" rx="4" fill="#526779" stroke="#314455" strokeWidth="2" />
      <rect x="35" y="73" width="49" height="22" rx="2" fill="#c1dedb" />
      <path d="M42 84q17-14 34 0-17 14-34 0Z" fill="#f8f3df" stroke="#558776" strokeWidth="2" />
      <circle cx="59" cy="84" r="5" fill="#548174" />
      <path className={css.finixMediaGlint} d="M42 92h33" stroke="#e7a747" strokeWidth="2" strokeLinecap="round" />
    </>}
    {(phase==='assembly'||phase==='video') && <>
      <rect x="27" y="74" width="67" height="25" rx="4" fill="#596a7c" stroke="#314355" strokeWidth="2" />
      <path d="M33 79h54m-54 15h54" stroke="#dce2e9" strokeWidth="2" strokeDasharray="4 4" />
      <path d="M35 83h16v7H35zm19 0h13v7H54zm16 0h15v7H70z" fill="#efae62" />
      {phase==='assembly' && <path className={css.finixMediaGlint} d="M65 76v21" stroke="#fff1cf" strokeWidth="2" />}
    </>}
  </g>
}

/** Local SVG rig: fixed canvas and independent eyes, head, wings, tail and props. */
export function LivingMascot({ pose: observedPose, large = false, hour, activity, toolName, observedUrl, mediaPhase }: {
  readonly pose: MascotPose
  readonly large?: boolean
  readonly hour?: number
  readonly activity?: TurnActivity | undefined
  readonly toolName?: string | undefined
  readonly observedUrl?: string | undefined
  readonly mediaPhase?: FinixMediaPhase | undefined
}) {
  const gallery = mediaPhase ? 'idle' : galleryFor(observedPose, activity, toolName)
  const scene = useGalleryScene(gallery)
  const screenScene = isScreenScene(scene) ? scene : undefined
  const gesture: ThinkingGesture = isScreenScene(scene) ? 'ponder' : scene
  const pose: MascotPose = mediaPhase ? 'tools' : screenScene !== undefined ? 'browse' : gesture !== 'ponder' ? 'thinking' : observedPose
  const ambient = useAmbientSeason()
  const id = useId().replace(/:/gu, '')
  const paint = (key: string): string => `url(#finix-${id}-${key})`
  const motion = mediaPhase ? 'craft' : observedPose === 'settled' || observedPose === 'celebrate' ? 'dance'
    : observedPose === 'welcome' || observedPose === 'idea' ? 'twirl'
      : observedPose === 'sleep' || observedPose === 'respectful' ? 'rest'
        : screenScene !== undefined || observedPose === 'code' || observedPose === 'read' ? 'scan'
          : observedPose === 'tools' || observedPose === 'paint' || observedPose === 'verify' ? 'craft' : 'curious'
  const ritual = !large || activity !== undefined || hour === undefined ? undefined
    : observedPose === 'coffee' ? 'coffee'
      : observedPose !== 'welcome' ? undefined
        : hour < 6 || hour >= 22 ? 'moon' : hour >= 19 ? 'fireflies' : hour >= 12 ? 'butterfly' : undefined
  const stage = useRef<HTMLCanvasElement>(null)
  const live = useRef({ pose: observedPose, motion })
  const enabled = large || activity !== undefined
  const [rendered, setRendered] = useState(false)
  useEffect(() => { live.current = { pose: observedPose, motion } }, [observedPose, motion])
  useEffect(() => {
    const canvas = stage.current
    if (!enabled || !canvas || typeof WebGL2RenderingContext === 'undefined'
      || typeof IntersectionObserver === 'undefined') return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let cleanup: (() => void) | undefined
    let generation = 0
    const sync = (): void => {
      const ticket = ++generation
      cleanup?.()
      if (reduced.matches) return
      void import('./finix-stage.ts').then(({ mountFinix }) => {
        if (ticket === generation) cleanup = mountFinix(canvas, ambient, () => live.current, setRendered)
      }).catch(() => { if (ticket === generation) setRendered(false) })
    }
    const lost = (event: Event): void => {
      event.preventDefault()
      generation++
      setRendered(false)
    }
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', sync)
    sync()
    reduced.addEventListener('change', sync)
    return () => {
      generation++
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', sync)
      reduced.removeEventListener('change', sync)
      cleanup?.()
    }
  }, [enabled, ambient])
  return (
    <svg viewBox="0 0 120 108" className={css.livingMascot} data-mascot-pose={pose} data-observed-pose={observedPose} data-finix-gallery={gallery} data-finix-scene={scene}
      data-thinking-gesture={pose === 'thinking' ? gesture : undefined}
      data-large={large ? 'true' : undefined} data-finix-media-phase={mediaPhase} aria-hidden="true" focusable="false">
      <defs>
        {[
          ['fire','#fff39a','#ffae35','#fa611c','#a92a30'],
          ['plume','#ffda66','#ff852a','#e74620','#9b253b'],
          ['cream','#fffef3','#fff4d6','#ffdba0','#ed9753'],
          ['eye','#554360','#2e203b','#160f28','#08091c'],
          ['gold','#fff8a4','#ffd446','#ef821b','#af3924'],
        ].map(([key,shine,mid,low,edge]) => (
          <radialGradient key={key} id={`finix-${id}-${key}`} cx=".33" cy=".21" r=".84">
            <stop stopColor={shine}/><stop offset=".37" stopColor={mid}/>
            <stop offset=".82" stopColor={low}/><stop offset="1" stopColor={edge}/>
          </radialGradient>
        ))}
        <radialGradient id={`finix-${id}-blush`}><stop stopColor="#ff7676"/><stop offset="1" stopColor="#ff8c69" stopOpacity="0"/></radialGradient>
        <radialGradient id={`finix-${id}-shade`}><stop stopColor="#481a31" stopOpacity=".42"/><stop offset="1" stopColor="#661737" stopOpacity="0"/></radialGradient>
      </defs>
      <ellipse className={css.mascotShadow} cx="60" cy="100" rx="38" ry="6" fill={paint('shade')} />
      {enabled && <foreignObject width="120" height="108" pointerEvents="none" opacity={rendered ? 1 : 0}>
        <canvas ref={stage} width={large ? 360 : 144} height={large ? 324 : 130} style={{ width: '100%', height: '100%' }} />
      </foreignObject>}
      <g data-finix-motion={motion} className={css.finixRig}>
        <g className={css.mascotBody}>
          <g display={rendered ? 'none' : undefined}>
            <g className={css.mascotTail}>
              <path d="M56 74C14 86 27 58 10 49C16 65 -4 83 31 90Q19 94 14 89C20 104 51 99 56 84Z" fill={paint('plume')}/>
              <path d="M47 80Q19 86 14 66Q11 87 34 87Q26 94 21 93Q38 101 47 80" fill={paint('gold')}/>
              <path d="M14 47Q5 44 11 35Q17 42 14 47" fill={paint('gold')}/>
            </g>
            <g fill={paint('gold')}>
              <ellipse className={css.mascotFootLeft} cx="46" cy="95" rx="9.5" ry="5"/>
              <ellipse className={css.mascotFootRight} cx="74" cy="95" rx="9.5" ry="5"/>
            </g>
            <ellipse cx="60" cy="73" rx="26" ry="24" fill={paint('plume')}/>
            <ellipse cx="60" cy="77" rx="18" ry="18" fill={paint('cream')}/>
            <path d="M52 80q4 6 8 0q4 6 8 0M56 87q4 5 8 0" fill="none" stroke="#df8734" strokeOpacity=".32" strokeWidth="1.8" strokeLinecap="round"/>
            <ellipse cx="60" cy="69" rx="30" ry="13" fill={paint('shade')}/>
            {([-1,1] as const).map(side => <g key={side} className={side < 0 ? css.mascotWingLeft : css.mascotWingRight}>
              <g transform={side < 0 ? undefined : 'translate(120 0) scale(-1 1)'}>
                <path d="M41 60C23 58 19 78 27 86Q29 88 30 83Q34 92 38 85Q48 85 45 69Z" fill={paint('plume')}/>
                <path d="M27 69Q25 77 32 80Q32 76 34 74Q35 80 40 80" fill="none" stroke="#ffce64" strokeWidth="2.6" strokeLinecap="round"/>
              </g>
            </g>)}
            <g className={css.mascotHead}>
              <g className={css.mascotCrest}>
                <path d="M37 26C36 15 23 18 27 6Q32 14 47 12Q45 3 62 1Q52 11 67 15Q70 5 84 8Q74 15 83 26" fill={paint('plume')}/>
                <path d="M49 17Q42 7 58 3Q52 11 65 16" fill={paint('gold')}/>
              </g>
              <path d="M60 12C83 12 98 25 98 45Q99 52 104 53Q101 58 96 58C89 81 31 81 24 58Q19 58 16 53Q22 52 22 45C22 25 37 12 60 12Z" fill={paint('fire')}/>
              <path d="M32 29Q42 14 64 16" stroke="#fff9b5" strokeWidth="3" strokeLinecap="round" fill="none" opacity=".53"/>
              <g className={css.finixFace}>
                <path d="M60 33C48 19 27 27 27 48C27 78 93 78 93 48C93 27 72 19 60 33Z" fill={paint('cream')}/>
                <g className={css.mascotEyes}>
                  {([43,77] as const).map(x => <g key={x} transform={`translate(${x} 44)`}>
                    <ellipse cy="1" rx="12" ry="14" fill="#d57d45" opacity=".26"/>
                    <ellipse rx="12" ry="13.6" fill="#fffdf6"/>
                    <g className={css.mascotPupils}>
                      <ellipse cx={x < 60 ? 1 : -1} rx="10" ry="12" fill={paint('eye')}/>
                      <path d="M-7 5Q0 11 7 5Q2 15 -5 10Z" fill="#bc6b36" opacity=".83"/>
                      <circle cx="-3" cy="-5" r="3.7" fill="#fff"/>
                      <circle cx="4" cy="3" r="1.7" fill="#fff3ca"/>
                    </g>
                  </g>)}
                </g>
                {pose === 'sleep' && <g className={css.mascotClosedEyes} stroke="#60301d" strokeWidth="2.4" fill="none" strokeLinecap="round"><path d="M35 43q8 7 16 0M69 43q8 7 16 0"/></g>}
                <ellipse cx="34" cy="56" rx="9" ry="5.8" fill={paint('blush')}/>
                <ellipse cx="86" cy="56" rx="9" ry="5.8" fill={paint('blush')}/>
                <ellipse cx="60" cy="58" rx="10" ry="5" fill={paint('shade')}/>
                <path className={css.mascotBeak} d="M53 54Q60 68 67 54Z" fill="#9c3229"/>
                <path d="M52 54Q60 44 68 54Q60 60 52 54" fill={paint('gold')}/>
                <path d="M57 52l3-1" stroke="#fffac4" strokeWidth="1.7" strokeLinecap="round"/>
              </g>
              {motion === 'twirl' && <g className={css.finixNape} opacity="0">
                <path d="M39 40Q45 54 53 47Q60 62 67 47Q75 54 81 40Q77 59 68 54Q60 70 52 54Q43 59 39 40" fill="#dd5022" opacity=".48"/>
                <path d="M50 35Q60 46 70 35Q60 52 50 35" fill="#ffdc72"/>
              </g>}
              <AmbientHat season={ambient} />
            </g>
          </g>
          {(pose === 'ready' || (pose === 'thinking' && ['ponder', 'glance', 'chin', 'focus', 'scratch', 'stretch', 'spark'].includes(gesture))) && <g className={css.mascotProp}>
            <path d="M77 71Q85 52 71 61L65 68" fill="#ffad36"/>
            <g opacity={pose === 'thinking' && gesture === 'spark' ? 0 : 1} fill="#df8b39"><circle cx="95" cy="19" r="2"/><circle cx="103" cy="13" r="3"/><circle cx="113" cy="8" r="3.5"/></g>
          </g>}
          {screenScene !== undefined && <FinixScreen scene={screenScene} observedUrl={gallery === 'browsing' ? observedUrl : undefined} />}
          {screenScene === undefined && (pose === 'code' || pose === 'browse') && <g>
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
          {mediaPhase && <FinixMediaProps key={mediaPhase} phase={mediaPhase} />}
          {pose === 'tools' && !mediaPhase && <g>
            <rect x="26" y="82" width="31" height="17" rx="3" fill="#b86447"/><path d="M35 82v-6h13v6" fill="none" stroke="#90523d" strokeWidth="3"/>
            <g className={css.mascotProp}><path d="M80 91l20-31" stroke="#8494a3" strokeWidth="7" strokeLinecap="round"/><path d="M94 63q-9-9 0-17l3 9 7 3 7-8q4 15-11 17Z" fill="#a6b1be"/></g>
          </g>}
          {pose === 'listen' && <g fill="#8495a5" stroke="#8495a5" strokeWidth="4"><path d="M26 47a34 34 0 0 1 68 0" fill="none"/><rect x="22" y="42" width="9" height="18" rx="4"/><rect x="89" y="42" width="9" height="18" rx="4"/></g>}
          {pose === 'talk' && <g className={css.mascotProp} fill="none" stroke="#d68d40" strokeWidth="2.5" strokeLinecap="round"><path d="M99 43q10 8 0 16M106 38q15 13 0 26"/></g>}
          {(pose === 'idea' || (pose === 'thinking' && gesture === 'spark')) && <g className={css.mascotProp}><circle cx="105" cy="18" r="9" fill="#ffce52"/><path d="M102 26h6m-5 3h4" stroke="#9e7850" strokeWidth="2" strokeLinecap="round"/></g>}
          {ritual === 'butterfly' && <g data-finix-ritual={ritual} className={css.finixButterfly}>
            <path d="M99 27C78 2 81 39 98 30C88 44 107 43 99 27" fill="#6ccddd" stroke="#30538d"/>
            <path d="M100 27C111 0 120 32 101 29Q118 40 103 38Z" fill="#9a8bf5" stroke="#483780"/>
            <path d="M98 22l4 12" stroke="#442548" strokeWidth="3" strokeLinecap="round"/>
          </g>}
          {ritual === 'moon' && <g data-finix-ritual={ritual} className={css.finixGlow}>
            <path d="M103 7a13 13 0 1 0 11 17Q97 28 103 7" fill="#ffcb50" stroke="#e69120"/>
            <path d="M111 6l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#bc8beb"/>
          </g>}
          {ritual === 'fireflies' && <g data-finix-ritual={ritual}>
            {[12,102,17,109].map((x,i)=><g key={x} className={css.finixGlow} style={{ animationDelay: `${i * -1.7}s` }}>
              <circle cx={x} cy={23+i*18} r="7" fill="#ffc02e" opacity=".32"/>
              <circle cx={x} cy={23+i*18} r="3" fill="#fff997" stroke="#e9992a"/>
            </g>)}
          </g>}
          {pose === 'coffee' && <g data-finix-ritual={ritual} className={css.finixSip}><path d="M84 75q14-2 12 8-1 7-12 7" fill="none" stroke="#b78960" strokeWidth="3"/><rect x="64" y="72" width="23" height="22" rx="5" fill="#fff5df"/><path fill="#ef6841" d="M75 90C61 80 74 78 75 83C79 77 89 81 75 90"/>
            <ellipse cx="75.5" cy="73" rx="10" ry="3" fill="#98633c"/><path className={css.finixSteam} d="M72 66q-4-5 0-10M80 66q-4-5 0-10" fill="none" stroke="#ac9887" strokeWidth="1.8" strokeLinecap="round"/></g>}
          {pose === 'thinking' && gesture === 'weigh-options' && <g className={css.mascotObjectScene}><path d="M60 68v32m-16 1h32" stroke="#966e47" strokeWidth="4" strokeLinecap="round"/><g className={css.mascotSceneEffect}><path d="M31 74h58M36 74l-11 19h22ZM84 74L73 93h22Z" stroke="#a27b4b" strokeWidth="2.5" fill="#f8db99"/><rect x="30" y="83" width="10" height="8" rx="2" fill="#7ab1c7"/><rect x="80" y="83" width="10" height="8" rx="2" fill="#89b98b"/></g><g className={css.mascotSceneGrip}><path d="M86 65q-9 7-25 9" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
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
          {pose === 'thinking' && gesture === 'timeline' && <g className={css.mascotObjectScene}><rect x="21" y="76" width="77" height="24" rx="4" fill="#fff5df" stroke="#ad8054"/><path d="M30 88h59" stroke="#9fa9aa" strokeWidth="2"/><circle cx="35" cy="88" r="4" fill="#7aa9ba"/><circle cx="56" cy="88" r="4" fill="#e6b55e"/><circle cx="81" cy="88" r="4" fill="#80b395"/><g className={css.mascotSceneEffect}><circle cx="35" cy="88" r="7" fill="none" stroke="#4f8c9e" strokeWidth="2.5"/></g><g className={css.mascotSceneGrip}><path d="M87 65q-9 11-20 9" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M68 72L35 88" stroke="#547e9b" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'connect-ideas' && <g className={css.mascotObjectScene}><g stroke="#799cae" strokeWidth="2" fill="none"><path className={css.mascotSceneEffect} pathLength="1" d="M58 84L34 72M58 84L84 72M58 84L58 100"/></g><circle cx="58" cy="84" r="8" fill="#f1bf5e"/><circle cx="34" cy="72" r="6" fill="#7caebd"/><circle cx="84" cy="72" r="6" fill="#83b497"/><circle cx="58" cy="100" r="5" fill="#c29ac5"/><g className={css.mascotSceneGrip}><path d="M88 65q-9 9-19 8" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M70 69L58 84" stroke="#8f6848" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'revise-draft' && <g className={css.mascotObjectScene}><path d="M25 69h48v32H25Z" fill="#fff6df" stroke="#b58c62"/><path d="M32 77h32m-32 6h32m-32 7h32m-32 6h22" stroke="#bdad96" strokeWidth="1.5"/><path className={css.mascotSceneEffect} pathLength="1" d="M32 82l30 2m-24 7 4 3 7-8" stroke="#c96c58" strokeWidth="2.8" fill="none" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M85 65q-12 11-20 9" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M70 68L39 85" stroke="#c96c58" strokeWidth="5" strokeLinecap="round"/></g></g>}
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
          {pose === 'thinking' && gesture === 'compare-cards' && <g className={css.mascotObjectScene}><rect x="25" y="75" width="31" height="26" rx="4" fill="#dceaf0" stroke="#7699ad"/><path d="M31 83h18m-18 7h13" stroke="#7699ad" strokeWidth="2"/><g className={css.mascotSceneEffect}><rect x="57" y="75" width="32" height="26" rx="4" fill="#e0eedc" stroke="#7ba68a"/><path d="M64 83h18m-18 7h13" stroke="#7ba68a" strokeWidth="2"/></g><g className={css.mascotSceneGrip}><path d="M87 64q-7 14-17 14" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'book' && <g className={css.mascotObjectScene}><path d="M23 75Q42 66 60 78 78 66 97 75V99Q79 93 60 103 41 93 23 99Z" fill="#aa7250"/><path d="M26 73Q43 66 60 77 77 66 94 73V96Q77 91 60 100 43 91 26 96Z" fill="#fff4d9"/><path d="M60 77v23M32 78l19 5m-19 2 19 5M68 82l19-5m-19 12 19-5" stroke="#bba58c" strokeWidth="1.5" fill="none"/><g className={css.mascotSceneEffect}><path d="M60 77Q77 66 94 73V96Q77 91 60 100Z" fill="#fffcf0" stroke="#d9c6a8"/></g><g className={css.mascotSceneGrip}><path d="M83 71Q80 83 66 85" fill="none" stroke="#ed7027" strokeWidth="12" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'magnifier' && <g className={css.mascotObjectScene}><rect x="24" y="79" width="52" height="21" rx="3" fill="#fff4d9" stroke="#ad8054"/><path d="M31 85h37m-37 7h29" stroke="#9daeb6" strokeWidth="2" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M84 70Q83 82 72 82" stroke="#ed7027" strokeWidth="12" fill="none" strokeLinecap="round"/><path d="M61 73l19 17" stroke="#9a6e4e" strokeWidth="6" strokeLinecap="round"/><circle cx="53" cy="64" r="14" fill="#d4eff9" fillOpacity=".8" stroke="#618da2" strokeWidth="3"/><path d="M45 59q2-6 8-7" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'blocks' && <g className={css.mascotObjectScene}><rect x="25" y="87" width="26" height="15" rx="2" fill="#7fb2c3"/><rect x="51" y="87" width="26" height="15" rx="2" fill="#e7a950"/><g className={css.mascotSceneGrip}><path d="M85 69q-11 6-22 3" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><rect x="37" y="71" width="27" height="16" rx="2" fill="#80b58a"/><path d="M42 75h16" stroke="#d3ecd5" strokeWidth="2"/></g><g className={css.mascotSceneEffect} stroke="#efb94f" strokeWidth="2"><path d="M36 66v-5M31 67l-5-3m42 3 5-4"/></g></g>}
          {pose === 'thinking' && gesture === 'globe' && <g className={css.mascotObjectScene}><path d="M60 86v13m-14 2h28" stroke="#986a45" strokeWidth="4" strokeLinecap="round"/><circle cx="60" cy="70" r="23" fill="#78b8d9" stroke="#527f99" strokeWidth="2"/><g className={css.mascotSceneEffect} fill="#8cc583"><path d="M48 55l10-6 10 5-4 10-8 3-4 10-8-4 1-11Z"/><path d="M70 69l10-4 2 9-8 11-7-5Z"/></g><g className={css.mascotSceneGrip}><path d="M87 65q-1 10-10 12" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
          {pose === 'thinking' && gesture === 'chart' && <g className={css.mascotObjectScene}><rect x="23" y="67" width="67" height="34" rx="4" fill="#fff5df" stroke="#b18d65"/><path d="M31 74v20h51" fill="none" stroke="#9d9f98" strokeWidth="1.5"/><g className={css.mascotSceneEffect}><rect x="36" y="84" width="10" height="10" rx="2" fill="#7bafc0"/><rect x="51" y="79" width="10" height="15" rx="2" fill="#e7ae51"/><rect x="66" y="72" width="10" height="22" rx="2" fill="#80ae92"/></g><g className={css.mascotSceneGrip}><path d="M86 65q-8 10-16 10" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M72 70L39 88" stroke="#547e9b" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'question-cards' && <g className={css.mascotObjectScene}><rect x="26" y="76" width="64" height="25" rx="4" fill="#fff4db" stroke="#b18d65"/><path d="M34 84h45m-45 8h30" stroke="#bdad96" strokeWidth="1.5"/><g className={css.mascotSceneEffect}><circle cx="101" cy="19" r="12" fill="#e9bd64"/><path d="M97 14q0-5 5-4t4 5q-1 3-5 4v3" fill="none" stroke="#815b35" strokeWidth="2.4" strokeLinecap="round"/><circle cx="101" cy="26" r="1.6" fill="#815b35"/></g><g className={css.mascotSceneGrip}><path d="M88 66q-12 10-23 9" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><path d="M69 70L44 90" stroke="#8f6848" strokeWidth="5" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'evidence-files' && <g className={css.mascotObjectScene}><rect x="24" y="78" width="58" height="23" rx="4" fill="#b4ccdb" stroke="#7897aa"/><path d="M28 80v-8h22l5 8" fill="#d6e7ef" stroke="#7897aa"/><g className={css.mascotSceneEffect}><rect x="39" y="60" width="35" height="35" rx="3" fill="#fff6df" stroke="#b58c62"/><path d="M45 67h23m-23 7h18m-18 7h23" stroke="#9eaaab" strokeWidth="1.7"/></g><g className={css.mascotSceneGrip}><path d="M85 66q-7 7-20 4" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
          {pose === 'thinking' && gesture === 'telescope' && <g className={css.mascotObjectScene}><path d="M72 79l-12 21m12-21 13 21M72 79v22" stroke="#9b7354" strokeWidth="3" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M85 70Q77 81 66 78" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><g transform="rotate(-28 72 68)"><rect x="47" y="61" width="47" height="14" rx="5" fill="#7494ad"/><rect x="83" y="59" width="12" height="18" rx="3" fill="#425f76"/><rect x="47" y="64" width="9" height="8" rx="2" fill="#334c61"/></g></g><g className={css.mascotSceneEffect} fill="#efc45b"><path d="M105 15l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z"/><circle cx="92" cy="12" r="2"/></g></g>}
          {pose === 'thinking' && gesture === 'lantern' && <g className={css.mascotObjectScene}><g className={css.mascotSceneGrip}><path d="M89 64q-10 4-17 1" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M72 57v-6h13v6" stroke="#9c7654" strokeWidth="2.5" fill="none"/><rect x="66" y="57" width="25" height="33" rx="5" fill="#b78960"/><rect x="70" y="61" width="17" height="22" rx="3" fill="#fff1ad"/><path d="M78 80q-9-5 0-15 9 10 0 15" fill="#eaa642"/></g><g className={css.mascotSceneEffect} fill="#fcd264" fillOpacity=".5"><circle cx="79" cy="73" r="24"/><path d="M49 48l-5-5m58 5 5-5m-5 48 5 5" stroke="#ebc459" strokeWidth="2" fill="none"/></g></g>}
          {pose === 'thinking' && gesture === 'gears' && <g className={css.mascotObjectScene}><g className={css.mascotSceneEffect} stroke="#62889b" strokeWidth="6" strokeDasharray="5 4"><circle cx="47" cy="83" r="13" fill="#accbd2"/><circle cx="73" cy="71" r="10" fill="#e9b65d" stroke="#bd863e"/></g><circle cx="47" cy="83" r="4" fill="#567483"/><circle cx="73" cy="71" r="3.5" fill="#9d6c3b"/><g className={css.mascotSceneGrip}><path d="M87 67q-11 3-18 13" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/><path d="M74 76l-14 20" stroke="#728999" strokeWidth="5" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'stamp' && <g className={css.mascotObjectScene}><rect x="24" y="77" width="58" height="24" rx="3" fill="#fff4d9" stroke="#ad8054"/><g className={css.mascotSceneEffect} fill="none" stroke="#6c9e87" strokeWidth="2.5"><circle cx="56" cy="89" r="8"/><path d="M51 89l4 4 6-8"/></g><g className={css.mascotSceneGrip}><path d="M89 68Q80 72 65 65" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><rect x="46" y="72" width="20" height="10" rx="3" fill="#976b50"/><rect x="51" y="57" width="10" height="17" rx="5" fill="#b88c62"/></g></g>}
          {pose === 'thinking' && gesture === 'compass' && <g className={css.mascotObjectScene}><circle cx="58" cy="79" r="21" fill="#fff5df" stroke="#b88a56" strokeWidth="3"/><path d="M58 61v5m0 27v5M40 79h5m26 0h5" stroke="#9f8a73" strokeWidth="2"/><g className={css.mascotSceneEffect}><path d="M58 63l5 16-5 16-5-16Z" fill="#d97b53"/><path d="M58 79l5 0-5 16-5-16Z" fill="#719ab2"/></g><g className={css.mascotSceneGrip}><path d="M87 71Q81 82 76 82" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
          {pose === 'thinking' && gesture === 'paint-doodle' && <g className={css.mascotObjectScene}><rect x="23" y="69" width="58" height="31" rx="3" fill="#fff8e8" stroke="#b28c66" strokeWidth="2"/><path className={css.mascotSceneEffect} pathLength="1" d="M32 88q9-17 17 0t17 0l6-11" fill="none" stroke="#71adbc" strokeWidth="4" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M87 66q-8 10-21 8" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><path d="M74 63L46 87" stroke="#986a45" strokeWidth="5" strokeLinecap="round"/><path d="M46 87l-5 5 2-8Z" fill="#71adbc"/></g></g>}
          {pose === 'thinking' && gesture === 'calculator' && <g className={css.mascotObjectScene}><rect x="30" y="64" width="47" height="37" rx="5" fill="#71899c"/><rect x="35" y="68" width="37" height="9" rx="2" fill="#d5e8bd"/><g fill="#eef3f4"><rect x="35" y="81" width="9" height="6" rx="1"/><rect x="49" y="81" width="9" height="6" rx="1"/><rect x="63" y="81" width="9" height="6" rx="1"/><rect x="35" y="91" width="9" height="6" rx="1"/><rect x="49" y="91" width="9" height="6" rx="1"/></g><g className={css.mascotSceneEffect}><rect x="63" y="91" width="9" height="6" rx="1" fill="#efb454"/><path d="M39 73h5m4 0h9m4 0h7" stroke="#55754f" strokeWidth="2"/></g><g className={css.mascotSceneGrip}><path d="M87 67Q79 79 68 84" stroke="#ed7027" strokeWidth="11" strokeLinecap="round" fill="none"/></g></g>}
          {pose === 'thinking' && gesture === 'sort-notes' && <g className={css.mascotObjectScene}><rect x="24" y="78" width="24" height="23" rx="3" fill="#a9d0dd"/><rect x="49" y="78" width="24" height="23" rx="3" fill="#f5d38d"/><g className={css.mascotSceneGrip}><path d="M86 68Q77 79 66 73" stroke="#ed7027" strokeWidth="10" fill="none" strokeLinecap="round"/><rect x="73" y="78" width="23" height="23" rx="3" fill="#9ac5a4"/><path d="M78 85h13m-13 6h10" stroke="#567f64" strokeWidth="2"/></g><path d="M29 85h13m12 0h13" stroke="#647b84" strokeWidth="2"/></g>}
          {pose === 'thinking' && gesture === 'decision-tree' && <g className={css.mascotObjectScene}><rect x="23" y="69" width="70" height="33" rx="4" fill="#fff5df" stroke="#ad8054" strokeWidth="2"/><path className={css.mascotSceneEffect} pathLength="1" d="M58 77v7H40v7m18-7h18v7" stroke="#6c91a7" strokeWidth="2.5" fill="none"/><rect x="51" y="73" width="14" height="7" rx="2" fill="#edb650"/><rect x="32" y="89" width="16" height="8" rx="2" fill="#7aaabc"/><rect x="68" y="89" width="16" height="8" rx="2" fill="#8bb99b"/><g className={css.mascotSceneGrip}><path d="M89 65Q78 73 70 76" stroke="#ed7027" strokeWidth="10" fill="none" strokeLinecap="round"/><path d="M75 70L57 84" stroke="#8f6848" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'highlight-text' && <g className={css.mascotObjectScene}><rect x="25" y="68" width="62" height="34" rx="4" fill="#fff5df" stroke="#ad8054" strokeWidth="2"/><path className={css.mascotSceneEffect} pathLength="1" d="M33 84h43" stroke="#f7c652" strokeWidth="7" strokeLinecap="round"/><path d="M33 76h44m-44 8h43m-43 9h30" stroke="#8c9b9b" strokeWidth="1.8"/><g className={css.mascotSceneGrip}><path d="M87 66Q78 73 65 73" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><path d="M73 67L43 84" stroke="#dcaa39" strokeWidth="7" strokeLinecap="round"/><path d="M43 84l-5 3" stroke="#efbf4d" strokeWidth="5"/></g></g>}
          {pose === 'thinking' && gesture === 'test-tubes' && <g className={css.mascotObjectScene}><rect x="27" y="95" width="65" height="6" rx="3" fill="#a97b55"/><path d="M35 69v19q0 7 7 7t7-7V69m9 0v19q0 7 7 7t7-7V69" fill="#e1f1f4" stroke="#7697aa" strokeWidth="2.5"/><path d="M38 82v6q0 4 4 4t4-4v-6Z" fill="#76b9c7"/><path className={css.mascotSceneEffect} d="M61 80v8q0 4 4 4t4-4v-8Z" fill="#83b99a"/><g className={css.mascotSceneGrip}><path d="M88 64Q79 72 70 68" stroke="#ed7027" strokeWidth="10" strokeLinecap="round" fill="none"/><path d="M77 58L66 75" stroke="#6c91a7" strokeWidth="4" strokeLinecap="round"/><circle cx="65" cy="77" r="2.5" fill="#76b9c7"/></g></g>}
          {pose === 'thinking' && gesture === 'measure' && <g className={css.mascotObjectScene}><path d="M24 96h70" stroke="#ad8054" strokeWidth="2"/><path d="M31 94l19-21 25 21Z" fill="#acd0dc" stroke="#648fa3" strokeWidth="2"/><g className={css.mascotSceneGrip}><path d="M88 65Q80 75 73 72" stroke="#ed7027" strokeWidth="10" fill="none" strokeLinecap="round"/><rect x="34" y="76" width="54" height="11" rx="2" fill="#f2cf80" stroke="#b78b43"/><path d="M40 76v6m8-6v4m8-4v6m8-6v4m8-4v6m8-6v4" stroke="#9c783e" strokeWidth="1.4"/></g></g>}
          {pose === 'thinking' && gesture === 'sort-evidence' && <g className={css.mascotObjectScene}><rect x="25" y="86" width="66" height="15" rx="3" fill="#a9c4d3" stroke="#7394a6"/><path d="M29 86l8-7h40l10 7" fill="#d9e7ef" stroke="#7394a6"/><g className={css.mascotSceneGrip}><path d="M88 64Q76 74 64 69" stroke="#ed7027" strokeWidth="10" strokeLinecap="round" fill="none"/><rect x="43" y="62" width="29" height="28" rx="2" fill="#fff7e4" stroke="#bba380"/><path d="M48 69h18m-18 6h14m-14 6h18" stroke="#8d9da3" strokeWidth="1.6"/></g></g>}
          {pose === 'thinking' && gesture === 'debug' && <g className={css.mascotObjectScene}><rect x="23" y="70" width="71" height="31" rx="4" fill="#354c61" stroke="#8297a6" strokeWidth="2"/><path d="M32 78h17m5 0h16m-34 8h13m4 0h24m-45 7h29" stroke="#b0d7dd" strokeWidth="2" strokeLinecap="round"/><g className={css.mascotSceneEffect}><circle cx="60" cy="86" r="5" fill="#eea26a"/><path d="M57 83l6 6m0-6-6 6" stroke="#624b3f" strokeWidth="1.6"/></g><g className={css.mascotSceneGrip}><path d="M89 63Q81 73 74 74" stroke="#ed7027" strokeWidth="10" fill="none" strokeLinecap="round"/><path d="M76 70L61 84" stroke="#f2ca76" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'sequence' && <g className={css.mascotObjectScene}><rect x="23" y="76" width="20" height="23" rx="3" fill="#8eb8cc"/><rect x="49" y="76" width="20" height="23" rx="3" fill="#ebc17a"/><rect x="75" y="76" width="20" height="23" rx="3" fill="#92bda2"/><path d="M43 87h6m20 0h6" stroke="#647c88" strokeWidth="2"/><g fill="#526b78" fontSize="12" fontWeight="bold" textAnchor="middle"><text x="33" y="92">1</text><text x="59" y="92">2</text><text x="85" y="92">3</text></g><g className={css.mascotSceneEffect}><rect x="23" y="76" width="20" height="23" rx="3" fill="none" stroke="#466e89" strokeWidth="3"/></g><g className={css.mascotSceneGrip}><path d="M87 64Q78 72 68 71" stroke="#ed7027" strokeWidth="10" strokeLinecap="round" fill="none"/><path d="M70 68L36 85" stroke="#8f6848" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'cross-reference' && <g className={css.mascotObjectScene}><rect x="24" y="71" width="34" height="30" rx="3" fill="#fff5df" stroke="#ad8054"/><rect x="62" y="71" width="34" height="30" rx="3" fill="#e1ecf0" stroke="#7597ab"/><path d="M30 79h21m-21 8h21m17-8h21m-21 8h21" stroke="#8e9b9d" strokeWidth="2"/><path className={css.mascotSceneEffect} pathLength="1" d="M38 87Q59 61 79 87" fill="none" stroke="#6c9d83" strokeWidth="3" strokeLinecap="round"/><g className={css.mascotSceneGrip}><path d="M87 65Q78 74 67 72" stroke="#ed7027" strokeWidth="10" fill="none" strokeLinecap="round"/><path d="M72 67L40 87" stroke="#6c9d83" strokeWidth="4" strokeLinecap="round"/></g></g>}
          {pose === 'thinking' && gesture === 'assemble-model' && <g className={css.mascotObjectScene}><rect x="26" y="86" width="24" height="15" rx="2" fill="#79a9bf"/><rect x="50" y="86" width="24" height="15" rx="2" fill="#99bca0"/><path d="M38 85v-9h36v9" fill="none" stroke="#8c9da3" strokeWidth="2.5" strokeDasharray="3 3"/><g className={css.mascotSceneGrip}><path d="M88 64Q77 71 67 69" stroke="#ed7027" strokeWidth="11" fill="none" strokeLinecap="round"/><path d="M49 74h26v12H49Z" fill="#efbf67" stroke="#bd944c" strokeWidth="1.5"/></g><g className={css.mascotSceneEffect} stroke="#d89e3d" strokeWidth="2" strokeLinecap="round"><path d="M46 70l-4-4m36 4 4-4"/></g></g>}
          {pose === 'sleep' && <g className={css.mascotProp} fill="#c09469" fontSize="10" fontWeight="bold"><text x="95" y="27">z</text><text x="105" y="16">z</text></g>}
          {(pose === 'settled' || pose === 'celebrate') && <g className={css.mascotProp} fill="#fbc34c"><path d="M99 10l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z"/><path d="M13 25l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/></g>}
        </g>
      </g>
    </svg>
  )
}
