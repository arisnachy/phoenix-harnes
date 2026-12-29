import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { display, isRecord, type JsonRecord } from './visual-value.ts'
import css from './PhoenixVisualizer.module.css'
import {
  auditRenderedVisual, emitVisualQaReport, populatedVisualTableRows, preflightVisualSpec,
  projectVisualTable, repairVisualSpec,
} from './visual-quality-gate.ts'

export interface PhoenixVisualizerProps {
  readonly spec: JsonRecord
}

interface VisualRuntimeState {
  readonly signature: string
  readonly spec: JsonRecord
  readonly attempts: number
  readonly preflight: ReturnType<typeof preflightVisualSpec>
  readonly verdict: 'checking' | 'pass' | 'fail'
}

interface VisualSeries {
  readonly key: string
  readonly label: string
}

interface VisualDatum {
  readonly label: string
  readonly values: readonly number[]
}

interface ParsedChart {
  readonly type: 'bar' | 'line' | 'area' | 'scatter' | 'pie' | 'donut'
  readonly series: readonly VisualSeries[]
  readonly data: readonly VisualDatum[]
}

interface CandlestickDatum {
  readonly label: string
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
}

interface ParsedCandlestick {
  readonly data: readonly CandlestickDatum[]
}

interface SportsTeam {
  readonly name: string
  readonly abbreviation?: string
  readonly score?: string
  readonly record?: string
  readonly rank?: string
  readonly logo?: string
}

interface SportsGame {
  readonly league?: string
  readonly status: string
  readonly detail?: string
  readonly date?: string
  readonly venue?: string
  readonly broadcast?: string
  readonly home: SportsTeam
  readonly away: SportsTeam
}

interface StandingRow {
  readonly rank?: string
  readonly team: SportsTeam
  readonly record?: string
  readonly pct?: string
  readonly gb?: string
  readonly streak?: string
  readonly points?: string
}

const VISUAL_TYPES = new Set(['chart', 'table', 'metrics', 'timeline', 'cards', 'progress', 'sports', 'scoreboard', 'standings', 'visual'])

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function formatNumber(value: number): string {
  if (value !== 0 && Math.abs(value) < 1e-8) return value.toExponential(3)
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 }).format(value)
}

function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return undefined
}

function safeImageSource(value: unknown): string | undefined {
  const source = nonEmpty(value)
  if (source === undefined) return undefined
  return /^(https?:|blob:|data:image\/|\/|\.\/|\.\.\/)/i.test(source) ? source : undefined
}

function teamInitials(team: SportsTeam): string {
  if (team.abbreviation !== undefined) return team.abbreviation.slice(0, 4).toUpperCase()
  const initials = team.name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase() ?? '').join('')
  return initials || '?'
}

function visualType(spec: JsonRecord): string | undefined {
  const explicit = nonEmpty(spec.visualType)
  if (explicit !== undefined) return explicit.toLowerCase()
  const kind = nonEmpty(spec.kind)
  if (kind !== undefined && VISUAL_TYPES.has(kind.toLowerCase())) return kind.toLowerCase()
  const type = nonEmpty(spec.type)
  if (type !== undefined && VISUAL_TYPES.has(type.toLowerCase())) return type.toLowerCase()
  if (Array.isArray(spec.games) || Array.isArray(spec.matchups)) return 'sports'
  if (Array.isArray(spec.standings)) return 'standings'
  if (nonEmpty(spec.chartType) !== undefined || Array.isArray(spec.series)) return 'chart'
  if (Array.isArray(spec.columns) && Array.isArray(spec.rows)) return 'table'
  if (Array.isArray(spec.metrics)) return 'metrics'
  if (Array.isArray(spec.timeline)) return 'timeline'
  if (Array.isArray(spec.cards)) return 'cards'
  if (Array.isArray(spec.progress)) return 'progress'
  return undefined
}

/**
 * Check whether a JSON artifact uses the Phoenix rich-visual contract or a compatible legacy shape.
 * @param spec - Structured artifact payload to inspect.
 * @returns Whether the payload can be rendered by the rich visual surface.
 */
export function supportsPhoenixVisual(spec: JsonRecord): boolean {
  return visualType(spec) !== undefined
}

function header(spec: JsonRecord): ReactNode {
  const title = nonEmpty(spec.title)
  const subtitle = nonEmpty(spec.subtitle) ?? nonEmpty(spec.description)
  if (title === undefined && subtitle === undefined) return null
  return (
    <div className={css.heading}>
      {title !== undefined && <strong>{title}</strong>}
      {subtitle !== undefined && <span>{subtitle}</span>}
    </div>
  )
}

function parseSeries(spec: JsonRecord, data: readonly unknown[]): readonly VisualSeries[] {
  if (Array.isArray(spec.series)) {
    const parsed = spec.series
      .filter(isRecord)
      .map((item) => {
        const key = nonEmpty(item.dataKey) ?? nonEmpty(item.key) ?? nonEmpty(item.id)
        if (key === undefined) return undefined
        return { key, label: nonEmpty(item.label) ?? nonEmpty(item.name) ?? key }
      })
      .filter((item): item is VisualSeries => item !== undefined)
      .slice(0, 8)
    if (parsed.length > 0) return parsed
  }
  const first = data.find(isRecord)
  if (first === undefined) return []
  const xKey = nonEmpty(spec.xKey) ?? 'label'
  return Object.entries(first)
    .filter(([key, value]) => key !== xKey && number(value) !== undefined)
    .slice(0, 8)
    .map(([key]) => ({ key, label: key }))
}

