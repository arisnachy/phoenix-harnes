import { useId, useRef, useState } from 'react'
import type { CanvasAction } from './GenerativeCanvas.tsx'
import css from './DiagramSurface.module.css'

type DiagramShape = 'square' | 'circle' | 'rectangle' | 'diamond' | 'point'
type DiagramPort = 'top' | 'bottom' | 'left' | 'right' | 'center'
type DiagramLine = 'solid' | 'dashed' | 'arrow'
type DiagramKind = 'genogram' | 'flowchart' | 'mindmap' | 'network' | 'other'

/** One addressable, accessible object in a diagram. Coordinates are SVG units. */
export interface DiagramNode {
  readonly id: string
  readonly label: string
  readonly x: number
  readonly y: number
  readonly shape?: DiagramShape
  readonly detail?: string
}

/** Connector with optional waypoints for junctions, families, and orthogonal routes. */
export interface DiagramEdge {
  readonly from: string
  readonly to: string
  readonly fromPort?: DiagramPort
  readonly toPort?: DiagramPort
  readonly via?: readonly { readonly x: number; readonly y: number }[]
  readonly kind?: DiagramLine
  readonly label?: string
}

/** General-purpose, script-free diagram accepted in conversation or an artifact. */
export interface DiagramSpec {
  readonly component: 'diagram'
  readonly version: 1
  readonly props: {
    readonly id: string
    readonly title: string
    readonly subtitle?: string
    readonly kind?: DiagramKind
    readonly nodes: readonly DiagramNode[]
    readonly edges?: readonly DiagramEdge[]
    readonly note?: string
  }
}

