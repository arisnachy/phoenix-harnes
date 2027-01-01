// Hero chrome for the blank-draft phase of ConversationRoot: intelligent
// greeting, Phoenix brand mark, glow backdrop, and the workspace row. Pure
// presentation — the resident composer is NOT rendered here (it keeps its own
// stable tree position in ConversationRoot so the textarea survives the hero
// → composer flip); CSS positions it over this shell's glow area during the
// hero phase.

import { useEffect, useId, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import {
  IconChevronDownOutline14, IconChevronRightOutline14, IconFolderClose16, IconFolderOpen16,
  IconSparkle16, IconWarningOutline16,
} from '@phoenix-ai/dsh-client-ui-primitives'
import { workspaceTitleOf } from '@phoenix-ai/dsh-client-runtime/client'
import type { ConversationSlotProps, ProactivityAttentionItem } from '../contract/slots.ts'
import css from './HeroShell.module.css'
import type { ConversationUserProfileState } from '../contract/slots.ts'
import { useCalendarDay } from '../chat/use-calendar-day.ts'
import { CELEBRATION_ACCENTS, celebrationGreeting, celebrationsOn, fetchCountryHolidays, normalizedCountry } from './celebrations.ts'
import type { CalendarProfile, Celebration } from './celebrations.ts'
import { LivingMascot } from '../chat/LivingMascot.tsx'
import { adaptiveWelcome } from './adaptive-welcome.ts'

/** The owner's locale seat type, passed to hero chrome as a plain prop. */
type HeroTranslate = ConversationSlotProps['t']

/**
 * Resolve Phoenix's Spanish time-of-day greeting.
 * @param hour - local hour in 24-hour form.
 * @returns the greeting shown above the new-session composer.
 */
export function greetingForHour(hour: number): 'Buenos días' | 'Buenas tardes' | 'Buenas noches' {
  if (hour < 12) return 'Buenos días'
  if (hour < 19) return 'Buenas tardes'
  return 'Buenas noches'
}

/** Normalize the user-owned preferred name for hero presentation. */
export function preferredNameForHero(value: string | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized === '' ? undefined : normalized
}

/**
 * Basename label for the workspace chip (the shared derivation);
 * separator-only paths echo the raw cwd.
 * @param cwd - workspace directory path (non-empty).
 * @returns chip label.
 */
export function workspaceLabel(cwd: string): string {
  const base = workspaceTitleOf(cwd)
  return base !== '' ? base : cwd
}

/**
 * The workspace chip (folder + label + chevron), always interactive: before
 * the first message the workspace stays switchable — picking another one
 * moves the New Session flow to that workspace's blank session. Without a
 * label the chip renders its placeholder state: closed folder + the
 * "Choose workspace" call to action.
 * @param props.label - chip label (see {@link workspaceLabel}); omitted → placeholder.
 * @param props.menuOpen - menu expansion echo.
 * @param props.onClick - menu toggle.
 * @returns the chip button element.
 */
export function WorkspaceChip({ buttonRef, label, menuOpen = false, onClick, t }: {
  buttonRef?: RefObject<HTMLButtonElement>
  label?: string | undefined
  menuOpen?: boolean
  onClick?: () => void
  t: HeroTranslate
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={css.workspace}
      aria-label={t('hero.chooseWorkspace')}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onClick={onClick}
    >
      {label === undefined
        ? <IconFolderClose16 className={css.folder} size={16} />
        : <IconFolderOpen16 className={css.folder} size={16} />}
      <span className={css.workspaceLabel}>{label ?? t('hero.chooseWorkspace')}</span>
      <IconChevronDownOutline14 className={css.chevron} size={12} />
    </button>
  )
}

/**
 * The soft warm-neutral backdrop ellipse. Rendered by the hero owner
 * (ConversationRoot), not HeroShell, so it can center on the input card; the
 * owner's className supplies all positioning.
 * @param props.className - positioning class from the owner.
 * @returns the blurred-ellipse svg element.
 */
export function HeroGlow({ className }: { className?: string | undefined }) {
  // Stable filter id so multiple hero mounts do not collide in the DOM.
  const glowFilterId = `empty-glow-${useId().replace(/:/g, '')}`
  return (
    <svg className={className} viewBox="0 0 1051 468" fill="none" aria-hidden="true">
      <defs>
        <filter
          id={glowFilterId}
          x="0"
          y="0"
          width="1051"
          height="468"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation="50" result="effect1_foregroundBlur" />
        </filter>
      </defs>
      <g filter={`url(#${glowFilterId})`}>
        <ellipse cx="525.5" cy="234" rx="425.5" ry="134" fill="#E46A2A" fillOpacity="0.026" />
      </g>
    </svg>
  )
}

/** Resolve concise fallback copy without exposing internal task mechanics. */
export function heroAttentionDetail(item: ProactivityAttentionItem): string {
  if (item.detail !== undefined && item.detail.trim().length > 0) return item.detail.trim()
  if (item.kind === 'failure') return 'Phoenix no pudo completar esta tarea.'
  if (item.kind === 'upcoming') return 'Se acerca esta tarea.'
  return 'Hay un resultado nuevo.'
}

/** Build the draft that opens one proactive signal into a normal Phoenix conversation. */
export function heroAttentionPrompt(item: ProactivityAttentionItem): string {
  const detail = heroAttentionDetail(item)
  if (item.kind === 'failure') {
    return `Revisa este asunto proactivo de Phoenix: ${item.title}. ${detail} Encuentra la causa y ayúdame a resolverlo.`
  }
  if (item.kind === 'upcoming') {
    return `Ayúdame a preparar este asunto que se aproxima: ${item.title}. ${detail}`
  }
  return `Explícame este resultado proactivo de Phoenix y dime qué requiere mi atención: ${item.title}. ${detail}`
}

/** Quiet, actionable attention feed rendered below the Hero composer. */
export function HeroAttentionList({
  attention,
  onSelect,
  onDismiss,
}: {
  attention: readonly ProactivityAttentionItem[]
  onSelect?: (item: ProactivityAttentionItem) => void
  onDismiss?: (item: ProactivityAttentionItem) => void
}) {
  if (attention.length === 0) return null
  return (
    <div className={css.attention} aria-label="Atención proactiva de Phoenix">
      {attention.slice(0, 3).map(item => (
        <div className={css.attentionEntry} key={item.id + ':' + item.revision}
          data-finix-review={item.id.endsWith(':finix-finding') ? 'true' : undefined}>
          <button
            type="button"
            className={css.attentionRow}
            onClick={() => { onSelect?.(item) }}
          >
            <span className={css.attentionIconWrap} aria-hidden="true">
              {item.kind === 'failure'
                ? <IconWarningOutline16 className={css.attentionIcon} size={16} />
                : <IconSparkle16 className={css.attentionIcon} size={16} />}
            </span>
            <span className={css.attentionCopy}>
              <span className={css.attentionTitle}>{item.title}</span>
              <span className={css.attentionDetail}>{heroAttentionDetail(item)}</span>
            </span>
            <IconChevronRightOutline14 className={css.attentionArrow} size={14} />
          </button>
          {onDismiss === undefined ? null : <button type="button" className={css.attentionDismiss} aria-label={`Descartar ${item.title}`} onClick={() => { onDismiss(item) }}>×</button>}
        </div>
      ))}
    </div>
  )
}


/** Zero-token entry points: selecting one only edits the existing composer draft. */
export const HERO_MISSION_STARTERS = [
  {
    id: 'continue',
    label: 'Continuar misión',
    hint: 'Retomar lo pendiente',
    prompt: 'Kira, recupera el estado verificado de la misión activa en este espacio. Identifica lo pendiente, revisa los bloqueos y continúa por el siguiente paso útil hasta entregar un resultado comprobable. Si no hay contexto suficiente, dilo antes de actuar.',
  },
  {
    id: 'investigate',
    label: 'Investigar',
    hint: 'Evidencia antes de concluir',
    prompt: 'Kira, investiga este tema con fuentes verificables, fechas, perspectivas relevantes y límites de la evidencia: [escribe aquí el tema]. Distingue hechos de hipótesis y entrega conclusiones accionables.',
  },
  {
    id: 'build',
    label: 'Construir',
    hint: 'De idea a entrega real',
    prompt: 'Kira, quiero construir lo siguiente: [describe aquí tu idea]. Define criterios de aceptación, usa las herramientas disponibles, verifica el resultado y explica qué quedó realmente terminado y qué falta.',
  },
] as const

export type HeroMissionStarter = (typeof HERO_MISSION_STARTERS)[number]

/** Universal mission shortcuts; no model call or submission occurs on click. */
export function HeroMissionLaunchpad({ onSelect }: { onSelect: (mission: HeroMissionStarter) => void }) {
  return (
    <nav className={css.missionLaunchpad} aria-label="Empezar una misión con Kira">
      {HERO_MISSION_STARTERS.map(mission => (
        <button
          key={mission.id}
          type="button"
          className={css.missionShortcut}
          onClick={() => { onSelect(mission) }}
          title={mission.hint}
        >
          <span className={css.missionLabel}>{mission.label}</span>
          <IconChevronRightOutline14 className={css.missionArrow} size={13} />
        </button>
      ))}
    </nav>
  )
}

/** Hero chrome props. The workspace row rides the InputBar accessory hole, not here. */
export interface HeroShellProps {
  /** The owner's locale seat, retained for the workspace chip contract. */
  t: HeroTranslate
  /** Authorized renderer for the hero brand-mark slot. */
  renderSlot: ConversationSlotProps['renderSlot']
  /** Durable preferred name from the current user's Profile settings. */
  preferredName?: string | undefined
  /** Consented private profile fields already mirrored by the conversation owner. */
  profile?: ConversationUserProfileState | undefined
  attention?: readonly ProactivityAttentionItem[] | undefined
  blocked?: boolean | undefined
  /** Overlay content after the stack (modals). */
  children?: ReactNode
}

/**
 * Render Phoenix's new-session welcome without moving the workspace row or
 * composer. Only the brand/greeting block changes; the folders and input keep
 * their existing tree positions.
 * @param props - see {@link HeroShellProps}.
 * @returns the centered hero element tree.
 */
/** Use browser locale only to identify residence, never assume nationality. */
function localeResidenceCountry(): string | undefined {
  if (typeof navigator === 'undefined') return undefined
  try {
    const region = new Intl.Locale(navigator.language).region
    if (region) return normalizedCountry(region)
  } catch { /* A malformed browser locale leaves the country unknown. */ }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return timeZone === 'America/Santo_Domingo' ? 'DO' : undefined
}

/**
 * Hero-only cute mascot with contextual decoration. Shared branding remains intact elsewhere.
 */
export function HeroShell({ preferredName, profile, attention = [], blocked = false, children }: HeroShellProps) {
  const day = useCalendarDay()
  const [hour, setHour] = useState(() => new Date().getHours())
  useEffect(() => {
    const timer = window.setInterval(() => { setHour(new Date().getHours()) }, 60_000)
    return () => { window.clearInterval(timer) }
  }, [])
  const displayName = preferredNameForHero(preferredName)
  const countryOfOrigin = normalizedCountry(profile?.countryCode)
  const countryOfResidence = localeResidenceCountry()
  const year = new Date(day).getFullYear()
  const [external, setExternal] = useState<Celebration[]>([])

  useEffect(() => {
    // Network enrichment is optional; the offline curated calendar paints first.
    const countries = [...new Set([countryOfOrigin, countryOfResidence].filter((x): x is string => x !== undefined))]
    if (countries.length === 0) { setExternal([]); return }
    const controller = new AbortController()
    void Promise.all(countries.map(country => fetchCountryHolidays(year, country, controller.signal).catch(() => [])))
      .then((results) => { if (!controller.signal.aborted) setExternal(results.flat()) })
    return () => { controller.abort() }
  }, [countryOfOrigin, countryOfResidence, year])

  const calendarProfile: CalendarProfile = {
    countryOfOrigin, countryOfResidence,
    profession: profile?.profession,
    dateOfBirth: profile?.dateOfBirth,
    specialDates: profile?.specialDates,
  }
  const selected = celebrationsOn(new Date(day), calendarProfile, external)[0]
  const accent = selected === undefined ? undefined : CELEBRATION_ACCENTS[selected.theme]
  const appearance = accent === undefined ? undefined : {
    '--phoenix-celebration-primary': accent.color,
    '--phoenix-celebration-secondary': accent.secondary,
  } as CSSProperties
  const greeting = greetingForHour(hour)
  const scene = adaptiveWelcome(hour, attention, selected, blocked)
  const overlayId = selected === undefined ? undefined
    : selected.source === 'curated' ? selected.id
      : selected.source === 'personal' ? selected.id === 'birthday' ? 'birthday' : 'personal-default'
        : `fallback-${selected.theme}`

  return (
    <div className={css.root}>
      <div className={css.stack}>
        <button type="button" className={`${css.fishHitbox} ${css.welcomeMascot}`} aria-label="Abrir actividad de Fénix" data-celebration={selected?.theme} style={appearance} onClick={() => window.dispatchEvent(new Event('phoenix:open-companion'))}>
          <LivingMascot pose={scene.pose} large hour={hour} />
          {overlayId && <img src={`/assets/celebrations/${overlayId}.svg`} className={css.welcomeDecoration} alt="" aria-hidden="true" draggable={false} />}
        </button>
        <h1 className={css.headline}>
          <span>{greeting}</span>
          {displayName === undefined ? null : (
            <>
              <span>{',\u00A0'}</span>
              <span className={css.preferredName}>{displayName}</span>
            </>
          )}
        </h1>
        {selected && <p className={css.celebrationGreeting} role="status">
          {celebrationGreeting(selected, displayName)}
        </p>}
        <p className={css.subtitle} data-welcome-subtitle="" aria-live="polite">{scene.subtitle}</p>
      </div>
      {children}
    </div>
  )
}
