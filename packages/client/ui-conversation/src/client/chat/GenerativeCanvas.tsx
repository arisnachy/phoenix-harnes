import { useState, type ReactNode } from 'react'
import { PhoenixStatusPill, PhoenixUiIcon, choosePhoenixUiIcon, choosePhoenixUiTone, isPhoenixUiIconName, isPhoenixUiIconTone, isPhoenixUiHexColor, type PhoenixUiIconName, type PhoenixUiIconTone } from '@phoenix-ai/dsh-client-ui-primitives'
import css from './GenerativeCanvas.module.css'
import { AnimatedScene, validateAnimatedScene, type AnimatedSceneNode } from './AnimatedScene.tsx'
import { ForecastFanChart } from './ForecastFanChart.tsx'
// Actual ready-made React components from the MIT-licensed react-generative-ui library.
// Imported from the upstream shadcn-style vendor copies, not rewritten templates.
import { StatCard } from './prebuilt/stat-card/StatCard.tsx'
import { DataTable } from './prebuilt/data-table/DataTable.tsx'
import { ProgressBar } from './prebuilt/progress-bar/ProgressBar.tsx'
import { QuickReplyButtons } from './prebuilt/quick-reply-buttons/QuickReplyButtons.tsx'
import { AlertBox } from './prebuilt/alert-box/AlertBox.tsx'
import { Timeline } from './prebuilt/timeline/Timeline.tsx'

/**
 * A bounded, script-free renderer for UI emitted by an assistant.
 * A button can only hand a user-clicked request to the existing composer;
 * no model-authored JavaScript, URLs, tool identifiers or callbacks execute.
 */
type Status = 'positive' | 'neutral' | 'warning' | 'negative' | 'info'
type Layout = 'column' | 'row' | 'grid'
type CanvasNode =
  | AnimatedSceneNode
  | { type: 'group'; layout?: Layout; children: CanvasNode[] }
  | { type: 'text' | 'heading' | 'caption'; text: string }
  | { type: 'divider' }
  | { type: 'badge'; text: string; status?: Status }
  | { type: 'icon'; name: PhoenixUiIconName; label: string; tone?: PhoenixUiIconTone; color?: string }
  | { type: 'metric'; label: string; value: string; detail?: string; status?: Status; icon?: PhoenixUiIconName; iconTone?: PhoenixUiIconTone; iconColor?: string }
  | { type: 'entity'; name: string; subtitle?: string; value?: string; detail?: string; badge?: string; status?: Status; icon?: PhoenixUiIconName; iconTone?: PhoenixUiIconTone; iconColor?: string; image?: string; source?: string }
  | { type: 'image'; src: string; alt: string; source: string; caption?: string; fit?: 'contain' | 'cover' }
  | { type: 'progress'; label: string; value: number; max?: number }
  | { type: 'alert'; title?: string; message: string; status?: Status }
  | { type: 'timeline'; title?: string; items: Array<{ date: string; title: string; description?: string }> }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'chart'; title?: string; points: Array<{ label: string; value: number }> }
  | { type: 'forecast_chart'; title: string; unit: string; axis?: 'date' | 'category'; points: Array<{ label: string; observed?: number; forecast?: number; lower?: number; upper?: number }> }
  | { type: 'input'; id: string; label: string; placeholder?: string; value?: string }
  | { type: 'select'; id: string; label: string; options: Array<{ label: string; value: string }>; value?: string }
  | { type: 'toggle'; id: string; label: string; value?: boolean }
  | { type: 'slider'; id: string; label: string; min: number; max: number; step?: number; value?: number }
  | { type: 'button'; label: string; prompt: string; action?: 'draft' | 'submit' | 'filter' }
  | { type: 'tabs'; tabs: Array<{ label: string; children: CanvasNode[] }> }

export interface CanvasSpec {
  readonly component: 'ui_canvas'
  readonly version: 1
  readonly props: {
    readonly title: string
    readonly subtitle?: string
    readonly children: CanvasNode[]
  }
}

