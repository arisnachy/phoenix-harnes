import { useEffect,useId, useState, type ReactNode } from 'react'
import { PhoenixStatusPill, PhoenixAgentLine, PhoenixUiIcon, choosePhoenixUiIcon, choosePhoenixUiTone, isPhoenixUiIconName, type PhoenixUiIconName, type PhoenixStatusTone } from '@phoenix-ai/dsh-client-ui-primitives'
import { ScaleForm, parseScaleForm, type ScaleFormSpec } from './ScaleForm.tsx'
import { resolveGeneratedAssessment } from './AssessmentCatalog.ts'
import { parseSmartForm, parseSmartLibrary, type SmartFormSpec, type SmartLibrarySpec } from './SmartFormEngine.ts'
import { SmartFormWorkspace } from './SmartFormSurface.tsx'
import { AdaptiveAppProposal, parseAdaptiveAppProposal, type AdaptiveAppProposalSpec } from './AdaptiveAppProposal.tsx'
import { AdaptiveFormProposal, parseAdaptiveFormProposal, type AdaptiveFormProposalSpec } from './AdaptiveFormProposal.tsx'
import { AdaptiveWorkspaceProposal, parseAdaptiveWorkspaceProposal, type AdaptiveWorkspaceProposalSpec } from './AdaptiveWorkspaceProposal.tsx'
import { AdaptiveFieldResultProposal, parseAdaptiveFieldResult, type AdaptiveFieldResultSpec } from './AdaptiveFieldResultProposal.tsx'
import { SpaceArtifactPatch, parseSpacePatch, type SpacePatchSpec } from './SpaceArtifactPatch.tsx'
import { SpreadsheetSurface, SpreadsheetPatch, parseSpreadsheet, parseSpreadsheetPatch, type SpreadsheetSpec, type SpreadsheetPatchSpec } from './SpreadsheetSurface.tsx'
import { GeoMap, parseGeoMapSpec, type GeoMapSpec } from './GeoMap.tsx'
import { SceneMap, parseSceneMapSpec, type SceneMapSpec } from './SceneMap.tsx'
import { DiagramSurface, parseDiagramSpec, type DiagramSpec } from './DiagramSurface.tsx'
import { GenerativeCanvas, parseCanvasSpec, type CanvasAction, type CanvasSpec } from './GenerativeCanvas.tsx'
import { FlowSimulation } from './FlowSimulation.tsx'
import { parseFlowSimulationSpec, withinFlowPreviewBudget, flowJsonMarker, type FlowJsonMarker, type FlowSimulationSpec } from './FlowSimulationSpec.ts'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { es } from '../locales.ts'
import { VisualIntelligence } from './VisualIntelligence.tsx'
import { VisualDeliveryBoundary } from './VisualDeliveryBoundary.tsx'
import { parseVisualIntelligence, type VisualIntelligenceSpec } from './VisualIntelligenceContract.ts'
import css from './GenerativeUi.module.css'
import { SportsLiveProvider,SportsLiveFacts,SportsLiveStamp } from './SportsLive.tsx'
import { SportsGameCenter } from './SportsGameCenter.tsx'
import { SportsWinProbability } from './SportsWinProbability.tsx'
import { validTrackedPick,type SportsTrackedPick } from './SportsBetProgress.tsx'
import { SportsTicketLiveTracker,type TicketDailyResearchBoard } from './SportsTicketLiveTracker.tsx'
import { SportsLeagueBadge } from './SportsLeagueIdentity.tsx'
import { ForecastTicketScope,ForecastTicketSummary,ForecastTicketLegStatus } from './SportsForecastLive.tsx'
import { SportsMarkedMatch } from './SportsMarkedMatch.tsx'
import { importSportsForecast } from './SportsForecastAutoLink.ts'
export { sportsFavoriteSide } from './SportsMarkedMatch.tsx'
import { SportsNewsPanel } from './SportsNewsPanel.tsx'
import { SportsOddsDisplay } from './SportsOddsDisplay.tsx'
import { SportsResearchTable,type SportsResearchTableProps } from './SportsResearchTable.tsx'

const MAX_UI_BLOCKS = 6
const MAX_TEXT = 1200
const MAX_SHORT_TEXT = 180

// Shared legacy component selector; keep exactly the established component names.
const LEGACY_UI_COMPONENTS = [
  'visual_intelligence', 'ui_canvas', 'scale_form', 'smart_form',
  'smart_form_library', 'adaptive_app', 'adaptive_form', 'adaptive_control',
  'adaptive_field_result', 'spreadsheet', 'spreadsheet_patch', 'space_patch',
  'geo_map', 'scene_map', 'diagram', 'status_pill',
  'agent_line', 'smart_card', 'metric_card', 'event_card',
  'comparison', 'timeline', 'sports_espn_dashboard', 'sports_game_card',
  'sports_schedule_card', 'sports_ticket_card', 'sports_ticket_bundle_card', 'sports_odds_card',
].join('|')
const legacyComponentMarker = String.raw`"component"\s*:\s*"(?:${LEGACY_UI_COMPONENTS})"`


type Status = 'positive' | 'neutral' | 'warning' | 'negative' | 'info'

type EventSide = {
  label: string
  meta?: string
  symbol?: string
}

type EventCard = {
  component: 'event_card'
  version: 1
  props: {
    title: string
    subtitle?: string
    badge?: string
    left: EventSide
    center: { eyebrow?: string; value: string; detail?: string }
    right: EventSide
    footer?: string
  }
}

type MetricCard = {
  component: 'metric_card'
  version: 1
  props: {
    title: string
    subtitle?: string
    items: Array<{ label: string; value: string; detail?: string; status?: Status }>
  }
}

type ComparisonCard = {
  component: 'comparison'
  version: 1
  props: {
    title: string
    subtitle?: string
    columns: string[]
    rows: Array<{ label: string; values: string[] }>
  }
}

type TimelineCard = {
  component: 'timeline'
  version: 1
  props: {
    title: string
    subtitle?: string
    items: Array<{ title: string; description?: string; time?: string; status?: Status }>
  }
}

type SmartCard = {
  component: 'smart_card'
  version: 1
  props: {
    title: string
    subtitle?: string
    badge?: string
    description?: string
    fields?: Array<{ label: string; value: string }>
    footer?: string
  }
}

type SportsSide = { label: string; score?: string; logo?: string; meta?: string }
type SportsPlayer = { name:string;role?:string;image?:string;stats?:string;id?:number }
type SportsPitcher = { team:string;name:string;id?:number;image?:string;stats?:string;probable:boolean }
type SportsLineup = { team:string;confirmed:boolean;players:SportsPlayer[] }
type SportsBullpen = { team:string;pitchers:SportsPlayer[];note:string }
type SportsResearch = { favorite:string;method:string;source:string;evidence:string[] }
type SportsGameCard = {
  component: 'sports_game_card'
  version: 1
  props: {
    title: string
    subtitle?: string
    status?: string
    when: string
    venue?: string
    home: SportsSide
    away: SportsSide
    source: string
    highlights?: Array<{ label: string; value: string; image?: string; detail?: string }>
    pitchers?: SportsPitcher[]
    lineups?: SportsLineup[]
    bullpen?: SportsBullpen[]
    sport?: string
    league?: string
    providerLeague?:string
    eventDate?:string
    phase?:'pre'|'in'|'post'
    country?: string
    eventId?: string
    broadcast?: string
    research?: SportsResearch
    favorite?:string
    periods?: Array<{ label:string;away:string;home:string }>
    note?: string
    askPrompt?: string
    trackedBets?: SportsTrackedPick[]
  }
}
/** Compact, chat-only scoreboards. Individual matches keep sports_game_card unchanged. */
type SportsScheduleEvent = {
  eventId?:string
  when:string
  status?:string
  phase?:'pre'|'in'|'post'
  venue?:string
  away:SportsSide
  home:SportsSide
  featured?:string
  favorite?:string
  askPrompt?:string
  trackedBets?:SportsTrackedPick[]
}
type SportsScheduleCard = {
  component:'sports_schedule_card'
  version:1
  props:{
    title:string
    date:string
    sport?:string
    league?:string
    providerLeague?:string
    source:string
    total:number
    events:SportsScheduleEvent[]
    note?:string
  }
}

/** Data-driven ESPN surface: templates expand with sections rather than one card per sport. */
type SportsEspnItem = { label:string;value?:string;detail?:string;image?:string;href?:string;action?:{ label:string;prompt:string } }
type SportsEspnSection = {
  heading:string
  kind:'metrics'|'list'|'articles'
  items:SportsEspnItem[]
}
type SportsEspnDashboard = {
  component:'sports_espn_dashboard'
  version:1
  props:{
    view:'team'|'player'|'event'|'standings'|'news'|'leaders'|'search'
    title:string
    subtitle:string
    source:string
    checkedAt:string
    image?:string
    sections:SportsEspnSection[]
    note:string
  }
}

type SportsResearchTableBlock = { component:'sports_research_table'
  version:1
  props:SportsResearchTableProps }

type SportsOddsCard = {
  component: 'sports_odds_card'
  version: 1
  props: { title:string
    source:string
    subtitle?:string
    note:string
    rows:Array<{ event:string;market:string;selection:string;bookmaker:string;price:string;point?:string }> }
}
/** Render-only projection of the server's fully sourced per-leg dossier. */
type SportsTicketNarrative = {
  eventId:string
  selected:string
  title:string
  status:'documented'|'conditional'
  selectionWhy:string
  favorable:string[]
  contradictions:string[]
  researchSteps?:Array<{ key:string
    title:string
    critical:boolean
    state:'verified'|'partial'|'missing'|'conflict'|'stale'
    detail:string
    sources?:string[]
    group?:'universal'|'specialist' }>
  news:Array<{ headline:string
    publisher:string
    publishedAt:string|null
    articleUrl:string|null
    imageUrl:string|null }>
  globalNews:Array<{ publisher:string;headline:string;indexedAt:string|null;articleUrl:string;status:string }>
  externalOpinions:Array<{ publisher:string
    headline:string
    publishedAt:string|null
    discoveryUrl:string
    status:string }>
  venue:{ name:string|null;city:string|null;venueSplit:string;games:number;wins:number;losses:number }
  directOpponentHistory:{ status:string;note:string;games:number;wins:number;losses:number }
  referee:{ names:string[];bias:'not-assessed';note:string }
  weather:{ status:string;description:string;source:string|null }
  imagery:{ imageUrl:string|null;articleUrl:string|null;attribution:string|null }
  percentage:{ value:number|null;kind:string;warning:string }
  externalModel:{ provider:string
    status:string
    selection:string|null
    modelProbabilityPercent:number|null
    updatedAt:string|null
    sourceUrl:string|null }
  sources:Array<{ name:string;status:string;url:string|null }>
  explanationForChat:string
}

type SportsTicketCard = {
  component: 'sports_ticket_card'
  version: 1
  props: {
    title: string
    subtitle?: string
    source: string
    legs: Array<{ event: string
      selection: string
      price: string
      bookmaker: string
      when?: string
      image?: string
      sport?:string
      country?:string
      league?:string
      market?:string
      player?:string
      rationale?:string
      homeLogo?:string
      awayLogo?:string
      homeTeam?:string
      awayTeam?:string
      eventId?:string
      eventDate?:string
      providerLeague?:string
      trackedBet?:SportsTrackedPick
      narrative?:SportsTicketNarrative
      legWinProbabilityPercent?:number|null
      legProbabilitySource?:string
      marketNoVigPercent?:number|null
      bookmakerBreakEvenPct?:number
      decisionVerdict?:'hold'|'exclude'|'caution'|'candidate'
      researchStatus?:string
      pendingEvidence?:string[]
      referenceOdds?:{ bookmaker:string
        price:number
        reason:string
        source?:string
        nonCotizable:true }
      webOddsResearch?:Array<{ provider:string
        url:string
        status:string
        pageObservedAt:string
        quoteUpdatedAt:null
        bookmakerVerified:false
        referenceMoneylines:unknown[] }>
      oddsReferenceNote?:string
      displayStatus?:'research-selection'
      riskNotes?:string[]
      quoteStatus?:'unpriced'|'espn-observed'|'provider-observed'
      quoteSource?:string
      quoteSelection?:string
      quoteMarket?:string
      quoteEventId?:string
      quoteObservedAt?:string|null
      bookmakerUpdatedAt?:string|null
      quoteAcceptedByBookmaker?:false }>
    requestedLegs?:number
    combinedOdds: string
    stake?: string
    grossReturn?: string
    note: string
    ticketReference?:string
    askPrompt?: string
    chatNarrative?:SportsTicketNarrative[]
    narrativeInstruction?:string
    /** Transparent backend research metadata, preserved even for partial tickets. */
    discoveryAudit?:unknown
    dataCounts?:Record<string,number>
    dailyResearchBoard?:TicketDailyResearchBoard
    individualQuotes?:unknown[]
    pricePreview?:unknown[]
    pricePreviewOffers?:number
    pricePreviewEvents?:number
    presentationStatus?:'final-research'|'research-selection'
  }
}

type SportsTicketBundleCard = { component:'sports_ticket_bundle_card'
  version:1
  props:{ title:string;source:string;tickets:SportsTicketCard['props'][] } }

type StatusPillBlock = {
  component: 'status_pill'
  version: 1
  props: { label: string; tone?: PhoenixStatusTone }
}
type AgentLineBlock = {
  component: 'agent_line'
  version: 1
  props: { name: string; role: string; message: string; icon?: PhoenixUiIconName }
}
const supportedTones: readonly PhoenixStatusTone[] = ['positive', 'warning', 'negative', 'info', 'neutral']

export type GenerativeUiBlock = EventCard | MetricCard | ComparisonCard | TimelineCard | SmartCard | SportsGameCard
  | SportsScheduleCard | SportsTicketCard | SportsTicketBundleCard | SportsOddsCard | SportsEspnDashboard | SportsResearchTableBlock
  | CanvasSpec | FlowSimulationSpec | VisualIntelligenceSpec | ScaleFormSpec | SmartFormSpec | SmartLibrarySpec | SpreadsheetSpec
  | SpreadsheetPatchSpec | SpacePatchSpec | GeoMapSpec | SceneMapSpec | DiagramSpec | StatusPillBlock | AgentLineBlock
  | AdaptiveAppProposalSpec | AdaptiveFormProposalSpec | AdaptiveWorkspaceProposalSpec | AdaptiveFieldResultSpec

