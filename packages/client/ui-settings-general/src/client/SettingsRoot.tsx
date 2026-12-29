/**
 * Settings shell root: the sidebar-foot trigger row plus the centered modal
 * panel (figma 501:29947, 1080x700) with the section nav rail. The shell is
 * a pure composition face — every piece of text (trigger label, panel title,
 * close label, sections) arrives from registrants through slots; accessible
 * names resolve to that content (trigger: its own text; dialog:
 * aria-labelledby the title node; close: visually-hidden slot text). Modal
 * open state and the active section id are component-local viewing state;
 * the onboarding coordinator mounts exactly one ordered registrant while the
 * sessions-derived empty-Hero fact is active. Visible dialog chrome belongs
 * to the step, so a mounted-but-deciding step paints nothing here.
 */
import { useCallback, useDeferredValue, useEffect, useId, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  IconAgentPresetOutline16, IconCloseOutline16, IconDataOutline16,
  IconPlugOutline16, IconProfileOutline16, IconSettingsOutline16,
} from '@phoenix-ai/dsh-client-ui-primitives'
import type { SettingsRootComponentProps, SettingsSectionRow } from './shell-contract.ts'
import css from './SettingsRoot.module.css'
import { en, type SettingsKey } from './locales.ts'

type Group = 'personal' | 'ai' | 'ecosystem' | 'system' | 'other'
const groups: readonly Group[] = ['personal', 'ai', 'ecosystem', 'system', 'other']
const groupById: Readonly<Record<string, Group>> = {
  general: 'personal', profile: 'personal', appearance: 'personal', voice: 'personal', personalization: 'personal',
  models: 'ai', 'models-local': 'ai', 'agents-cli': 'ai', eclipse: 'ai', routing: 'ai', hardware: 'system', memory: 'ai',
  'agent-presets': 'ecosystem', connectors: 'ecosystem', mail: 'ecosystem', 'connected-services': 'ecosystem', 'browser-models': 'ai', plugins: 'ecosystem', tools: 'ecosystem', apps: 'ecosystem', finix: 'ecosystem', mobile: 'ecosystem',
  tasks: 'system', versions: 'system', telemetry: 'system', diagnostics: 'system', security: 'system', storage: 'system', environment: 'system',
}
const aliases: Readonly<Record<string, string>> = {
  general: 'idioma language appearance apariencia theme tema permisos permissions enter ubicación location diagnóstico diagnostics',
  profile: 'avatar kira identidad identity contexto context personalización',
  models: 'cloud api oauth provider proveedor openai codex anthropic gemini openrouter nvidia deepseek',
  'models-local': 'ollama hugging face gguf llama contexto context razonamiento thinking ram vram quantization cuantización',
  'agents-cli': 'cli terminal agente agent account cuenta',
  eclipse: 'codex routing enrutamiento motor',
  connectors: 'mcp oauth openclaw clawhub gateway integración',
  mobile: 'telefono teléfono móvil celular conexión qr pairing remote remoto android vpn tailscale',
  mail: 'gmail outlook agentmail correo email buzón oauth',
  'connected-services': 'servicios cuentas oauth api integración',
  'browser-models': 'chatgpt web navegador browser bridge',
  plugins: 'mcp tools herramientas skills',
  'agent-presets': 'kira agents agentes presets preajustes teams',
  versions: 'update actualización stable main versión runtime',
  hardware: 'intelligence center centro inteligencia hardware cpu gpu ram vram strata ollama lightning hot brain optimizacion optimization benchmark',
  telemetry: 'tokens usage uso cuotas quota cache rendimiento aprendizaje learning training entrenamiento memoria VRAM',
}
const normalize = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLocaleLowerCase()
function matches(row: SettingsSectionRow, query: string): boolean {
  const text = normalize([row.label, row.id, aliases[row.id] ?? ''].join(' '))
  return normalize(query).trim().split(/\s+/u).every(word => text.includes(word))
}