const shapes: readonly DiagramShape[] = ['square', 'circle', 'rectangle', 'diamond', 'point']
const ports: readonly DiagramPort[] = ['top', 'bottom', 'left', 'right', 'center']
const lines: readonly DiagramLine[] = ['solid', 'dashed', 'arrow']
const kinds: readonly DiagramKind[] = ['genogram', 'flowchart', 'mindmap', 'network', 'other']
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const only = (v: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(v).every(key => allowed.includes(key))
const short = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max
const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

/**
 * Validate untrusted model-authored diagram JSON before handing it to the React renderer.
 * @param value - Candidate UI block or artifact data.
 * @returns A safe declarative diagram, or null when any object is inconsistent.
 */
export function parseDiagramSpec(value: unknown): DiagramSpec | null {
  if (!isRecord(value) || !only(value, ['component', 'version', 'props'])
    || value.component !== 'diagram' || value.version !== 1 || !isRecord(value.props)) return null
  const p = value.props
  if (!only(p, ['id', 'title', 'subtitle', 'kind', 'nodes', 'edges', 'note'])
    || !short(p.id, 80) || !short(p.title, 140)
    || (p.subtitle !== undefined && !short(p.subtitle, 250))
    || (p.note !== undefined && !short(p.note, 800))
    || (p.kind !== undefined && !kinds.includes(p.kind as DiagramKind))
    || !Array.isArray(p.nodes) || p.nodes.length < 2 || p.nodes.length > 70) return null

  const automatic = (p.kind === 'flowchart' || p.kind === 'mindmap' || p.kind === 'network')
    && p.nodes.every((node: unknown) => isRecord(node) && (node.shape === undefined || node.shape === 'rectangle' || node.shape === 'diamond'))
    && (p.edges === undefined || (Array.isArray(p.edges) && p.edges.every((edge: unknown) =>
      isRecord(edge) && edge.via === undefined && edge.fromPort === undefined && edge.toPort === undefined)))
  const ids = new Set<string>()
  for (const node of p.nodes) {
    if (!isRecord(node) || !only(node, ['id', 'label', 'x', 'y', 'shape', 'detail'])
      || !short(node.id, 80) || ids.has(node.id)
      || !short(node.label, 100)
      || (!(automatic && node.x === undefined && node.y === undefined)
        && (!within(node.x, node.shape === 'point' ? 0 : 95, node.shape === 'point' ? 1000 : 905)
          || !within(node.y, node.shape === 'point' ? 0 : 80, node.shape === 'point' ? 620 : 520)))
      || (node.shape !== undefined && !shapes.includes(node.shape as DiagramShape))
      || (node.detail !== undefined && !short(node.detail, 650))) return null
    ids.add(node.id)
  }
  if (p.nodes.filter((node: unknown) => isRecord(node) && node.shape !== 'point').length < 2) return null
  if (p.edges !== undefined && (!Array.isArray(p.edges) || p.edges.length > 140)) return null
  if (Array.isArray(p.edges)) {
    for (const edge of p.edges) {
      if (!isRecord(edge) || !only(edge, ['from', 'to', 'fromPort', 'toPort', 'via', 'kind', 'label'])
        || !short(edge.from, 80) || !short(edge.to, 80)
        || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to
        || (edge.fromPort !== undefined && !ports.includes(edge.fromPort as DiagramPort))
        || (edge.toPort !== undefined && !ports.includes(edge.toPort as DiagramPort))
        || (edge.kind !== undefined && !lines.includes(edge.kind as DiagramLine))
        || (edge.label !== undefined && !short(edge.label, 120))
        || (edge.via !== undefined && (!Array.isArray(edge.via) || edge.via.length > 12
          || !edge.via.every(point => isRecord(point) && only(point, ['x', 'y'])
            && within(point.x, 0, 1000) && within(point.y, 0, 620))))) return null
    }
  }
  return { ...value, props: { ...p, nodes: p.nodes.map((node: Record<string, unknown>) =>
    node.x === undefined ? { ...node, x: 500, y: 300 } : node) } } as unknown as DiagramSpec
}

// Layout only semantic graphs; never move clinical junctions or authored routes.
function layoutFlow(p: DiagramSpec['props']): readonly DiagramNode[] {
  if ((p.kind !== 'flowchart' && p.kind !== 'mindmap' && p.kind !== 'network')
    || p.nodes.some(n => n.shape === 'point' || n.shape === 'circle' || n.shape === 'square')
    || (p.edges ?? []).some(e => e.via !== undefined || e.fromPort || e.toPort)) return p.nodes
  const edges = p.edges ?? []
  const pending = new Set(p.nodes.map(n => n.id))
  const ranks = new Map<string, number>()
  // Break cycles deterministically for ranking; all original edges are still rendered.
  while (pending.size) {
    const ready = [...pending].filter(id => edges.every(e => e.to !== id || ranks.has(e.from)))
    const batch = ready.length ? ready : [...pending].slice(0, 1)
    for (const id of batch) {
      ranks.set(id, Math.max(0, ...edges.filter(e => e.to === id && ranks.has(e.from))
        .map(e => (ranks.get(e.from) ?? 0) + 1)))
      pending.delete(id)
    }
  }
  if (p.kind === 'mindmap' && p.nodes.length <= 9) {
    const root = p.nodes.find(n => !edges.some(e => e.to === n.id)) ?? p.nodes[0]
    const leaves = p.nodes.filter(n => n.id !== root?.id)
    const radius = Math.max(360, leaves.length * 70)
    return p.nodes.map((node) => {
      if (node.id === root?.id) return { ...node, x: 500, y: 500 }
      const angle = 2 * Math.PI * leaves.indexOf(node) / leaves.length - Math.PI / 2
      return { ...node, x: 500 + Math.cos(angle) * radius, y: 500 + Math.sin(angle) * radius }
    })
  }
  const rows = new Map<number, DiagramNode[]>()
  for (const node of p.nodes) {
    const rank = ranks.get(node.id) ?? 0
    const row = rows.get(rank) ?? []
    row.push(node)
    rows.set(rank, row)
  }
  return [...rows.entries()].flatMap(([rank, row]) => row.map((node, i) => ({
    ...node, x: (i - (row.length - 1) / 2) * 350 + 500, y: 100 + rank * 260,
  })))
}

function labelLines(label: string, limit: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of label.split(/\s+/u)) {
    for (let offset = 0; offset < word.length; offset += limit) {
      const part = word.slice(offset, offset + limit)
      if (line && line.length + part.length + 1 > limit) { lines.push(line); line = '' }
      line += (line ? ' ' : '') + part
    }
  }
  if (line) lines.push(line)
  return lines
}