export type GenerativeUiSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'ui'; block: GenerativeUiBlock }
  | { kind: 'notice'; text: string; localeKey?: 'flow.invalidPreview' | 'flow.incompletePreview' }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isText = (value: unknown, max = MAX_SHORT_TEXT): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max

const optionalText = (value: unknown, max = MAX_SHORT_TEXT): value is string | undefined =>
  value === undefined || isText(value, max)

const isStatus = (value: unknown): value is Status | undefined =>
  value === undefined || value === 'positive' || value === 'neutral' || value === 'warning' || value === 'negative' || value === 'info'

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every(key => keys.includes(key))

const isEventSide = (value: unknown): value is EventSide => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['label', 'meta', 'symbol'])) return false
  return isText(value.label) && optionalText(value.meta) && optionalText(value.symbol, 12)
}

const validateEventCard = (value: Record<string, unknown>): value is EventCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props, ['title', 'subtitle', 'badge', 'left', 'center', 'right', 'footer'])) return false
  const props = value.props
  if (!isRecord(props.center) || !hasOnlyKeys(props.center, ['eyebrow', 'value', 'detail'])) return false
  return isText(props.title)
    && optionalText(props.subtitle)
    && optionalText(props.badge, 48)
    && isEventSide(props.left)
    && isText(props.center.value)
    && optionalText(props.center.eyebrow, 64)
    && optionalText(props.center.detail)
    && isEventSide(props.right)
    && optionalText(props.footer, MAX_TEXT)
}

const validateMetricCard = (value: Record<string, unknown>): value is MetricCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props, ['title', 'subtitle', 'items'])) return false
  const { title, subtitle, items } = value.props
  return isText(title)
    && optionalText(subtitle)
    && Array.isArray(items)
    && items.length > 0
    && items.length <= 6
    && items.every(item => isRecord(item)
      && hasOnlyKeys(item, ['label', 'value', 'detail', 'status'])
      && isText(item.label)
      && isText(item.value)
      && optionalText(item.detail)
      && isStatus(item.status))
}

const validateComparison = (value: Record<string, unknown>): value is ComparisonCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props, ['title', 'subtitle', 'columns', 'rows'])) return false
  const { title, subtitle, columns, rows } = value.props
  return isText(title)
    && optionalText(subtitle)
    && Array.isArray(columns)
    && columns.length >= 2
    && columns.length <= 5
    && columns.every(column => isText(column))
    && Array.isArray(rows)
    && rows.length > 0
    && rows.length <= 12
    && rows.every(row => isRecord(row)
      && hasOnlyKeys(row, ['label', 'values'])
      && isText(row.label)
      && Array.isArray(row.values)
      && row.values.length === columns.length
      && row.values.every(cell => isText(cell, MAX_TEXT)))
}

const validateTimeline = (value: Record<string, unknown>): value is TimelineCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props, ['title', 'subtitle', 'items'])) return false
  const { title, subtitle, items } = value.props
  return isText(title)
    && optionalText(subtitle)
    && Array.isArray(items)
    && items.length > 0
    && items.length <= 12
    && items.every(item => isRecord(item)
      && hasOnlyKeys(item, ['title', 'description', 'time', 'status'])
      && isText(item.title)
      && optionalText(item.description, MAX_TEXT)
      && optionalText(item.time)
      && isStatus(item.status))
}

const validateSmartCard = (value: Record<string, unknown>): value is SmartCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props, ['title', 'subtitle', 'badge', 'description', 'fields', 'footer'])) return false
  const { title, subtitle, badge, description, fields, footer } = value.props
  return isText(title)
    && optionalText(subtitle)
    && optionalText(badge, 48)
    && optionalText(description, MAX_TEXT)
    && (fields === undefined || (Array.isArray(fields)
      && fields.length <= 12
      && fields.every(field => isRecord(field)
        && hasOnlyKeys(field, ['label', 'value'])
        && isText(field.label)
        && isText(field.value, MAX_TEXT))))
    && optionalText(footer, MAX_TEXT)
}

/** Remove provider branding from on-screen labels; source values remain unchanged for internal checks. */
const sportsDisplayText=(value:string):string=>{
  if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/u.test(value)){
    const date=new Date(value)
    if(Number.isFinite(date.getTime()))return new Intl.DateTimeFormat('es-DO',{
      dateStyle:'medium',timeStyle:'short',timeZone:'America/Santo_Domingo',
    }).format(date)
  }
  const result=value.replace(/^ESPN\s*[·:]\s*ENG\.1$/iu,'Premier League · Inglaterra')
    .replace(/\bENG\.1\b/giu,'Premier League')
    .replace(/\bESPN\b/giu,'').replace(/\bUSA\.1\b/giu,'MLS')
    .replace(/\s*·\s*·/gu,' · ').replace(/^[\s·:/•-]+|[\s·:/•-]+$/gu,'').trim()
  return result||'Resumen deportivo'
}
const trustedPortrait = (value: unknown): value is string | undefined => {
  if (value === undefined) return true
  if (typeof value !== 'string' || value.length > 500) return false
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password
    && ['a.espncdn.com','img.mlbstatic.com','www.mlbstatic.com'].includes(u.hostname) } catch { return false }
}
const sportsSide = (value: unknown): value is SportsSide => isRecord(value)
  && hasOnlyKeys(value, ['label','score','logo','meta'])
  && isText(value.label) && optionalText(value.score,32) && optionalText(value.meta)
  && trustedPortrait(value.logo)
const sportsPlayer = (v:unknown):v is SportsPlayer => isRecord(v)
  && hasOnlyKeys(v,['name','role','image','stats','id']) && isText(v.name)
  && optionalText(v.role,60) && optionalText(v.stats,240) && trustedPortrait(v.image)
  && (v.id===undefined || typeof v.id==='number'&&Number.isSafeInteger(v.id))
const sportsPitcher = (v:unknown):v is SportsPitcher => isRecord(v)
  && hasOnlyKeys(v,['team','name','id','image','stats','probable'])
  && isText(v.team) && isText(v.name) && typeof v.probable==='boolean'
  && optionalText(v.stats,240) && trustedPortrait(v.image)
  && (v.id===undefined || typeof v.id==='number'&&Number.isSafeInteger(v.id))
const sportsLineup = (v:unknown):v is SportsLineup => isRecord(v)
  && hasOnlyKeys(v,['team','confirmed','players']) && isText(v.team)
  && typeof v.confirmed==='boolean' && Array.isArray(v.players)
  && v.players.length<=12 && v.players.every(sportsPlayer)
const sportsBullpen = (v:unknown):v is SportsBullpen => isRecord(v)
  && hasOnlyKeys(v,['team','pitchers','note']) && isText(v.team)
  && isText(v.note,320) && Array.isArray(v.pitchers)
  && v.pitchers.length<=8 && v.pitchers.every(sportsPlayer)
const sportsResearch = (v:unknown):v is SportsResearch => isRecord(v)
  && hasOnlyKeys(v,['favorite','method','source','evidence'])
  && isText(v.favorite) && isText(v.method,450) && isText(v.source,250)
  && Array.isArray(v.evidence) && v.evidence.length<=5 && v.evidence.every(x=>isText(x,250))

/** Validate every field of an ESPN template, including portrait origin and limits. */
const espnArticleLink=(value:unknown):value is string|undefined=>{
  if(value===undefined)return true
  if(!isText(value,500))return false
  try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&
    ['www.espn.com','espn.com'].includes(u.hostname)&&u.pathname.length>1
  }catch{return false}
}
const sportsEspnDashboard=(v:Record<string,unknown>):v is SportsEspnDashboard=>{
  if(!isRecord(v.props)||!hasOnlyKeys(v.props,
    ['view','title','subtitle','source','checkedAt','image','sections','note']))return false
  const p=v.props
  return ['team','player','event','standings','news','leaders','search'].includes(String(p.view))
    && isText(p.title,300) && isText(p.subtitle,500) && isText(p.source,320)
    && isText(p.checkedAt,50) && trustedPortrait(p.image) && isText(p.note,1200)
    // Detailed investigations can contain many evidence sections. Previously
    // 9+ sections caused the ENTIRE verified card to vanish without notice.
    // Keep a hard total-item budget and validate every child to stay safe.
    && Array.isArray(p.sections) && p.sections.length>=1 && p.sections.length<=24
    && p.sections.reduce((total,s)=>total+(isRecord(s)&&Array.isArray(s.items)?
      s.items.length:0),0)<=450
    && p.sections.every(s=>isRecord(s) && hasOnlyKeys(s,['heading','kind','items'])
      && isText(s.heading,300) && ['metrics','list','articles'].includes(String(s.kind))
      // Empty sections may legitimately mean no live games or missing evidence.
      && Array.isArray(s.items) && s.items.length<=30
      && s.items.every(x=>isRecord(x)&&hasOnlyKeys(x,['label','value','detail','image','href','action'])
        && isText(x.label,400) && optionalText(x.value,1000) && optionalText(x.detail,1000)
        && trustedPortrait(x.image) && espnArticleLink(x.href)
        && (x.action===undefined||(isRecord(x.action)&&hasOnlyKeys(x.action,['label','prompt'])
          && isText(x.action.label,80)&&isText(x.action.prompt,400)))))
}

/** Validate source-only progressive tables without accepting HTML or remote trackers. */
const sportsResearchTable=(value:Record<string,unknown>):value is SportsResearchTableBlock=>{
  if(!isRecord(value.props)||!hasOnlyKeys(value.props,[
    'sport','league','eventId','stage','title','checkedAt','source','note',
    'home','away','rows','missing']))return false
  const p=value.props
  const side=(v:unknown)=>isRecord(v)&&hasOnlyKeys(v,['name','logo'])&&
    isText(v.name,145)&&trustedPortrait(v.logo)
  const webLink=(v:unknown)=>v===undefined||safeSportsLink(v)
  return isText(p.sport,40)&&isText(p.league,90)&&isText(p.eventId,40)&&
    ['teams','rosters','availability','context','news','odds'].includes(String(p.stage))&&
    isText(p.title,260)&&isText(p.checkedAt,50)&&
    isText(p.source,230)&&isText(p.note,900)&&side(p.home)&&side(p.away)&&
    Array.isArray(p.rows)&&p.rows.length>0&&p.rows.length<=64&&
    p.rows.every(row=>isRecord(row)&&
      hasOnlyKeys(row,['label','home','away','note','url','homeImage','awayImage','state'])&&
      isText(row.label,155)&&isText(row.home,400)&&isText(row.away,400)&&
      optionalText(row.note,450)&&webLink(row.url)&&
      trustedPortrait(row.homeImage)&&trustedPortrait(row.awayImage)&&
      (row.state===undefined||['verified','reported','pending','indexed'].includes(String(row.state))))&&
    Array.isArray(p.missing)&&p.missing.length<=18&&
    p.missing.every(row=>isText(row,240))
}

const sportsOdds = (v:Record<string,unknown>):v is SportsOddsCard => {
  if(!isRecord(v.props)||!hasOnlyKeys(v.props,['title','source','subtitle','rows','note']))return false
  const p=v.props
  return isText(p.title) && isText(p.source,250) && optionalText(p.subtitle,220)
    && isText(p.note,1000) && Array.isArray(p.rows) && p.rows.length>=1 && p.rows.length<=12
    && p.rows.every(x=>isRecord(x)&&hasOnlyKeys(x,['event','market','selection','bookmaker','price','point'])
      && isText(x.event) && isText(x.market,50) && isText(x.selection)
      && isText(x.bookmaker) && isText(x.price,35) && optionalText(x.point,35))
}
const sportsGame = (value: Record<string, unknown>): value is SportsGameCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props,
    ['title','subtitle','status','when','venue','home','away','source','highlights','note','askPrompt','pitchers','lineups','bullpen','sport','league','providerLeague','eventDate','phase','country','eventId','broadcast','research','favorite','periods','trackedBets'])) return false
  const p = value.props
  return isText(p.title) && optionalText(p.subtitle) && optionalText(p.status,60)
    && isText(p.when) && optionalText(p.venue) && sportsSide(p.home) && sportsSide(p.away)
    && isText(p.source,320) && optionalText(p.note,MAX_TEXT) && optionalText(p.askPrompt,400)
    && optionalText(p.sport,60) && optionalText(p.league,100) && optionalText(p.providerLeague,80)
    && optionalText(p.eventDate,12) && (p.phase===undefined || ['pre','in','post'].includes(String(p.phase)))
    && optionalText(p.country,100)
    && optionalText(p.eventId,50) && optionalText(p.broadcast,150) && optionalText(p.favorite,170)
    && (p.trackedBets===undefined || Array.isArray(p.trackedBets) && p.trackedBets.length<=12 && p.trackedBets.every(validTrackedPick))
    && (p.research===undefined || sportsResearch(p.research))
    && (p.periods===undefined || Array.isArray(p.periods) && p.periods.length<=12 && p.periods.every(x=>isRecord(x)
      && hasOnlyKeys(x,['label','away','home']) && isText(x.label,30) && isText(x.away,30) && isText(x.home,30)))
    && (p.pitchers===undefined || Array.isArray(p.pitchers) && p.pitchers.length<=4 && p.pitchers.every(sportsPitcher))
    && (p.lineups===undefined || Array.isArray(p.lineups) && p.lineups.length<=2 && p.lineups.every(sportsLineup))
    && (p.bullpen===undefined || Array.isArray(p.bullpen) && p.bullpen.length<=2 && p.bullpen.every(sportsBullpen))
    && (p.highlights === undefined || Array.isArray(p.highlights) && p.highlights.length <= 8
      && p.highlights.every(x => isRecord(x) && hasOnlyKeys(x,['label','value','image','detail'])
        && isText(x.label,70) && isText(x.value,180) && trustedPortrait(x.image) && optionalText(x.detail,240)))
}
const sportsSchedule = (value:Record<string,unknown>):value is SportsScheduleCard => {
  if(!isRecord(value.props)||!hasOnlyKeys(value.props,
    ['title','date','sport','league','providerLeague','source','total','events','note']))return false
  const p=value.props
  return isText(p.title) && isText(p.date,45) && isText(p.source,320)
    && optionalText(p.sport,60) && optionalText(p.league,100) && optionalText(p.providerLeague,80) && optionalText(p.note,MAX_TEXT)
    && typeof p.total==='number' && Number.isInteger(p.total) && p.total>=1 && p.total<=500
    && Array.isArray(p.events) && p.events.length>=2 && p.events.length<=25 && p.events.length<=p.total
    && p.events.every(x=>isRecord(x) && hasOnlyKeys(x,
      ['eventId','when','status','phase','venue','away','home','featured','favorite','askPrompt','trackedBets'])
      && optionalText(x.eventId,50) && isText(x.when,80) && optionalText(x.status,60)
      && (x.phase===undefined || ['pre','in','post'].includes(String(x.phase)))
      && optionalText(x.venue,180) && sportsSide(x.away) && sportsSide(x.home)
      && optionalText(x.featured,150) && optionalText(x.favorite,170)
      && optionalText(x.askPrompt,400)
       && (x.trackedBets===undefined || Array.isArray(x.trackedBets) && x.trackedBets.length<=12 && x.trackedBets.every(validTrackedPick)))
}