/** Nav glyph by section id; unknown ids fall back to the settings gear. */
function navIcon(id: string) {
  if (id === 'tasks') return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M8 3v4m8-4v4M3 10h18m-13 5 3 3 5-6" /></svg>
  if (id === 'profile') return <IconProfileOutline16 className={css.navIcon} size={16} />
  if (id === 'models' || id === 'telemetry') return <IconDataOutline16 className={css.navIcon} size={16} />
  if (id === 'agents-cli') return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 8 4 4-4 4m6 0h4" /></svg>
  if (id === 'models-local' || id === 'hardware') return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" /><path d="M9 9h6v6H9zM8 2v3m8-3v3M8 19v3m8-3v3M2 8h3m-3 8h3m14-8h3m-3 8h3" /></svg>
  if (id === 'agent-presets') return <IconAgentPresetOutline16 className={css.navIcon} size={16} />
  if (id === 'mobile') return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="3"/><path d="M10 18h4"/></svg>
  if (id === 'mail') return <svg className={css.navIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 7 9 6 9-6"/></svg>
  if (id === 'browser-models') return <IconDataOutline16 className={css.navIcon} size={16} />
  if (id === 'connectors' || id === 'connected-services' || id === 'plugins') return <IconPlugOutline16 className={css.navIcon} size={16} />
  return <IconSettingsOutline16 className={css.navIcon} size={16} />
}

type FeatureDestination = 'discover' | 'connectors' | 'team'
type FeatureFocus = { destination: FeatureDestination; label: string }

type PanelProps = {
  focus: FeatureFocus | undefined
  shellText: (key: SettingsKey) => string
  rows: readonly SettingsSectionRow[]
  renderSlot: SettingsRootComponentProps['renderSlot']
  activeId: string | undefined
  onSelect: (id: string) => void
  onClose: () => void
}

/**
 * The modal layer: full-viewport mask + centered panel. Close paths: the
 * header button, a mask click, and document-level Escape (mounted only while
 * open, so the listener lifetime is the panel's).
 */
function SettingsPanel({ rows, renderSlot, activeId, onSelect, onClose, focus, shellText }: PanelProps) {
  // Entries can unmount underneath the requested id, so the render-time
  // projection falls back to the first row when the id is gone.
  // A direct destination must never silently fall back to unrelated Settings content.
  const active = rows.find(r => r.id === activeId)?.id ?? (focus === undefined ? rows[0]?.id : undefined)
  const deferredActive = useDeferredValue(active)
  // Direct navigation never paints a previous Settings section during a deferred transition.
  const renderedActive = focus === undefined
    ? rows.some(row => row.id === deferredActive) ? deferredActive : active
    : active
  const titleId = useId()
  const [query, setQuery] = useState('')
  const visibleRows = rows.filter(row => matches(row, query))
  const optionsRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => { if (optionsRef.current !== null) optionsRef.current.scrollTop = 0 }, [renderedActive])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [onClose])

  // Baseline focus management: entering the dialog lands on the close button.
  const closeButton = useRef<HTMLButtonElement | null>(null)
  useEffect(() => { closeButton.current?.focus() }, [])

  return (
    <div className={clsx(css.overlay, focus === undefined && css.fullOverlay)} role="presentation">
      <div className={css.mask} aria-hidden="true" onClick={onClose} />
      <div className={clsx(css.panel, focus !== undefined ? css.focusedPanel : css.fullPanel)} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {focus === undefined && <nav className={css.nav}>
          <div className={css.homebar}>
            <button type="button" className={css.home} onClick={onClose} aria-label={shellText('shell.back')} title={shellText('shell.back')}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v11h-6v-7H9v7H3z" /></svg>
            </button>
            <div className={css.navTitle} id={titleId}>{renderSlot('settings.header', {})}</div>
          </div>
          <label className={css.search}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></svg>
            <input type="search" aria-label={shellText('shell.search')} placeholder={shellText('shell.search')}
              value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} />
          </label>
          <div className={css.navList}>
            {groups.map((group) => {
              const entries = visibleRows.filter(row => (groupById[row.id] ?? 'other') === group)
              if (entries.length === 0) return null
              return <div className={css.navGroup} key={group}>
                <div className={css.groupTitle}>{shellText(`shell.${group}`)}</div>
                {entries.map(row => <button key={row.id} type="button"
                  className={clsx(css.navCell, row.id === active && css.active)}
                  aria-current={row.id === active ? 'true' : undefined}
                  onClick={() => { onSelect(row.id) }}>
                  {navIcon(row.id)}<span className={css.navLabel}>{row.label}</span>
                </button>)}
              </div>
            })}
            {visibleRows.length === 0 && <div className={css.emptySearch} role="status">{shellText('shell.empty')}</div>}
          </div>
        </nav>}
        <div className={css.content}>
          <div className={css.header}>
            {focus === undefined
              ? <><span className={css.breadcrumb}>{renderedActive === undefined ? '' : shellText(`shell.${groupById[renderedActive] ?? 'other'}`)}{renderedActive === undefined ? '' : ' / ' + (rows.find(row => row.id === renderedActive)?.label ?? '')}</span><div className={css.actions}>{renderSlot('settings.action', {})}</div></>
              : <h2 id={titleId} className={css.focusTitle}>{focus.label}</h2>}
            <button ref={closeButton} type="button" className={css.close} onClick={onClose}>
              <IconCloseOutline16 size={14} />
              <span className={css.hiddenLabel}>{renderSlot('settings.close', {})}</span>
            </button>
          </div>
          <div className={css.options} ref={optionsRef}>
            <div className={focus === undefined ? css.pageBody : undefined}
              data-phoenix-settings-page={focus === undefined ? renderedActive : undefined}>
              {focus === undefined && renderedActive === 'general' && <h1 className={css.pageTitle}>{rows.find(row => row.id === renderedActive)?.label}</h1>}
              {renderedActive !== undefined
                ? renderSlot('settings.section', {
                  close: onClose,
                  ...(focus === undefined ? {} : {
                    launchContext: focus.destination === 'connectors' && focus.label === 'Reconectar Codex'
                      ? 'codex-reconnect' : focus.destination,
                  }),
                }, { only: renderedActive })
                : focus !== undefined ? <p role="status">Esta función todavía no está disponible en esta instalación de Phoenix.</p> : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Render the settings trigger and panel.
 * @param props - composed slot props (contract/slots.ts).
 * @returns the settings shell element tree.
 */
export function SettingsRoot(props: SettingsRootComponentProps) {
  const { wide, useSections, useOnboardingSteps, useSessions, renderSlot } = props
  const [open, setOpen] = useState(false)
  const [activeId, setActiveId] = useState<string | undefined>(undefined)
  const [focus, setFocus] = useState<FeatureFocus | undefined>(undefined)
  const [completedOnboarding, setCompletedOnboarding] = useState<ReadonlySet<string>>(() => new Set())
  const close = useCallback(() => {
    setOpen(false)
    setActiveId(undefined)
    setFocus(undefined)
  }, [])
  const openSection = useCallback((id: string) => {
    setFocus(undefined)
    setActiveId(id)
    setOpen(true)
  }, [])
  useEffect(() => {
    const onNavigate = (event: Event): void => {
      const requested = (event as CustomEvent<unknown>).detail
      if (typeof requested === 'string') openSection(requested)
    }
    window.addEventListener('phoenix:open-settings-section', onNavigate)
    return () => { window.removeEventListener('phoenix:open-settings-section', onNavigate) }
  }, [openSection])

  useEffect(() => {
    const onFeature = (event: Event): void => {
      const detail = (event as CustomEvent<unknown>).detail
      if (typeof detail !== 'object' || detail === null) return
      const { destination, label } = detail as { destination?: unknown; label?: unknown }
      if ((destination !== 'discover' && destination !== 'connectors' && destination !== 'team')
        || typeof label !== 'string' || label.trim().length === 0) return
      setActiveId(destination === 'team' ? 'agent-presets' : 'connectors')
      setFocus({ destination, label })
      setOpen(true)
    }
    window.addEventListener('phoenix:open-feature', onFeature)
    return () => { window.removeEventListener('phoenix:open-feature', onFeature) }
  }, [])

  // The ledger tick keeps the nav rows fresh: registrants re-register with
  // freshly localized text on locale change, and the trigger/header/close
  // seats re-render through their own outlets' subscriptions.
  const rows = useSections(s => s)
  const onboardingSteps = useOnboardingSteps(s => s)
  const onboardingActive = useSessions(state =>
    state.phase === 'ready'
    && (state.current === undefined || state.byId[state.current]?.blank === true))
  const onboardingStep = onboardingActive
    ? onboardingSteps.find(step => !completedOnboarding.has(step.id))
    : undefined

  useEffect(() => {
    if (onboardingActive) return
    setCompletedOnboarding(new Set())
  }, [onboardingActive])

  const completeOnboardingStep = useCallback((id: string) => {
    setCompletedOnboarding((previous) => {
      if (previous.has(id)) return previous
      return new Set([...previous, id])
    })
  }, [])

  return (
    <>
      <div className={clsx(css.triggerStack, !wide && css.triggerStackRail)}>
        {!wide && (
          <div className={css.railStatus}>
            {renderSlot('settings.trigger.trailing', { wide })}
          </div>
        )}
        <button
          type="button"
          className={clsx(css.trigger, !wide && css.rail)}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setFocus(undefined); setActiveId(undefined); setOpen(true) }}
        >
          {renderSlot('settings.trigger', { wide })}
        </button>
        {wide && (
          <div className={css.wideQuotaPanel}>
            {renderSlot('settings.trigger.trailing', { wide })}
          </div>
        )}
      </div>
      {open && (
        <SettingsPanel
          rows={rows}
          renderSlot={renderSlot}
          activeId={activeId}
          focus={focus}
          shellText={props.shellText ?? (key => en[key])}
          onSelect={setActiveId}
          onClose={close}
        />
      )}
      {/* Dialog chrome and `#root` inert ownership live inside each step's
          visible branch. A step still deciding (private facts loading)
          renders null, so nothing paints or blocks while it decides. */}
      {onboardingStep !== undefined && renderSlot('settings.onboarding', {
        stepId: onboardingStep.id,
        complete: () => { completeOnboardingStep(onboardingStep.id) },
        openSection,
      }, { only: onboardingStep.id })}
    </>
  )
}