function parseChart(spec: JsonRecord): ParsedChart | undefined {
  const raw = Array.isArray(spec.data) ? spec.data : Array.isArray(spec.rows) ? spec.rows : []
  const rows = raw.filter(isRecord)
  if (rows.length === 0) return undefined
  const xKey = nonEmpty(spec.xKey) ?? nonEmpty(spec.categoryKey) ?? 'label'
  const series = parseSeries(spec, rows)
  if (series.length === 0) return undefined
  const data: VisualDatum[] = []
  for (const [index, row] of rows.entries()) {
    const values = series.map(item => number(row[item.key]) ?? 0)
    data.push({ label: display(row[xKey]) || String(index + 1), values })
  }
  const requested = (nonEmpty(spec.chartType) ?? 'bar').toLowerCase()
  const type: ParsedChart['type'] = requested === 'line' || requested === 'area'
    || requested === 'scatter' || requested === 'pie' || requested === 'donut'
    ? requested
    : 'bar'
  return { type, series, data: data.slice(0, 80) }
}

function candlestickSource(spec: JsonRecord): readonly unknown[] {
  const nested = isRecord(spec.data) ? spec.data : undefined
  return [spec.candles, spec.ohlc, spec.data, spec.rows, nested?.candles, nested?.ohlc, nested?.rows]
    .find(Array.isArray) ?? []
}

function candlestickLabel(row: JsonRecord, index: number): string {
  const raw = row.time ?? row.openTime ?? row.timestamp ?? row.date
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const date = new Date(raw)
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    }
  }
  return display(raw) || String(index + 1)
}

function parseCandlestick(spec: JsonRecord): ParsedCandlestick | undefined {
  if ((nonEmpty(spec.chartType) ?? '').toLowerCase() !== 'candlestick') return undefined
  const rows = candlestickSource(spec).filter(isRecord)
  const data: CandlestickDatum[] = []
  for (const [index, row] of rows.entries()) {
    const open = number(row.open)
    const high = number(row.high)
    const low = number(row.low)
    const close = number(row.close)
    if (open === undefined || high === undefined || low === undefined || close === undefined) continue
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue
    data.push({
      label: candlestickLabel(row, index),
      open,
      high,
      low,
      close,
    })
  }
  return data.length === 0 ? undefined : { data: data.slice(-160) }
}

function CandlestickChart({ chart }: { readonly chart: ParsedCandlestick }) {
  const width = 900
  const height = 360
  const left = 74
  const right = 20
  const top = 20
  const bottom = 54
  const rawMin = Math.min(...chart.data.map(item => item.low))
  const rawMax = Math.max(...chart.data.map(item => item.high))
  const rawSpan = rawMax - rawMin
  const pad = rawSpan > 0 ? rawSpan * 0.06 : Math.max(Math.abs(rawMax) * 0.01, 1)
  const min = rawMin - pad
  const max = rawMax + pad
  const plotHeight = height - top - bottom
  const plotWidth = width - left - right
  const y = (value: number): number => top + (max - value) / (max - min) * plotHeight
  const slot = plotWidth / Math.max(chart.data.length, 1)
  const bodyWidth = Math.max(2, Math.min(14, slot * 0.62))
  const labelEvery = Math.max(1, Math.ceil(chart.data.length / 7))
  const ticks = Array.from({ length: 5 }, (_, index) => min + (max - min) * index / 4)

  return (
    <div className={css.chartScroller}>
      <svg
        className={css.chart}
        viewBox={'0 0 ' + width + ' ' + height}
        role="img"
        aria-label="candlestick chart"
      >
        {ticks.map((tick) => {
          const yy = y(tick)
          return (
            <g key={tick}>
              <line className={css.grid} x1={left} y1={yy} x2={width - right} y2={yy} />
              <text className={css.axisLabel} x={left - 8} y={yy + 4} textAnchor="end">{formatNumber(tick)}</text>
            </g>
          )
        })}
        <line className={css.axis} x1={left} y1={top} x2={left} y2={height - bottom} />
        <line className={css.axis} x1={left} y1={height - bottom} x2={width - right} y2={height - bottom} />
        {chart.data.map((candle, index) => {
          const x = left + slot * index + slot / 2
          const rising = candle.close >= candle.open
          const tone = rising
            ? 'var(--phoenix-visual-up, #16a34a)'
            : 'var(--phoenix-visual-down, #dc2626)'
          const bodyTop = y(Math.max(candle.open, candle.close))
          const bodyBottom = y(Math.min(candle.open, candle.close))
          return (
            <g key={index} data-phoenix-visual-mark="candlestick">
              <line
                x1={x}
                y1={y(candle.high)}
                x2={x}
                y2={y(candle.low)}
                stroke={tone}
                strokeWidth="1.5"
              />
              <rect
                x={x - bodyWidth / 2}
                y={bodyTop}
                width={bodyWidth}
                height={Math.max(1, bodyBottom - bodyTop)}
                rx="1"
                fill={tone}
                stroke={tone}
              >
                <title>{candle.label + ' · O ' + formatNumber(candle.open) + ' · H ' + formatNumber(candle.high) + ' · L ' + formatNumber(candle.low) + ' · C ' + formatNumber(candle.close)}</title>
              </rect>
            </g>
          )
        })}
        {chart.data.map((candle, index) => index % labelEvery === 0 || index === chart.data.length - 1
          ? (
            <text
              key={index}
              className={css.axisLabel}
              x={left + slot * index + slot / 2}
              y={height - 24}
              textAnchor="middle"
            >
              {candle.label.slice(0, 18)}
            </text>
          )
          : null)}
      </svg>
    </div>
  )
}

