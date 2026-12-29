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

function canvasKeys(value:Record<string, unknown>, allowed:readonly string[]):boolean {
  return Object.keys(value).every(key=>allowed.includes(key))
}

function canvasText(value:unknown,max=2000):value is string {
  return typeof value==='string'&&value.trim().length>0&&value.length<=max
}

/** Render only the explicit readonly chart/table subset of a visible assistant canvas.
 * @param text - Public assistant message contents.
 * @returns A bounded display-only projection, or undefined for unsupported content.
 */
export function projectAssistantCanvas(text:string): ReturnType<typeof projectDelivery> {
  if(text.length>200000)return undefined
  const fences=[...text.matchAll(/^ {0,3}\x60{3}json[ \t]*\r?\n([\s\S]*?)\r?\n {0,3}\x60{3}[ \t]*(?=\r?$)/gmi)]
  if(fences.length!==1)return undefined
  const fence=fences[0]
  if(!fence||!fence[1]||fence[1].length>64000)return undefined
  let spec:unknown
  try{spec=JSON.parse(fence[1])}catch{return undefined}
  if(!record(spec)||!canvasKeys(spec,['component','version','props'])||spec.component!=='ui_canvas'||spec.version!==1||!record(spec.props))return undefined
  const { title,subtitle,children }=spec.props
  if(!canvasKeys(spec.props,['title','subtitle','children'])||!canvasText(title,240)||
    (subtitle!==undefined&&!canvasText(subtitle))||!Array.isArray(children)||children.length<1||children.length>24)return undefined
  const captions:string[]=subtitle?[subtitle]:[]
  const figures:Array<ReturnType<typeof figure>[number]>=[]
  for(const child of children){
    if(!record(child))return undefined
    if(child.type==='caption'||child.type==='text'||child.type==='heading'){
      if(!canvasKeys(child,['type','text'])||!canvasText(child.text))return undefined
      captions.push(child.text)
    }else if(child.type==='chart'){
      if(!canvasKeys(child,['type','title','points'])||(child.title!==undefined&&!canvasText(child.title,240))||
        !Array.isArray(child.points)||child.points.length<1||child.points.length>120)return undefined
      const points:unknown[]=child.points
      if(!points.every((p):p is { label:string;value:number }=>record(p)&&canvasKeys(p,['label','value'])
        &&canvasText(p.label,240)&&typeof p.value==='number'&&Number.isFinite(p.value)))return undefined
      const chart=figure({ title:child.title??title,data:{ visualType:'chart',chartType:'bar',xKey:'Categoría',
        series:[{ dataKey:'value',label:'Valor' }],data:points.map(p=>({ Categoría:p.label,value:p.value })) } })
      if(!chart.length)return undefined
      figures.push(...chart)
    }else if(child.type==='table'){
      if(!canvasKeys(child,['type','columns','rows']))return undefined
      const table=figure({ title,data:{ visualType:'table',columns:child.columns,rows:child.rows } })
      if(!table.length)return undefined
      figures.push(...table)
    }else return undefined
  }
  if(!figures.length)return undefined
  const prose=[text.slice(0,fence.index).trim(),...captions,text.slice(fence.index+fence[0].length).trim()].filter(Boolean).join('\n\n')
  return { title,text:prose,figures }
}
