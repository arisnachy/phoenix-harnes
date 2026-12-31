/** Native XLSX chart parts. All series are linked to validated cells, not
 * screenshots or manufactured caches for unevaluated formulas. */
const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const C='http://schemas.openxmlformats.org/drawingml/2006/chart'
const A='http://schemas.openxmlformats.org/drawingml/2006/main'
const X='http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PR='http://schemas.openxmlformats.org/package/2006/relationships'
const xml=(text:string):string=>text.replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;').replace(/"/gu,'&quot;').replace(/'/gu,'&apos;')
const TYPES=['column','bar','line','pie','donut','scatter'] as const
type ChartType=typeof TYPES[number]
/** A validated editable native chart with workbook-local cell ranges. */
export type SheetChart = {
  readonly type: ChartType
  readonly title: string
  readonly categoryColumn: number
  readonly series: readonly number[]
  readonly firstRow: number
  readonly lastRow: number
  readonly xTitle?: string
  readonly yTitle?: string
}
/** One native OOXML part and its optional content-type override. */
export type ChartEntry={ name:string;data:string;contentType?:string }

/** Verify all chart ranges and numeric series against the actual bounded table.
 * @param value - Untrusted chart list.
 * @param rows - Validated source table, including its header.
 * @param totalRow - Whether the last row is excluded from chart data by default.
 * @param numeric - Predicate for a valid local numeric cell.
 * @returns Validated charts with concrete source ranges.
 */
export function parseSheetCharts(value:unknown, rows:readonly (readonly string[])[], totalRow:boolean,
  numeric:(value:string)=>boolean):readonly SheetChart[] {
  if(value===undefined)return []
  if(!Array.isArray(value)||value.length>3)throw Error('Maximo tres graficos nativos por hoja')
  const columns=rows[0]?.length??0
  const lastDataRow=rows.length-(totalRow&&rows.length>1?1:0)
  const integer=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max
  return value.map((raw:unknown)=>{
    if(raw===null||typeof raw!=='object'||Array.isArray(raw))throw Error('Grafico Excel invalido')
    const v=raw as Partial<SheetChart>
    const { type,title,categoryColumn,xTitle,yTitle }=v
    const rawSeries:unknown=v.series
    if(!Array.isArray(rawSeries))throw Error('Rangos o tipo de grafico Excel invalidos')
    const series:unknown[]=rawSeries
    const validAxis=(label:unknown):boolean=>label===undefined||typeof label==='string'&&label.trim().length>0&&label.length<=120
    if(!validAxis(xTitle)||!validAxis(yTitle))throw Error('Titulo de eje Excel invalido')
    const firstRow=v.firstRow??2,lastRow=v.lastRow??lastDataRow
    if(!TYPES.includes(type as ChartType)||typeof title!=='string'||!title.trim()||title.length>120
      ||!integer(categoryColumn,1,columns)||series.length<1||series.length>4
      ||new Set(series).size!==series.length||!series.every((c):c is number=>integer(c,1,columns)&&c!==categoryColumn)
      ||!integer(firstRow,2,rows.length)||!integer(lastRow,firstRow,rows.length))throw Error('Rangos o tipo de grafico Excel invalidos')
    if((type==='pie'||type==='donut')&&(series.length!==1||lastRow-firstRow+1>12))
      throw Error('El grafico circular necesita una sola serie y como maximo doce categorias')
    const data=rows.slice(firstRow-1,lastRow)
    if(data.some(row=>!row[categoryColumn-1]?.trim()||(type==='scatter'&&!numeric(row[categoryColumn-1]??''))))
      throw Error('Categorias de grafico Excel invalidas')
    for(const col of series){
      const values=data.map(row=>row[col-1]??'')
      if(!values.some(v=>v.trim())||values.some(v=>v.trim()&&!numeric(v)))throw Error('La serie de grafico debe contener numeros o formulas locales')
      if((type==='pie'||type==='donut')&&values.some(v=>v.trim()&&!v.startsWith('=')&&Number(v)<0))throw Error('No usar valores negativos en grafico circular')
    }
    const inferredX=xTitle??(type==='scatter'?rows[0]?.[categoryColumn-1]:undefined)
    const inferredY=yTitle??(type==='scatter'&&series.length===1?rows[0]?.[(series[0]??1)-1]:undefined)
    return { type:type as ChartType,title,categoryColumn,series:[...series],firstRow,lastRow,
      ...(inferredX?{ xTitle:inferredX }:{}),...(inferredY?{ yTitle:inferredY }:{}) }
  })
}
const colName=(index:number):string=>{let out='',n=index;while(n>0){n--;out=String.fromCharCode(65+n%26)+out;n=Math.floor(n/26)}return out}
const rel=(id:number,type:string,target:string):string=>'<Relationship Id="rId'+String(id)+'" Type="'+R+'/'+type+'" Target="'+target+'"/>'
const axisId=(id:number):string=>'<c:axId val="'+String(id)+'"/>'
const palette=(accent:string):readonly string[]=>[...new Set([accent,'C57A43','547FA6','8865A5','4D8D76','DCA64B','B46367',
  '577078','A38C63','478DAD','B5A5C8','759455','34445A'])]