/** Strict, bounded contract for narrative media and evidence from sports tools. */
const safeSportsLink=(v:unknown):v is string=>{
  if(typeof v!=='string'||v.length>700)return false
  try{
    const u=new URL(v)
    return u.protocol==='https:'&&!u.username&&!u.password&&u.hostname.includes('.')
  }catch{return false}
}
const nullableSportsLink=(v:unknown)=>v===null||safeSportsLink(v)
const boundedSportsText=(v:unknown,n=300)=>typeof v==='string'&&v.length<=n
const nullableSportsText=(v:unknown,n=300)=>v===null||boundedSportsText(v,n)
const sportsTicketNarrative=(v:unknown):v is SportsTicketNarrative=>{
  if(!isRecord(v)||!hasOnlyKeys(v,['eventId','selected','title','status',
    'selectionWhy','favorable','contradictions','specialistEvidence','criticalPending','researchSteps',
    'news','globalNews','externalOpinions','externalModel','venue',
    'directOpponentHistory','referee','weather','imagery','percentage','sources',
    'explanationForChat']))return false
  if(!['documented','conditional'].includes(String(v.status))||
    !isText(v.eventId,60)||!isText(v.selected,200)||!isText(v.title,240)||
    !isText(v.selectionWhy,1200)||!isText(v.explanationForChat,10_000))return false
  const texts=(x:unknown,n:number)=>Array.isArray(x)&&x.length<=12&&
    x.every(y=>boundedSportsText(y,n))
  if(!texts(v.favorable,450)||!texts(v.contradictions,450))return false
  if(v.researchSteps!==undefined&&(!Array.isArray(v.researchSteps)||
    v.researchSteps.length>25||!v.researchSteps.every(x=>isRecord(x)&&
      hasOnlyKeys(x,['key','title','critical','state','detail','sources','group'])&&
      boundedSportsText(x.key,50)&&boundedSportsText(x.title,180)&&
      typeof x.critical==='boolean'&&
      ['verified','partial','missing','conflict','stale'].includes(String(x.state))&&
      boundedSportsText(x.detail,240)&&
      (x.group===undefined||x.group==='universal'||x.group==='specialist')&&
      (x.sources===undefined||(Array.isArray(x.sources)&&x.sources.length<=5&&
        x.sources.every(y=>boundedSportsText(y,150)))))))return false
  if(!Array.isArray(v.news)||v.news.length>6||!v.news.every(x=>isRecord(x)&&
    hasOnlyKeys(x,['headline','publishedAt','publisher','articleUrl','imageUrl'])&&
    isText(x.headline,200)&&boundedSportsText(x.publisher,80)&&
    nullableSportsText(x.publishedAt,48)&&nullableSportsLink(x.articleUrl)&&
    (x.imageUrl===null||trustedPortrait(x.imageUrl))))return false
  if(!Array.isArray(v.globalNews)||v.globalNews.length>4||!v.globalNews.every(x=>
    isRecord(x)&&hasOnlyKeys(x,['publisher','headline','indexedAt','articleUrl','status'])&&
    boundedSportsText(x.publisher,90)&&isText(x.headline,200)&&
    nullableSportsText(x.indexedAt,48)&&safeSportsLink(x.articleUrl)&&
    x.status==='indexed-only'))return false
  if(!Array.isArray(v.externalOpinions)||v.externalOpinions.length>8||
    !v.externalOpinions.every(x=>isRecord(x)&&hasOnlyKeys(x,
      ['publisher','headline','publishedAt','discoveryUrl','status'])&&
      isText(x.publisher,80)&&isText(x.headline,200)&&
      nullableSportsText(x.publishedAt,48)&&safeSportsLink(x.discoveryUrl)&&
      x.status==='indexed-headline-only'))return false
  const venue=v.venue,history=v.directOpponentHistory,ref=v.referee,
    weather=v.weather,media=v.imagery,percent=v.percentage,model=v.externalModel
  const tally=(n:unknown)=>typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=10
  if(!isRecord(venue)||!isRecord(history)||!isRecord(ref)||
    !isRecord(weather)||!isRecord(media)||!isRecord(percent)||!isRecord(model))return false
  if(!nullableSportsText(venue.name,140)||!nullableSportsText(venue.city,110)||
    !['verified','not-verified'].includes(String(venue.venueSplit))||
    !tally(venue.games)||!tally(venue.wins)||!tally(venue.losses)||
    !['verified','not-verified'].includes(String(history.status))||
    !boundedSportsText(history.note,360)||!tally(history.games)||
    !tally(history.wins)||!tally(history.losses))return false
  if(!Array.isArray(ref.names)||ref.names.length>6||
    !ref.names.every(x=>isText(x,110))||ref.bias!=='not-assessed'||
    !boundedSportsText(ref.note,400))return false
  if(!['verified','unavailable','not-applicable'].includes(String(weather.status))||
    !boundedSportsText(weather.description,300)||!nullableSportsText(weather.source,85)||
    !nullableSportsText(media.attribution,100)||!nullableSportsLink(media.articleUrl)||
    !(media.imageUrl===null||trustedPortrait(media.imageUrl)))return false
  if(!(percent.value===null||typeof percent.value==='number'&&
      Number.isFinite(percent.value)&&percent.value>=0&&percent.value<=100)||
    !['exploratory-recent-form','market-no-vig','unavailable'].includes(String(percent.kind))||
    !boundedSportsText(percent.warning,300))return false
  if(!boundedSportsText(model.provider,60)||
    !['support','contradiction','unavailable'].includes(String(model.status))||
    !nullableSportsText(model.selection,120)||
    !(model.modelProbabilityPercent===null||
      typeof model.modelProbabilityPercent==='number'&&
      Number.isFinite(model.modelProbabilityPercent)&&model.modelProbabilityPercent>=0&&
      model.modelProbabilityPercent<=100)||
    !nullableSportsText(model.updatedAt,50)||!nullableSportsLink(model.sourceUrl))return false
  return Array.isArray(v.sources)&&v.sources.length<=16&&v.sources.every(x=>
    isRecord(x)&&hasOnlyKeys(x,['name','status','url'])&&isText(x.name,180)&&
    ['verified','partial','missing'].includes(String(x.status))&&nullableSportsLink(x.url))
}

/** Validate backend ticket evidence, never erase it just to make a card render.
 * The top-level/leg allowlists still reject arbitrary UI markup and attributes.
 */
const ticketCount=(v:unknown,max=1_000_000)=>typeof v==='number'&&
  Number.isInteger(v)&&v>=0&&v<=max
const ticketAudit=(v:unknown):boolean=>{
  if(!isRecord(v)||!hasOnlyKeys(v,['discoveredEvents','eligibleLeagues',
    'researchedLeagues','candidatesEvaluated','rejectedForEvidence',
    'shortlistedCandidates','leaguesNotResearched','scanCoverage',
    'researchErrors','fixtureSample']))return false
  const nums=['discoveredEvents','eligibleLeagues','researchedLeagues',
    'candidatesEvaluated','rejectedForEvidence','shortlistedCandidates',
    'leaguesNotResearched']
  if(!nums.every(k=>ticketCount(v[k])))return false
  if(!Array.isArray(v.scanCoverage)||v.scanCoverage.length>500||
     !Array.isArray(v.researchErrors)||v.researchErrors.length>500||
     !Array.isArray(v.fixtureSample)||v.fixtureSample.length>80)return false
  const coverage=(x:unknown)=>isRecord(x)&&hasOnlyKeys(x,['sport','league',
    'status','futureEvents','rawEvents','pregameOnDate','failedPartitions','reason'])&&
    boundedSportsText(x.sport,45)&&boundedSportsText(x.league,90)&&
    boundedSportsText(x.status,50)&&boundedSportsText(x.reason,300)&&
    ['futureEvents','rawEvents','pregameOnDate','failedPartitions'].every(k=>ticketCount(x[k]))
  const error=(x:unknown)=>isRecord(x)&&hasOnlyKeys(x,['sport','league','reason'])&&
    boundedSportsText(x.sport,45)&&boundedSportsText(x.league,90)&&
    boundedSportsText(x.reason,300)
  const fixture=(x:unknown)=>isRecord(x)&&hasOnlyKeys(x,
    ['eventId','sport','league','home','away','kickoff'])&&
    boundedSportsText(x.eventId,40)&&boundedSportsText(x.sport,45)&&
    boundedSportsText(x.league,90)&&boundedSportsText(x.home,120)&&
    boundedSportsText(x.away,120)&&boundedSportsText(x.kickoff,50)
  return v.scanCoverage.every(coverage)&&v.researchErrors.every(error)&&
    v.fixtureSample.every(fixture)
}
const ticketDataCounts=(v:unknown)=>isRecord(v)&&hasOnlyKeys(v,[
  'eventsFound','quotedLegs','researchedLegs','candidateLegs',
  'conditionalLegs','approvedForBetting'])&&
  ['eventsFound','quotedLegs','researchedLegs','candidateLegs',
    'conditionalLegs','approvedForBetting'].every(k=>ticketCount(v[k]))
const ticketPreview=(v:unknown)=>Array.isArray(v)&&v.length<=12&&v.every(x=>
  isRecord(x)&&hasOnlyKeys(x,['eventId','sport','league','home','away','kickoff',
    'attempted','options','notes'])&&
  ['eventId','sport','league','home','away','kickoff'].every(k=>
    boundedSportsText(x[k],180))&&typeof x.attempted==='boolean'&&
  Array.isArray(x.options)&&x.options.length<=6&&x.options.every(q=>
    isRecord(q)&&hasOnlyKeys(q,['bookmaker','selection','market','price',
      'observedAt','updatedAt'])&&
    boundedSportsText(q.bookmaker,100)&&boundedSportsText(q.selection,130)&&
    boundedSportsText(q.market,60)&&typeof q.price==='number'&&
    Number.isFinite(q.price)&&q.price>1&&q.price<1000&&
    nullableSportsText(q.observedAt,60)&&nullableSportsText(q.updatedAt,60))&&
  Array.isArray(x.notes)&&x.notes.length<=5&&x.notes.every(t=>
    boundedSportsText(t,300)))

/** Strictly validate the read-only daily research board attached to a ticket. */
const ticketResearchBoard=(v:unknown):boolean=>{
  if(!isRecord(v)||!hasOnlyKeys(v,['requestedLegs','slots','selectedCandidates',
    'researchOnly','missingFixtures','coverageComplete','status','note']))return false
  if(!ticketCount(v.requestedLegs,12)||!ticketCount(v.selectedCandidates,12)||
    !ticketCount(v.researchOnly,12)||!ticketCount(v.missingFixtures,12)||
    typeof v.coverageComplete!=='boolean'||
    !['research-board-full','insufficient-fixtures'].includes(String(v.status))||
    !boundedSportsText(v.note,1500)||!Array.isArray(v.slots)||v.slots.length>12)return false
  return v.slots.every(x=>isRecord(x)&&hasOnlyKeys(x,['eventId','sport','league',
    'home','away','kickoff','state','choice','selection','verifiedFixture',
    'quoted','approvedForBetting','explanation'])&&
    ['eventId','sport','league','home','away','kickoff','explanation'].every(k=>
      boundedSportsText(x[k],700))&&
    ['candidate','investigate'].includes(String(x.state))&&
    (x.choice===null||x.choice==='home'||x.choice==='away')&&
    nullableSportsText(x.selection,140)&&x.verifiedFixture===true&&
    x.quoted===false&&x.approvedForBetting===false)
}
/** Only source-attributed, selected outcomes may appear as priced individual lines. */
const ticketIndividualQuotes=(v:unknown):boolean=>Array.isArray(v)&&v.length<=12&&
  v.every(x=>isRecord(x)&&hasOnlyKeys(x,['eventId','selection','price','bookmaker',
    'source','observedAt','status'])&&
    nullableSportsText(x.eventId,30)&&nullableSportsText(x.selection,130)&&
    nullableSportsText(x.price,35)&&nullableSportsText(x.bookmaker,100)&&
    nullableSportsText(x.source,200)&&nullableSportsText(x.observedAt,55)&&
    ['unpriced','espn-observed','provider-observed'].includes(String(x.status)))