export type CanvasAction = (prompt: string, mode: 'draft' | 'submit') => void

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)
const keys = (x: Record<string, unknown>, allowed: string[]): boolean =>
  Object.keys(x).every(key => allowed.includes(key))
const text = (x: unknown, max = 240): x is string =>
  typeof x === 'string' && x.trim().length > 0 && x.length <= max
const optionalText = (x: unknown, max = 240): boolean =>
  x === undefined || text(x, max)
const status = (x: unknown): boolean =>
  x === undefined || (typeof x === 'string' && ['positive', 'neutral', 'warning', 'negative', 'info'].includes(x))
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const id = (x: unknown): x is string => typeof x === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(x)
const labels = (x: unknown, max: number): x is string[] =>
  Array.isArray(x) && x.length > 0 && x.length <= max && x.every(item => text(item))
/** Approved public media CDNs only. Untrusted model-authored hosts never trigger network requests. */
const APPROVED_IMAGE_HOSTS = new Set([
  'a.espncdn.com', 'cdn.nba.com', 'upload.wikimedia.org',
  'images.unsplash.com', 'images.pexels.com', 'images.nasa.gov',
])
const isApprovedImage = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 1000) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && !url.hash && APPROVED_IMAGE_HOSTS.has(url.hostname.toLowerCase())
  } catch { return false }
}
const optionalImage = (value: unknown): boolean =>
  value === undefined || isApprovedImage(value)
const optionalIcon = (value: unknown): boolean =>
  value === undefined || isPhoenixUiIconName(value)
const optionalTone = (value: unknown): boolean => value === undefined || isPhoenixUiIconTone(value)
const optionalHexColor = (value: unknown): boolean => value === undefined || isPhoenixUiHexColor(value)
const statusCell = (value: unknown): ReactNode => {
  const label = typeof value === 'string' ? value : ''
  const normalized = label.trim().toLocaleLowerCase()
  if (['normal','listo','conectado','activo','completado'].includes(normalized))
    return <PhoenixStatusPill label={label} tone="positive" />
  if (['revisar','pendiente','requiere autorización','advertencia'].includes(normalized))
    return <PhoenixStatusPill label={label} tone="warning" />
  if (['error','fallido','bloqueado'].includes(normalized))
    return <PhoenixStatusPill label={label} tone="negative" />
  return label
}
const MAX_NODES = 64
const MAX_DEPTH = 6

