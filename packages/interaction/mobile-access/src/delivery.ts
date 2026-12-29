function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function figure(v: unknown) {
  if (!record(v) || !record(v.data)) return []
  const { visualType, chartType, data, xKey, series } = v.data
  const footer = { ...(typeof v.caption==='string'?{ caption:v.caption.slice(0,2000) }:{}),
    ...(typeof v.source==='string'?{ source:v.source.slice(0,2000) }:{}),
    ...(typeof v.note==='string'?{ note:v.note.slice(0,2000) }:{}) }
  if(visualType==='table'){
    const { columns,rows }=v.data
    if(!Array.isArray(columns)||columns.length<1||columns.length>12||!columns.every(c=>typeof c==='string'&&c.length<=240)||
      !Array.isArray(rows)||rows.length<1||rows.length>120||!rows.every(row=>Array.isArray(row)&&row.length===columns.length&&
        row.every(cell=>typeof cell==='string'&&cell.length<=2000||typeof cell==='number'&&Number.isFinite(cell)||cell===null)))return []
    return [{ title:typeof v.title==='string'?v.title:'',bars:false,labels:columns,rows,...footer }]
  }
  if (visualType==='chart'&&chartType==='candlestick'&&Array.isArray(v.data.candles)) {
    const candles=v.data.candles
    if(candles.length<1||candles.length>120)return []
    const rows=candles.flatMap((item:unknown)=>{
      if(!record(item)||typeof item.time!=='string'||item.time.length>100)return []
      const { open,high,low,close }=item
      if(typeof open!=='number'||typeof high!=='number'||typeof low!=='number'||typeof close!=='number'
        ||![open,high,low,close].every(Number.isFinite)||low>Math.min(open,close)||high<Math.max(open,close))return []
      return [[item.time,open,high,low,close]]
    })
    return rows.length===candles.length?[{ title:typeof v.title==='string'?v.title:'',bars:false,chartType:'candlestick',labels:['Fecha','Apertura','Máximo','Mínimo','Cierre'],rows,...footer }]:[]
  }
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
  return [{ title: typeof v.title === 'string' ? v.title : '', bars: chartType === 'bar', chartType: typeof chartType === 'string' ? chartType : 'bar', labels: [xKey, ...columns.map(c => c.label)], rows, ...footer }]
}

/** Explicit display projection. Never forward an untouched tool payload or executable markup. */
export function projectDelivery(meta: unknown) {
  if (!record(meta) || !record(meta.artifact)) return undefined
  const { id, mime, title, data, executable } = meta.artifact
  if (executable !== false || typeof id !== 'string' || typeof title !== 'string') return undefined
  if (['application/vnd.phoenix.visual+json','application/vnd.hardness.visual+json','application/vnd.hardness.chart+json'].includes(String(mime)) && record(data)) {
    const figures=figure({ title,data,caption:data.caption,source:data.source,note:data.note })
    return figures.length?{ title,text:'',figures }:undefined
  }
  if (!id.startsWith('delivery-')) return undefined
  if (mime === 'text/plain' && typeof data === 'string') return { title, text: data, figures: [] }
  if (mime !== 'application/vnd.phoenix.delivery+json' || !record(data) || typeof data.document !== 'string') return undefined
  return { title, text: data.document, figures: Array.isArray(data.visuals) ? data.visuals.slice(0, 8).flatMap(figure) : [] }
}
