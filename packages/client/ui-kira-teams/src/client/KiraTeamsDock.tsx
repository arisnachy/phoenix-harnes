import { FRIENDS, FRIEND_GESTURES, FinixFriend, setTeamAvatarStyle, useTeamAvatarStyle, type FriendState } from './FinixFriends.tsx'
import friendCss from './FinixFriends.module.css'
import { useEffect, useState } from 'react'
import type { ILayout } from '@phoenix-ai/dsh-client-ui-layout/client'
import type { SubagentActivityProjection } from '@phoenix-ai/dsh-subagent'
import type {
  SessionId, SessionListState, SessionSummary, SubagentAddress,
} from '@phoenix-ai/dsh-client-runtime/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@phoenix-ai/dsh-client-ui-slots'
import { NS, zh, type KiraTeamsKey } from './locales.ts'
import {
  ModelActivityAvatar, type ModelAvatarKind,
} from './ModelActivityAvatar.tsx'
import css from './KiraTeamsDock.module.css'
import directoryCss from './KiraTeamDirectory.module.css'
import { readTeamNames, subscribeTeamProfiles, type LivingTeamKind, type TeamDisplayNames } from './team-customization.ts'
import { TeamProfileEditor, TeamBulkNames } from './TeamProfileEditor.tsx'
import type { LivingTeamRpc } from './team-avatar-rpc.ts'
import { TeamStudio } from './TeamStudio.tsx'

/** Sessions face plus business actions supplied by the slot registration. */
export interface KiraTeamsInjected {
  hooks: { list: {
    getSnapshot(): SessionListState
    subscribe(fn: () => void): () => void
  } }
  layout: Pick<ILayout, 'setWorkspaceOccupant'>
  openChild: (address: SubagentAddress) => void
  refresh: (parentSessionId: SessionId) => void
  teamRpc: LivingTeamRpc
}

export type KiraTeamsDockProps =
  PropsRuntime<'conversation.side.activity'> & InjectFace<KiraTeamsInjected> & PropsLocale<typeof NS>

export interface MemberRow {
  summary: SessionSummary
  depth: number
}

export type AgentSkill =
  | 'orchestration' | 'quality' | 'engineering' | 'testing' | 'research'
  | 'design' | 'automation' | 'data' | 'security' | 'integration'
  | 'planning' | 'performance' | 'browser' | 'writing' | 'general'

export interface KiraRosterEntry {
  kind: ModelAvatarKind
  name: string
  tagline: string
  specialty: KiraTeamsKey
  skills: readonly AgentSkill[]
}

export interface KiraRosterCard extends KiraRosterEntry {
  summary?: SessionSummary
  depth?: number
}

/** KIRA specialists. Identity is selected from the requested capability, never randomly. */
export const KIRA_ROSTER: readonly KiraRosterEntry[] = [
  { kind: 'vortice', name: 'Vórtice', tagline: 'Rendimiento sin desperdicio', specialty: 'skill.performance', skills: ['performance', 'engineering'] },
  { kind: 'aurora', name: 'Aurora', tagline: 'Experiencias claras y humanas', specialty: 'skill.product', skills: ['design', 'writing'] },
  { kind: 'atlas', name: 'Atlas', tagline: 'Ingeniería sólida y precisa', specialty: 'skill.engineering', skills: ['engineering', 'performance'] },
  { kind: 'nova', name: 'Nova', tagline: 'Investiga antes de concluir', specialty: 'skill.research', skills: ['research', 'data'] },
  { kind: 'lumen', name: 'Lumen', tagline: 'Convierte complejidad en claridad', specialty: 'skill.knowledge', skills: ['research', 'writing', 'data'] },
  { kind: 'helix', name: 'Helix', tagline: 'Conecta sistemas y resuelve interfaces', specialty: 'skill.integration', skills: ['integration', 'engineering', 'automation'] },
  { kind: 'prisma', name: 'Prisma', tagline: 'Encuentra patrones en los datos', specialty: 'skill.data', skills: ['data', 'design'] },
  { kind: 'orion', name: 'Orión', tagline: 'Prueba lo que otros dan por hecho', specialty: 'skill.testing', skills: ['testing', 'quality'] },
  { kind: 'vega', name: 'Vega', tagline: 'Diseño que convierte intención en experiencia', specialty: 'skill.design', skills: ['design'] },
  { kind: 'eclipse', name: 'Eclipse', tagline: 'Busca fallos antes de que lleguen al usuario', specialty: 'skill.risk', skills: ['security', 'quality', 'testing'] },
  { kind: 'argo', name: 'Argo', tagline: 'Verifica resultados y evidencia', specialty: 'skill.verification', skills: ['general', 'testing', 'browser'] },
  { kind: 'solaria', name: 'Solaria', tagline: 'Automatiza y despliega con control', specialty: 'skill.automation', skills: ['automation', 'integration'] },
  { kind: 'nexo', name: 'Nexo', tagline: 'Coordina personas, agentes y objetivos', specialty: 'skill.orchestration', skills: ['orchestration', 'integration'] },
  { kind: 'astra', name: 'Astra', tagline: 'Convierte metas en arquitectura y plan', specialty: 'skill.planning', skills: ['planning', 'orchestration'] },
  { kind: 'lyra', name: 'Lyra', tagline: 'Comunica con precisión', specialty: 'skill.writing', skills: ['writing', 'general'] },
  { kind: 'zenith', name: 'Zenith', tagline: 'Juzga calidad con criterio independiente', specialty: 'skill.quality', skills: ['quality', 'security'] },
  { kind: 'cobalto', name: 'Cobalto', tagline: 'Protege superficies y límites', specialty: 'skill.security', skills: ['security', 'quality'] },
  { kind: 'quasar', name: 'Quasar', tagline: 'Profundiza en problemas difíciles', specialty: 'skill.analysis', skills: ['research', 'data', 'planning'] },
  { kind: 'senda', name: 'Senda', tagline: 'Navega, busca y encuentra evidencia', specialty: 'skill.browser', skills: ['browser', 'research'] },
  { kind: 'orbita', name: 'Órbita', tagline: 'Mantiene runtime, tareas y operaciones en curso', specialty: 'skill.runtime', skills: ['automation', 'orchestration', 'performance'] },
] as const

