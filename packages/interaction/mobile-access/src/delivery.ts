function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function figure(v: unknown) {
  if (!record(v) || !record(v.data)) return []
  const { visualType, chartType, data, xKey, series } = v.data
  if (visualType !== 'chart' || typeof xKey !== 'string' || !Array.isArray(series) || !Array.isArray(data)) return []
  if (series.length > 6 || data.length > 120) return []
  const columns = series.flatMap((s: unknown) => record(s) && typeof s.dataKey === 'string'
    ? [{ key: s.dataKey, label: typeof s.label === 'string' ? s.label : s.dataKey }] : [])
  if (!columns.length || columns.length !== series.length) return []
  const rows = data.flatMap((row: unknown) => {
    if (!record(row) || !Object.hasOwn(row, xKey) || !['string', 'number'].includes(typeof row[xKey])) return []
    const values = columns.map(c => row[c.key])
    if (!values.every(n => typeof n === 'number' && Number.isFinite(n))) return []
    return [[String(row[xKey]), ...values]]
  })
  if (rows.length !== data.length || rows.length === 0) return []
  return [{ title: typeof v.title === 'string' ? v.title : '', bars: chartType === 'bar', labels: [xKey, ...columns.map(c => c.label)], rows }]
}

/** Explicit display projection. Never forward an untouched tool payload or executable markup. */
export function projectDelivery(meta: unknown) {
  if (!record(meta) || !record(meta.artifact)) return undefined
  const { id, mime, title, data, executable } = meta.artifact
  if (executable !== false || typeof id !== 'string' || !id.startsWith('delivery-') || typeof title !== 'string') return undefined
  if (mime === 'text/plain' && typeof data === 'string') return { title, text: data, figures: [] }
  if (mime !== 'application/vnd.phoenix.delivery+json' || !record(data) || typeof data.document !== 'string') return undefined
  return { title, text: data.document, figures: Array.isArray(data.visuals) ? data.visuals.slice(0, 8).flatMap(figure) : [] }
}