function validateNode(value: unknown, depth: number, count: { n: number }, ids: Set<string>): boolean {
  if (!isObject(value) || !text(value.type, 30) || depth > MAX_DEPTH || ++count.n > MAX_NODES) return false
  switch (value.type) {
    case 'animated_scene': return validateAnimatedScene(value)
    case 'group':
      return keys(value, ['type','layout','children'])
        && (value.layout === undefined || (typeof value.layout === 'string' && ['column','row','grid'].includes(value.layout)))
        && Array.isArray(value.children) && value.children.length <= 24
        && value.children.every(child => validateNode(child, depth + 1, count, ids))
    case 'text':
    case 'heading':
    case 'caption':
      return keys(value, ['type','text']) && text(value.text, 1200)
    case 'divider':
      return keys(value, ['type'])
    case 'badge':
      return keys(value, ['type','text','status']) && text(value.text) && status(value.status)
    case 'icon':
      return keys(value, ['type','name','label','tone','color']) && isPhoenixUiIconName(value.name)
        && text(value.label, 120) && optionalTone(value.tone) && optionalHexColor(value.color)
    case 'metric':
      return keys(value, ['type','label','value','detail','status','icon','iconTone','iconColor'])
        && text(value.label) && text(value.value) && optionalText(value.detail)
        && status(value.status) && optionalIcon(value.icon) && optionalTone(value.iconTone) && optionalHexColor(value.iconColor)
    case 'entity':
      return keys(value, ['type','name','subtitle','value','detail','badge','status','icon','iconTone','iconColor','image','source'])
        && text(value.name) && optionalText(value.subtitle) && optionalText(value.value)
        && optionalText(value.detail) && optionalText(value.badge, 80)
        && status(value.status) && optionalIcon(value.icon)
        && optionalTone(value.iconTone) && optionalHexColor(value.iconColor) && optionalImage(value.image)
        && (value.image === undefined ? value.source === undefined : text(value.source, 180))
    case 'image':
      return keys(value, ['type','src','alt','source','caption','fit'])
        && isApprovedImage(value.src) && text(value.alt, 180)
        && text(value.source, 180) && optionalText(value.caption, 500)
        && (value.fit === undefined || value.fit === 'cover' || value.fit === 'contain')
    case 'alert':
      return keys(value, ['type','title','message','status'])
        && optionalText(value.title) && text(value.message, 1200) && status(value.status)
    case 'timeline':
      return keys(value, ['type','title','items']) && optionalText(value.title)
        && Array.isArray(value.items) && value.items.length >= 1 && value.items.length <= 20
        && value.items.every(item => isObject(item) && keys(item, ['date','title','description'])
          && text(item.date) && text(item.title) && optionalText(item.description, 1200))
    case 'progress':
      return keys(value, ['type','label','value','max']) && text(value.label)
        && finite(value.value) && value.value >= 0
        && (value.max === undefined || (finite(value.max) && value.max > 0))
        && value.value <= (value.max === undefined ? 100 : value.max)
    case 'table':
      return keys(value, ['type','columns','rows']) && labels(value.columns, 8)
        && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.length <= 30
        && value.rows.every(row => Array.isArray(row) && row.length === (value.columns as string[]).length
          && row.every(cell => text(cell, 500)))
    case 'chart':
      return keys(value, ['type','title','points']) && optionalText(value.title)
        && Array.isArray(value.points) && value.points.length > 0 && value.points.length <= 20
        && value.points.every(point => isObject(point) && keys(point, ['label','value'])
          && text(point.label) && finite(point.value) && point.value >= 0 && point.value <= 1e12)
    case 'forecast_chart':
      return keys(value, ['type','title','unit','axis','points']) && text(value.title, 180) && text(value.unit, 60)
        && (value.axis === undefined || value.axis === 'date' || value.axis === 'category')
        && Array.isArray(value.points) && value.points.length >= 2 && value.points.length <= 80
        && value.points.every(p => isObject(p) && keys(p, ['label','observed','forecast','lower','upper'])
          && text(p.label, 60) && (finite(p.observed)||finite(p.forecast))
          && [p.observed,p.forecast,p.lower,p.upper].every(v => v === undefined || (finite(v) && Math.abs(v) <= 1e12))
          && ((p.lower === undefined && p.upper === undefined) ||
            (finite(p.lower) && finite(p.upper) && finite(p.forecast) && p.lower <= p.forecast && p.forecast <= p.upper)))
    case 'input':
      if (!keys(value, ['type','id','label','placeholder','value']) || !id(value.id)
        || ids.has(value.id) || !text(value.label) || !optionalText(value.placeholder)
        || (value.value !== undefined && (typeof value.value !== 'string' || value.value.length > 500))) return false
      ids.add(value.id)
      return true
    case 'select':
      if (!keys(value, ['type','id','label','options','value']) || !id(value.id)
        || ids.has(value.id) || !text(value.label) || !Array.isArray(value.options)
        || value.options.length < 1 || value.options.length > 30
        || !value.options.every(o => text(o) || (isObject(o) && keys(o,['label','value']) && text(o.label) && text(o.value)))
        || (value.value !== undefined && !value.options.some(o => typeof o === 'string' ? o === value.value : isObject(o) && o.value === value.value))) return false
      ids.add(value.id)
      return true
    case 'toggle':
      if (!keys(value, ['type','id','label','value']) || !id(value.id)
        || ids.has(value.id) || !text(value.label)
        || (value.value !== undefined && typeof value.value !== 'boolean')) return false
      ids.add(value.id)
      return true
    case 'slider':
      if (!keys(value, ['type','id','label','min','max','step','value']) || !id(value.id)
        || ids.has(value.id) || !text(value.label) || !finite(value.min) || !finite(value.max)
        || value.max <= value.min || value.max - value.min > 1e9
        || (value.step !== undefined && (!finite(value.step) || value.step <= 0))
        || (value.value !== undefined && (!finite(value.value) || value.value < value.min || value.value > value.max))) return false
      ids.add(value.id)
      return true
    case 'button':
      return keys(value, ['type','label','prompt','action']) && text(value.label)
        && text(value.prompt, 1600)
        && (value.action === undefined || value.action === 'draft' || value.action === 'submit' || value.action === 'filter')
    case 'tabs':
      return keys(value, ['type','tabs']) && Array.isArray(value.tabs)
        && value.tabs.length >= 2 && value.tabs.length <= 6
        && value.tabs.every(tab => isObject(tab) && keys(tab, ['label','children'])
          && text(tab.label) && Array.isArray(tab.children) && tab.children.length <= 16
          && tab.children.every(child => validateNode(child, depth + 1, count, ids)))
    default: return false
  }
}