function color(index: number): string {
  const palette = [
    'var(--phoenix-visual-series-1, #2563eb)',
    'var(--phoenix-visual-series-2, #06b6d4)',
    'var(--phoenix-visual-series-3, #8b5cf6)',
    'var(--phoenix-visual-series-4, #10b981)',
    'var(--phoenix-visual-series-5, #f59e0b)',
    'var(--phoenix-visual-series-6, #ef4444)',
    'var(--phoenix-visual-series-7, #ec4899)',
    'var(--phoenix-visual-series-8, #64748b)',
  ] as const
  return palette[index % palette.length] ?? palette[0]
}

function Legend({ series }: { readonly series: readonly VisualSeries[] }) {
  if (series.length === 0) return null
  return (
    <div className={css.legend} aria-label="Chart legend">
      {series.map((item, index) => (
        <span key={item.key}><i style={{ background: color(index) }} />{item.label}</span>
      ))}
    </div>
  )
}

/** Bar axes include zero and use readable evenly spaced numeric ticks. */
function barScale(rawMin: number, rawMax: number): { min: number; max: number; ticks: number[] } | undefined {
  const span = rawMax - rawMin || 1
  if (!Number.isFinite(span)) return undefined
  const unit = 10 ** Math.floor(Math.log10(span / 4))
  if (!Number.isFinite(unit) || unit <= 0) return undefined
  const step = ([1, 2, 2.5, 5, 10].find(value => value * unit >= span / 4) ?? 10) * unit
  const min = Math.floor(rawMin / step) * step
  const max = Math.max(min + step, Math.ceil(rawMax / step) * step)
  const count = Math.round((max - min) / step)
  if (!Number.isFinite(count) || count < 1 || count > 12) return undefined
  return { min, max, ticks: Array.from({ length: count + 1 }, (_, index) => min + index * step) }
}

function cartesianGeometry(chart: ParsedChart) {
  const width = 640
  const height = 330
  const left = 70
  const right = 24
  const top = 34
  const bottom = 62
  const values = chart.data.flatMap(item => item.values)
  const rawMin = Math.min(...values, 0)
  const rawMax = Math.max(...values, 0)
  const span = rawMax - rawMin || 1
  const scale = chart.type === 'bar' ? barScale(rawMin, rawMax) : undefined
  const min = scale?.min ?? rawMin - span * 0.08
  const max = scale?.max ?? rawMax + span * 0.08
  const y = (value: number): number => top + (max - value) / (max - min) * (height - top - bottom)
  const x = (index: number): number => chart.type === 'bar'
    ? left + (index + 0.5) * (width - left - right) / Math.max(1, chart.data.length)
    : chart.data.length <= 1
      ? (left + width - right) / 2
      : left + index * (width - left - right) / (chart.data.length - 1)
  return { width, height, left, right, top, bottom, min, max, y, x, ticks: scale?.ticks }
}