function dimensions(node: DiagramNode, flow: boolean): { x: number; y: number } {
  if (flow && (node.shape === undefined || node.shape === 'rectangle' || node.shape === 'diamond')) {
    const diamond = node.shape === 'diamond'
    return { x: diamond ? 150 : 145, y: Math.max(diamond ? 78 : 42, labelLines(node.label, diamond ? 16 : 24).length * 12 + 12) }
  }
  if (node.shape === 'point') return { x: 0, y: 0 }
  if (node.shape === 'diamond') return { x: 58, y: 58 }
  if (node.shape === 'rectangle' || node.shape === undefined) return { x: 80, y: 36 }
  return { x: 45, y: 45 }
}

function anchor(node: DiagramNode, port: DiagramPort, flow = false): { x: number; y: number } {
  const { x: radiusX, y: radiusY } = dimensions(node, flow)
  switch (port) {
    case 'top': return { x: node.x, y: node.y - radiusY }
    case 'bottom': return { x: node.x, y: node.y + radiusY }
    case 'left': return { x: node.x - radiusX, y: node.y }
    case 'right': return { x: node.x + radiusX, y: node.y }
    case 'center': return { x: node.x, y: node.y }
  }
}

function fileStem(title: string): string {
  return title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, '-').slice(0, 70) || 'diagrama'
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => { URL.revokeObjectURL(url) }, 1000)
}

function svgSource(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', (svg.getAttribute('viewBox') ?? '0 0 1000 620').split(' ')[2] ?? '1000')
  clone.setAttribute('height', (svg.getAttribute('viewBox') ?? '0 0 1000 620').split(' ')[3] ?? '620')
  clone.setAttribute('font-family', 'system-ui, sans-serif')
  clone.setAttribute('color', getComputedStyle(svg).color)
  clone.removeAttribute('style')
  return new XMLSerializer().serializeToString(clone)
}

function downloadSvg(svg: SVGSVGElement | null, title: string): void {
  if (svg === null) return
  saveBlob(new Blob([svgSource(svg)], { type: 'image/svg+xml;charset=utf-8' }), fileStem(title) + '.svg')
}