/** Strict allowlist, depth/size bounds, unique control ids and no code execution. */
export function parseCanvasSpec(value: unknown): CanvasSpec | null {
  if (!isObject(value) || !keys(value, ['component','version','props'])
    || value.component !== 'ui_canvas' || value.version !== 1 || !isObject(value.props)
    || !keys(value.props, ['title','subtitle','children'])
    || !text(value.props.title) || !optionalText(value.props.subtitle)
    || !Array.isArray(value.props.children) || value.props.children.length === 0
    || value.props.children.length > 24) return null
  const count = { n: 0 }
  const ids = new Set<string>()
  if (!value.props.children.every(child => validateNode(child, 0, count, ids))) return null
  // Providers sometimes emit select options as simple strings. Canonicalize
  // that safe and common shorthand, while keeping every other validation strict.
  const normalize = (node: CanvasNode): CanvasNode => {
    if (node.type === 'group') return { ...node, children: node.children.map(normalize) }
    if (node.type === 'tabs') return { ...node, tabs: node.tabs.map(tab => ({ ...tab, children: tab.children.map(normalize) })) }
    if (node.type === 'select') return {
      ...node,
      options: (node.options as Array<string | { label: string; value: string }>).map(option =>
        typeof option === 'string' ? { label: option, value: option } : option),
    }
    return node
  }
  const valid = value as unknown as CanvasSpec
  return { ...valid, props: { ...valid.props, children: valid.props.children.map(normalize) } }
}

type Values = Record<string, string | number | boolean>
type TableFilter = { kind: 'search'; term: string } | { kind: 'column'; term: string; label: string }

/** UI-only data operations; searching a table must not consume model tokens. */
const matchText = (value: string): string =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase()
const isAll = (value: string): boolean => ['todos', 'todas', 'all', '*', 'any'].includes(matchText(value))

function collectFilters(nodes: readonly CanvasNode[], values: Values): TableFilter[] {
  const result: TableFilter[] = []
  const visit = (node: CanvasNode): void => {
    if (node.type === 'group') node.children.forEach(visit)
    else if (node.type === 'tabs') node.tabs.forEach((tab) => { tab.children.forEach(visit) })
    else if (node.type === 'input' && /search|buscar|find|filtrar/i.test(node.id + ' ' + node.label)) {
      const term = String(values[node.id] ?? '').trim()
      if (term) result.push({ kind: 'search', term })
    } else if (node.type === 'select') {
      const term = String(values[node.id] ?? '').trim()
      if (term && !isAll(term)) result.push({ kind: 'column', label: node.label, term })
    }
  }
  nodes.forEach(visit)
  return result
}