/** Profiles describe fictional AI specialties, not personal life histories. */
export const KIRA_TEAM_BIOGRAPHIES: Readonly<Record<string,string>> = {
  vortice: 'Optimiza tiempos de respuesta, memoria y rendimiento.',
  aurora: 'Diseña experiencias cálidas, accesibles y fáciles de comprender.',
  atlas: 'Ingeniero de software: construye arquitectura resistente y corrige errores.',
  nova: 'Investiga fuentes y reúne evidencia antes de concluir.',
  lumen: 'Organiza el conocimiento complejo y lo explica con claridad.',
  helix: 'Integra APIs, MCP, OAuth, webhooks y servicios externos.',
  prisma: 'Analiza datos, detecta patrones y construye métricas útiles.',
  orion: 'Reproduce fallos y verifica que las soluciones funcionen.',
  vega: 'Especialista en diseño de interfaces y experiencia de usuario.',
  eclipse: 'Anticipa riesgos y detecta fallos de seguridad.',
  argo: 'Comprueba entregas y recopila evidencia verificable.',
  solaria: 'Automatiza procesos, tareas repetitivas y despliegues.',
  nexo: 'Coordina agentes y herramientas para ejecutar objetivos.',
  astra: 'Planifica proyectos y transforma metas en pasos realizables.',
  lyra: 'Escribe mensajes, informes y documentos precisos.',
  zenith: 'Revisa calidad con independencia y criterio exigente.',
  cobalto: 'Protege sistemas, identidades y permisos.',
  quasar: 'Investiga problemas complejos mediante análisis profundo.',
  senda: 'Navega páginas y encuentra fuentes y evidencia.',
  orbita: 'Coordina tareas continuas y supervisa recursos del sistema.',
}

export function activityOf(summary: SessionSummary): SubagentActivityProjection | undefined {
  return summary.projectionValues?.subagentActivity
}

/** Only agents doing work or explicitly waiting on the user belong in the live dock. */
export function isVisibleAgentSummary(summary: SessionSummary): boolean {
  if (summary.pendingInteraction !== undefined) return true
  if (!summary.running) return false
  return activityOf(summary)?.phase !== 'idle'
}

function compactAgentAuthoredText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/gu, ' ').trim()
  if (normalized.length <= maxLength) return normalized
  const slice = normalized.slice(0, Math.max(1, maxLength - 1))
  const boundary = slice.lastIndexOf(' ')
  const shortened = boundary >= Math.floor(maxLength * 0.58) ? slice.slice(0, boundary) : slice
  return `${shortened.trimEnd()}…`
}

/**
 * Show only text the child model actually authored. Phoenix may normalize
 * whitespace and truncate for layout, but never invents, translates, conjugates,
 * or falls back to the parent-authored task label.
 */
export function liveActivityTextOf(summary: SessionSummary, maxLength = 72): string {
  const authored = activityOf(summary)?.text
  return authored === undefined ? '' : compactAgentAuthoredText(authored, maxLength)
}

function normalizedWorkText(summary: SessionSummary): string {
  const subagentLabel = summary.projectionValues?.subagent?.label ?? ''
  return [
    subagentLabel,
    summary.displayTitle,
  ].join(' ').trim().toLocaleLowerCase()
}

