import { useEffect, useState } from 'react'
import type { SubagentActivityProjection } from '@phoenix-ai/dsh-subagent'
import { readTeamPortrait, readTeamComicPortrait, subscribeTeamProfiles, type LivingTeamKind } from './team-customization.ts'
import type { KiraPortraitKey } from './KiraAgentPortraits.ts'
import { KIRA_MODERN_STILL_PORTRAITS } from './KiraModernStillPortraits.ts'
import { bundledComicPortrait } from './KiraComicPortraits.ts'
import { bundledAuroraPortrait } from './KiraAuroraPortraits.ts'
import { engineProviderMark } from './model-provider-mark.ts'
import css from './ModelActivityAvatar.module.css'
import { FinixFriend, friendFor, friendState, useTeamAvatarStyle } from './FinixFriends.tsx'
/** Deprecated animation props remain accepted for existing callers; portraits stay still. */
type AvatarExpression = 'neutral' | 'warm' | 'focused' | 'happy' | 'concerned' | 'confident'
type AvatarMotion = 'auto' | 'off'

/** Exact visible identities from the user-approved 20-avatar KIRA reference. */
export type ModelAvatarKind =
  | 'kira' | 'sol' | 'luna' | 'terra' | 'generic'
  | 'vortice' | 'aurora' | 'atlas' | 'nova' | 'lumen'
  | 'helix' | 'prisma' | 'orion' | 'vega' | 'eclipse'
  | 'argo' | 'solaria' | 'nexo' | 'astra' | 'lyra'
  | 'zenith' | 'cobalto' | 'quasar' | 'senda' | 'orbita'

type PortraitKey = KiraPortraitKey

/** Stable persona order shared with the approved 5×4 KIRA roster. */
const AGENT_AVATAR_KINDS: readonly PortraitKey[] = [
  'vortice', 'aurora', 'atlas', 'nova', 'lumen',
  'helix', 'prisma', 'orion', 'vega', 'eclipse',
  'argo', 'solaria', 'nexo', 'astra', 'lyra',
  'zenith', 'cobalto', 'quasar', 'senda', 'orbita',
]

const PORTRAIT_ALIAS: Record<Exclude<ModelAvatarKind, 'kira'>, PortraitKey> = {
  sol: 'solaria',
  luna: 'eclipse',
  terra: 'senda',
  generic: 'lyra',
  vortice: 'vortice',
  aurora: 'aurora',
  atlas: 'atlas',
  nova: 'nova',
  lumen: 'lumen',
  helix: 'helix',
  prisma: 'prisma',
  orion: 'orion',
  vega: 'vega',
  eclipse: 'eclipse',
  argo: 'argo',
  solaria: 'solaria',
  nexo: 'nexo',
  astra: 'astra',
  lyra: 'lyra',
  zenith: 'zenith',
  cobalto: 'cobalto',
  quasar: 'quasar',
  senda: 'senda',
  orbita: 'orbita',
}

/** Small deterministic index used to keep one agent's visual identity stable. */
export function stableAgentIndex(agentId: string, length: number): number {
  if (length <= 0) return 0
  let total = 0
  for (const character of agentId) total += character.codePointAt(0) ?? 0
  return total % length
}

/** Pick the portrait aligned with the stable visible KIRA codename roster. */
export function agentAvatarKind(agentId: string): ModelAvatarKind {
  return AGENT_AVATAR_KINDS[stableAgentIndex(agentId, AGENT_AVATAR_KINDS.length)] ?? 'generic'
}

/** Resolve the model-only fallback identity when no KIRA agent id is available. */
export function modelAvatarKind(model: string | undefined): ModelAvatarKind {
  const normalized = model?.toLowerCase() ?? ''
  if (normalized.includes('sol')) return 'sol'
  if (normalized.includes('luna')) return 'luna'
  if (normalized.includes('terra')) return 'terra'
  return 'generic'
}

/** The badge class is observed model provenance, never the specialist's persona. */
export type ModelEngineFamily = 'sol' | 'luna' | 'astra' | 'other'

/** Recognize the actual engine route; an absent model must never produce a badge. */
export function modelEngineFamily(model: string | undefined, provider?: string): ModelEngineFamily | undefined {
  if (model === undefined || model.trim() === '') return undefined
  if (provider !== undefined && provider !== 'openai-codex') return 'other'
  if (/^gpt-\d+(?:\.\d+)?-sol(?:$|[-_])/iu.test(model)) return 'sol'
  if (/^gpt-\d+(?:\.\d+)?-luna(?:$|[-_])/iu.test(model)) return 'luna'
  if (/^gpt-\d+(?:\.\d+)?-astra(?:$|[-_])/iu.test(model)) return 'astra'
  return provider === undefined ? undefined : 'other'
}