function CartesianChart({ chart }: { readonly chart: ParsedChart }) {
  const g = cartesianGeometry(chart)
  const ticks = g.ticks ?? Array.from({ length: 5 }, (_, index) => g.min + (g.max - g.min) * index / 4)
  const labelEvery = Math.max(1, Math.ceil(chart.data.length / 8))
  const plotWidth = g.width - g.left - g.right
  const slot = plotWidth / Math.max(chart.data.length, 1)
  const groupWidth = Math.min(slot * 0.64, chart.series.length === 1 ? 128 : 192)
  const barWidth = Math.max(2, groupWidth / Math.max(chart.series.length, 1))
  const showValues = chart.type === 'bar' && chart.data.length * chart.series.length <= 12 && barWidth >= 30

  return (
    <div className={css.chartScroller}>
      <svg
        className={css.chart}
        viewBox={'0 0 ' + g.width + ' ' + g.height}
        role="img"
        aria-label={chart.type + ' chart'}
      >
        {ticks.map((tick) => {
          const yy = g.y(tick)
          return (
            <g key={tick}>
              <line className={css.grid} x1={g.left} y1={yy} x2={g.width - g.right} y2={yy} />
              <text className={css.axisLabel} x={g.left - 8} y={yy + 4} textAnchor="end">{formatNumber(tick)}</text>
            </g>
          )
        })}
        <line className={css.axis} x1={g.left} y1={g.top} x2={g.left} y2={g.height - g.bottom} />
        <line className={css.axis} x1={g.left} y1={g.y(0)} x2={g.width - g.right} y2={g.y(0)} />

        {chart.type === 'bar' && chart.data.flatMap((datum, pointIndex) =>
          datum.values.map((value, seriesIndex) => {
            const base = g.y(0)
            const valueY = g.y(value)
            const x = g.left + pointIndex * slot + (slot - groupWidth) / 2 + seriesIndex * barWidth
            return (
              <g key={pointIndex + '-' + seriesIndex}>
                <rect
                  data-phoenix-visual-mark="bar"
                  className={css.bar}
                  x={x}
                  y={Math.min(base, valueY)}
                  width={Math.max(1, barWidth - 2)}
                  height={Math.max(1, Math.abs(base - valueY))}
                  rx="1"
                  fill={color(seriesIndex)}
                >
                  <title>{datum.label + ' · ' + (chart.series[seriesIndex]?.label ?? 'Series') + ': ' + formatNumber(value)}</title>
                </rect>
                {showValues && <text
                  data-phoenix-value-label="true"
                  className={css.valueLabel}
                  x={x + Math.max(1, barWidth - 2) / 2}
                  y={valueY + (value < 0 ? 14 : -7)}
                  textAnchor="middle"
                >{formatNumber(value)}</text>}
              </g>
            )
          }),
        )}

        {(chart.type === 'line' || chart.type === 'area') && chart.series.map((series, seriesIndex) => {
          const points = chart.data.map((datum, pointIndex) => g.x(pointIndex) + ',' + g.y(datum.values[seriesIndex] ?? 0)).join(' ')
          const areaPoints = g.left + ',' + g.y(0) + ' ' + points + ' ' + (g.width - g.right) + ',' + g.y(0)
          return (
            <g key={series.key}>
              {chart.type === 'area' && <polygon points={areaPoints} fill={color(seriesIndex)} opacity="0.12" />}
              <polyline className={css.line} points={points} fill="none" stroke={color(seriesIndex)} />
              {chart.data.map((datum, pointIndex) => (
                <circle
                  key={pointIndex}
                  data-phoenix-visual-mark={chart.type === 'area' ? 'area-point' : 'line-point'}
                  className={css.point}
                  cx={g.x(pointIndex)}
                  cy={g.y(datum.values[seriesIndex] ?? 0)}
                  r="4"
                  fill={color(seriesIndex)}
                >
                  <title>{datum.label + ' · ' + series.label + ': ' + formatNumber(datum.values[seriesIndex] ?? 0)}</title>
                </circle>
              ))}
            </g>
          )
        })}

        {chart.type === 'scatter' && chart.series.map((series, seriesIndex) =>
          chart.data.map((datum, pointIndex) => (
            <circle
              key={series.key + '-' + pointIndex}
              data-phoenix-visual-mark="scatter-point"
              className={css.point}
              cx={g.x(pointIndex)}
              cy={g.y(datum.values[seriesIndex] ?? 0)}
              r="5"
              fill={color(seriesIndex)}
            >
              <title>{datum.label + ' · ' + series.label + ': ' + formatNumber(datum.values[seriesIndex] ?? 0)}</title>
            </circle>
          )),
        )}

        {chart.data.map((datum, index) => index % labelEvery === 0 || index === chart.data.length - 1
          ? <text key={index} data-phoenix-category-label="true" className={css.axisLabel}
            x={g.x(index)} y={g.height - 24} textAnchor="middle" aria-label={datum.label}>
            {datum.label.length <= Math.max(14, Math.floor(slot / 6))
              ? datum.label : datum.label.slice(0, Math.max(12, Math.floor(slot / 6) - 1)) + '…'}
          </text>
          : null)}
      </svg>
    </div>
  )
}

function PolarChart({ chart }: { readonly chart: ParsedChart }) {
  const values = chart.data.map(item => Math.max(0, item.values[0] ?? 0))
  const total = values.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return <div className={css.empty}>No positive values to plot.</div>
  const radius = 72
  const circumference = 2 * Math.PI * radius
  let offset = 0
  return (
    <div className={css.polarWrap}>
      <svg className={css.polar} viewBox="0 0 200 200" role="img" aria-label={chart.type + ' chart'}>
        <g transform="rotate(-90 100 100)">
          {chart.data.map((datum, index) => {
            const value = Math.max(0, datum.values[0] ?? 0)
            const length = value / total * circumference
            const dashOffset = -offset
            offset += length
            return (
              <circle
                key={index}
                data-phoenix-visual-mark={chart.type === 'donut' ? 'donut-slice' : 'pie-slice'}
                cx="100"
                cy="100"
                r={radius}
                fill="none"
                stroke={color(index)}
                strokeWidth={chart.type === 'donut' ? 30 : 72}
                strokeDasharray={length + ' ' + (circumference - length)}
                strokeDashoffset={dashOffset}
              >
                <title>{datum.label + ': ' + formatNumber(value)}</title>
              </circle>
            )
          })}
        </g>
        {chart.type === 'donut' && (
          <g>
            <text className={css.donutValue} x="100" y="96" textAnchor="middle">{formatNumber(total)}</text>
            <text className={css.donutLabel} x="100" y="116" textAnchor="middle">total</text>
          </g>
        )}
      </svg>
      <div className={css.polarLegend}>
        {chart.data.slice(0, 14).map((item, index) => (
          <span key={index}><i style={{ background: color(index) }} />{item.label}<b>{formatNumber(values[index] ?? 0)}</b></span>
        ))}
      </div>
    </div>
  )
}