/** Build a native DrawingML chart. PowerPoint may supply exact literal source rows and an internal workbook link.
 * @param chart Validated chart specification.
 * @param sheetName Linked source worksheet.
 * @param accent Design accent color.
 * @param sourceRows Literal embedded data for a presentation chart, never an unevaluated formula.
 * @returns Native chart XML.
 */
export function chartDocument(chart:SheetChart,sheetName:string,accent:string,sourceRows?:readonly (readonly (string|number)[])[]):string {
  const sheet="'"+sheetName.replace(/'/gu,"''")+"'!"
  const range=(col:number):string=>xml(sheet+'$'+colName(col)+'$'+String(chart.firstRow)+':$'+colName(col)+'$'+String(chart.lastRow))
  const header=(col:number):string=>xml(sheet+'$'+colName(col)+'$1')
  const ref=(kind:'str'|'num',formula:string,values?:readonly (string|number)[]):string=>{
    const cache=values===undefined?'':'<c:'+kind+'Cache>'+(kind==='num'?'<c:formatCode>General</c:formatCode>':'')
      +'<c:ptCount val="'+String(values.length)+'"/>'+values.map((v,i)=>'<c:pt idx="'+String(i)+'"><c:v>'+xml(String(v))+'</c:v></c:pt>').join('')
      +'</c:'+kind+'Cache>'
    return '<c:'+kind+'Ref><c:f>'+formula+'</c:f>'+cache+'</c:'+kind+'Ref>'
  }
  const sourceValue=(row:readonly (string|number)[]|undefined,col:number):string|number=>{
    const value=row?.[col-1]
    if(value===undefined)throw Error('Missing validated chart source cell')
    return value
  }
  const data=(col:number)=>sourceRows?.slice(chart.firstRow-1,chart.lastRow).map(row=>sourceValue(row,col))
  const sourceHeader=(col:number)=>sourceRows===undefined?undefined:[sourceValue(sourceRows[0],col)]
  const rgb=palette(accent)
  const isLine=chart.type==='line',isScatter=chart.type==='scatter',isCircular=chart.type==='pie'||chart.type==='donut'
  const series=chart.series.map((col,i)=>{
    const solid='<a:solidFill><a:srgbClr val="'+(rgb[i]??accent)+'"/></a:solidFill>'
    const paint=isScatter?'<a:ln><a:noFill/></a:ln>':isLine?'<a:ln w="28575">'+solid+'</a:ln>':solid
    const start='<c:ser><c:idx val="'+String(i)+'"/><c:order val="'+String(i)+'"/><c:tx>'+ref('str',header(col),sourceHeader(col))+'</c:tx><c:spPr>'+paint+'</c:spPr>'
    const marker=isLine||isScatter?'<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>'+solid+(sourceRows===undefined?'':'<a:ln>'+solid+'</a:ln>')+'</c:spPr></c:marker>':''
    const points=isCircular?Array.from({ length:chart.lastRow-chart.firstRow+1 },(_,n)=>
      '<c:dPt><c:idx val="'+String(n)+'"/><c:spPr><a:solidFill><a:srgbClr val="'+(rgb[n%rgb.length]??accent)+'"/></a:solidFill>'
      +'<a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>').join(''):''
    const seriesData=isScatter?'<c:xVal>'+ref('num',range(chart.categoryColumn),data(chart.categoryColumn))+'</c:xVal><c:yVal>'+ref('num',range(col),data(col))+'</c:yVal>'
      :'<c:cat>'+ref('str',range(chart.categoryColumn),data(chart.categoryColumn))+'</c:cat><c:val>'+ref('num',range(col),data(col))+'</c:val>'
    return start+marker+(isLine||isCircular||isScatter?'':'<c:invertIfNegative val="0"/>')+points+seriesData
      +(isLine||isScatter?'<c:smooth val="0"/>':'')+'</c:ser>'
  }).join('')
  const x=10001,y=10002,ids=axisId(x)+axisId(y)
  const axisTitle=(text:string|undefined):string=>text?'<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr>'
    +'<a:r><a:rPr lang="es-DO" sz="1000"/><a:t>'+xml(text)+'</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>':''
  const axes=(id:number,cross:number,pos:string,type:'cat'|'val')=>'<c:'+type+'Ax>'+axisId(id)
    +'<c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="'+pos+'"/>'
    +(type==='val'?'<c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="DDE5E8"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>':'')+axisTitle(pos==='b'?chart.xTitle:chart.yTitle)+'<c:numFmt formatCode="General" sourceLinked="1"/>'
    +'<c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="'+String(cross)+'"/>'
    +'<c:crosses val="autoZero"/>'+(type==='cat'?'<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>'
    :isScatter?'':'<c:crossBetween val="between"/>')+'</c:'+type+'Ax>'
  let plot:string
  if(isLine)plot='<c:lineChart><c:grouping val="standard"/>'+series+'<c:marker val="1"/><c:smooth val="0"/>'+ids+'</c:lineChart>'
  else if(isScatter)plot='<c:scatterChart><c:scatterStyle val="marker"/>'+series+ids+'</c:scatterChart>'
  else if(isCircular){
    const tag=chart.type==='pie'?'pieChart':'doughnutChart'
    plot='<c:'+tag+'><c:varyColors val="1"/>'+series+'<c:dLbls><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>'
      +'<c:showLegendKey val="0"/><c:showVal val="0"/>'
      +'<c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/></c:dLbls>'
      +'<c:firstSliceAng val="270"/>'
      +(chart.type==='donut'?'<c:holeSize val="55"/>':'')+'</c:'+tag+'>'
  }else plot='<c:barChart><c:barDir val="'+(chart.type==='bar'?'bar':'col')+'"/><c:grouping val="clustered"/><c:varyColors val="0"/>'
    +series+'<c:gapWidth val="85"/>'+ids+'</c:barChart>'
  const axisMarkup=isCircular?'':axes(x,y,chart.type==='bar'?'l':'b',isScatter?'val':'cat')+axes(y,x,chart.type==='bar'?'b':'l','val')
  const title='<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr>'
    +'<a:r><a:rPr lang="es-DO" sz="1400" b="1"/><a:t>'+xml(chart.title)+'</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>'
  const legend=isCircular||chart.series.length>1?'<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>':''
  return XML+'<c:chartSpace xmlns:c="'+C+'" xmlns:a="'+A+'" xmlns:r="'+R+'"><c:lang val="es-DO"/><c:style val="2"/>'
    +'<c:chart>'+title+'<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>'+plot+axisMarkup+'</c:plotArea>'+legend
    +'<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/><c:showDLblsOverMax val="0"/></c:chart>'
    +(sourceRows===undefined?'':'<c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData>')+'</c:chartSpace>'
}
/** Emit the sheet drawing, relationships and independently editable chart parts.
 * @param charts - Validated chart specifications.
 * @param sheetName - Source worksheet name.
 * @param sheetIndex - One-based worksheet index.
 * @param rowCount - Number of rendered source rows.
 * @param startChart - First globally unique chart index.
 * @param accent - Theme accent color.
 * @returns Native drawing, relationship and chart parts.
 */
export function buildSheetChartParts(charts:readonly SheetChart[],sheetName:string,sheetIndex:number,rowCount:number,
  startChart:number,accent:string):ChartEntry[] {
  if(!charts.length)return []
  const drawing=charts.map((_,i)=>'<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>'
    +String(rowCount+1+i*17)+'</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="6000000" cy="3000000"/>'
    +'<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="'+String(i+1)+'" name="PHOENIX Chart '+String(i+1)+'"/>'
    +'<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>'
    +'<a:graphic><a:graphicData uri="'+C+'"><c:chart r:id="rId'+String(i+1)+'"/></a:graphicData></a:graphic></xdr:graphicFrame>'
    +'<xdr:clientData/></xdr:oneCellAnchor>').join('')
  const drawingXml=XML+'<xdr:wsDr xmlns:xdr="'+X+'" xmlns:a="'+A+'" xmlns:c="'+C+'" xmlns:r="'+R+'">'+drawing+'</xdr:wsDr>'
  const links=charts.map((_,i)=>rel(i+1,'chart','../charts/chart'+String(startChart+i)+'.xml')).join('')
  return [
    { name:'xl/worksheets/_rels/sheet'+String(sheetIndex)+'.xml.rels',data:XML+'<Relationships xmlns="'+PR+'">'
      +rel(1,'drawing','../drawings/drawing'+String(sheetIndex)+'.xml')+'</Relationships>' },
    { name:'xl/drawings/drawing'+String(sheetIndex)+'.xml',data:drawingXml,contentType:'application/vnd.openxmlformats-officedocument.drawing+xml' },
    { name:'xl/drawings/_rels/drawing'+String(sheetIndex)+'.xml.rels',data:XML+'<Relationships xmlns="'+PR+'">'+links+'</Relationships>' },
    ...charts.map((chart,i)=>({ name:'xl/charts/chart'+String(startChart+i)+'.xml',data:chartDocument(chart,sheetName,accent),
      contentType:'application/vnd.openxmlformats-officedocument.drawingml.chart+xml' })),
  ]
}