/** A small, consistent icon across the Lead and all real Team workers. */
export function modelEngineMark(model: string | undefined, provider?: string): '☀' | '☾' | '★' | 'ϟ' | '✦' | undefined {
  if (provider === 'phoenix-nexus' && model === 'nexus-auto') return '✦'
  const family = modelEngineFamily(model, provider)
  if (family === 'sol') return '☀'
  if (family === 'luna') return '☾'
  if (family === 'astra') return '★'
  return family === 'other' ? 'ϟ' : undefined
}

/** Neutral line icons share one visual language with Phoenix's portrait frame.
 * The existing Unicode mark stays hidden in the DOM for legacy selectors.
 */
function ModelBadgeIcon({ family }: { family: ModelEngineFamily }) {
  const base = { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const, 'aria-hidden': true as const }
  if (family === 'sol') return (
    <svg {...base}><circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></svg>
  )
  if (family === 'luna') return (
    <svg {...base}><path d="M20.4 14.3A8.6 8.6 0 0 1 9.7 3.6 8.6 8.6 0 1 0 20.4 14.3Z" /></svg>
  )
  if (family === 'astra') return (
    <svg {...base}><path d="m12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5Z" /></svg>
  )
  return <svg {...base}><circle cx="12" cy="12" r="2.8" />
    <ellipse cx="12" cy="12" rx="10" ry="5.2" transform="rotate(-34 12 12)" />
    <path d="m19 3 .75 1.65L21.5 5.4l-1.75.75L19 7.8l-.75-1.65L16.5 5.4l1.75-.75Z" /></svg>
}

/** Human-readable model families, independent from the team persona. */
const MODEL_ENGINE_LABEL: Readonly<Record<ModelEngineFamily, string>> = {
  sol: 'Sol',
  luna: 'Luna',
  astra: 'Astra',
  other: 'Modelo',
}

/** Display verified model provenance outside the portrait in message headers.
 * The header shows the exact serving model; the family label remains in the tooltip.
 */
export function ModelEngineBadge({ model, provider, placement = 'avatar' }: {
  model?: string | undefined
  provider?: string | undefined
  placement?: 'avatar' | 'header'
}) {
  const family = modelEngineFamily(model, provider)
  if (family === undefined || model === undefined) return null
  const isOrion = provider === 'phoenix-nexus' && model === 'nexus-auto'
  const providerMark = family === 'other' && provider !== undefined ? engineProviderMark(provider) : undefined
  const label = isOrion ? 'ORIÓN' : family === 'other' ? model : MODEL_ENGINE_LABEL[family]
  const provenance = `${provider ?? 'modelo observado'} · ${model}`
  return <span
    className={`${css.engineBadge} ${placement === 'header' ? css.headerEngineBadge : ''}`}
    title={`${label} · ${provenance}`}
    aria-label={`${label} · ${provenance}`}
    data-engine-model={model}
    data-engine-mark={modelEngineMark(model, provider)}
    data-engine-family={family}
    data-provider-mark={isOrion ? 'orion' : providerMark?.slug}
  >
    {isOrion ? (
      <svg viewBox="0 0 24 24" width={13} height={13} fill="none" aria-hidden="true" data-orion-mark="belt">
        <path d="M4.5 18.5 11.8 12.1 19.5 5.6" stroke="#64B7FF" strokeWidth="1.8" />
        <circle cx="4.5" cy="18.5" r="2.2" fill="#8FD4FF" />
        <circle cx="11.8" cy="12.1" r="2.6" fill="#EABF6A" />
        <circle cx="19.5" cy="5.6" r="2.2" fill="#8FD4FF" />
      </svg>
    ) : providerMark === undefined ? <ModelBadgeIcon family={family} /> : (
      <svg viewBox="0 0 24 24" width={13} height={13} aria-hidden="true"
        style={{ color: `#${providerMark.hex}` }}>
        <path d={providerMark.path} fill="currentColor" />
      </svg>
    )}
    <span className={css.engineMarkText}>{modelEngineMark(model, provider)}</span>
    {placement === 'header' && <span className={css.engineName}>{model}</span>}
  </span>
}

/** Resolve one KIRA identity to its standalone public portrait asset. */
export function portraitSrcForKind(kind: ModelAvatarKind, style: 'kira' | 'comic' | 'aurora' = 'kira'): string {
  if (style === 'aurora') return bundledAuroraPortrait(kind === 'kira' ? 'kira' : PORTRAIT_ALIAS[kind])
  if (style === 'comic') return bundledComicPortrait(kind === 'kira' ? 'kira' : PORTRAIT_ALIAS[kind])
  if (kind === 'kira') return KIRA_MODERN_STILL_PORTRAITS.kira
  return KIRA_MODERN_STILL_PORTRAITS[PORTRAIT_ALIAS[kind]]
}