/** Infer a capability from explicit delegated work text. */
export function skillOfText(value: string): AgentSkill {
  const text = value.trim().toLocaleLowerCase()
  if (/\b(playtest|play-test|qa|tester|testing|tests?|pruebas?|probar|validaci[oó]n|gameplay test)\b/u.test(text)) return 'testing'
  if (/\b(design|designer|creative|creatividad|diseñ|disen|ui|ux|visual|art|artist|asset|sprite|avatar|animation|animaci[oó]n|layout)\b/u.test(text)) return 'design'
  if (/\b(security|secure|vulnerab|threat|risk|riesgo|seguridad|permission|authz|hardening|attack)\b/u.test(text)) return 'security'
  if (/\b(deploy|deployment|release|automation|automatiz|scheduler|schedule|workflow|ci\/?cd|pipeline|background task)\b/u.test(text)) return 'automation'
  if (/\b(data|datos|sql|database|analytics|an[aá]lisis de datos|chart|metric|estad[ií]stic|dataset)\b/u.test(text)) return 'data'
  if (/\b(connector|integration|integraci[oó]n|mcp|oauth|api|webhook|adapter|provider)\b/u.test(text)) return 'integration'
  if (/\b(browser|web search|search web|chrome|chromedriver|playwright|puppeteer|navegar|b[uú]squeda web|scrap)\b/u.test(text)) return 'browser'
  if (/\b(performance|optimi[sz]|latency|speed|memory|throughput|profil|rendimiento|velocidad)\b/u.test(text)) return 'performance'
  if (/\b(document|docs|documentation|write|writer|copy|redact|traduc|translation|readme|manual)\b/u.test(text)) return 'writing'
  if (/\b(architect|architecture|plan|planner|planning|strategy|estrateg|roadmap|diseño t[eé]cnico)\b/u.test(text)) return 'planning'
  if (/\b(juez|judge|reviewer|review|revisor|revisi[oó]n|quality|calidad|auditor|adversarial)\b/u.test(text)) return 'quality'
  if (/\b(supervisor|supervise|orchestrator|orchestrate|coordinator|coordinate|lead|manager|director|supervisar|coordinar|orquestar)\b/u.test(text)) return 'orchestration'
  if (/\b(code|coding|coder|developer|engineer|debug|fix|repair|implement|programmer|programador|desarrollador|c[oó]digo|arreglar|reparar|depurar|implementar|typescript|javascript|python)\b/u.test(text)) return 'engineering'
  if (/\b(investig|research|researcher|referencia|references|evidence|evidencia|literature|benchmark)\b/u.test(text)) return 'research'
  return 'general'
}

/** Infer the capability the task actually needs from its explicit subagent label/title. */
export function skillOf(summary: SessionSummary): AgentSkill {
  return skillOfText(normalizedWorkText(summary))
}

const SKILL_POOLS: Readonly<Record<AgentSkill, readonly ModelAvatarKind[]>> = {
  orchestration: ['nexo', 'astra', 'orbita'],
  quality: ['zenith', 'eclipse', 'cobalto'],
  engineering: ['atlas', 'helix', 'vortice'],
  testing: ['orion', 'eclipse', 'argo'],
  research: ['nova', 'quasar', 'lumen'],
  design: ['vega', 'aurora', 'prisma'],
  automation: ['solaria', 'orbita', 'helix'],
  data: ['prisma', 'quasar', 'lumen'],
  security: ['cobalto', 'eclipse', 'zenith'],
  integration: ['helix', 'nexo', 'solaria'],
  planning: ['astra', 'nexo', 'quasar'],
  performance: ['vortice', 'atlas', 'orbita'],
  browser: ['senda', 'argo', 'vortice'],
  writing: ['lyra', 'lumen', 'aurora'],
  general: ['argo', 'lumen', 'senda', 'astra', 'lyra'],
}

const ROSTER_BY_KIND = new Map(KIRA_ROSTER.map(entry => [entry.kind, entry] as const))
const ROSTER_BY_SLUG = new Map(KIRA_ROSTER.map(entry => [
  entry.name.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase(),
  entry,
] as const))
const TEAM_LABEL = /^KIRA:([a-z0-9]+(?:-[a-z0-9]+)*)\s+·\s+/u
const TEAM_ALIASES: Readonly<Record<string, { readonly kind: ModelAvatarKind; readonly name: string }>> = {
  'la-forja': { kind: 'atlas', name: 'La Forja' },
  forja: { kind: 'atlas', name: 'La Forja' },
  aegis: { kind: 'zenith', name: 'Aegis' },
}

function stablePersonaIndex(value: string, length: number): number {
  if (length <= 0) return 0
  let hash = 2_166_136_261
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0
    hash = Math.imul(hash, 16_777_619)
  }
  return (hash >>> 0) % length
}

