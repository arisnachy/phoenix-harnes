import { Component, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { VisualIntelligenceSpec } from './VisualIntelligenceContract.ts'

type Props = { spec: VisualIntelligenceSpec; children: ReactNode }
type State = { failed: boolean }

/** Isolate a visual render failure without losing the validated source data. */
export class VisualDeliveryBoundary extends Component<Props, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  override render(): ReactNode {
    return this.state.failed
      ? <VisualFallback spec={this.props.spec} retry={() => { this.setState({ failed: false }) }} />
      : this.props.children
  }
}

function VisualFallback({ spec, retry }: { spec: VisualIntelligenceSpec; retry: () => void }) {
  const [query, setQuery] = useState('')
  const { title, columns, rows, labels, series, metrics } = spec.props
  const table = columns && rows ? { columns, rows }
    : labels && series ? { columns: ['Categoría', ...series.map(item => item.label)],
      rows: labels.map((label, index) => [label, ...series.map(item => item.values[index] ?? null)]) }
      : metrics ? { columns: ['Indicador', 'Valor'], rows: metrics.map(item => [item.label, item.value]) } : undefined
  const filtered = table?.rows.filter(row => row.some(value => String(value ?? '').toLowerCase().includes(query.toLowerCase())))
  return <section data-phoenix-visual-status="fallback" aria-label={title}>
    <p role="status">La vista avanzada falló. {table ? 'Se conservaron los datos originales.' : 'No hay una representación tabular disponible.'}</p>
    <button type="button" onClick={retry}>Reintentar vista avanzada</button>
    {table && <><label>Buscar en los datos <input value={query} onChange={(event) => { setQuery(event.target.value) }} /></label>
      <div style={{ overflowX: 'auto' }}><table><thead><tr>{table.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
        <tbody>{filtered?.map((row, index) => <tr key={index}>{row.map((value, cell) => <td key={cell}>{String(value ?? '')}</td>)}</tr>)}</tbody></table></div></>}
  </section>
}

/** Observe a committed DOM node, without interpreting offscreen content as failure.
 * @param identity - Stable visual identifier.
 * @returns Ref to attach to the rendered dialog.
 */
export function useVisualDeliveryReceipt(identity: string) {
  const root = useRef<HTMLDialogElement | null>(null)
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    element.dataset.phoenixVisualStatus = 'mounted'
    if (typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.find(item => item.target === element)
      if (!entry || !element.isConnected) return
      element.dataset.phoenixVisualStatus = entry.isIntersecting && entry.intersectionRect.width > 0
        && entry.intersectionRect.height > 0 ? 'in-viewport' : 'outside-viewport'
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [identity])
  return root
}