async function downloadPng(svg: SVGSVGElement, title: string): Promise<void> {
  const viewBox = (svg.getAttribute('viewBox') ?? '0 0 1000 620').split(' ').map(Number)
  const width = viewBox[2] ?? 1000
  const height = viewBox[3] ?? 620
  const scale = Math.min(2, 4096 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas no disponible.')
  const url = URL.createObjectURL(new Blob([svgSource(svg)], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => { resolve() }
      img.onerror = () => { reject(new Error('No se pudo rasterizar el diagrama.')) }
      img.src = url
    })
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png') })
    if (!blob) throw new Error('No se pudo crear el PNG.')
    saveBlob(blob, fileStem(title) + '.png')
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Draw any validated graph natively, without an iframe, remote CDN or executable model code.
 * @param spec - The validated diagram JSON.
 * @param onAction - Composer draft callback triggered only by a user click.
 * @returns A scalable SVG, semantic details and export action.
 */
export function DiagramSurface({ spec, onAction }: {
  readonly spec: DiagramSpec
  readonly onAction?: CanvasAction | undefined
}) {
  const p = spec.props
  const flow = p.kind === 'flowchart' || p.kind === 'mindmap' || p.kind === 'network'
  const nodes = layoutFlow(p)
  const auto = nodes !== p.nodes
  const [selected, setSelected] = useState(flow ? '' : p.nodes.find(n => n.shape !== 'point')?.id ?? p.nodes[0]?.id ?? '')
  const [showElements, setShowElements] = useState(!flow)
  const [exportError, setExportError] = useState('')
  const left = Math.min(...nodes.map(n => n.x - dimensions(n, auto).x)) - 35
  const nodeRight = Math.max(...nodes.map(n => n.x + dimensions(n, auto).x))
  const backEdges = auto && p.kind !== 'mindmap' ? (p.edges ?? []).filter(e =>
    (nodes.find(n => n.id === e.from)?.y ?? 0) >= (nodes.find(n => n.id === e.to)?.y ?? 0)) : []
  const right = nodeRight + 35 + backEdges.length * 16
  const top = Math.min(...nodes.map(n => n.y - dimensions(n, auto).y)) - 25
  const bottom = Math.max(...nodes.map(n => n.y + dimensions(n, auto).y)) + 25
  const viewBox = auto ? `${left} ${top} ${right - left} ${bottom - top}` : '0 0 1000 620'
  const svgRef = useRef<SVGSVGElement>(null)
  const arrowId = useId().replaceAll(':', '-') + '-arrow'
  const byId = new Map(nodes.map(node => [node.id, node]))
  const active = byId.get(selected) ?? p.nodes.find(n => n.shape !== 'point')
  const choose = (id: string): void => { setSelected(id); setShowElements(true) }
  if (active === undefined) return <p role="alert">El diagrama no contiene elementos visibles.</p>

  return <section className={css.root} data-phoenix-diagram={p.id} data-diagram-kind={p.kind ?? 'other'}>
    <header className={css.header}>
      <div><h3>{p.title}</h3>{p.subtitle && <p>{p.subtitle}</p>}</div>
      <div className={css.exportActions}>
        <button type="button" className={css.export} onClick={() => { downloadSvg(svgRef.current, p.title) }}>Exportar SVG</button>
        <button type="button" className={css.export} onClick={() => {
          const svg = svgRef.current
          if (!svg) return
          setExportError('')
          void downloadPng(svg, p.title).catch(() => { setExportError('No se pudo exportar el PNG. Usa SVG o vuelve a intentarlo.') })
        }}>PNG</button>
        <button type="button" className={css.export} onClick={() => {
          saveBlob(new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json;charset=utf-8' }), fileStem(p.title) + '.json')
        }}>JSON</button>
      </div>
    </header>
    {exportError && <p role="alert" className={css.note}>{exportError}</p>}
    <div className={css.layout}>
      <div className={css.canvas}>
        <svg ref={svgRef} viewBox={viewBox} style={auto ? { width: Math.max(320, right - left), maxWidth: 'none' } : undefined} role="img" aria-label={'Diagrama: ' + p.title}
          xmlns="http://www.w3.org/2000/svg" className={css.svg}>
          <defs><marker id={arrowId} markerWidth="10" markerHeight="10" refX="8" refY="3"
            orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8 3 L0 6" fill="none" stroke="#64748b" strokeWidth="1.6"/></marker></defs>
          <rect x={auto ? left : 0} y={auto ? top : 0} width={auto ? right - left : 1000}
            height={auto ? bottom - top : 620} rx="12" fill="transparent"/>
          {(p.edges ?? []).map((edge, index) => {
            const from = byId.get(edge.from)
            const to = byId.get(edge.to)
            if (from === undefined || to === undefined) return null
            const radial = auto && p.kind === 'mindmap' && nodes.length <= 9
            const backIndex = backEdges.indexOf(edge)
            const horizontal = Math.abs(to.x - from.x) > Math.abs(to.y - from.y)
            const outPort = radial ? (horizontal ? (to.x > from.x ? 'right' : 'left') : (to.y > from.y ? 'bottom' : 'top')) : backIndex >= 0 ? 'right' : 'bottom'
            const inPort = radial ? (horizontal ? (to.x > from.x ? 'left' : 'right') : (to.y > from.y ? 'top' : 'bottom')) : backIndex >= 0 ? 'right' : 'top'
            const start = anchor(from, edge.fromPort ?? (auto ? outPort : 'center'), auto)
            const end = anchor(to, edge.toPort ?? (auto ? inPort : 'center'), auto)
            const mid = (start.y + end.y) / 2
            const lane = nodeRight + 20 + backIndex * 16
            const positions = radial ? [start, end]
              : backIndex >= 0 ? [start, { x: lane, y: start.y }, { x: lane, y: end.y }, end]
                : auto ? [start, { x: start.x, y: mid }, { x: end.x, y: mid }, end]
                  : [start, ...(edge.via ?? []), end]
            const points = positions.map(point => `${point.x},${point.y}`).join(' ')
            return <g key={`${edge.from}:${edge.to}:${index}`}>
              <polyline points={points} fill="none" stroke="#64748b" strokeWidth={auto ? 2 : 3.2}
                strokeLinecap="round" strokeLinejoin="round"
                strokeDasharray={edge.kind === 'dashed' ? '8 7' : undefined}
                markerEnd={(edge.kind === 'arrow' || (auto && p.kind === 'flowchart' && edge.kind === undefined)) ? `url(#${arrowId})` : undefined}/>
              {edge.label && <title>{edge.label}</title>}
              {edge.label && auto && <text x={(start.x + end.x) / 2} y={mid - 8}
                textAnchor="middle" fontSize="12" fill="currentColor">{edge.label}</text>}
            </g>
          })}
          {nodes.map((node) => {
            if (node.shape === 'point') return null
            const shape = node.shape ?? 'rectangle'
            const focused = selected === node.id
            const size = dimensions(node, auto)
            const textInside = shape === 'rectangle' || shape === 'diamond'
            const labels = labelLines(node.label, textInside ? (auto ? (shape === 'diamond' ? 16 : 24) : 18) : 24)
            const palette = node.y === Math.min(...nodes.map(n => n.y)) ? ['#e8eefb', '#6289c8']
              : node.y === Math.max(...nodes.map(n => n.y)) ? ['#e0f0e8', '#449674'] : ['#eee8f8', '#9477c4']
            return <g key={node.id} className={css.node} role="button" tabIndex={0}
              aria-label={'Ver ' + node.label} aria-pressed={focused}
              onClick={() => { choose(node.id) }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(node.id) }
              }}>
              <title>{node.label + (node.detail ? ': ' + node.detail : '')}</title>
              {focused && !flow && <circle cx={node.x} cy={node.y} r={64}
                fill="none" stroke="#64748b" strokeDasharray="4 4" strokeWidth="2"/>}
              {focused && flow && <rect x={node.x - size.x - 5} y={node.y - size.y - 5}
                width={(size.x + 5) * 2} height={(size.y + 5) * 2} rx="17"
                fill="none" stroke="#64748b" strokeDasharray="4 4" strokeWidth="2"/>}
              {shape === 'circle' && <circle cx={node.x} cy={node.y} r="45" fill="#fce7ee" stroke="#c35d83" strokeWidth="3.5"/>}
              {shape === 'square' && <rect x={node.x - 45} y={node.y - 45} width="90" height="90" rx="2"
                fill="#e1efff" stroke="#4479b2" strokeWidth="3.5"/>}
              {shape === 'rectangle' && <rect x={node.x - size.x} y={node.y - size.y} width={size.x * 2} height={size.y * 2} rx="15"
                fill={auto ? palette[0] : '#e7f1ee'} stroke={auto ? palette[1] : '#56857b'} strokeWidth={auto ? 2 : 3}/>}
              {shape === 'diamond' && <path d={`M ${node.x} ${node.y - size.y} L ${node.x + size.x} ${node.y} L ${node.x} ${node.y + size.y} L ${node.x - size.x} ${node.y} Z`}
                fill="#fff0d7" stroke="#ca9842" strokeWidth="3"/>}
              <text x={node.x} y={textInside ? node.y - (labels.length - 1) * (auto ? 11 : 6) + 5 : node.y + size.y + 20}
                textAnchor="middle" fontSize={auto ? 18 : textInside ? Math.min(14, 62 / labels.length) : 17} fontWeight="600"
                fill={textInside ? '#253346' : 'currentColor'}>
                {labels.map((label, i) => <tspan key={i} x={node.x}
                  dy={i === 0 ? 0 : auto ? 22 : textInside ? Math.min(12, 62 / labels.length) : 19}>{label}</tspan>)}
              </text>
            </g>
          })}
        </svg>
      </div>
      {flow && <button type="button" className={css.export} aria-expanded={showElements}
        onClick={() => { setShowElements(v => !v) }}>Elementos y detalles</button>}
      {showElements && <aside className={css.details}>
        <strong>Elementos</strong>
        <div className={css.list}>
          {p.nodes.filter(node => node.shape !== 'point').map(node =>
            <button type="button" key={node.id} aria-pressed={node.id === selected}
              onClick={() => { choose(node.id) }}>{node.label}</button>)}
        </div>
        <div aria-live="polite" className={css.selected}>
          <strong>{active.label}</strong>
          <p>{active.detail ?? 'Elemento del diagrama'}</p>
        </div>
        {onAction && <button className={css.ask} type="button" onClick={() => {
          onAction(`En el diagrama "${p.title}" he seleccionado "${active.label}". ${active.detail ?? ''} Continúa a partir de este elemento.`, 'draft')
        }}>
          Preguntar a Kira sobre este elemento
        </button>}
      </aside>}
    </div>
    {p.note && <p className={css.note}>{p.note}</p>}
  </section>
}