/** Resolve one durable Team member name to the same visible KIRA persona everywhere. */
export function kiraTeamSpecialistOf(name: string): KiraRosterEntry {
  const key = name.normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
  const direct = ROSTER_BY_SLUG.get(key)
  if (direct !== undefined) return direct
  const aliasIdentity = TEAM_ALIASES[key]
  if (aliasIdentity !== undefined) {
    const alias = ROSTER_BY_KIND.get(aliasIdentity.kind)
    if (alias !== undefined) return { ...alias, name: aliasIdentity.name }
  }
  const fallback = KIRA_ROSTER[stablePersonaIndex(key, KIRA_ROSTER.length)] ?? KIRA_ROSTER[0]
  if (fallback === undefined) throw new Error('KIRA roster must contain at least one specialist')
  return fallback
}

function teamNameOf(summary: SessionSummary): string | undefined {
  const label = summary.projectionValues?.subagent?.label
  if (label === undefined) return undefined
  return TEAM_LABEL.exec(label)?.[1]
}

function specialistFor(summary: SessionSummary, occupied: ReadonlySet<ModelAvatarKind>): KiraRosterEntry {
  const teamName = teamNameOf(summary)
  if (teamName !== undefined) return kiraTeamSpecialistOf(teamName)
  const skill = skillOf(summary)
  for (const kind of SKILL_POOLS[skill]) {
    const entry = ROSTER_BY_KIND.get(kind)
    if (entry !== undefined && !occupied.has(kind)) return entry
  }
  for (const entry of KIRA_ROSTER) {
    if (!occupied.has(entry.kind) && entry.skills.includes(skill)) return entry
  }
  for (const entry of KIRA_ROSTER) {
    if (!occupied.has(entry.kind)) return entry
  }
  const fallback = KIRA_ROSTER[0]
  if (fallback === undefined) throw new Error('KIRA roster must contain at least one specialist')
  return fallback
}

export function agentNameOf(summary: SessionSummary): string {
  return specialistFor(summary, new Set<ModelAvatarKind>()).name
}

/** Legacy board expansion retained for API compatibility; active slots use skill-selected specialists. */
export function rosterCardsOf(rows: readonly MemberRow[]): KiraRosterCard[] {
  const cards: KiraRosterCard[] = KIRA_ROSTER.map(entry => ({ ...entry }))
  const occupied = new Set<ModelAvatarKind>()
  for (const row of rows) {
    const identity = specialistFor(row.summary, occupied)
    occupied.add(identity.kind)
    const slot = cards.findIndex(card => card.kind === identity.kind)
    if (slot >= 0) cards[slot] = { ...identity, summary: row.summary, depth: row.depth }
  }
  return cards
}

/** Render one card per live subagent, assigning identity from the capability actually requested. */
export function liveCardsOf(rows: readonly MemberRow[], participants: Record<string, import('@phoenix-ai/dsh-agent-team/chat-types').TeamChatParticipant> = {}): KiraRosterCard[] {
  const occupied = new Set<ModelAvatarKind>()
  const cards: KiraRosterCard[] = []
  for (const row of rows) {
    if (occupied.size >= KIRA_ROSTER.length) break
    const person = participants[row.summary.id]
    const base = KIRA_ROSTER.find(entry => entry.kind === person?.avatar) ?? specialistFor(row.summary, occupied)
    const specialty = person !== undefined && Object.hasOwn(zh, person.role) ? person.role as KiraTeamsKey : base.specialty
    const identity = { ...base, name: person?.name ?? base.name, specialty }
    occupied.add(identity.kind)
    cards.push({ ...identity, summary: row.summary, depth: row.depth })
  }
  return cards
}

export function statusKeyOf(summary: SessionSummary): KiraTeamsKey {
  if (summary.pendingInteraction !== undefined) return 'status.waiting'
  if (!summary.running) return 'status.done'
  switch (activityOf(summary)?.phase) {
    case 'running-tools': return 'status.tools'
    case 'verifying': return 'status.verifying'
    default: return 'status.running'
  }
}

export function agentRoleKeyOf(summary: SessionSummary): KiraTeamsKey {
  switch (skillOf(summary)) {
    case 'quality': return 'role.judge'
    case 'orchestration': return 'role.supervisor'
    case 'engineering': return 'role.coder'
    case 'testing': return 'role.tester'
    case 'research': return 'role.researcher'
    case 'design': return 'role.designer'
    case 'automation': return 'role.automation'
    case 'data': return 'role.data'
    case 'security': return 'role.security'
    case 'integration': return 'role.integration'
    case 'planning': return 'role.planner'
    case 'performance': return 'role.performance'
    case 'browser': return 'role.browser'
    case 'writing': return 'role.writer'
    default: return 'role.agent'
  }
}