function matchesTable(row: readonly string[], columns: readonly string[], filters: readonly TableFilter[]): boolean {
  return filters.every((filter) => {
    if (filter.kind === 'search') return row.some(cell => matchText(cell).includes(matchText(filter.term)))
    const columnIndex = columns.findIndex(column => matchText(column) === matchText(filter.label))
    // Unrelated selects (e.g. display options) must never hide table rows.
    if (columnIndex < 0) return true
    const cell = matchText(row[columnIndex] ?? '')
    const term = matchText(filter.term)
    // An optional detail suffix is not part of the selected category.
    return cell === term || cell.startsWith(`${term} · `)
  })
}

const isFilterButton = (node: Extract<CanvasNode,{ type: 'button' }>): boolean =>
  node.action === 'filter' || /^(aplicar filtros|apply filters|filtrar|filter)$/i.test(node.label.trim())
function hasFilterButton(nodes: readonly CanvasNode[]): boolean {
  return nodes.some(node => node.type === 'button' ? isFilterButton(node)
    : node.type === 'group' ? hasFilterButton(node.children)
      : node.type === 'tabs' ? node.tabs.some(tab => hasFilterButton(tab.children))
        : false)
}
function initialValues(nodes: CanvasNode[]): Values {
  const values: Values = {}
  const walk = (node: CanvasNode): void => {
    if (node.type === 'group') node.children.forEach(walk)
    else if (node.type === 'tabs') node.tabs.forEach((tab) => { tab.children.forEach(walk) })
    else if (node.type === 'input') values[node.id] = node.value ?? ''
    else if (node.type === 'select') values[node.id] = node.value ?? node.options[0]?.value ?? ''
    else if (node.type === 'toggle') values[node.id] = node.value ?? false
    else if (node.type === 'slider') values[node.id] = node.value ?? node.min
  }
  nodes.forEach(walk)
  return values
}

interface RendererProps {
  node: CanvasNode
  values: Values
  setValue: (id: string, value: string | number | boolean) => void
  onAction?: CanvasAction | undefined
  onFilter: () => void
  filters: readonly TableFilter[]
}