export interface ModelActivityAvatarProps {
  activity: SubagentActivityProjection | undefined
  running: boolean
  pending: boolean
  agentId?: string
  /** Verified model provenance of this teammate. No Lead-model fallback.
   * Optional values may be undefined while the worker's first result is pending.
   */
  model?: string | undefined
  modelProvider?: string | undefined
  /** The chat header owns its separate model badge; avoid displaying a second one over the portrait. */
  showEngineBadge?: boolean
  /** Explicit board persona; wins over the agent-id/model fallbacks. */
  kind?: ModelAvatarKind
  /** Directory preview can pin the style without changing the session preference. */
  avatarStyleOverride?: 'comic' | 'kira' | 'aurora'
  /** A roster persona that is available but not currently occupied by a subagent. */
  ready?: boolean
  /** Compact is backward-compatible; card matches the approved board portrait scale. */
  variant?: 'compact' | 'card'
  /** Override for authored team events, never inferred from model names. */
  emotion?: AvatarExpression | undefined
  speaking?: boolean
  listening?: boolean
  motion?: AvatarMotion
  /** Face pose: optional explicit look direction, with subtle autonomous movement otherwise. */
  pose?: 'auto' | 'forward' | 'left' | 'right' | 'up' | 'down'
}

/** A single high-quality fixed portrait: no animated sprites, facial overlays or motion effects. */
export function ModelActivityAvatar({
  activity,
  running,
  pending,
  agentId,
  kind,
  avatarStyleOverride,
  model,
  modelProvider,
  showEngineBadge = true,
  ready = false,
  variant = 'compact',
  emotion,
  speaking,
  listening,
  motion,
}: ModelActivityAvatarProps) {
  const resolvedKind = kind
    ?? (agentId === undefined ? modelAvatarKind(activity?.model) : agentAvatarKind(agentId))
  const observedModel = model ?? activity?.model
  const preferredStyle = useTeamAvatarStyle()
  const avatarStyle = avatarStyleOverride ?? preferredStyle
  const finixStyle = avatarStyle === 'finix'
  const [personalPortrait, setPersonalPortrait] = useState<{ key: string; url: string }>()
  const portraitKey = avatarStyle + ':' + resolvedKind
  useEffect(() => {
    if (finixStyle || avatarStyle === 'aurora') return
    const profile: LivingTeamKind = resolvedKind === 'kira' ? 'kira' : PORTRAIT_ALIAS[resolvedKind]
    let alive = true
    let owned: string | undefined
    const update = () => {
      void (avatarStyle === 'comic' ? readTeamComicPortrait(profile) : readTeamPortrait(profile)).then((blob) => {
        if (!alive) return
        const next = blob === undefined ? undefined : URL.createObjectURL(blob)
        setPersonalPortrait(next === undefined ? undefined : { key: portraitKey, url: next })
        if (owned !== undefined) URL.revokeObjectURL(owned)
        owned = next
      }).catch(() => { if (alive) setPersonalPortrait(undefined) })
    }
    update()
    const unlisten = subscribeTeamProfiles(update)
    return () => {
      alive = false
      unlisten()
      if (owned !== undefined) URL.revokeObjectURL(owned)
    }
  }, [resolvedKind, avatarStyle, finixStyle, portraitKey])
  const phase = running ? (activity?.phase ?? 'preparing') : 'idle'
  const state = pending
    ? 'pending'
    : ready || (running && phase === 'idle')
      ? 'ready'
      : running ? 'running' : 'done'

  return (
    <span
      className={`${css.avatar} ${variant === 'card' ? css.card : ''}`}
      data-avatar={resolvedKind}
      data-avatar-style={avatarStyle}
      data-phase={phase}
      data-state={state}
      data-expression={emotion ?? (pending ? 'concerned' : running ? 'focused' : 'neutral')}
      aria-hidden="true"
    >
      <span className={css.ring} />
      {finixStyle ? <span className={css.portraitImage} style={{ background: 'transparent' }}><FinixFriend id={friendFor(resolvedKind)} state={friendState({ running, pending, phase, emotion, speaking, listening })} motion={motion !== 'off' && (running || pending || speaking === true || listening === true)} /></span> : <img
        className={css.portraitImage}
        src={(personalPortrait?.key === portraitKey ? personalPortrait.url : undefined) ?? portraitSrcForKind(resolvedKind, avatarStyle === 'comic' || avatarStyle === 'aurora' ? avatarStyle : 'kira')}
        alt=""
        draggable={false}
        decoding="async"
        data-agent-portrait-image={true}
      />}
      <span className={css.badge} />
      {showEngineBadge ? ModelEngineBadge({ model: observedModel, provider: modelProvider }) : null}
    </span>
  )
}