export function activityKeyOf(summary: SessionSummary): KiraTeamsKey {
  if (summary.pendingInteraction !== undefined) return 'activity.waiting'
  if (!summary.running) return 'activity.done'
  const phase = activityOf(summary)?.phase
  switch (phase) {
    case 'preparing': return 'activity.preparing'
    case 'running-tools': return 'activity.tools'
    case 'verifying': return 'activity.verifying'
    case 'idle': return 'activity.ready'
    default: return 'activity.working'
  }
}

/** Human-readable duty shown on the live card while the phase remains independently visible. */
export function performanceKeyOf(summary: SessionSummary): KiraTeamsKey {
  if (summary.pendingInteraction !== undefined) return 'activity.waiting'
  if (!summary.running) return 'activity.done'
  switch (skillOf(summary)) {
    case 'quality': return 'performance.judging'
    case 'orchestration': return 'performance.supervising'
    case 'engineering': return 'performance.coding'
    case 'testing': return 'performance.testing'
    case 'research': return 'performance.researching'
    case 'design': return 'performance.designing'
    case 'automation': return 'performance.automating'
    case 'data': return 'performance.analyzing'
    case 'security': return 'performance.securing'
    case 'integration': return 'performance.integrating'
    case 'planning': return 'performance.planning'
    case 'performance': return 'performance.optimizing'
    case 'browser': return 'performance.browsing'
    case 'writing': return 'performance.writing'
    default: return activityKeyOf(summary)
  }
}

export function lineageMembers(state: SessionListState): {
  root: SessionSummary | undefined
  rows: MemberRow[]
} {
  const byId = state.byId
  let root = state.current === undefined ? undefined : byId[state.current]
  const walked = new Set<SessionId>()
  while (
    root !== undefined && root.origin === 'subagent'
    && root.parentId !== undefined && !walked.has(root.id)
  ) {
    walked.add(root.id)
    const parent = byId[root.parentId]
    if (parent === undefined) break
    root = parent
  }
  if (root === undefined) return { root: undefined, rows: [] }

  const depth = new Map<SessionId, number>([[root.id, 0]])
  const rows: MemberRow[] = []
  let frontier: SessionId[] = [root.id]
  while (frontier.length > 0) {
    const next: SessionId[] = []
    for (const parentId of frontier) {
      const childDepth = (depth.get(parentId) ?? 0) + 1
      for (const summary of Object.values(byId)) {
        if (summary.origin !== 'subagent' || summary.parentId !== parentId) continue
        if (depth.has(summary.id)) continue
        depth.set(summary.id, childDepth)
        if (isVisibleAgentSummary(summary)) {
          rows.push({ summary, depth: childDepth })
        }
        next.push(summary.id)
      }
    }
    frontier = next
  }
  rows.sort((left, right) => {
    if (left.depth !== right.depth) return left.depth - right.depth
    if (left.summary.running !== right.summary.running) return left.summary.running ? -1 : 1
    return right.summary.updatedAt - left.summary.updatedAt
  })
  return { root, rows }
}

function openAgent(card: KiraRosterCard, openChild: (address: SubagentAddress) => void): void {
  const summary = card.summary
  if (summary?.parentId === undefined) return
  openChild({
    parentSessionId: summary.parentId,
    childSessionId: summary.id,
    mode: 'continuable',
  })
}

/**
 * Render only the slim live-agent rail.
 *
 * Public model-authored teammate text belongs exclusively to the shared transcript.
 * The rail is presence/navigation only, so a subagent response can never appear here
 * before its durable chat message is available to the user.
 */