function ChartView({ spec }: { readonly spec: JsonRecord }) {
  const candlestick = parseCandlestick(spec)
  if (candlestick !== undefined) {
    return (
      <section
        className={css.section}
        data-phoenix-visual-kind="chart"
        data-phoenix-chart-type="candlestick"
        data-phoenix-expected-marks={candlestick.data.length}
      >
        {header(spec)}
        <CandlestickChart chart={candlestick} />
      </section>
    )
  }

  const chart = parseChart(spec)
  if (chart === undefined) return <Fallback spec={spec} />
  const expectedMarks = chart.type === 'pie' || chart.type === 'donut'
    ? chart.data.length
    : chart.data.length * chart.series.length
  return (
    <section
      className={css.section}
      data-phoenix-visual-kind="chart"
      data-phoenix-chart-type={chart.type}
      data-phoenix-expected-marks={expectedMarks}
    >
      {header(spec)}
      <Legend series={chart.series} />
      {chart.type === 'pie' || chart.type === 'donut'
        ? <PolarChart chart={chart} />
        : <CartesianChart chart={chart} />}
    </section>
  )
}


function TableView({ spec }: { readonly spec: JsonRecord }) {
  const parsed = projectVisualTable(spec)
  if (parsed === undefined) return <Fallback spec={spec} />
  const rows = populatedVisualTableRows(spec)
  return (
    <section className={css.section} data-phoenix-visual-kind="table">
      {header(spec)}
      <div className={css.tableWrap}>
        <table className={css.table}>
          <thead><tr>{parsed.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 200).map((row, rowIndex) => (
            <tr key={rowIndex}>{parsed.columns.map((column, cellIndex) => <td key={column + '-' + cellIndex}>{display(row[cellIndex])}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
      {rows.length > 200 && <div className={css.caption}>Showing 200 of {rows.length} rows.</div>}
    </section>
  )
}

function MetricsView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.metrics) ? spec.metrics : Array.isArray(spec.data) ? spec.data : []
  const metrics = source.filter(isRecord).slice(0, 12)
  if (metrics.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="metrics">
      {header(spec)}
      <div className={css.metrics}>
        {metrics.map((metric, index) => (
          <article className={css.metric} key={index}>
            <span>{nonEmpty(metric.label) ?? nonEmpty(metric.name) ?? 'Metric'}</span>
            <strong>{display(metric.value)}</strong>
            {(metric.delta !== undefined || metric.change !== undefined) && (
              <em data-direction={(number(metric.delta ?? metric.change) ?? 0) >= 0 ? 'up' : 'down'}>
                {display(metric.delta ?? metric.change)}
              </em>
            )}
            {(nonEmpty(metric.detail) ?? nonEmpty(metric.hint)) !== undefined && (
              <small>{nonEmpty(metric.detail) ?? nonEmpty(metric.hint)}</small>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

function TimelineView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.timeline)
    ? spec.timeline
    : Array.isArray(spec.items) ? spec.items : Array.isArray(spec.data) ? spec.data : []
  const items = source.filter(isRecord).slice(0, 80)
  if (items.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="timeline">
      {header(spec)}
      <ol className={css.timeline}>
        {items.map((item, index) => (
          <li key={index} data-status={nonEmpty(item.status) ?? undefined}>
            <span className={css.timelineDot} aria-hidden="true" />
            <div>
              <div className={css.timelineTop}>
                <strong>{nonEmpty(item.title) ?? nonEmpty(item.label) ?? 'Event'}</strong>
                {(nonEmpty(item.time) ?? nonEmpty(item.date)) !== undefined && <time>{nonEmpty(item.time) ?? nonEmpty(item.date)}</time>}
              </div>
              {(nonEmpty(item.detail) ?? nonEmpty(item.description) ?? nonEmpty(item.text)) !== undefined && (
                <p>{nonEmpty(item.detail) ?? nonEmpty(item.description) ?? nonEmpty(item.text)}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

function CardsView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.cards) ? spec.cards : Array.isArray(spec.items) ? spec.items : Array.isArray(spec.data) ? spec.data : []
  const items = source.filter(isRecord).slice(0, 24)
  if (items.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="cards">
      {header(spec)}
      <div className={css.cards}>
        {items.map((item, index) => (
          <article className={css.infoCard} key={index}>
            {(nonEmpty(item.eyebrow) ?? nonEmpty(item.category)) !== undefined && (
              <span>{nonEmpty(item.eyebrow) ?? nonEmpty(item.category)}</span>
            )}
            <strong>{nonEmpty(item.title) ?? nonEmpty(item.label) ?? 'Item'}</strong>
            {(nonEmpty(item.description) ?? nonEmpty(item.text)) !== undefined && (
              <p>{nonEmpty(item.description) ?? nonEmpty(item.text)}</p>
            )}
            {item.value !== undefined && <b>{display(item.value)}</b>}
          </article>
        ))}
      </div>
    </section>
  )
}


function parseSportsTeam(value: unknown, fallbackName?: unknown, fallbackScore?: unknown, fallbackRecord?: unknown): SportsTeam {
  const source = isRecord(value) ? value : {}
  const name = nonEmpty(source.name)
    ?? nonEmpty(source.displayName)
    ?? nonEmpty(source.team)
    ?? scalar(fallbackName)
    ?? 'Team'
  const abbreviation = nonEmpty(source.abbreviation) ?? nonEmpty(source.abbr) ?? nonEmpty(source.shortName)
  const score = scalar(source.score) ?? scalar(fallbackScore)
  const record = scalar(source.record) ?? scalar(fallbackRecord)
  const rank = scalar(source.rank) ?? scalar(source.seed)
  const logo = safeImageSource(source.logo) ?? safeImageSource(source.logoUrl) ?? safeImageSource(source.image)
  return {
    name,
    ...(abbreviation === undefined ? {} : { abbreviation }),
    ...(score === undefined ? {} : { score }),
    ...(record === undefined ? {} : { record }),
    ...(rank === undefined ? {} : { rank }),
    ...(logo === undefined ? {} : { logo }),
  }
}

function parseSportsGame(value: unknown): SportsGame | undefined {
  if (!isRecord(value)) return undefined
  const homeValue = isRecord(value.home) ? value.home : isRecord(value.homeTeam) ? value.homeTeam : undefined
  const awayValue = isRecord(value.away) ? value.away : isRecord(value.awayTeam) ? value.awayTeam : undefined
  const home = parseSportsTeam(homeValue, value.homeTeam ?? value.homeName, value.homeScore, value.homeRecord)
  const away = parseSportsTeam(awayValue, value.awayTeam ?? value.awayName, value.awayScore, value.awayRecord)
  const status = nonEmpty(value.status) ?? nonEmpty(value.state) ?? nonEmpty(value.phase) ?? 'Scheduled'
  const detailParts = [scalar(value.clock), scalar(value.period), scalar(value.detail)].filter((item): item is string => item !== undefined)
  const detail = detailParts.length > 0 ? detailParts.join(' · ') : undefined
  const league = nonEmpty(value.league) ?? nonEmpty(value.competition)
  const date = scalar(value.date) ?? scalar(value.startTime) ?? scalar(value.time)
  const venue = nonEmpty(value.venue)
  const broadcast = nonEmpty(value.broadcast) ?? nonEmpty(value.network)
  return {
    status,
    home,
    away,
    ...(league === undefined ? {} : { league }),
    ...(detail === undefined ? {} : { detail }),
    ...(date === undefined ? {} : { date }),
    ...(venue === undefined ? {} : { venue }),
    ...(broadcast === undefined ? {} : { broadcast }),
  }
}

function TeamMark({ team }: { readonly team: SportsTeam }) {
  if (team.logo !== undefined) {
    return <img className={css.teamLogo} src={team.logo} alt="" loading="lazy" referrerPolicy="no-referrer" />
  }
  return <span className={css.teamMark} aria-hidden="true">{teamInitials(team)}</span>
}

function TeamScoreRow({ team }: { readonly team: SportsTeam }) {
  return (
    <div className={css.sportsTeam}>
      <TeamMark team={team} />
      <div className={css.teamIdentity}>
        <strong>{team.name}</strong>
        {(team.record !== undefined || team.rank !== undefined) && (
          <span>
            {team.rank !== undefined ? '#' + team.rank : ''}
            {team.rank !== undefined && team.record !== undefined ? ' · ' : ''}
            {team.record ?? ''}
          </span>
        )}
      </div>
      <b className={css.teamScore}>{team.score ?? '—'}</b>
    </div>
  )
}

function ScoreboardView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.games)
    ? spec.games
    : Array.isArray(spec.matchups)
      ? spec.matchups
      : Array.isArray(spec.data)
        ? spec.data
        : []
  const games = source.map(parseSportsGame).filter((item): item is SportsGame => item !== undefined).slice(0, 24)
  if (games.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="sports">
      {header(spec)}
      <div className={css.scoreboardGrid}>
        {games.map((game, index) => {
          const state = game.status.toLowerCase()
          return (
            <article className={css.gameCard} key={index}>
              <div className={css.gameMeta}>
                <span>{game.league ?? 'Game'}</span>
                <strong data-state={state}>{game.status}{game.detail !== undefined ? ' · ' + game.detail : ''}</strong>
              </div>
              <TeamScoreRow team={game.away} />
              <TeamScoreRow team={game.home} />
              {(game.date !== undefined || game.venue !== undefined || game.broadcast !== undefined) && (
                <div className={css.gameFooter}>
                  {game.date !== undefined && <span>{game.date}</span>}
                  {game.venue !== undefined && <span>{game.venue}</span>}
                  {game.broadcast !== undefined && <span>{game.broadcast}</span>}
                </div>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}

function parseStanding(value: unknown, index: number): StandingRow | undefined {
  if (!isRecord(value)) return undefined
  const nestedTeam = isRecord(value.team) ? value.team : undefined
  const team = parseSportsTeam(
    nestedTeam,
    nestedTeam === undefined ? value.team ?? value.name : undefined,
    undefined,
    value.record,
  )
  const rank = scalar(value.rank) ?? scalar(value.position) ?? scalar(value.seed) ?? String(index + 1)
  const record = scalar(value.record) ?? team.record
  const pct = scalar(value.pct) ?? scalar(value.percentage) ?? scalar(value.winPct)
  const gb = scalar(value.gb) ?? scalar(value.gamesBehind)
  const streak = scalar(value.streak)
  const points = scalar(value.points) ?? scalar(value.pts)
  return {
    team,
    ...(rank === undefined ? {} : { rank }),
    ...(record === undefined ? {} : { record }),
    ...(pct === undefined ? {} : { pct }),
    ...(gb === undefined ? {} : { gb }),
    ...(streak === undefined ? {} : { streak }),
    ...(points === undefined ? {} : { points }),
  }
}

function StandingsView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.standings)
    ? spec.standings
    : Array.isArray(spec.teams)
      ? spec.teams
      : Array.isArray(spec.data)
        ? spec.data
        : []
  const rows = source.map(parseStanding).filter((item): item is StandingRow => item !== undefined).slice(0, 80)
  if (rows.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="standings">
      {header(spec)}
      <div className={css.tableWrap}>
        <table className={`${css.table} ${css.standingsTable}`}>
          <thead>
            <tr><th>#</th><th>Team</th><th>Record</th><th>PCT</th><th>GB</th><th>Streak</th><th>Pts</th></tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <td>{row.rank ?? index + 1}</td>
                <td>
                  <span className={css.standingTeam}>
                    <TeamMark team={row.team} />
                    <span>
                      <strong>{row.team.name}</strong>
                      {row.team.abbreviation !== undefined && <small>{row.team.abbreviation}</small>}
                    </span>
                  </span>
                </td>
                <td>{row.record ?? '—'}</td>
                <td>{row.pct ?? '—'}</td>
                <td>{row.gb ?? '—'}</td>
                <td>{row.streak ?? '—'}</td>
                <td>{row.points ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function ProgressView({ spec }: { readonly spec: JsonRecord }) {
  const source = Array.isArray(spec.progress)
    ? spec.progress
    : Array.isArray(spec.items) ? spec.items : Array.isArray(spec.data) ? spec.data : []
  const items = source.filter(isRecord).slice(0, 40)
  if (items.length === 0) return <Fallback spec={spec} />
  return (
    <section className={css.section} data-phoenix-visual-kind="progress">
      {header(spec)}
      <div className={css.progressList}>
        {items.map((item, index) => {
          const value = number(item.value) ?? 0
          const max = Math.max(number(item.max) ?? 100, 1)
          const percent = Math.max(0, Math.min(100, value / max * 100))
          return (
            <div className={css.progressItem} key={index}>
              <div><span>{nonEmpty(item.label) ?? nonEmpty(item.title) ?? 'Progress'}</span><b>{formatNumber(value)} / {formatNumber(max)}</b></div>
              <div className={css.progressTrack}><i style={{ width: percent + '%' }} /></div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Fallback({ spec }: { readonly spec: JsonRecord }) {
  return <pre className={css.fallback} data-phoenix-visual-fallback="true">{JSON.stringify(spec, null, 2)}</pre>
}

/**
 * Render a rich, dependency-free Phoenix visual surface for structured artifacts.
 * @param props - Visual specification supplied by a tool or model artifact.
 * @returns The responsive visualization surface or a safe structured fallback.
 */
function PhoenixVisualizerContent({ spec }: PhoenixVisualizerProps) {
  const kind = visualType(spec)
  switch (kind) {
    case 'chart':
      return <ChartView spec={spec} />
    case 'table':
      return <TableView spec={spec} />
    case 'metrics':
      return <MetricsView spec={spec} />
    case 'timeline':
      return <TimelineView spec={spec} />
    case 'cards':
      return <CardsView spec={spec} />
    case 'progress':
      return <ProgressView spec={spec} />
    case 'sports':
    case 'scoreboard':
      return <ScoreboardView spec={spec} />
    case 'standings':
      return <StandingsView spec={spec} />
    case 'visual': {
      if (Array.isArray(spec.games) || Array.isArray(spec.matchups)) return <ScoreboardView spec={spec} />
      if (Array.isArray(spec.standings)) return <StandingsView spec={spec} />
      if (Array.isArray(spec.metrics)) return <MetricsView spec={spec} />
      if (Array.isArray(spec.timeline)) return <TimelineView spec={spec} />
      if (Array.isArray(spec.cards)) return <CardsView spec={spec} />
      if (Array.isArray(spec.progress)) return <ProgressView spec={spec} />
      if (nonEmpty(spec.chartType) !== undefined || Array.isArray(spec.series)) return <ChartView spec={spec} />
      if (Array.isArray(spec.columns) && Array.isArray(spec.rows)) return <TableView spec={spec} />
      return <Fallback spec={spec} />
    }
    default:
      return <Fallback spec={spec} />
  }
}


function stableSpecSignature(spec: JsonRecord): string {
  try {
    return JSON.stringify(spec)
  } catch {
    return 'unserializable-visual-spec'
  }
}

function prepareVisualSpec(spec: JsonRecord): {
  readonly spec: JsonRecord
  readonly attempts: number
  readonly preflight: ReturnType<typeof preflightVisualSpec>
} {
  let current = spec
  let preflight = preflightVisualSpec(current)
  let attempts = 0
  for (const attempt of [1, 2] as const) {
    if (preflight.valid) break
    const repaired = repairVisualSpec(current, attempt)
    if (!repaired.changed) continue
    attempts = attempt
    current = repaired.spec
    preflight = preflightVisualSpec(current)
  }
  return { spec: current, attempts, preflight }
}

/**
 * Render through a deterministic Visual QA gate. Schema failures are repaired
 * before render; browser-output failures get at most two bounded repair passes.
 * A failed visual is blocked instead of exposing raw JSON as a successful chart.
 */
export function PhoenixVisualizer({ spec }: PhoenixVisualizerProps) {
  const signature = useMemo(() => stableSpecSignature(spec), [spec])
  const prepared = useMemo(() => prepareVisualSpec(spec), [signature])
  const [runtime, setRuntime] = useState<VisualRuntimeState>(() => ({
    signature,
    spec: prepared.spec,
    attempts: prepared.attempts,
    preflight: prepared.preflight,
    verdict: prepared.preflight.valid ? 'checking' as const : 'fail' as const,
  }))
  const active = runtime.signature === signature
    ? runtime
    : {
      signature,
      spec: prepared.spec,
      attempts: prepared.attempts,
      preflight: prepared.preflight,
      verdict: prepared.preflight.valid ? 'checking' as const : 'fail' as const,
    }
  const rootRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (runtime.signature !== signature) {
      setRuntime({
        signature,
        spec: prepared.spec,
        attempts: prepared.attempts,
        preflight: prepared.preflight,
        verdict: prepared.preflight.valid ? 'checking' : 'fail',
      })
      return
    }

    if (!active.preflight.valid) {
      emitVisualQaReport({
        visualType: typeof active.spec.visualType === 'string' ? active.spec.visualType : 'visual',
        expectedMarks: 0,
        renderedMarks: 0,
        dimensions: null,
        fallbackUsed: false,
        invalidCoordinates: 0,
        clipped: false,
        repairAttempts: active.attempts,
        verdict: 'fail',
        issues: active.preflight.issues,
        needsVisionReview: true,
      })
      return
    }

    const root = rootRef.current
    if (root === null) return
    const report = auditRenderedVisual(root, active.spec, active.attempts)
    if (report.verdict === 'pass') {
      emitVisualQaReport(report)
      if (active.verdict !== 'pass') setRuntime(current => ({ ...current, verdict: 'pass' }))
      return
    }

    for (let next = active.attempts + 1; next <= 2; next += 1) {
      const repaired = repairVisualSpec(active.spec, next as 1 | 2)
      if (!repaired.changed) continue
      const preflight = preflightVisualSpec(repaired.spec)
      setRuntime({
        signature,
        spec: repaired.spec,
        attempts: next,
        preflight,
        verdict: preflight.valid ? 'checking' : 'fail',
      })
      return
    }

    emitVisualQaReport(report)
    if (active.verdict !== 'fail') setRuntime(current => ({ ...current, verdict: 'fail' }))
  }, [
    active.attempts,
    active.preflight,
    active.spec,
    active.verdict,
    prepared.attempts,
    prepared.preflight,
    prepared.spec,
    runtime.signature,
    signature,
  ])

  if (!active.preflight.valid || active.verdict === 'fail') {
    return (
      <section className={css.section} data-phoenix-visual-qa="fail">
        <div className={css.empty}>
          {active.preflight.issues.includes('table-empty-data') || active.preflight.issues.includes('table-no-rows')
            ? 'La tabla no contiene datos verificables. Consulta la fuente de datos y vuelve a generarla.'
            : active.preflight.issues.some(issue => issue.startsWith('candlestick-'))
              ? 'No se pudo representar esta gráfica: las velas necesitan OHLC válido (apertura, máximo, mínimo y cierre). Para un ejemplo ficticio usa demo:true.'
              : 'No se pudo representar esta gráfica con los datos recibidos. Comprueba los valores numéricos de cada serie.'}
        </div>
      </section>
    )
  }

  return (
    <div ref={rootRef} data-phoenix-visual-qa={active.verdict}>
      <PhoenixVisualizerContent spec={active.spec} />
    </div>
  )
}