const sportsTicket = (value: Record<string, unknown>): value is SportsTicketCard => {
  if (!isRecord(value.props) || !hasOnlyKeys(value.props,
    ['title','subtitle','source','legs','requestedLegs','combinedOdds','stake','grossReturn','note','askPrompt','ticketReference',
      'cloudFollowUp','modelAudit','marketRisk','decisionAudit','chatNarrative','narrativeInstruction','specialistChecks',
      'reviewedBeforeSelection','removedConflicts','discoveryAudit','dataCounts',
      'pricePreview','pricePreviewOffers','pricePreviewEvents',
      'dailyResearchBoard','individualQuotes',
      'presentationStatus'])) return false
  const p = value.props
  if(p.discoveryAudit!==undefined&&!ticketAudit(p.discoveryAudit))return false
  if(p.dataCounts!==undefined&&!ticketDataCounts(p.dataCounts))return false
  if(p.dailyResearchBoard!==undefined&&!ticketResearchBoard(p.dailyResearchBoard))return false
  if(p.individualQuotes!==undefined&&!ticketIndividualQuotes(p.individualQuotes))return false
  if(p.pricePreview!==undefined&&!ticketPreview(p.pricePreview))return false
  if(p.pricePreviewOffers!==undefined&&!ticketCount(p.pricePreviewOffers))return false
  if(p.pricePreviewEvents!==undefined&&!ticketCount(p.pricePreviewEvents))return false
  if(p.presentationStatus!==undefined&&p.presentationStatus!=='final-research'&&
    p.presentationStatus!=='research-selection')return false
  return isText(p.title) && optionalText(p.subtitle) && isText(p.source,320)
    && isText(p.combinedOdds,40) && optionalText(p.ticketReference,25)
    && (p.ticketReference===undefined||/^[a-zA-Z0-9-]{1,25}$/u.test(p.ticketReference))
    && optionalText(p.stake,50)
    && optionalText(p.grossReturn,50) && isText(p.note,5000)
    && optionalText(p.askPrompt,700)
    && (p.narrativeInstruction===undefined||optionalText(p.narrativeInstruction,900))
    && (p.chatNarrative===undefined||(Array.isArray(p.chatNarrative)&&p.chatNarrative.length<=12&&
      p.chatNarrative.every(sportsTicketNarrative)))
    && (p.requestedLegs===undefined ||
      (typeof p.requestedLegs==='number'&&Number.isInteger(p.requestedLegs)&&p.requestedLegs>=1&&p.requestedLegs<=(p.ticketReference?12:6)))
    && Array.isArray(p.legs) && (p.requestedLegs===undefined||p.legs.length<=Number(p.requestedLegs))
    && (p.legs.length >= 1 || (p.requestedLegs!==undefined
      && p.combinedOdds==='No disponible' && /TICKET INCOMPLETO/u.test(String(p.note))))
    && p.legs.length <= 12 && p.legs.every(x => isRecord(x)
      && hasOnlyKeys(x,['event','selection','price','bookmaker','when','image','sport','country','league','market','player','rationale',
        'homeLogo','awayLogo','homeTeam','awayTeam','eventId','eventDate','providerLeague','trackedBet',
        'narrative','legWinProbabilityPercent','legProbabilitySource','legProbabilityWarning','marketNoVigPercent',
        'bookmakerBreakEvenPct',
        'decisionVerdict',
        'marketRiskTier','decisionReview','specialistResearch','researchStatus','pendingEvidence',
        'preliminaryEvidenceTier','referenceOdds','webOddsResearch','oddsReferenceNote','displayStatus','riskNotes',
        'quoteStatus','quoteSource','quoteSelection','quoteMarket','quoteEventId',
        'quoteObservedAt','bookmakerUpdatedAt','quoteAcceptedByBookmaker'])
      && isText(x.event) && isText(x.selection) && isText(x.price,32)
      && isText(x.bookmaker) && optionalText(x.when) && trustedPortrait(x.image)
      && trustedPortrait(x.homeLogo) && trustedPortrait(x.awayLogo)
      && optionalText(x.homeTeam,100) && optionalText(x.awayTeam,100)
      && optionalText(x.sport,60) && optionalText(x.country,100) && optionalText(x.league,100)
       && optionalText(x.eventId,20) && optionalText(x.eventDate,10) && optionalText(x.providerLeague,80)
       && (x.trackedBet===undefined||(p.ticketReference!==undefined&&validTrackedPick(x.trackedBet)
         && x.trackedBet.receipt===p.ticketReference
         && typeof x.sport==='string' && /^[a-z][a-z-]{1,35}$/u.test(x.sport)
         && typeof x.providerLeague==='string' && /^[a-z0-9][a-z0-9._-]{0,79}$/u.test(x.providerLeague)
         && typeof x.eventDate==='string' && /^\d{4}-\d{2}-\d{2}$/u.test(x.eventDate)
         && typeof x.eventId==='string' && /^\d{1,20}$/u.test(x.eventId)
         && !!x.homeTeam && !!x.awayTeam))
       && optionalText(x.market,70) && optionalText(x.player,140) && optionalText(x.rationale,480)
       && (x.narrative===undefined||sportsTicketNarrative(x.narrative))
       && (x.legWinProbabilityPercent===undefined||x.legWinProbabilityPercent===null||
         typeof x.legWinProbabilityPercent==='number'&&Number.isFinite(x.legWinProbabilityPercent)&&
         x.legWinProbabilityPercent>=0&&x.legWinProbabilityPercent<=100)
       && (x.marketNoVigPercent===undefined||x.marketNoVigPercent===null||
         typeof x.marketNoVigPercent==='number'&&Number.isFinite(x.marketNoVigPercent)&&
         x.marketNoVigPercent>=0&&x.marketNoVigPercent<=100)
       && (x.bookmakerBreakEvenPct===undefined||
         typeof x.bookmakerBreakEvenPct==='number'&&Number.isFinite(x.bookmakerBreakEvenPct)&&
         x.bookmakerBreakEvenPct>=0&&x.bookmakerBreakEvenPct<=100)
       && (x.decisionVerdict===undefined||
         ['hold','exclude','caution','candidate'].includes(String(x.decisionVerdict)))
       && optionalText(x.legProbabilitySource,90)&&optionalText(x.researchStatus,50)
       && (x.referenceOdds===undefined||(isRecord(x.referenceOdds)&&
         hasOnlyKeys(x.referenceOdds,['bookmaker','price','reason','source','nonCotizable'])&&
         boundedSportsText(x.referenceOdds.bookmaker,120)&&
         typeof x.referenceOdds.price==='number'&&
         Number.isFinite(x.referenceOdds.price)&&x.referenceOdds.price>1&&
         x.referenceOdds.price<1000&&boundedSportsText(x.referenceOdds.reason,70)&&
         (x.referenceOdds.source===undefined||boundedSportsText(x.referenceOdds.source,40))&&
         x.referenceOdds.nonCotizable===true))
       && optionalText(x.oddsReferenceNote,500)
       && (x.quoteStatus===undefined||['unpriced','espn-observed','provider-observed'].includes(String(x.quoteStatus)))
       && optionalText(x.quoteSource,200)&&optionalText(x.quoteSelection,140)
       && optionalText(x.quoteMarket,70)&&optionalText(x.quoteEventId,24)
       && (x.quoteObservedAt===undefined||nullableSportsText(x.quoteObservedAt,55))
       && (x.bookmakerUpdatedAt===undefined||nullableSportsText(x.bookmakerUpdatedAt,55))
       && (x.quoteAcceptedByBookmaker===undefined||x.quoteAcceptedByBookmaker===false)
       && (x.displayStatus===undefined||x.displayStatus==='research-selection')
       && (x.riskNotes===undefined||Array.isArray(x.riskNotes)&&
         x.riskNotes.length<=8&&x.riskNotes.every(y=>isText(y,260)))
       && (x.webOddsResearch===undefined||(Array.isArray(x.webOddsResearch)&&
         x.webOddsResearch.length<=12&&x.webOddsResearch.every(y=>isRecord(y)&&
           ['ESPN','Oddschecker','ScoresAndOdds'].includes(String(y.provider))&&
           safeSportsLink(y.url)&&boundedSportsText(y.status,70)&&
           boundedSportsText(y.pageObservedAt,50)&&
           y.quoteUpdatedAt===null&&y.bookmakerVerified===false&&
           Array.isArray(y.referenceMoneylines)&&y.referenceMoneylines.length<=6)))
       && (x.pendingEvidence===undefined||Array.isArray(x.pendingEvidence)&&
         x.pendingEvidence.length<=8&&x.pendingEvidence.every(y=>isText(y,260))))
}

function sportsTicketBundle(value: Record<string,unknown>): value is SportsTicketBundleCard{
  if(!isRecord(value.props)||!hasOnlyKeys(value.props,['title','source','tickets']))return false
  const p=value.props
  return isText(p.title,160)&&isText(p.source,320)&&Array.isArray(p.tickets)
    &&p.tickets.length>0&&p.tickets.length<=5&&p.tickets.every(x=>
    isRecord(x)&&typeof x.ticketReference==='string'
      &&sportsTicket({ component:'sports_ticket_card',version:1,props:x }))
    &&new Set(p.tickets.map(x=>x.ticketReference)).size===p.tickets.length
}
export function parseGenerativeUiBlock(value: unknown): GenerativeUiBlock | null {
  if (!isRecord(value)
    || !hasOnlyKeys(value, ['component', 'version', 'props'])
    || value.version !== 1
    || typeof value.component !== 'string') return null

  switch (value.component) {
    case 'sports_research_table': return sportsResearchTable(value) ? value : null
    case 'sports_espn_dashboard': return sportsEspnDashboard(value) ? value : null
    case 'sports_game_card': return sportsGame(value) ? value : null
    case 'sports_schedule_card': return sportsSchedule(value) ? value : null
    case 'sports_ticket_card': return sportsTicket(value) ? value : null
    case 'sports_ticket_bundle_card': return sportsTicketBundle(value) ? value : null
    case 'sports_odds_card': return sportsOdds(value) ? value : null
    case 'event_card': return validateEventCard(value) ? value : null
    case 'metric_card': return validateMetricCard(value) ? value : null
    case 'comparison': return validateComparison(value) ? value : null
    case 'timeline': return validateTimeline(value) ? value : null
    case 'smart_card': return validateSmartCard(value) ? value : null
    case 'flow_simulation': return parseFlowSimulationSpec(value)
    case 'ui_canvas': return parseCanvasSpec(value)
    case 'visual_intelligence': return parseVisualIntelligence(value)
    case 'scale_form': return parseScaleForm(value)
    case 'smart_form': return parseSmartForm(value)
    case 'smart_form_library': return parseSmartLibrary(value)
    case 'adaptive_app': return parseAdaptiveAppProposal(value)
    case 'adaptive_form': return parseAdaptiveFormProposal(value)
    case 'adaptive_control': return parseAdaptiveWorkspaceProposal(value)
    case 'adaptive_field_result': return parseAdaptiveFieldResult(value)
    case 'spreadsheet': return parseSpreadsheet(value)
    case 'spreadsheet_patch': return parseSpreadsheetPatch(value)
    case 'space_patch': return parseSpacePatch(value)
    case 'geo_map': return parseGeoMapSpec(value)
    case 'scene_map': return parseSceneMapSpec(value)
    case 'diagram': return parseDiagramSpec(value)
    case 'status_pill':
      return isRecord(value.props) && hasOnlyKeys(value.props, ['label','tone'])
        && isText(value.props.label, 100)
        && (value.props.tone === undefined || supportedTones.includes(value.props.tone as PhoenixStatusTone))
        ? value as StatusPillBlock : null
    case 'agent_line':
      return isRecord(value.props) && hasOnlyKeys(value.props, ['name','role','message','icon'])
        && isText(value.props.name, 80) && isText(value.props.role, 100)
        && isText(value.props.message, 1200)
        && (value.props.icon === undefined || isPhoenixUiIconName(value.props.icon))
        ? value as AgentLineBlock : null
    default: return null
  }
}

function appendMarkdown(segments: GenerativeUiSegment[], text: string): void {
  if (text.length === 0) return
  const previous = segments.at(-1)
  if (previous?.kind === 'markdown') previous.text += text
  else segments.push({ kind: 'markdown', text })
}

/** Bound serialized Flow previews before parsing untrusted fenced JSON. */
function parseGenerativeUiSource(source: string, marker = flowJsonMarker(source)): GenerativeUiBlock | null {
  if (marker === 'duplicate' || marker === 'partial') return null
  if (marker === 'flow' && !withinFlowPreviewBudget(source)) return null
  // All existing non-Flow components retain their own established limits.
  return parseGenerativeUiBlock(JSON.parse(source))
}