export function KiraTeamsDock({ useList, openChild, t, layout, teamRpc }: KiraTeamsDockProps) {
  const state = useList(value => value)
  const { root, rows } = lineageMembers(state)
  const cards = liveCardsOf(rows, root?.projectionValues?.teamChatParticipants)
  const [selectedId, setSelectedId] = useState<string>()
  const [teamOpen, setTeamOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const teamSessionId = root?.id ?? state.current
  const avatarStyle = useTeamAvatarStyle(teamSessionId === undefined ? undefined : String(teamSessionId))
  const finixStyle = avatarStyle === 'finix'
  const [previewGesture, setPreviewGesture] = useState<FriendState>('idle')
  const [friendGesture, setFriendGesture] = useState<FriendState>('idle')
  const [gestureRevision, setGestureRevision] = useState(0)
  const [previewFriend, setPreviewFriend] = useState<string>('finix')
  useEffect(() => {
    if (!teamOpen || friendGesture === 'idle') return
    const timer = window.setTimeout(() => { setFriendGesture('idle') }, 3800)
    return () => { window.clearTimeout(timer) }
  }, [teamOpen, friendGesture, gestureRevision])
  const [selectedPersona, setSelectedPersona] = useState<ModelAvatarKind>('kira')
  const [editingProfile, setEditingProfile] = useState(false)
  const [displayNames, setDisplayNames] = useState<TeamDisplayNames>({})
  useEffect(() => {
    let alive = true
    const reload = () => { void readTeamNames().then((names) => { if (alive) setDisplayNames(names) }).catch(() => {}) }
    reload()
    const unsubscribe = subscribeTeamProfiles(reload)
    return () => { alive = false; unsubscribe() }
  }, [])
  const displayName = (kind: LivingTeamKind, original: string): string => displayNames[kind] ?? original
  const memberNames = [
    { kind: 'kira' as const, name: displayName('kira', 'Kira'), specialty: 'Liderazgo y coordinación' },
    ...KIRA_ROSTER.map(person => ({
      kind: person.kind as LivingTeamKind,
      name: displayName(person.kind as LivingTeamKind, person.name),
      specialty: person.tagline,
    })),
  ]
  useEffect(() => {
    const toggle = () => { setTeamOpen(previous => !previous) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setTeamOpen(false) }
    window.addEventListener('phoenix:toggle-team-directory', toggle)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('phoenix:toggle-team-directory', toggle)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  useEffect(() => {
    // Shared dock owns the geometry; never reserve a second occupant.
    layout.setWorkspaceOccupant('subagent', false)
    return () => { layout.setWorkspaceOccupant('subagent', false) }
  }, [layout])

  const selected = KIRA_ROSTER.find(person => person.kind === selectedPersona)
  const active = cards.find(card => card.kind === selectedPersona)
  const actual = active?.summary
  const directory = (
    <aside className={directoryCss.directory} aria-label="Directorio del equipo" data-kira-team-directory>
      <header className={directoryCss.header}>
        <div><span className={directoryCss.eyebrow}>PHOENIX LIVING TEAM</span>
          <h2>{finixStyle ? 'Finix Team' : 'Equipo de ' + displayName('kira', 'Kira')}</h2><p>{finixStyle ? 'Un líder y cinco especialistas.' : 'Una líder y 20 especialistas.'}</p></div>
        <button type="button" className={directoryCss.close} aria-label="Cerrar equipo"
          onClick={() => { setTeamOpen(false) }}>×</button>
      </header>
      <div className={directoryCss.teamSwitcher} role="group" aria-label="Equipo">
        <button type="button" aria-pressed={avatarStyle === 'kira'}
          onClick={() => { setTeamAvatarStyle('kira', teamSessionId === undefined ? undefined : String(teamSessionId)) }}>
          <span aria-hidden="true" className={directoryCss.kiraMark}>✦</span> Kira Team
        </button>
        <button type="button" aria-pressed={finixStyle}
          onClick={() => { setTeamAvatarStyle('finix', teamSessionId === undefined ? undefined : String(teamSessionId)) }}>
          <span aria-hidden="true" className={directoryCss.finixMark}>✧</span> Finix Team
        </button>
      </div>
      <div className={directoryCss.teamSwitcher}>
        <button type="button" aria-pressed={avatarStyle === 'comic'}
          onClick={() => { setTeamAvatarStyle('comic', teamSessionId === undefined ? undefined : String(teamSessionId)) }}>Kira Team Comic</button>
        <button type="button" aria-pressed={avatarStyle === 'aurora'}
          onClick={() => { setTeamAvatarStyle('aurora', teamSessionId === undefined ? undefined : String(teamSessionId)) }}>Kira Team Aurora</button>
      </div>
      <button type="button" className={directoryCss.studioToggle} aria-expanded={studioOpen}
        onClick={() => { setStudioOpen(value => !value) }}>{studioOpen ? 'Cerrar Team Studio' : '✦ Crear equipo personalizado'}</button>
      {studioOpen && <TeamStudio rpc={teamRpc} onApply={() => { setTeamAvatarStyle('kira', teamSessionId === undefined ? undefined : String(teamSessionId)); setStudioOpen(false) }} />}
      {!studioOpen && (avatarStyle === 'comic' || avatarStyle === 'aurora') && <section className={`${directoryCss.comicGallery} ${avatarStyle === 'aurora' ? directoryCss.auroraGallery : ''}`} aria-label={avatarStyle === 'aurora' ? 'Avatares Aurora · 21 integrantes' : 'Avatares cómic · 21 integrantes'} data-kira-comic-gallery={avatarStyle === 'comic' ? true : undefined} data-kira-aurora-gallery={avatarStyle === 'aurora' ? true : undefined} role="list">
        {memberNames.map((member) => {
          const summary = member.kind === 'kira' ? root : cards.find(card => card.kind === member.kind)?.summary
          const running = summary?.running ?? false
          return <div key={member.kind} className={directoryCss.comicTile} role="listitem"
            title={member.name} aria-label={member.name}>
            <ModelActivityAvatar kind={member.kind} avatarStyleOverride={avatarStyle}
              activity={summary === undefined ? undefined : activityOf(summary)}
              running={running} pending={summary?.pendingInteraction !== undefined}
              ready={!running} showEngineBadge={false} variant="card" />
          </div>
        })}
      </section>}
      {!studioOpen && finixStyle && <section className={directoryCss.friendsSection} aria-label="Finix & Friends">
        <div className={directoryCss.sectionHeading}><strong>Integrantes</strong><span>{FRIENDS.length} perfiles</span></div>
        <div className={`${friendCss.gallery} ${directoryCss.friendsGrid}`} role="group" aria-label="Seleccionar personaje">
          {FRIENDS.map(friend => <button type="button" key={friend.id} className={`${friendCss.tile} ${directoryCss.friendTile}`}
            aria-pressed={previewFriend === friend.id} aria-label={friend.name + ': ' + friend.role}
            onClick={() => { setPreviewFriend(friend.id); setFriendGesture('idle') }}>
            <FinixFriend key={previewFriend === friend.id ? gestureRevision : 0} id={friend.id} state={previewFriend === friend.id ? friendGesture : 'idle'}/>
            <strong>{friend.name} <span className={directoryCss.friendSex}>{friend.sex}</span></strong><small>{friend.role}</small>
          </button>)}
        </div>
        <div className={directoryCss.gesturePanel}>
          <div className={directoryCss.sectionHeading}><strong>Probar gestos</strong>
            <span>{FRIENDS.find(friend => friend.id === previewFriend)?.name}</span></div>
          <div className={directoryCss.gestureRow}>
            <label className={directoryCss.gestureSelect}>
              <select aria-label="Gesto del personaje" value={previewGesture} onChange={(e) => {
                const gesture = e.currentTarget.value as FriendState
                setPreviewGesture(gesture); setFriendGesture(gesture); setGestureRevision(n => n + 1)
              }}>
                {FRIEND_GESTURES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
              <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill="none"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </label>
            <button className={directoryCss.replay} type="button" disabled={previewGesture === 'idle'} aria-label="Repetir gesto" title="Repetir gesto"
              onClick={() => { setFriendGesture(previewGesture); setGestureRevision(n => n + 1) }}>
              <svg aria-hidden="true" viewBox="0 0 20 20" width="17" height="17" fill="none"><path d="M4 9a6 6 0 1 1 1.5 5M4 4v5h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </button>
          </div>
          <small className={directoryCss.gestureHint}>Selecciona un personaje para probar sus expresiones.</small>
        </div>
      </section>}
      {!studioOpen && avatarStyle === 'kira' && <>
        <div className={directoryCss.profile} data-team-profile={selectedPersona}>
          <ModelActivityAvatar kind={selectedPersona}
            model={actual === undefined ? undefined : root?.projectionValues?.teamChatParticipants?.[actual.id]?.model}
            modelProvider={actual === undefined ? undefined : root?.projectionValues?.teamChatParticipants?.[actual.id]?.modelProvider}
            activity={actual === undefined ? undefined : activityOf(actual)}
            running={actual?.running ?? false} pending={actual?.pendingInteraction !== undefined}
            ready={actual === undefined} variant="card" />
          <div className={directoryCss.profileText}>
            <strong>{displayName(selectedPersona as LivingTeamKind, selected?.name ?? 'Kira')}</strong><span>{selected?.tagline ?? 'Liderazgo y coordinación'}</span>
          </div>
          <p className={directoryCss.biography}>{selected === undefined
            ? 'Kira coordina especialistas, asigna trabajos y orienta el equipo hacia resultados verificables.'
            : KIRA_TEAM_BIOGRAPHIES[selected.kind]}</p>
          <p className={directoryCss.specialities}><strong>Especialidades: </strong>
            {selected?.skills.join(' · ') ?? 'Coordinación · calidad · ejecución'}</p>
          <span className={directoryCss.status}>{selectedPersona === 'kira'
            ? root?.running ? 'Kira trabajando' : 'Kira disponible'
            : actual?.running ? 'Trabajando en una sesión real' : 'Sin tarea activa'}</span>
          <button type="button" className={directoryCss.editToggle}
            onClick={() => { setEditingProfile(value => !value) }} aria-expanded={editingProfile}>
            {editingProfile ? 'Cerrar personalización' : 'Personalizar nombre y avatar'}
          </button>
          {actual !== undefined && active !== undefined && <button type="button" className={directoryCss.jump}
            onClick={() => { openAgent(active, openChild); setTeamOpen(false) }}>Ver conversación →</button>}
        </div>
        {editingProfile && <div className={directoryCss.editorScroll} data-team-customization>
          <TeamProfileEditor key={selectedPersona} kind={selectedPersona as LivingTeamKind}
            name={displayName(selectedPersona as LivingTeamKind, selected?.name ?? 'Kira')}
            originalName={selected?.name ?? 'Kira'} specialty={selected?.tagline ?? 'Liderazgo y coordinación'}
            rpc={teamRpc} />
          {selectedPersona === 'kira' && <TeamBulkNames members={memberNames} rpc={teamRpc} />}
        </div>}
        <div className={directoryCss.listHead}><span>Especialistas</span><span>21 perfiles</span></div>
        <div className={directoryCss.list} role="list" aria-label="Especialistas de Phoenix">
          <button type="button" className={directoryCss.person} data-selected={selectedPersona === 'kira'}
            onClick={() => { setSelectedPersona('kira'); setEditingProfile(false) }}>
            <ModelActivityAvatar kind="kira" activity={undefined} running={root?.running ?? false}
              pending={false} ready={!root?.running} />
            <span className={directoryCss.personText}><strong>{displayName('kira','Kira')}</strong><small>Líder y coordinadora</small></span>
            <span className={directoryCss.personState}>✦</span>
          </button>
          {KIRA_ROSTER.map((person) => {
            const live = cards.find(card => card.kind === person.kind)
            const summary = live?.summary
            return (
              <button key={person.kind} type="button" className={directoryCss.person}
                data-selected={selectedPersona === person.kind}
                onClick={() => { setSelectedPersona(person.kind); setEditingProfile(false) }} aria-label={displayName(person.kind as LivingTeamKind,person.name) + ': ' + person.tagline}>
                <ModelActivityAvatar kind={person.kind}
                  model={summary === undefined ? undefined : root?.projectionValues?.teamChatParticipants?.[summary.id]?.model}
                  modelProvider={summary === undefined ? undefined
                    : root?.projectionValues?.teamChatParticipants?.[summary.id]?.modelProvider}
                  activity={summary === undefined ? undefined : activityOf(summary)}
                  running={summary?.running ?? false} pending={summary?.pendingInteraction !== undefined}
                  ready={summary === undefined} />
                <span className={directoryCss.personText}>
                  <strong>{displayName(person.kind as LivingTeamKind,person.name)}</strong><small>{person.tagline}</small>
                </span>
                <span className={directoryCss.personState} data-active={summary?.running ?? false}
                  title={summary?.running ? 'Trabajando' : 'Sin tarea activa'} />
              </button>
            )
          })}
        </div>
      </>}
    </aside>
  )
  if (root === undefined || cards.length === 0) return teamOpen ? directory : null

  const selectedCard = cards.find(card => String(card.summary?.id) === selectedId)
    ?? cards.find(card => card.summary?.id === state.current)
    ?? cards[0]
  const selectedSummaryId = selectedCard?.summary?.id

  return (
    <>
      {teamOpen && directory}
      <div
        className={css.root}
        data-kira-teams
        data-kira-layout="agent-rail"
        data-kira-count={cards.length}
      >
        <aside className={css.rail} aria-label={t('team.aria')} data-kira-agent-rail-container>
          <span className={css.railBrand} aria-hidden="true">
            <span className={css.railBrandMark} />
          </span>
          <span className={css.railTitle}>{t('dock.title')} · {cards.length}</span>
          <span className={css.railDivider} aria-hidden="true" />
          <span className={css.railAgents}>
            {cards.map((card) => {
              const summary = card.summary
              if (summary === undefined) return null
              const actionKey = activityKeyOf(summary)
              const selected = String(summary.id) === String(selectedSummaryId)
              return (
                <button
                  key={String(summary.id)}
                  type="button"
                  className={`${css.railAgent} ${selected ? css.railAgentSelected : ''}`}
                  aria-label={`${displayName(card.kind as LivingTeamKind,card.name)} · ${t(actionKey)}`}
                  aria-pressed={selected}
                  title={`${displayName(card.kind as LivingTeamKind,card.name)} · ${t(actionKey)}`}
                  data-kira-agent-rail
                  data-agent-kind={card.kind}
                  data-agent-id={String(summary.id)}
                  data-agent-activity={actionKey}
                  onClick={() => { setSelectedId(String(summary.id)); openAgent(card, openChild) }}
                >
                  <ModelActivityAvatar
                    kind={card.kind}
                    model={root.projectionValues?.teamChatParticipants?.[summary.id]?.model}
                    modelProvider={root.projectionValues?.teamChatParticipants?.[summary.id]?.modelProvider}
                    activity={activityOf(summary)}
                    running={summary.running}
                    pending={summary.pendingInteraction !== undefined}
                  />
                </button>
              )
            })}
          </span>
        </aside>
      </div>
    </>
  )
}

export type DockTranslate = TranslateNS<typeof NS>