function expandPrompt(prompt: string, values: Values): string {
  return prompt.replace(/\{([a-z][a-z0-9_-]{0,39})\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match)
}

function Tabs({ tabs, values, setValue, onAction, onFilter, filters }: {
  tabs: Extract<CanvasNode,{ type: 'tabs' }>['tabs']
  values: Values
  setValue: RendererProps['setValue']
  onAction?: CanvasAction | undefined
  onFilter: () => void
  filters: readonly TableFilter[]
}): ReactNode {
  const [active, setActive] = useState(0)
  return (
    <div className={css.tabs}>
      <div className={css.tabStrip} role="tablist">
        {tabs.map((tab, i) => (
          <button key={i} type="button" role="tab" aria-selected={active === i}
            className={active === i ? css.selected : ''} onClick={() => { setActive(i) }}>{tab.label}</button>
        ))}
      </div>
      <div role="tabpanel" className={css.column}>
        {tabs[active]?.children.map((node, i) => <Node key={i} node={node}
          values={values} setValue={setValue} onAction={onAction}
          onFilter={onFilter} filters={filters} />)}
      </div>
    </div>
  )
}

function Node({ node, values, setValue, onAction, onFilter, filters }: RendererProps): ReactNode {
  switch (node.type) {
    case 'animated_scene': return <AnimatedScene node={node} />
    case 'group': {
      // The upstream QuickReplyButtons template provides the horizontal
      // action pills; action/permission routing stays owned by Phoenix.
      const allButtons = node.layout === 'row'
        && node.children.length > 0 && node.children.every(child => child.type === 'button')
      if (allButtons && onAction !== undefined) {
        return <QuickReplyButtons buttons={node.children.map((child, index) => ({
          label: child.type === 'button' ? child.label : '', id: String(index),
        }))} onSelect={(id) => {
          const item = node.children[Number(id)]
          if (item?.type !== 'button') return
          if (isFilterButton(item)) { onFilter(); return }
          onAction(expandPrompt(item.prompt, values), item.action === 'submit' ? 'submit' : 'draft')
        }} />
      }
      return <div className={node.layout === 'grid' ? css.grid : node.layout === 'row' ? css.row : css.column}>
        {node.children.map((child, i) => <Node key={i} node={child}
          values={values} setValue={setValue} onAction={onAction}
          onFilter={onFilter} filters={filters} />)}
      </div>
    }
    case 'heading': return <h4 className={css.heading}>{node.text}</h4>
    case 'text': return <p className={css.text}>{node.text}</p>
    case 'caption': return <p className={css.caption}>{node.text}</p>
    case 'divider': return <hr className={css.divider} />
    case 'badge': return <PhoenixStatusPill label={node.text} tone={node.status ?? 'neutral'} />
    case 'icon': return <span className={css.iconLabel}><PhoenixUiIcon name={node.name} tone={node.tone ?? 'auto'} color={node.color} label={node.label}/>{node.label}</span>
    case 'metric':
      return <div className={css.prebuiltMetric} data-status={node.status}>
        <span className={css.metricIcon}><PhoenixUiIcon name={node.icon ?? choosePhoenixUiIcon(node.label,node.status)}
          size={20} tone={node.iconTone ?? choosePhoenixUiTone(node.label,node.status)}
          color={node.iconColor} label={node.label}/></span>
        <StatCard title={node.label} value={node.value} detail={node.detail} />
      </div>
    case 'entity':
      return <div className={css.entity} data-status={node.status}>
        <span className={css.entityAvatar} aria-hidden="true">
          <PhoenixUiIcon name={node.icon ?? choosePhoenixUiIcon(node.name,node.status)} size={23}
            tone={node.iconTone ?? choosePhoenixUiTone(node.name,node.status)} color={node.iconColor} label={node.name}/>
          {node.image && <img src={node.image} alt="" loading="lazy" referrerPolicy="no-referrer"
            title={node.source} onError={(event) => { event.currentTarget.hidden = true }} />}
        </span>
        <span className={css.entityCopy}>
          <strong>{node.name}</strong>
          {node.subtitle && <small>{node.subtitle}</small>}
          {node.detail && <span>{node.detail}</span>}
        </span>
        {(node.value || node.badge) && <span className={css.entityOutcome}>
          {node.value && <strong>{node.value}</strong>}
          {node.badge && <PhoenixStatusPill label={node.badge} tone={node.status ?? 'neutral'} />}
        </span>}
      </div>
    case 'image':
      return <figure className={css.mediaFigure}>
        <div className={css.mediaFrame} data-fit={node.fit ?? 'contain'}>
          <PhoenixUiIcon name="image" size={28} />
          <img src={node.src} alt={node.alt} loading="lazy" referrerPolicy="no-referrer"
            onError={(event) => { event.currentTarget.hidden = true }} />
        </div>
        <figcaption>{node.caption && <span>{node.caption} · </span>}<span>Fuente: {node.source}</span></figcaption>
      </figure>
    case 'alert':
      return <AlertBox type={node.status === 'positive' ? 'success'
        : node.status === 'negative' ? 'error'
          : node.status === 'warning' ? 'warning' : 'info'} {...(node.title === undefined ? {} : { title: node.title })} message={node.message} />
    case 'timeline': return <Timeline {...(node.title === undefined ? {} : { title: node.title })} items={node.items} />
    case 'progress': {
      const max = node.max ?? 100
      return <ProgressBar label={node.label} value={Math.round(node.value / max * 100)} />
    }
    case 'table': {
      const visible = node.rows.filter(row => matchesTable(row, node.columns, filters))
      const rows = visible.map(row => Object.fromEntries(node.columns.map((header, i) => [header, row[i] ?? ''])))
      return <div className={css.tableScroll}>
        <DataTable headers={node.columns} rows={rows} cellRenderer={statusCell} />
        {visible.length === 0 && <p role="status">Sin resultados para los filtros seleccionados.</p>}
      </div>
    }
    case 'chart': {
      const max = Math.max(1,...node.points.map(p => p.value))
      return <div className={css.chart} role="img" aria-label={node.title ?? 'Gráfico de barras'}>
        {node.title && <strong>{node.title}</strong>}
        {node.points.map((point,i) => <div key={i} className={css.barRow}>
          <span>{point.label}</span><div className={css.barTrack}><div style={{ width: `${point.value / max * 100}%` }}/></div>
          <strong>{new Intl.NumberFormat().format(point.value)}</strong>
        </div>)}
      </div>
    }
    case 'forecast_chart':
      return <ForecastFanChart title={node.title} unit={node.unit} points={node.points}
        {...(node.axis === undefined ? {} : { axis: node.axis })} />
    case 'input':
      return <label className={css.field}>{node.label}<input type="text" maxLength={500}
        placeholder={node.placeholder} value={String(values[node.id] ?? '')}
        onChange={(event) => { setValue(node.id, event.target.value) }} /></label>
    case 'select':
      return <label className={css.field}>{node.label}<select value={String(values[node.id] ?? '')}
        onChange={(event) => { setValue(node.id, event.target.value) }}>{node.options.map(o =>
          <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>
    case 'toggle':
      return <label className={css.toggle}><input type="checkbox" checked={Boolean(values[node.id])}
        onChange={(event) => { setValue(node.id, event.target.checked) }} />{node.label}</label>
    case 'slider':
      return <label className={css.field}>{node.label}: {String(values[node.id] ?? node.min)}
        <input type="range" min={node.min} max={node.max} step={node.step ?? 1}
          value={Number(values[node.id] ?? node.min)}
          onChange={(event) => { setValue(node.id, Number(event.target.value)) }} /></label>
    case 'button': {
      const localFilter = isFilterButton(node)
      return <button type="button" className={css.action}
        disabled={!localFilter && onAction === undefined}
        title={!localFilter && onAction === undefined ? 'Acción no disponible en esta conversación' : undefined}
        onClick={() => {
          if (localFilter) onFilter()
          else onAction?.(expandPrompt(node.prompt, values), node.action === 'submit' ? 'submit' : 'draft')
        }}>
        {node.label}
      </button>
    }
    case 'tabs': return <Tabs tabs={node.tabs} values={values} setValue={setValue} onAction={onAction} onFilter={onFilter} filters={filters} />
  }
}

/** Self-contained local state: no model roundtrip for sliders, tabs or filters. */
export function GenerativeCanvas({ spec, onAction }: { spec: CanvasSpec; onAction?: CanvasAction | undefined }): ReactNode {
  const [values, setValues] = useState<Values>(() => initialValues(spec.props.children))
  const [applied, setApplied] = useState<Values>(() => initialValues(spec.props.children))
  const setValue = (key: string, value: string | number | boolean): void => {
    setValues(current => ({ ...current, [key]: value }))
  }
  const onFilter = (): void =>{  setApplied({ ...values }) }
  const filters = collectFilters(spec.props.children, hasFilterButton(spec.props.children) ? applied : values)
  return <section className={css.canvas} data-generative-ui="ui_canvas">
    <header><h3>{spec.props.title}</h3>{spec.props.subtitle && <p>{spec.props.subtitle}</p>}</header>
    <div className={css.column}>
      {spec.props.children.map((node,i) => <Node key={i} node={node}
        values={values} setValue={setValue} onAction={onAction}
        onFilter={onFilter} filters={filters} />)}
    </div>
  </section>
}