interface OpenMarkupFence { readonly index: number; readonly bodyStart: number; readonly marker: string; readonly label: string }
/** Track real Markdown fences so Flow examples inside code stay literal. */
function openMarkupFence(text: string): OpenMarkupFence | undefined {
  let opening: OpenMarkupFence | undefined
  for (const match of text.matchAll(/^[ \t]*(`{3,}|~{3,})([^\r\n]*)\r?(?:\n|$)/gm)) {
    const marker = match[1] ?? ''
    const label = (match[2] ?? '').trim().toLowerCase()
    if (opening) {
      if (!label && marker[0] === opening.marker[0] && marker.length >= opening.marker.length) opening = undefined
    } else {
      const index = match.index ?? 0
      opening = { index, bodyStart: index + match[0].length, marker, label }
    }
  }
  return opening
}

/** Recognize a still-open Flow fence with the same case/space rules as the
 * completed fence. Do not mistake nested examples inside ordinary code for
 * machine UI. An ambiguous component prefix is hidden only while streaming. */
function pendingFlowFence(text: string, streaming: boolean): { index: number; body: string; marker: FlowJsonMarker } | undefined {
  const opening = openMarkupFence(text)
  if (!opening || opening.marker !== '```' || opening.label !== 'json' && opening.label !== 'generative-ui') return undefined
  const body = text.slice(opening.bodyStart)
  const marker = flowJsonMarker(body)
  if (marker === 'none' || marker === 'ambiguous' && !streaming) return undefined
  return { index: opening.index, body, marker }
}

function flowNotice(incomplete: boolean): GenerativeUiSegment {
  const localeKey = incomplete ? 'flow.incompletePreview' : 'flow.invalidPreview'
  return { kind: 'notice', localeKey, text: es[localeKey] }
}

type SplitGenerativeUiOptions = {
  streaming?: boolean
}

/**
 * Split assistant prose into ordinary Markdown and validated declarative UI.
 * Invalid or unsupported blocks remain literal Markdown, so malformed model
 * output never disappears and never gains executable authority. While a reply
 * is streaming, an unfinished generative-ui fence stays hidden until complete.
 */
export function splitGenerativeUiText(
  text: string,
  options: SplitGenerativeUiOptions = {},
): GenerativeUiSegment[] {
  const segments: GenerativeUiSegment[] = []
  const fence = /```[ \t]*(?:generative-ui|json)[ \t]*\r?\n([\s\S]*?)```/gi
  let cursor = 0
  let rendered = 0

  for (const match of text.matchAll(fence)) {
    const index = match.index ?? 0
    const raw = match[0]
    const body = match[1]
    let parsed: GenerativeUiBlock | null = null
    const flowMarker = body === undefined ? 'none' : flowJsonMarker(body)
    if (flowMarker !== 'none' && (text[index - 1] === '`' || openMarkupFence(text.slice(0, index)) !== undefined)) continue
    appendMarkdown(segments, text.slice(cursor, index))
    if (rendered < MAX_UI_BLOCKS && body !== undefined) {
      try {
        parsed = parseGenerativeUiSource(body, flowMarker)
      } catch {
        parsed = null
      }
    }
    if (parsed === null) {
      if (flowMarker !== 'none' && flowMarker !== 'ambiguous') segments.push(flowNotice(flowMarker === 'partial'))
      else if (/"component"\s*:\s*"(?:sports_game_card|sports_schedule_card|sports_ticket_card|sports_ticket_bundle_card)"/.test(body ?? ''))
        segments.push({ kind: 'notice', text: 'La tarjeta deportiva no pudo validarse. Kira debe consultar de nuevo el evento y entregar los datos verificados.' })
      else if (/"component"\s*:\s*"(?:spreadsheet|spreadsheet_patch)"/.test(body ?? ''))
        segments.push({ kind:'notice',text:'La hoja NO se modificó: la operación recibida no cumple el formato del editor. Kira debe emitir spreadsheet_patch con la revisión actual, filas completas y valores válidos.' })
      else if (/"component"\s*:\s*"(?:visual_intelligence|ui_canvas|scale_form|smart_form|smart_form_library|adaptive_app|adaptive_form|adaptive_control|adaptive_field_result|spreadsheet|spreadsheet_patch|space_patch|geo_map|scene_map|diagram|status_pill|agent_line|smart_card|metric_card|event_card|comparison|timeline|sports_espn_dashboard|sports_game_card|sports_schedule_card|sports_ticket_card|sports_ticket_bundle_card|sports_odds_card)"/.test(body ?? ''))
        segments.push({ kind: 'notice', text: 'Esta interfaz no pudo mostrarse. Pide a Kira que la actualice.' })
      else appendMarkdown(segments, raw)
    }
    else {
      segments.push({ kind: 'ui', block: parsed })
      rendered += 1
    }
    cursor = index + raw.length
  }

  let tail = text.slice(cursor)
  const flowPending = pendingFlowFence(tail, options.streaming === true)
  if (flowPending) {
    appendMarkdown(segments, tail.slice(0, flowPending.index))
    if (options.streaming !== true) {
      let block: GenerativeUiBlock | null = null
      if (rendered < MAX_UI_BLOCKS) {
        try { block = parseGenerativeUiSource(flowPending.body, flowPending.marker) } catch { /* invalid Flow */ }
      }
      if (block) segments.push({ kind: 'ui', block })
      else segments.push(flowNotice(flowPending.marker === 'partial'))
    }
    tail = ''
  }
  if (options.streaming === true) {
    const lastJsonFence = tail.lastIndexOf('```json')
    const relevantJson = lastJsonFence >= 0 && new RegExp(legacyComponentMarker).test(tail.slice(lastJsonFence))
      ? lastJsonFence : -1
    const unfinishedFence = Math.max(tail.lastIndexOf('```generative-ui'), relevantJson)
    if (unfinishedFence >= 0) tail = tail.slice(0, unfinishedFence)
  }
  if (options.streaming !== true) {
    // A complete JSON object may arrive without its final Markdown delimiter.
    // Recover only schema-valid UI; incomplete machine text is never a success.
    const unfinished = /\x60{3}[ \t]*generative-ui[ \t]*\r?\n([\s\S]*)$/i.exec(tail)
    if (unfinished?.index !== undefined) {
      appendMarkdown(segments, tail.slice(0, unfinished.index))
      let block: GenerativeUiBlock | null = null
      if (rendered < MAX_UI_BLOCKS) {
        try { block = parseGenerativeUiSource(unfinished[1] ?? '') } catch { /* invalid UI */ }
      }
      if (block) segments.push({ kind: 'ui', block })
      else segments.push({ kind: 'notice', text: 'La interfaz llegó incompleta. Pide a Kira que la actualice.' })
      tail = ''
    }
  }
  appendMarkdown(segments, tail)

  const normalized = expandRawCanvases(segments, options.streaming === true)
  if (normalized.length > 0) return normalized
  // An unfinished bare JSON canvas is intentionally consumed by
  // expandRawCanvases; do not resurrect it as Markdown while streaming.
  return options.streaming === true ? [] : [{ kind: 'markdown', text }]
}

/**
 * Models often emit raw JSON rather than the special fenced format. Accept a
 * bounded, balanced top-level canvas object at the start of a line, even with
 * introductory or following prose. Do not interpret generic JSON as UI.
 */
function expandRawCanvases(segments: GenerativeUiSegment[], streaming: boolean): GenerativeUiSegment[] {
  const result: GenerativeUiSegment[] = []
  let count = segments.filter(segment => segment.kind === 'ui').length
  for (const segment of segments) {
    if (segment.kind !== 'markdown' || !segment.text.includes('{') || segment.text.includes('```')) {
      result.push(segment)
      continue
    }
    const source = segment.text
    const startPattern = new RegExp(String.raw`^[ \t]*\{\s*${legacyComponentMarker}`, 'gm')
    const starts = new Map<number, FlowJsonMarker>()
    for (const match of source.matchAll(startPattern)) {
      const start = (match.index ?? 0) + (match[0]?.indexOf('{') ?? 0)
      starts.set(start, 'none')
    }
    // The existing raw form starts with the component property. Recognize
    // encoded or partial Flow markers without scanning arbitrary JSON trees.
    for (const match of source.matchAll(/^[ \t]*\{/gm)) {
      const start = (match.index ?? 0) + (match[0]?.indexOf('{') ?? 0)
      const marker = flowJsonMarker(source.slice(start, start + 256))
      if (marker !== 'none' && (marker !== 'ambiguous' || streaming)) starts.set(start, marker)
    }
    let cursor = 0
    for (const [start, marker] of [...starts.entries()].sort(([a], [b]) => a - b)) {
      // The cap limits native renders, not machine-text suppression. Preserve
      // legacy over-cap blocks, but consume recognized Flow even at the cap.
      if (count >= MAX_UI_BLOCKS && marker === 'none') continue
      if (start < cursor) continue
      let nesting = 0
      let stringMode = false
      let escaped = false
      let end = -1
      for (let i = start; i < source.length && i - start <= 100_000; i++) {
        const ch = source[i]
        if (stringMode) {
          if (escaped) escaped = false
          else if (ch === '\\') escaped = true
          else if (ch === '"') stringMode = false
        } else if (ch === '"') stringMode = true
        else if (ch === '{') nesting += 1
        else if (ch === '}') {
          nesting -= 1
          if (nesting === 0) { end = i + 1; break }
        }
      }
      appendMarkdown(result, source.slice(cursor, start))
      if (end === -1 && streaming) {
        cursor = source.length // hide unfinished machine representation
        break
      }
      if (end === -1) {
        result.push(marker === 'none'
          ? { kind: 'notice', text: 'La interfaz llegó incompleta. Pide a Kira que la actualice.' } : flowNotice(true))
        cursor = source.length
        break
      }
      let block: GenerativeUiBlock | null = null
      if (count < MAX_UI_BLOCKS) {
        try { block = parseGenerativeUiSource(source.slice(start, end)) } catch { /* invalid UI */ }
      }
      if (block === null)
        result.push(marker === 'none'
          ? { kind: 'notice', text: 'Esta interfaz no pudo mostrarse. Pide a Kira que la actualice.' } : flowNotice(false))
      else {
        result.push({ kind: 'ui', block })
        count += 1
      }
      cursor = end
    }
    appendMarkdown(result, source.slice(cursor))
  }
  return result
}

/** Inline sport emblem, not a team/league logo or an external image. */
/** Isolated stateful calculation: real observed quotes, not a posted wager.
 * Handles partial typing without silently changing the stake.
 */
function SportsTicketCalculator({ combinedOdds,initialStake }:{ combinedOdds:string;initialStake?:string }){
  const inputId=useId()
  const [amount,setAmount]=useState(initialStake??'100')
  const decimal=Number(combinedOdds)
  const value=Number(amount.replace(',','.'))
  const valid=amount.trim()!==''&&Number.isFinite(value)&&value>=0&&value<=1_000_000
  const available=Number.isFinite(decimal)&&decimal>1&&decimal<=1e12
  const money=(n:number)=>new Intl.NumberFormat('es-DO',{
    style:'currency',currency:'DOP',minimumFractionDigits:2,maximumFractionDigits:2,
  }).format(n)
  const returnValue=valid&&available?Math.round(value*decimal*100)/100:null
  const profit=returnValue===null?null:Math.round((returnValue-value)*100)/100
  return <section className={css.sportsStakeCalculator} aria-label="Calculadora del ticket">
    <label htmlFor={inputId}>Importe de apuesta (RD$)</label>
    <input id={inputId} type="number" inputMode="decimal"
      step="0.01" min="0" max="1000000" value={amount}
      onChange={(e)=>{ setAmount(e.target.value) }} aria-invalid={!valid}/>
    <div className={css.sportsTicketTotal} aria-live="polite">
      <div><small>Cuota combinada observada</small><strong>{available?combinedOdds:'Sin cotizar'}</strong></div>
      <div><small>Retorno bruto potencial</small><strong>{returnValue===null?'No calculable':money(returnValue)}</strong></div>
      <div><small>Ganancia neta potencial</small><strong>{profit===null?'No calculable':money(profit)}</strong></div>
    </div>
    <small>Recalcula al instante · incluye el importe apostado en el retorno bruto.
      No confirma aceptación, pago ni disponibilidad actual de la cuota.</small>
  </section>
}
/** Auto-link structured Kira forecasts, not fabricated receipts. */
function SportsForecastAutoRegistration({ legs }:{ legs:SportsTicketCard['props']['legs'] }):ReactNode{
  useEffect(()=>{importSportsForecast(legs)},[legs])
  return null
}
const ticketSportEmblem=(groupHeading:string):string=>{
  const sport=groupHeading.split(' · ')[0]?.toLocaleLowerCase('es')??''
  if(sport.includes('americano'))return '🏈'
  if(sport.includes('fútbol')||sport.includes('futbol')||sport.includes('soccer'))return '⚽'
  if(sport.includes('baloncesto')||sport.includes('basketball'))return '🏀'
  if(sport.includes('béisbol')||sport.includes('beisbol')||sport.includes('baseball'))return '⚾'
  if(sport.includes('hockey'))return '🏒'
  if(sport.includes('tenis')||sport.includes('tennis'))return '🎾'
  return '🏆'
}
const SportsPortrait = ({ label,logo,variant }:{ label:string;logo?:string|undefined;variant?:'player' }) => (
  <span className={variant==='player'?`${css.sportsPortrait} ${css.sportsPortraitPlayer}`:css.sportsPortrait}>
    <span>{label.slice(0,2).toUpperCase()}</span>
    {logo && <img src={logo} alt={label} loading="lazy" referrerPolicy="no-referrer"
      onError={(event)=>{event.currentTarget.style.display='none'}}/>}
  </span>
)
const SportsLineups = ({ lineups }:{ lineups:SportsLineup[] }) => {
  const [selected,setSelected]=useState(0)
  const lineup=lineups[selected]
  if(!lineup)return null
  return <section className={css.sportsDetailSection} aria-label="Alineaciones MLB">
    <h4>Alineaciones</h4>
    <div className={css.sportsTabs} role="group" aria-label="Seleccionar equipo">
      {lineups.map((side,i)=><button key={side.team} type="button"
        aria-pressed={selected===i} onClick={()=>{ setSelected(i) }}>{side.team}</button>)}
    </div>
    {!lineup.confirmed&&<p className={css.sportsNote}>Alineación pendiente de confirmación: solo jugadores publicados por MLB.</p>}
    {lineup.players.length>0?<div className={css.sportsTableScroll}><table className={css.sportsTable}>
      <thead><tr><th scope="col">Bateador</th><th scope="col">Pos.</th><th scope="col">Temporada</th></tr></thead>
      <tbody>{lineup.players.map((p,i)=><tr key={p.id??i}>
        <th scope="row"><span className={css.sportsPlayerName}>
          {p.image&&<SportsPortrait label={p.name} logo={p.image} variant="player"/>}
          {i+1}. {p.name}</span></th><td>{p.role??'—'}</td>
        <td>{p.stats??'Pendiente'}</td>
      </tr>)}</tbody></table></div>:<p className={css.sportsNote}>MLB todavía no publicó la alineación oficial.</p>}
  </section>
}
const SportsBullpen = ({ bullpen }:{ bullpen:SportsBullpen[] }) => (
  <section className={css.sportsDetailSection} aria-label="Bullpen MLB">
    <h4>Bullpen y cuerpo de lanzadores</h4>
    <div className={css.sportsBulpenGrid}>{bullpen.map((b,i)=><div key={i} className={css.sportsBullpenTeam}>
      <strong>{b.team}</strong>{b.pitchers.length?b.pitchers.map((p,j)=>
        <div className={css.sportsPitcherRow} key={p.id??j}>
          <SportsPortrait label={p.name} logo={p.image} variant="player"/>
          <span><b>{p.name}</b><small>{p.stats??'Estadísticas no disponibles'}</small></span>
        </div>):<p className={css.sportsNote}>Sin datos de bullpen verificables.</p>}
      <p className={css.sportsNote}>{b.note}</p>
    </div>)}</div>
  </section>
)

const Initial = ({ label, symbol }: EventSide) => (
  <span className={css.symbol} aria-hidden="true">{(symbol ?? label.slice(0, 2)).toUpperCase()}</span>
)

type HeaderProps = {
  title: string
  subtitle?: string | undefined
  badge?: string | undefined
  visualIcon?: boolean | undefined
}

/** Only show an icon when a label or verified status gives it a real meaning. */
const SemanticIcon = ({ text, status, size = 16 }: {
  text: string
  status?: Status | undefined
  size?: number | undefined
}): ReactNode => {
  const name = choosePhoenixUiIcon(text, status)
  return name === 'info' ? null
    : <PhoenixUiIcon name={name} size={size} label={text} tone={choosePhoenixUiTone(text, status)} />
}
const Header = ({ title, subtitle, badge, visualIcon = false }: HeaderProps) => (
  <header className={css.header}>
    <div className={css.headerTitleGroup}>
      {visualIcon && <SemanticIcon text={title} size={20}/>}
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
    </div>
    {badge && <span className={css.badge}>{badge}</span>}
  </header>
)

const statusClass = (status: Status | undefined): string =>
  status === undefined ? '' : (css[status] ?? '')


function SportsTicketResearchNarrative({ value,index }:{ value:SportsTicketNarrative;index:number }):ReactNode{
  const label=value.percentage.kind==='market-no-vig'?'Implícita del mercado (sin margen)':
    value.percentage.kind==='exploratory-recent-form'?'Exploratoria (no calibrada)':'Sin estimación'
  const photo=value.news.find(x=>x.imageUrl!==null&&x.articleUrl!==null)
  return <section className={css.sportsTicketNarrative} aria-label={'Investigación de pata '+(index+1)}>
    <div className={css.sportsTicketNarrativeTop}>
      <strong>¿Por qué esta selección?</strong>
      <span>{value.status==='documented'?'Expediente documentado':'Análisis condicional'}</span>
    </div>
    <p className={css.sportsTicketNarrativeWhy}>{value.selectionWhy}</p>
    {value.favorable.length>0&&<div className={css.sportsTicketNarrativeEvidence}>
      <strong>A favor de esta elección</strong>
      <ul>{value.favorable.slice(0,4).map((item,i)=><li key={i}>{item}</li>)}</ul>
    </div>}
    {value.contradictions.length>0&&<div className={css.sportsTicketNarrativeRisks}>
      <strong>Riesgos y datos por confirmar</strong>
      <ul>{value.contradictions.slice(0,5).map((x,i)=><li key={i}>{x}</li>)}</ul>
    </div>}
    {value.sources.some(s=>s.url!==null&&s.status!=='missing')&&
      <nav className={css.sportsTicketNarrativeSources} aria-label="Fuentes de esta selección">
        <strong>Fuentes comprobables</strong>
        {value.sources.filter(s=>s.url!==null&&s.status!=='missing').slice(0,3)
          .map((source,i)=><a key={i} href={source.url??undefined}
            target="_blank" rel="noopener noreferrer">{source.name}</a>)}
      </nav>}
    <details className={css.sportsTicketNarrativeMore}>
      <summary>Checklist de investigación · {(value.researchSteps??[]).filter(x=>
        x.state==='verified').length}/{value.researchSteps?.length??0} pasos verificados</summary>
      {value.researchSteps?.length?<ul>{value.researchSteps.map((step,i)=>
        <li key={step.key+'-'+i}>
          <strong>{step.state==='verified'?'✓':step.state==='partial'?'◐':
            step.state==='conflict'?'!':step.state==='stale'?'↻':'○'}
          {' '}{step.key} · {step.title}</strong> · {step.state==='verified'?'Dato comprobado':
            step.state==='partial'?'Dato parcial':step.state==='conflict'?'Contradictorio':
              step.state==='stale'?'Obsoleto':'Dato no obtenido'}
          {' '}· {step.detail}
          {step.sources?.length?<small> · Fuentes previstas: {step.sources.join(' → ')}</small>:null}
        </li>)}</ul>:<p>No se recibió un checklist detallado para esta pata.
          PHOENIX debe obtener y mostrar datos, no darla por investigada sin evidencia.</p>}
    </details>
    <div className={css.sportsTicketNarrativeMeasures}>
      <div><small>Probabilidad individual</small>
        <strong>{value.percentage.value===null?'Sin dato':value.percentage.value.toFixed(1)+'%'}</strong>
        <span>{label}</span></div>
      <div><small>Ante este rival</small>
        <strong>{value.directOpponentHistory.games?
          value.directOpponentHistory.wins+'V · '+value.directOpponentHistory.losses+'D':'Sin muestra'}</strong>
        <span>{value.directOpponentHistory.games} encuentro(s) observados</span></div>
      <div><small>En el estadio</small>
        <strong>{value.venue.games?value.venue.wins+'V · '+value.venue.losses+'D':'No verificado'}</strong>
        <span>{value.venue.name??'Sede por confirmar'}</span></div>
    </div>
    <p className={css.sportsTicketNarrativeCaution}>{value.percentage.warning}</p>
    <div className={css.sportsTicketNarrativeContext}>
      <p><strong>Clima:</strong> {value.weather.description}</p>
      <p><strong>Árbitros:</strong> {value.referee.names.length?value.referee.names.join(', '):
        'asignación no comprobada'} · ninguna preferencia hacia un equipo demostrada.</p>
      {value.externalModel.status!=='unavailable'&&
        <p><strong>Modelo externo:</strong> Bet Better · {value.externalModel.selection??'sin selección'} ·
          {' '}{value.externalModel.modelProbabilityPercent===null?'sin probabilidad':
            value.externalModel.modelProbabilityPercent.toFixed(1)+'%'}
          {' '}({value.externalModel.status==='support'?'coincide':'discrepa'}) ·
          {' '}<a href="https://betbetter.world" target="_blank" rel="noreferrer noopener">fuente</a>
        </p>}
    </div>
    {value.news.length>0&&<div className={css.sportsTicketNarrativeNews}>
      <strong>Noticias vinculadas</strong>
      {photo?.imageUrl&&photo.articleUrl&&<a href={photo.articleUrl}
        target="_blank" rel="noopener noreferrer" className={css.sportsTicketNarrativePhoto}>
        <img src={photo.imageUrl} loading="lazy" referrerPolicy="no-referrer"
          alt={'Imagen editorial de '+photo.publisher}/>
        <small>Imagen de {photo.publisher} · abrir noticia original</small>
      </a>}
      {value.news.slice(0,3).map((item,i)=><p key={i}>
        {item.articleUrl?<a href={item.articleUrl} target="_blank" rel="noopener noreferrer">
          {item.headline}</a>:<span>{item.headline}</span>}
        <small>{' '}· {item.publisher} · {item.publishedAt?
          item.publishedAt.slice(0,16).replace('T',' ')+ ' UTC':'fecha no comprobada'}</small>
      </p>)}
      <small>Titular y fotografía no confirman lesiones, alineaciones ni pronósticos.</small>
    </div>}
    {(value.globalNews.length>0||value.externalOpinions.length>0)&&
      <details className={css.sportsTicketNarrativeMore}>
        <summary>Prensa internacional y opiniones externas</summary>
        {value.globalNews.map((item,i)=><p key={'g'+i}><a href={item.articleUrl}
          target="_blank" rel="noopener noreferrer">{item.headline}</a>
        {' '}· {item.publisher} · indexado {item.indexedAt?.slice(0,10)??'sin hora'}
        </p>)}
        {value.externalOpinions.map((item,i)=><p key={'e'+i}><a href={item.discoveryUrl}
          target="_blank" rel="noopener noreferrer">{item.headline}</a>
        {' '}· {item.publisher} · titular indexado, no pronóstico verificado.
        </p>)}
      </details>}
    {value.sources.length>0&&<details className={css.sportsTicketNarrativeMore}>
      <summary>Fuentes y trazabilidad ({value.sources.length})</summary>
      <ul>{value.sources.map((source,i)=><li key={i}>
        {source.url?<a href={source.url} target="_blank" rel="noopener noreferrer">
          {source.name}</a>:source.name}
        {' '}· {source.status==='verified'?'verificado':
          source.status==='partial'?'parcial':'sin dato'}
      </li>)}</ul>
    </details>}
  </section>
}

export function GenerativeUi({ block, onAction, conversationId, allowArtifactAuto=false, allowArtifactOpen=false, t }: { block: GenerativeUiBlock; onAction?: CanvasAction | undefined; conversationId?: string; allowArtifactAuto?:boolean; allowArtifactOpen?:boolean; t?: ChatViewSlotProps['t'] | undefined }): ReactNode {
  switch (block.component) {
    case 'flow_simulation': return <FlowSimulation key={JSON.stringify([block.props.definition,block.props.inputs])} spec={block} t={t} />
    case 'ui_canvas': return <GenerativeCanvas spec={block} onAction={onAction} />
    case 'visual_intelligence': return <VisualDeliveryBoundary key={block.props.id} spec={block}>
      <VisualIntelligence spec={block} onAction={onAction} conversationId={conversationId} />
    </VisualDeliveryBoundary>
    case 'scale_form': {
      const resolved=resolveGeneratedAssessment(block)
      return <ScaleForm spec={resolved.spec} onAction={onAction}
        verified={resolved.verified} restoredFromCatalog={resolved.replaced} />
    }
    case 'smart_form': return <SmartFormWorkspace initial={block} onAction={onAction} />
    case 'smart_form_library': return <SmartFormWorkspace title={block.props.title} onAction={onAction} />
    case 'adaptive_app': return <AdaptiveAppProposal spec={block} onAction={onAction} />
    case 'adaptive_form': return <AdaptiveFormProposal spec={block} />
    case 'adaptive_control': return <AdaptiveWorkspaceProposal spec={block} />
    case 'adaptive_field_result': return <AdaptiveFieldResultProposal spec={block} />
    case 'spreadsheet': return <SpreadsheetSurface key={(conversationId??'local-preview')+':'+block.props.id} spec={block} conversationId={conversationId} onAction={onAction} autoOpen={allowArtifactOpen}/>
    case 'spreadsheet_patch': return <SpreadsheetPatch spec={block} conversationId={conversationId} allowAuto={allowArtifactAuto}/>
    case 'space_patch': return <SpaceArtifactPatch spec={block}/>
    case 'geo_map': return <GeoMap key={(conversationId ?? block.props.conversationId ?? 'ephemeral') + ':' + block.props.id} spec={block} onAction={onAction} {...(conversationId === undefined ? {} : { conversationId })} />
    case 'scene_map': return <SceneMap key={(conversationId ?? 'ephemeral') + ':' + block.props.id} spec={block} onAction={onAction} />
    case 'diagram': return <DiagramSurface key={(conversationId ?? 'ephemeral') + ':' + block.props.id} spec={block} onAction={onAction} />
    case 'status_pill': return <PhoenixStatusPill label={block.props.label} {...block.props.tone === undefined ? {} : { tone: block.props.tone }} />
    case 'agent_line': return <PhoenixAgentLine {...block.props} />
    case 'sports_espn_dashboard': {
      const p=block.props
      if(p.view==='news'){
        const articles=p.sections.flatMap(section=>section.kind==='articles'?section.items:[])
        return <SportsNewsPanel title={sportsDisplayText(p.title)} articles={articles} onAction={onAction}/>
      }
      const matchSection=p.view==='event'?
        p.sections.find(section=>/Encuentro|participantes|marcador/iu.test(section.heading)):undefined
      const insightSections=p.view==='event'?p.sections
        .filter(section=>section!==matchSection):[]
      // Some investigation tools give the validated home/away logos on the
      // form rows, not in a separate "participants" section.
      const participants=(matchSection?.items.filter(item=>item.image)??[])
        .concat(p.view==='event'?p.sections.flatMap(s=>s.items.filter(item=>item.image)):[])
        .filter((item,index,all)=>all.findIndex(x=>x.label===item.label)===index).slice(0,2)
      const winSection=insightSections.find(section=>
        /estimaci[oó]n|proyecci[oó]n|probabilidad|victoria/iu.test(section.heading)
        && section.items.some(item=>/%/u.test(item.value??'')))
      const marketProbability=winSection&&/mercado/iu.test(winSection.heading)
      const winItems=winSection?.items.filter(item=>/%/u.test(item.value??''))
        .slice(0,3).map(item=>({ ...item,label:
          (marketProbability?'Implícita mercado · ':'Prob. ganar · ')+item.label }))??[]
      // Never hide the opposite side of a valid odds pair in the expanded
      // section while promoting just one single price to the top-level card.
      const oddsSection=insightSections.find(section=>/Cuotas completas|Cuotas y mercados/iu.test(section.heading))
      const oddsItems=oddsSection?.items.slice(0,1).map(item=>({ ...item,
        label:'Cuotas · '+item.label }))??[]
      const formSection=insightSections.find(section=>/Forma reciente|Estadísticas verificadas/iu.test(section.heading))
      const formItems=formSection?.items.filter(item=>!participants.some(p=>p.label===item.label))
        .slice(0,1).map(item=>({ ...item,label:'Forma · '+item.label }))??[]
      const preview=p.view==='event'?
        [...participants,...winItems,...oddsItems,...formItems].slice(0,7):
        p.sections.flatMap(section=>section.items).slice(0,2)
      return <section className={css.sportsCard+' '+css.sportsCompactPanel}
        data-generative-ui="sports_espn_dashboard" aria-label={sportsDisplayText(p.title)}>
        <header className={css.sportsHeadline}>
          <div><span className={css.sportsKicker}>PHOENIX · {p.view==='event'?'PARTIDO':'INTELIGENCIA DEPORTIVA'}</span>
            <h3>{sportsDisplayText(p.title)}</h3><p>{sportsDisplayText(p.subtitle)}</p></div>
          {p.image&&<SportsPortrait label={sportsDisplayText(p.title)} logo={p.image} {...(p.view==='player'?{ variant:'player' as const }:{})}/>}
        </header>
        <div className={css.sportsEspnPreview}>
          {preview.map((item,i)=><div key={i} className={css.sportsEspnPreviewRow}>
            {item.image&&<SportsPortrait label={item.label} logo={item.image}/>}
            <span><strong>{sportsDisplayText(item.label)}</strong>
              {item.detail&&<small>{sportsDisplayText(item.detail)}</small>}</span>
            {item.value&&<b>{p.view==='event'&&item.value==='home'?'Local':
              p.view==='event'&&item.value==='away'?'Visitante':sportsDisplayText(item.value)}</b>}
          </div>)}
        </div>
        <details className={css.sportsExtra}>
          <summary>Ver estadísticas y contenido</summary>
          <div className={css.sportsEspnSections}>
            {p.sections.map((section,i)=><section key={i} className={css.sportsEspnSection} aria-label={section.heading}>
              <h4>{sportsDisplayText(section.heading)}</h4>
              {section.kind==='metrics'?<dl className={css.sportsEspnMetrics}>
                {section.items.map((item,n)=><div key={n}>
                  <dt>{sportsDisplayText(item.label)}</dt><dd>{item.value?sportsDisplayText(item.value):'—'}</dd>
                  {item.detail&&<small>{sportsDisplayText(item.detail)}</small>}
                </div>)}
              </dl>:<div className={section.kind==='articles'?css.sportsEspnArticles:css.sportsEspnList}>
                {section.items.map((item,n)=><article key={n} className={css.sportsEspnRow}>
                  {item.image&&<SportsPortrait label={item.label} logo={item.image}/>}
                  <div><strong>{sportsDisplayText(item.label)}</strong>
                    {item.value&&<span>{sportsDisplayText(item.value)}</span>}
                    {item.detail&&<small>{sportsDisplayText(item.detail)}</small>}
                    {item.href&&<a href={item.href} target="_blank" rel="noopener noreferrer" className={css.sportsEspnNewsLink}>Leer noticia</a>}
                    {item.action&&onAction&&<button type="button" className={css.sportsSlateAction}
                      onClick={()=>{if(item.action)onAction(item.action.prompt,'draft')}}>{item.action.label}</button>}
                  </div>
                </article>)}
              </div>}
            </section>)}
          </div>
          <p className={css.sportsNote}>{sportsDisplayText(p.note)}</p>
        </details>
        <footer className={css.sportsSourceBar}>
          <small>Consulta · {new Date(p.checkedAt).toLocaleString('es-DO')}</small>
        </footer>
      </section>
    }
    case 'sports_schedule_card': {
      const p=block.props
      const sportNames:Record<string,string>={ basketball:'BALONCESTO',football:'FÚTBOL AMERICANO',baseball:'BÉISBOL',soccer:'FÚTBOL',hockey:'HOCKEY',tennis:'TENIS',cricket:'CRÍQUET',golf:'GOLF',mma:'ARTES MARCIALES',racing:'AUTOMOVILISMO' }
      const sportName=sportNames[p.sport??'']??p.sport?.toLocaleUpperCase('es')??'DEPORTES'
      return <SportsLiveProvider sport={p.sport} league={p.providerLeague??p.league} date={p.date}>
        {(get,meta)=><section className={css.sportsSlate} data-generative-ui="sports_schedule_card"
          aria-label={p.title}>
          <header className={css.sportsSlateHeader}>
            <div><span className={css.sportsKicker}>PHOENIX / {sportName} · {p.league?.toLocaleUpperCase('es')??'CARTELERA'}</span>
              <h3>{p.league?`${p.league} · ${sportsDisplayText(p.title)}`:sportsDisplayText(p.title)}</h3><small>{sportName} · {p.date}</small></div>
            <span className={css.sportsSlateCount}>{p.events.length} {p.events.length===1?'juego':'juegos'}</span>
          </header>
          <div className={css.sportsSlateGrid}>{p.events.map((e,i)=>{
            const live=get(e)
            const phase=live?.phase??e.phase
            const hasStarted=phase==='in'||phase==='post'
            const unknown=(name:string)=>!name.trim()||/^(?:sin confirmar|por confirmar|tbd|tba|unknown|sin definir)$/iu.test(name.trim())
            const pending=unknown(e.away.label)||unknown(e.home.label)
            const away={ ...e.away,...(hasStarted&&live?.awayScore!==undefined?{ score:live.awayScore }:{}) }
            const home={ ...e.home,...(hasStarted&&live?.homeScore!==undefined?{ score:live.homeScore }:{}) }
            return <article key={e.eventId??i} className={`${css.sportsSlateEvent} ${pending?css.sportsSlatePending:''}`}>
              <div className={css.sportsSlateMeta}>
                <strong>{e.when}</strong><span className={css.sportsSlatePhase}>{pending?'Participantes pendientes':phase==='pre'?'No iniciado':phase==='in'?'● En vivo':phase==='post'?'Finalizado':live?.status??e.status??'Estado sin confirmar'}</span>
              </div>
              {pending?<p className={css.sportsSlateUnknown}>
                Participantes pendientes de confirmar. No se muestra marcador ni análisis sin un encuentro verificado.
              </p>
                :<SportsMarkedMatch away={away} home={home} hasStarted={hasStarted}
                  favorite={e.favorite} trackedBets={e.trackedBets} sport={p.sport}
                  league={p.providerLeague??p.league} date={p.date}
                  eventId={e.eventId} game={live} meta={meta} pendingLabel="VS · Sin iniciar"/>}
              {!pending&&<SportsLiveFacts game={live} meta={meta} sport={p.sport} compact/>}
              {!pending&&<details className={css.sportsExtra}><summary>Detalles del juego</summary>
                {e.venue&&<small className={css.sportsSlateVenue}>⌖ {e.venue}</small>}
                {e.featured&&<small className={css.sportsSlateFeatured}>{e.featured}</small>}
                <small className={css.sportsSlateFavorite}>{e.favorite?`★ Favorito analítico · ${e.favorite}`:'☆ Favorito sin verificar'}</small>
                <SportsGameCenter sport={p.sport} league={p.providerLeague??p.league}
                  eventId={live?.id??e.eventId} phase={live?.phase??e.phase} game={live}/>
              </details>}
              {!pending&&e.askPrompt&&onAction&&<button className={css.sportsSlateAction}
                type="button" onClick={()=>{if(e.askPrompt)onAction(e.askPrompt,'draft')}}>
                Ver análisis del encuentro ›
              </button>}
            </article>})}</div>
          <footer className={css.sportsSourceBar}><SportsLiveStamp meta={meta}/><small>Actualización variable</small></footer>
        </section>}
      </SportsLiveProvider>
    }
    case 'sports_game_card': {
      const p=block.props
      return <SportsLiveProvider sport={p.sport} league={p.providerLeague??p.league} date={p.eventDate}>
        {(get,meta)=>{
          const live=get(p)
          const hasStarted=(live?.phase??p.phase)==='in'||(live?.phase??p.phase)==='post'
          const periods=live?.periods?.length?live.periods:p.periods
          return <section className={css.sportsCard+' '+css.sportsGameCompact} data-generative-ui="sports_game_card"
            aria-label={sportsDisplayText(p.title)}>
            <header className={css.sportsHeadline}>
              <div><span className={css.sportsKicker}>{sportsDisplayText(
                [p.league??p.sport?.toUpperCase()??'DEPORTES',p.country].filter(Boolean).join(' · '))}</span>
              <h3 className={css.sportsGameTitleSr}>{sportsDisplayText(p.title)}</h3></div>
              {(live?.status??p.status)&&<span className={css.sportsStatus}>{live?.status??p.status}</span>}
            </header>
            <small className={css.sportsGameWhen}>◷ {p.when}</small>
            <SportsMarkedMatch
              away={{ ...p.away,...(hasStarted&&live?.awayScore!==undefined?{ score:live.awayScore }:{}) }}
              home={{ ...p.home,...(hasStarted&&live?.homeScore!==undefined?{ score:live.homeScore }:{}) }}
              hasStarted={hasStarted} favorite={p.favorite??p.research?.favorite}
              trackedBets={p.trackedBets} sport={p.sport} league={p.providerLeague??p.league}
              date={p.eventDate} eventId={p.eventId} game={live} meta={meta}/>
            {periods?.length?<div className={css.sportsGamePeriodStrip} aria-label="Marcador por períodos">
              {periods.slice(-4).map((period,i)=><span key={i}>{period.label}: {period.away}–{period.home}</span>)}
            </div>:null}
            <SportsLiveFacts game={live} meta={meta} sport={p.sport} compact/>
            <SportsWinProbability sport={p.sport} league={p.providerLeague??p.league}
              eventId={live?.id??p.eventId} competitionId={live?.competitionId}
              phase={live?.phase??p.phase} game={live}/>
            <SportsGameCenter sport={p.sport} league={p.providerLeague??p.league}
              eventId={live?.id??p.eventId} phase={live?.phase??p.phase} game={live}/>
            <details className={css.sportsExtra}><summary>Ver estadísticas y análisis</summary>
              <div className={css.sportsVenue}><span>⌖ {p.venue||'Sede sin confirmar'}</span>
                {p.broadcast&&<span>TV · {p.broadcast}</span>}</div>
              {periods?.length?<section className={css.sportsDetailSection} aria-label="Parciales del partido">
                <h4>Marcador por período</h4><div className={css.sportsTableScroll}><table className={css.sportsTable}>
                  <thead><tr><th>Equipo</th>{periods.map((period,i)=><th key={i}>{period.label}</th>)}</tr></thead>
                  <tbody><tr><th>{p.away.label}</th>{periods.map((period,i)=><td key={i}>{period.away}</td>)}</tr>
                    <tr><th>{p.home.label}</th>{periods.map((period,i)=><td key={i}>{period.home}</td>)}</tr></tbody>
                </table></div></section>:null}
              {p.pitchers?.length?<section className={css.sportsDetailSection} aria-label="Lanzadores probables">
                <h4>Abridores probables</h4>
                <div className={css.sportsStarters}>{p.pitchers.map((pitcher,i)=>
                  <div key={pitcher.id??i} className={css.sportsStarter}>
                    <SportsPortrait label={pitcher.name} logo={pitcher.image} variant="player"/>
                    <div><span>{pitcher.team}</span><strong>{pitcher.name}</strong>
                      <small>{pitcher.stats??'Estadísticas de temporada no disponibles'}</small></div>
                  </div>)}</div>
                <p className={css.sportsNote}>Probables según MLB; sujetos a cambios.</p>
              </section>:null}
              {!p.pitchers?.length&&p.highlights?.length?<dl className={css.sportsFacts}>{p.highlights.map((h,i)=>
                <div key={i}>{h.image&&<SportsPortrait label={h.value} logo={h.image}/>}
                  <dt>{h.label}</dt><dd>{h.value}</dd>{h.detail&&<small>{h.detail}</small>}</div>)}</dl>:null}
              {p.research&&<section className={css.sportsDetailSection} aria-label="Investigación de Phoenix">
                <h4>Investigación Phoenix · Tendencia</h4>
                <div className={css.sportsResearch}><strong>{p.research.favorite}</strong>
                  <p>{p.research.method}</p>
                  <ul>{p.research.evidence.map((line,i)=><li key={i}>{line}</li>)}</ul>
                  <small>Origen del análisis · {sportsDisplayText(p.research.source)}</small></div>
              </section>}
              {p.lineups?.length?<SportsLineups lineups={p.lineups}/>:null}
              {p.bullpen?.length?<SportsBullpen bullpen={p.bullpen}/>:null}
            </details>
            <footer className={css.sportsSourceBar}>
              <SportsLiveStamp meta={meta}/>
              {p.note&&<details className={css.sportsGameNotes}><summary>Notas de la fuente</summary>
                <small>{sportsDisplayText(p.note)}</small></details>}
            </footer>
          </section>}}
      </SportsLiveProvider>
    }
    case 'sports_odds_card': return <SportsOddsDisplay {...block.props} />
    case 'sports_ticket_bundle_card': {
      return <section data-generative-ui="sports_ticket_bundle_card" aria-label={block.props.title}>
        {block.props.tickets.map(ticket=><SportsTicketLiveTracker key={ticket.ticketReference} props={ticket}/>)}
      </section>
    }
    case 'sports_ticket_card': {
      const p = block.props
      const requested = p.requestedLegs ?? p.legs.length
      const incomplete = p.legs.length < requested
      const unpriced = p.combinedOdds === 'No disponible'
      const quotedLegs=p.dataCounts?.quotedLegs??(unpriced?0:p.legs.length)
      const receipt=Boolean(p.ticketReference)
      const narrativeForLeg=(leg:typeof p.legs[number])=>leg.narrative??p.chatNarrative?.find(n=>
        Boolean(leg.eventId)&&n.eventId===leg.eventId)
      const legsWithoutNarrative=p.legs.filter(leg=>!narrativeForLeg(leg))
      // Each matched dossier is rendered beside its leg. Keep only orphaned
      // narratives here so the same explanation is never shown twice.
      const unmatchedNarratives=(p.chatNarrative??[]).filter(n=>
        !p.legs.some(leg=>Boolean(leg.eventId)&&leg.eventId===n.eventId))
      if(receipt)return <SportsTicketLiveTracker props={p}/>
      // Keep only attributed competition taxonomy; do not infer unnamed leagues.
      const groups = new Map<string,typeof p.legs>()
      for (const leg of p.legs) {
        const heading=[leg.sport??'Deporte no clasificado',leg.country,leg.league].filter(Boolean).join(' · ')
        groups.set(heading,[...(groups.get(heading)??[]),leg])
      }
      return <section className={`${css.sportsCard} ${css.sportsTicketCard}`} data-generative-ui="sports_ticket_card"><ForecastTicketScope legs={p.legs}>
        <SportsForecastAutoRegistration legs={p.legs}/>
        <header className={css.sportsTicketHeading}>
          <div className={css.sportsTicketRibbon}>
            <span className={css.sportsKicker}>PHOENIX / ANÁLISIS DEPORTIVO</span>
            <span className={css.sportsStatus}>{receipt?'RECIBO APORTADO · PAGO NO CONFIRMADO':incomplete?'BORRADOR INCOMPLETO':unpriced?(quotedLegs>0?'COTIZACIÓN PARCIAL · REVISAR':'PRONÓSTICOS · SIN COTIZAR'):'COTIZACIÓN REAL · SIN ACEPTACIÓN CONFIRMADA'}</span>
          </div>
          <div className={css.sportsTicketIntro}>
            <div><h3>{sportsDisplayText(p.title)}</h3>{p.subtitle&&<p>{sportsDisplayText(p.subtitle)}</p>}</div>
            <div className={css.sportsTicketCount}><strong>{p.legs.length}<span> / {requested}</span></strong><small>PATAS</small></div>
          </div>
          <div className={css.sportsTicketProgress} role="progressbar" aria-label="Patas verificadas"
            aria-valuemin={0} aria-valuemax={requested} aria-valuenow={p.legs.length}>
            <span style={{ width:`${100*p.legs.length/requested}%` }}/>
          </div>
          <ForecastTicketSummary/>
          {incomplete&&<p className={css.sportsTicketMissing}>
            Faltan {requested-p.legs.length} selecciones por verificar. Esto no es un ticket completo.
          </p>}
          {unpriced&&!receipt&&<p className={css.sportsTicketMissing}>
            {quotedLegs} / {requested} selecciones con precio y dirección investigados;
            falta una combinada completa y verificable. Los partidos pendientes son hipótesis, no apuestas aprobadas.
          </p>}
        </header>
        <div className={css.sportsTicketGroups}>{[...groups].map(([heading,legs])=>
          <section key={heading} className={css.sportsTicketGroup} aria-label={heading}>
            <h4><span className={css.sportsTicketGroupTitle}>
              <span className={css.sportsTicketSportEmblem}>
                <SportsLeagueBadge league={legs[0]?.league} sport={legs[0]?.sport} compact/>
                <span className={css.sportsTicketSportFallback} aria-hidden="true">{ticketSportEmblem(heading)}</span>
              </span>
              <span>{heading}</span>
            </span><small>{legs.length} {legs.length===1?'pata':'patas'}</small></h4>
            <div className={css.sportsLegs}>{legs.map((leg)=>{
              const legQuoted=Number.isFinite(Number(leg.price))&&Number(leg.price)>1&&
                Number(leg.price)<1000&&leg.bookmaker!=='Sin casa confirmada'
              const narrative=narrativeForLeg(leg)
              return <article key={p.legs.indexOf(leg)} className={css.sportsLeg}>
                <span className={css.sportsTicketLegNumber}>{String(p.legs.indexOf(leg)+1).padStart(2,'0')}</span>
                <div className={css.sportsTicketLegMain}>
                  <span className={css.sportsTicketEvent}>{leg.event}{leg.when?' · '+leg.when:''}</span>
                  <div className={css.sportsTicketPick}>
                    {(leg.homeLogo||leg.awayLogo||leg.homeTeam||leg.awayTeam||leg.image)&&<span className={css.sportsTicketLogos}>
                      {(leg.awayTeam||leg.awayLogo)&&<SportsPortrait label={leg.awayTeam??'Visitante'} logo={leg.awayLogo}/>}
                      {(leg.homeTeam||leg.homeLogo)&&<SportsPortrait label={leg.homeTeam??'Local'} logo={leg.homeLogo}/>}
                      {leg.image&&<SportsPortrait label={leg.player??leg.selection} logo={leg.image} variant="player"/>}
                    </span>}
                    <strong>{leg.selection}</strong>
                  </div>
                  <small>{[leg.market,leg.player?'Jugador · '+leg.player:undefined,
                    legQuoted||receipt?leg.bookmaker:undefined].filter(Boolean).join(' · ')}</small>
                  {leg.decisionVerdict&&<p className={css.sportsTicketNarrativeCaution}>
                    <strong>Estado de revisión:</strong>{' '}
                    {leg.decisionVerdict==='hold'?'Mantener en revisión':
                      leg.decisionVerdict==='exclude'?'Excluir de la combinada':
                        leg.decisionVerdict==='caution'?'Precaución · requiere corroboración':'Candidata condicional'}
                  </p>}
                  {typeof leg.bookmakerBreakEvenPct==='number'&&<p className={css.sportsTicketNarrativeCaution}>
                    <strong>Umbral de equilibrio:</strong>{' '}{leg.bookmakerBreakEvenPct.toFixed(1)}%
                    {' '}· probabilidad mínima para cubrir esta cuota.
                  </p>}
                  {leg.referenceOdds&&<p className={css.sportsTicketNarrativeCaution}>
                    <strong>ESPN Core · {leg.referenceOdds.bookmaker}:
                      {' '}{leg.referenceOdds.price.toFixed(2)} decimal</strong>
                    {' '}· precio observado, sin hora de actualización comprobada.
                    No equivale a cuota aceptada por la casa.</p>}
                  {leg.webOddsResearch?.length?<details className={css.sportsTicketNarrativeMore}>
                    <summary>Fuentes de cuotas web consultadas ({leg.webOddsResearch.length})</summary>
                    <ul>{leg.webOddsResearch.map((x,i)=><li key={i}>
                      <a href={x.url} target="_blank" rel="noopener noreferrer">
                        {x.provider}</a> · {x.status}
                    </li>)}</ul>
                  </details>:null}
                  {narrative?<SportsTicketResearchNarrative value={narrative} index={p.legs.indexOf(leg)}/>:
                    <details className={css.sportsTicketReason}>
                      <summary>Ver fundamento</summary>
                      {leg.rationale&&<p>{sportsDisplayText(leg.rationale)}</p>}
                      {leg.pendingEvidence?.length?<ul>{leg.pendingEvidence.map((item,i)=>
                        <li key={i}>{sportsDisplayText(item)}</li>)}</ul>:
                        <p>Sin expediente especializado, lesiones y quintetos verificados para esta pata.
                          La cuota o la forma reciente no justifican por sí solas la selección.</p>}
                    </details>}
                </div>
                {unpriced&&!receipt&&!legQuoted
                  ? <span className={css.sportsTicketVerified} aria-label="Partido verificado">✓ Evento</span>
                  : <div className={css.sportsTicketPrice}>
                    <small>{receipt?'CUOTA DEL RECIBO':unpriced?(leg.quoteStatus==='espn-observed'?'ESPN OBSERVADA':'CUOTA OBSERVADA'):'CUOTA'}</small>
                    <b aria-label={`Cuota ${leg.price}`}>{leg.price}</b>
                    {leg.quoteSource&&<small title={leg.quoteSource}>
                      {sportsDisplayText(leg.quoteSource)}</small>}
                  </div>}
                <ForecastTicketLegStatus leg={leg} index={p.legs.indexOf(leg)}/>
              </article>})}</div>
          </section>)}</div>
        {incomplete&&<section className={css.sportsTicketGroup} aria-label="Selecciones pendientes">
          <h4>Selecciones pendientes · {requested-p.legs.length}</h4>
          <div className={css.sportsLegs}>
            {Array.from({ length:requested-p.legs.length },(_,i)=><article
              key={'pending-'+i} className={css.sportsLeg}
              aria-label={'Pata '+(p.legs.length+i+1)+' pendiente'}>
              <span className={css.sportsTicketLegNumber}>{String(p.legs.length+i+1).padStart(2,'0')}</span>
              <div className={css.sportsTicketLegMain}>
                <strong>Investigación pendiente</strong>
                <small>Sin partido/ganador y cuota aprobados para esta posición</small>
              </div>
            </article>)}
          </div>
        </section>}
        {p.pricePreview?.length?<details className={css.sportsTicketReason}
          aria-label="Alternativas sin selección final">
          <summary>Otros partidos verificados · {p.pricePreview.length} en investigación</summary>
          <ul>{p.pricePreview.map((item,i)=>isRecord(item)?<li key={i}>
            <strong>{String(item.away)} vs {String(item.home)}</strong>
            <span> · {String(item.sport).toUpperCase()} / {String(item.league)}</span>
            {Array.isArray(item.notes)&&item.notes.length>0&&
              <small> · {item.notes.slice(0,2).join(' · ')}</small>}
          </li>:null)}</ul>
        </details>:null}
        {unmatchedNarratives.length? <section className={css.sportsTicketNarrative}
          aria-label="Justificaciones de Kira sin partido enlazado">
          <h4>Kira · Revisión adicional</h4>
          {unmatchedNarratives.map((n,i)=>{
            const leg=p.legs.find(x=>Boolean(x.eventId)&&x.eventId===n.eventId)
            const picture=n.news.find(x=>x.imageUrl&&x.articleUrl)
            return <div key={n.eventId+'-'+i} className={css.sportsTicketNarrativeContext}>
              <div className={css.sportsTicketNarrativeTop}>
                <strong>{String(i+1).padStart(2,'0')} · {n.selected}</strong>
                <span>{n.status==='documented'?'Documentada':'Condicional'}</span>
              </div>
              {leg?.homeLogo&&<SportsPortrait label={leg.homeTeam??'Local'} logo={leg.homeLogo}/>}
              {leg?.awayLogo&&<SportsPortrait label={leg.awayTeam??'Visitante'} logo={leg.awayLogo}/>}
              <p className={css.sportsTicketNarrativeWhy}>{n.selectionWhy}</p>
              {n.favorable.length>0&&<p><strong>A favor:</strong> {n.favorable.slice(0,3).join(' · ')}</p>}
              {n.contradictions.length>0&&<p><strong>Riesgos:</strong> {n.contradictions.slice(0,3).join(' · ')}</p>}
              {picture?.imageUrl&&picture.articleUrl&&
                <a href={picture.articleUrl} target="_blank" rel="noopener noreferrer"
                  className={css.sportsTicketNarrativePhoto}>
                  <img src={picture.imageUrl} loading="lazy" referrerPolicy="no-referrer"
                    alt={'Noticia de '+picture.publisher}/></a>}
              {n.news.length>0&&n.news[0]?.articleUrl&&
                <p><a href={n.news[0].articleUrl} target="_blank" rel="noopener noreferrer">
                  Fuente editorial: {n.news[0].publisher} · {n.news[0].headline}</a></p>}
            </div>
          })}
        </section>:null}
        {legsWithoutNarrative.length>0&&<section className={css.sportsTicketNarrative}
          aria-label="Explicación pendiente por selección">
          <h4>Kira · Revisión individual de las selecciones</h4>
          {legsWithoutNarrative.map((leg)=>{const i=p.legs.indexOf(leg); return <div key={leg.eventId??i}
            className={css.sportsTicketNarrativeContext}>
            <strong>{String(i+1).padStart(2,'0')} · {leg.selection}</strong>
            <p>{leg.rationale? sportsDisplayText(leg.rationale):
              'El motor no entregó una justificación individual verificable para esta elección.'}</p>
            <p><strong>Investigación por completar:</strong> {leg.pendingEvidence?.length?
              leg.pendingEvidence.slice(0,5).map(sportsDisplayText).join(' · '):
              'No hay expediente completo de lesiones, titulares, forma y contradicciones asociado a esta pata.'}</p>
          </div>})}
        </section>}
        {receipt?<div className={css.sportsTicketTotal}>
          <div><small>Estado del boleto</small><strong>Recibo aportado · sin liquidación confirmada</strong></div>
          {p.stake&&<div><small>Importe informado</small><strong>RD$ {p.stake}</strong></div>}
          {p.grossReturn&&<div><small>Retorno potencial indicado</small><strong>RD$ {p.grossReturn}</strong></div>}
        </div>:unpriced?<div className={css.sportsTicketTotal}>
          <div><small>Estado de las cuotas</small><strong>Pendientes de confirmar</strong></div>
        </div>:<SportsTicketCalculator combinedOdds={p.combinedOdds} {...(p.stake===undefined?{}:{ initialStake:p.stake })}/>}

        <footer className={css.sportsFoot}>
          <strong>{receipt?'Metas enlazadas al recibo · aceptación y pago sin verificar':'Ticket investigado · Aceptación de la casa sin verificar'}</strong>
          <span>Mercados sujetos a verificación</span>
          <details className={css.sportsTicketDisclaimer}>
            <summary>Metodología y advertencias</summary><p>{sportsDisplayText(p.note)}</p>
          </details>
          {onAction&&<button type="button" onClick={()=>{ onAction('Kira, muestra los marcadores y jugadas en vivo de los partidos de este ticket, agrupados por deporte y liga. Para cada encuentro usa sports_chat_games y liveOnly si ya comenzó. No supongas resultados ni partidos activos. Encuentros: '+p.legs.map(l=>[l.sport,l.league,l.event].filter(Boolean).join(' / ')).join('; '),'draft') }}>Ver juegos de mi ticket en vivo</button>}
          {onAction&&<button type="button" onClick={()=>{ onAction('Kira, haz seguimiento y liquidación preliminar de las selecciones reales de este ticket. Usa sports_chat_ticket_track con los IDs ESPN y mercados exactos SOLO si fueron capturados y verificados. Verifica reglas del operador y el recibo para diferenciar apuesta aceptada, resultado provisional, anulación y pago. Si faltan IDs/fecha, identifícalos antes de calcular. Selecciones: '+p.legs.map(l=>[l.event,l.selection,l.market,l.bookmaker,l.price].join(' / ')).join('; '),'draft') }}>Verificar si ganó o perdió</button>}
          {p.askPrompt&&onAction&&<button type="button" onClick={() => {if(p.askPrompt)onAction(p.askPrompt,'draft')}}>Revisar selecciones</button>}
        </footer>
      </ForecastTicketScope></section>
    }
    case 'sports_research_table':
      return <SportsResearchTable value={block.props}/>
    case 'event_card': {
      const { title, subtitle, badge, left, center, right, footer } = block.props
      return (
        <section className={css.card} data-generative-ui="event_card">
          <Header title={title} subtitle={subtitle} badge={badge} />
          <div className={css.eventGrid}>
            <div className={css.participant}>
              <Initial {...left} /><strong>{left.label}</strong>{left.meta && <small>{left.meta}</small>}
            </div>
            <div className={css.eventCenter}>
              {center.eyebrow && <small>{center.eyebrow}</small>}<strong>{center.value}</strong>
              {center.detail && <span>{center.detail}</span>}
            </div>
            <div className={css.participant}>
              <Initial {...right} /><strong>{right.label}</strong>{right.meta && <small>{right.meta}</small>}
            </div>
          </div>
          {footer && <footer className={css.footer}>{footer}</footer>}
        </section>
      )
    }
    case 'metric_card':
      return (
        <section className={css.card} data-generative-ui="metric_card">
          <Header title={block.props.title} subtitle={block.props.subtitle} visualIcon />
          <div className={css.metrics}>
            {block.props.items.map((item, index) => (
              <div className={css.metric} key={`${item.label}-${index}`}><span className={css.metricTitle}><SemanticIcon text={item.label} status={item.status} size={16}/>{item.label}</span><strong>{item.value}</strong>{item.detail && <small className={statusClass(item.status)}>{item.detail}</small>}</div>
            ))}
          </div>
        </section>
      )
    case 'comparison':
      return (
        <section className={css.card} data-generative-ui="comparison">
          <Header title={block.props.title} subtitle={block.props.subtitle} />
          <div className={css.tableWrap}>
            <table className={css.table}><thead><tr><th scope="col" />{block.props.columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead><tbody>{block.props.rows.map((row, index) => <tr key={`${row.label}-${index}`}><th scope="row">{row.label}</th>{row.values.map((value, cell) => <td key={`${index}-${cell}`}>{value}</td>)}</tr>)}</tbody></table>
          </div>
        </section>
      )
    case 'timeline':
      return (
        <section className={css.card} data-generative-ui="timeline">
          <Header title={block.props.title} subtitle={block.props.subtitle} />
          <ol className={css.timeline}>{block.props.items.map((item, index) => <li key={`${item.title}-${index}`}><span className={`${css.dot} ${statusClass(item.status)}`} /> <div>{item.time && <small>{item.time}</small>}<strong>{item.title}</strong>{item.description && <p>{item.description}</p>}</div></li>)}</ol>
        </section>
      )
    case 'smart_card':
      return (
        <section className={css.card} data-generative-ui="smart_card">
          <Header title={block.props.title} subtitle={block.props.subtitle} badge={block.props.badge} visualIcon />
          {block.props.description && <p className={css.description}>{block.props.description}</p>}
          {block.props.fields && block.props.fields.length > 0 && <dl className={css.fields}>{block.props.fields.map((field, index) => <div key={`${field.label}-${index}`}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>}
          {block.props.footer && <footer className={css.footer}>{block.props.footer}</footer>}
        </section>
      )
  }
}
