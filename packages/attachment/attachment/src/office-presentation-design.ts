/** Reusable native slide layouts; no image flattening, invented data or external content. */
import { parsePresentationChart, type PresentationChart } from './office-presentation-chart.ts'
const THEMES={
  navy:{ deep:'12304A',deep2:'1C4562',accent:'297D9A',canvas:'F4F7FA',paper:'FFFFFF',ink:'142D43',muted:'4B6073',pale:'DFEDF3',line:'D2DDE6',light:'C7E6EF' },
  teal:{ deep:'133C38',deep2:'22544D',accent:'197B73',canvas:'F4F8F5',paper:'FFFFFF',ink:'1A3C37',muted:'4C655E',pale:'E1EFE8',line:'D0E2D9',light:'C9ECE0' },
  plum:{ deep:'3D2947',deep2:'593B60',accent:'986087',canvas:'F8F5F8',paper:'FFFFFF',ink:'392C42',muted:'66556E',pale:'F0E4ED',line:'E4D9E5',light:'F0DCEC' },
  slate:{ deep:'293744',deep2:'405365',accent:'B15D35',canvas:'F6F7F8',paper:'FFFFFF',ink:'283745',muted:'536575',pale:'F5E8DF',line:'D8DFE4',light:'F3D6BE' },
  earth:{ deep:'432F29',deep2:'624238',accent:'A66337',canvas:'FAF7F2',paper:'FFFFFF',ink:'402F29',muted:'6D5C52',pale:'F3E7D7',line:'E6DBCF',light:'F2D8B9' },
} as const
type ThemeKey=keyof typeof THEMES
type Palette=typeof THEMES[ThemeKey]
type Layout='cover'|'content'|'metrics'|'comparison'|'actions'|'chart'
type Metric={ label:string;value:string;detail:string }
type Column={ heading:string;items:readonly string[] }
interface Page {
  title:string
  body:string
  layout:Layout
  kicker:string
  footer:string
  metrics?:readonly Metric[]
  columns?:readonly Column[]
  items?:readonly string[]
  chart?:PresentationChart
}
const W=12192000,H=6858000
const LAYOUTS:readonly Layout[]=['cover','content','metrics','comparison','actions','chart']
const xml=(value:string)=>value.replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;').replace(/"/gu,'&quot;').replace(/'/gu,'&apos;')
const invalidXml=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u
function obj(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw Error('Contenido de diapositiva inválido')
  return value as Record<string,unknown>
}
function str(value:unknown,max:number,required=false):string{
  if(value===undefined&&!required)return ''
  if(typeof value!=='string'||value.length>max||invalidXml.test(value)||(required&&!value.trim()))throw Error('Texto de diapositiva inválido o demasiado largo')
  return value
}
function list(value:unknown,max=24):string[]{
  if(!Array.isArray(value)||value.length<1||value.length>max)throw Error('Lista de diapositiva inválida')
  return value.map(item=>str(item,600,true))
}
function metrics(value:unknown):Metric[]{
  if(!Array.isArray(value)||value.length<1||value.length>4)throw Error('Incluye entre uno y cuatro indicadores por página')
  return value.map((raw)=>{const m=obj(raw);return { label:str(m.label,75,true),value:str(m.value,40,true),detail:str(m.detail,140) }})
}
function columns(value:unknown):Column[]{
  if(!Array.isArray(value)||value.length!==2)throw Error('La comparación requiere dos columnas')
  return value.map((raw)=>{const c=obj(raw);return { heading:str(c.heading,80,true),items:list(c.items,16) }})
}
function weight(value:string):number{
  return Array.from(value).reduce((n,ch)=>n+(/[\u2e80-\uffff]/u.test(ch)?1.75:/[MW]/u.test(ch)?1.85:/[A-Z]/u.test(ch)?1.22:1),0)
}
/** Conservative word wrapping using display-width estimates rather than silent text clipping. */
function wrap(value:string,width:number):string[]{
  const result:string[]=[]
  for(const raw of value.split(/\r?\n/u)){
    if(!raw.trim()){result.push('');continue}
    const words=raw.trim().split(/\s+/u);let line=''
    for(const word of words){
      if(line&&weight(line+' '+word)>width){result.push(line);line=''}
      // A long uninterrupted label/URL remains intact; Office's own wrap/fit
      // handles its glyphs. Account for its width in the page budget below.
      line+=(line?' ':'')+word
    }
    if(line)result.push(line)
  }
  return result
}
function pagedLines(value:string,width:number,capacity:number):string[][]{
  const pages:string[][]=[];let current:string[]=[];let occupied=0
  for(const line of wrap(value,width)){
    const cost=Math.max(1,Math.ceil(weight(line)/width))
    if(current.length&&occupied+cost>capacity){pages.push(current);current=[];occupied=0}
    if(cost>capacity){
      // Only a single unusually long word reaches this path. Split at Unicode
      // code-point boundaries, retaining every character in editable text.
      const chars=Array.from(line);let chunk=''
      for(const char of chars){if(weight(chunk+char)>width*capacity&&chunk){pages.push([chunk]);chunk=''}chunk+=char}
      if(chunk)pages.push([chunk]);continue
    }
    current.push(line);occupied+=cost
  }
  if(current.length||!pages.length)pages.push(current)
  return pages
}
function groupedItems(items:readonly string[],width:number,limit:number,maxItems:number):string[][]{
  const groups:string[][]=[];let group:string[]=[];let lines=0
  for(const item of items){
    const chunks=pagedLines(item,width,Math.max(2,limit-1))
    for(const chunk of chunks){
      const count=chunk.reduce((n,row)=>n+Math.max(1,Math.ceil(weight(row)/width)),0)
      if(group.length&&(lines+count>limit||group.length>=maxItems)){groups.push(group);group=[];lines=0}
      group.push(chunk.join('\n'));lines+=count
    }
  }
  if(group.length)groups.push(group)
  return groups
}
function legacyMetrics(title:string,body:string):{ data:Metric[];note:string }|undefined{
  if(!/\b(indicadores?|métricas?|metricas?|metrics?|kpis?|resultados?|results?)\b/iu.test(title))return undefined
  const data:Metric[]=[],note:string[]=[]
  for(const line of body.split(/\r?\n/u)){
    const m=/^([^:]{1,55}):\s*(.{1,40})$/u.exec(line.trim())
    const label=m?.[1],value=m?.[2]
    if(label&&value&&/^(?:RD\$|US\$|[$€£]|[+-])?\s*\d/iu.test(value)&&data.length<4)data.push({ label,value,detail:'' })
    else if(line.trim())note.push(line)
  }
  return data.length>=2?{ data,note:note.join('\n') }:undefined
}
function suffixed(title:string,index:number,total:number):string{return index===0?title:title+' ('+String(index+1)+'/'+String(total)+')'}
function textPages(base:Page):Page[]{
  const groups=pagedLines(base.body,base.layout==='cover'?42:52,base.layout==='cover'?4:7)
  return groups.map((lines,i)=>({ ...base,title:suffixed(base.title,i,groups.length),body:lines.join('\n'),layout:i===0?base.layout:'content' }))
}
function parseSlide(value:unknown,index:number):Page[]{
  const s=obj(value)
  const title=str(s.title,240).replace(/\s+/gu,' '),body=str(s.body,6000)
  const kicker=str(s.kicker,80).replace(/\s+/gu,' '),footer=str(s.footer,180).replace(/\s+/gu,' ')
  if(typeof s.title!=='string')throw Error('Incluye un título de diapositiva')
  if(s.layout!==undefined&&(typeof s.layout!=='string'||!LAYOUTS.includes(s.layout as Layout)))throw Error('Diseño de diapositiva desconocido')
  const inferred=s.layout===undefined&&index>0?legacyMetrics(title,body):undefined
  const action=s.layout===undefined&&index>0&&/\b(acciones?|plan de acci[oó]n|action plan|next steps)\b/iu.test(title)&&body.includes('\n')
  const layout:Layout=s.layout as Layout|undefined??(index===0?'cover':inferred?'metrics':action?'actions':'content')
  if((s.metrics!==undefined&&layout!=='metrics')||(s.columns!==undefined&&layout!=='comparison')||(s.items!==undefined&&layout!=='actions')
    ||(s.chart!==undefined&&layout!=='chart'))
    throw Error('Los datos estructurados deben corresponder al diseño seleccionado')
  const base:Page={ title,body,layout,kicker,footer }
  if(layout==='chart'){
    const chart=parsePresentationChart(s.chart)
    const output:Page[]=[{ ...base,chart,body:'' }]
    return body.trim()?output.concat(textPages({ ...base,layout:'content' })):output
  }
  if(layout==='metrics'){
    const data=inferred?.data??metrics(s.metrics),extra=inferred?.note??body
    const note=pagedLines(extra,85,2)
    const wide=data.length>2&&data.some(m=>weight(m.label)>50||weight(m.value)>25||weight(m.detail)>75)
    const groups=wide?[data.slice(0,2),data.slice(2)]:[data]
    const output:Page[]=groups.map((group,i)=>({ ...base,title:suffixed(title,i,groups.length),metrics:group,
      body:i===0?note[0]?.join('\n')??'':'' }))
    if(note.length>1)output.push(...textPages({ ...base,layout:'content',body:note.slice(1).map(lines=>lines.join('\n')).join('\n') }))
    return output
  }
  if(layout==='comparison'){
    const [left,right]=columns(s.columns)
    if(!left||!right)throw Error('La comparaci\u00f3n requiere dos columnas')
    const l=groupedItems(left.items,30,6,5),r=groupedItems(right.items,30,6,5),count=Math.max(l.length,r.length)
    const pages=Array.from({ length:count },(_,i):Page=>({ ...base,title:suffixed(title,i,count),body:'',
      columns:[{ heading:left.heading,items:l[i]??[] },{ heading:right.heading,items:r[i]??[] }] }))
    return body.trim()?pages.concat(textPages({ ...base,layout:'content' })):pages
  }
  if(layout==='actions'){
    const data=action?body.split(/\r?\n/u).filter(line=>line.trim()):list(s.items)
    const groups=groupedItems(data,54,7,4)
    const pages=groups.map((items,i):Page=>({ ...base,title:suffixed(title,i,groups.length),body:'',items }))
    return !action&&body.trim()?pages.concat(textPages({ ...base,layout:'content' })):pages
  }
  if(typeof s.body!=='string')throw Error('Incluye el contenido de la diapositiva')
  return textPages(base)
}
/** Validate the native presentation and paginate without inferring missing numeric values.
 * @param data Parsed presentation JSON.
 * @returns Slide pages and one consistent design palette.
 */
export function preparePresentation(data:unknown):{ pages:Page[];theme:Palette;name:ThemeKey }{
  const root=obj(data),key=root.theme??'navy'
  if(typeof key!=='string'||!Object.hasOwn(THEMES,key))throw Error('Tema PowerPoint inválido')
  if(!Array.isArray(root.slides)||!root.slides.length||root.slides.length>100)throw Error('Diapositivas inválidas')
  const pages=root.slides.flatMap((slide,index)=>parseSlide(slide,index))
  if(pages.length>100)throw Error('El contenido necesita más de 100 diapositivas; divídelo en dos presentaciones')
  const name=key as ThemeKey
  return { pages,theme:THEMES[name],name }
}
function fill(color:string):string{return '<a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill>'}
function frame(x:number,y:number,w:number,h:number):string{
  if(![x,y,w,h].every(Number.isSafeInteger)||x<0||y<0||w<1||h<1||x+w>W||y+h>H)throw Error('Elemento fuera de diapositiva')
  return '<a:xfrm><a:off x="'+String(x)+'" y="'+String(y)+'"/><a:ext cx="'+String(w)+'" cy="'+String(h)+'"/></a:xfrm>'
}
class SlideBuilder{
  private id=1
  private shapes:string[]=[]
  private add(name:string,frameXml:string,fillXml:string,lineXml:string,textXml='',kind='rect'):void{
    const id=String(++this.id)
    this.shapes.push('<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="'+xml(name)+'"/><p:cNvSpPr'+(textXml?' txBox="1"':'')+'/><p:nvPr/></p:nvSpPr>'+
      '<p:spPr>'+frameXml+'<a:prstGeom prst="'+kind+'"><a:avLst/></a:prstGeom>'+fillXml+lineXml+'</p:spPr>'+textXml+'</p:sp>')
  }
  rect(name:string,x:number,y:number,w:number,h:number,color:string,line?:string,round=false):void{
    this.add(name,frame(x,y,w,h),fill(color),line?'<a:ln w="9000">'+fill(line)+'</a:ln>':'<a:ln><a:noFill/></a:ln>','',round?'roundRect':'rect')
  }
  text(name:string,value:string,x:number,y:number,w:number,h:number,size:number,color:string,bold=false,align='l',font='Aptos'):void{
    if(!value)return
    const lines=value.split('\n').map(line=>'<a:p><a:pPr algn="'+align+'"><a:lnSpc><a:spcPct val="108000"/></a:lnSpc></a:pPr>'+
      '<a:r><a:rPr lang="es-DO" sz="'+String(size)+'"'+(bold?' b="1"':'')+'>'+fill(color)+'<a:latin typeface="'+font+'"/></a:rPr>'+
      '<a:t xml:space="preserve">'+xml(line)+'</a:t></a:r><a:endParaRPr lang="es-DO" sz="'+String(size)+'"/></a:p>').join('')
    const body='<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t"><a:normAutofit/></a:bodyPr><a:lstStyle/>'+lines+'</p:txBody>'
    // A named editable text shape, never a flattened image.
    this.add(name,frame(x,y,w,h),'<a:noFill/>','<a:ln><a:noFill/></a:ln>',body)
  }
  chart():void{
    const id=String(++this.id),uri='http://schemas.openxmlformats.org/drawingml/2006/chart'
    this.shapes.push('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="'+id+'" name="Editable chart"/>'
      +'<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="650000" y="2070000"/>'
      +'<a:ext cx="10892000" cy="3340000"/></p:xfrm><a:graphic><a:graphicData uri="'+uri+'">'
      +'<c:chart xmlns:c="'+uri+'" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>')
  }
  finish():string{return this.shapes.join('')}
}
function sizeTitle(title:string,max=3400):number{
  const w=weight(title)
  return w>200?1600:w>150?1850:w>95?2450:w>55?2850:max
}
function footer(b:SlideBuilder,page:Page,index:number,total:number,p:Palette,dark=false):void{
  const color=dark?p.light:p.muted
  b.rect('Footer divider',650000,6220000,10892000,15000,dark?p.light:p.line)
  b.text('Footer',page.footer,650000,6310000,9600000,350000,1050,color)
  b.text('Slide number',String(index+1).padStart(2,'0')+' / '+String(total).padStart(2,'0'),10480000,6310000,1062000,360000,1150,color,true,'r')
}
function header(b:SlideBuilder,page:Page,p:Palette):void{
  b.text('Section label',page.kicker,650000,330000,10892000,380000,1300,p.accent,true)
  b.text('Slide title',page.title,650000,760000,10892000,1040000,sizeTitle(page.title),p.ink,true,'l','Aptos Display')
  b.rect('Accent rule',650000,1890000,1050000,56000,p.accent)
}
function cover(b:SlideBuilder,page:Page,p:Palette):void{
  b.rect('Cover side panel',9800000,0,2392000,H,p.deep2)
  b.rect('Cover accent',880000,1040000,90000,4470000,p.accent)
  b.rect('Cover detail',10550000,1220000,1040000,3900000,p.accent)
  b.rect('Cover fine detail',10340000,2260000,70000,2500000,p.light)
  b.text('Cover label',page.kicker,1150000,930000,8100000,410000,1450,p.light,true)
  b.text('Cover title',page.title,1150000,1590000,8150000,2220000,sizeTitle(page.title,4150),p.paper,true,'l','Aptos Display')
  b.text('Cover introduction',page.body,1150000,4030000,8100000,1760000,2250,p.light)
}
function content(b:SlideBuilder,page:Page,p:Palette):void{
  b.rect('Content panel',650000,2200000,10892000,3730000,p.paper,p.line,true)
  b.rect('Content accent',650000,2200000,85000,3730000,p.accent)
  b.text('Body',page.body,1000000,2460000,10000000,3210000,2250,p.ink)
}
function metricPage(b:SlideBuilder,page:Page,p:Palette):void{
  const cards=page.metrics??[],gap=210000
  const compact=cards.length===4
  const columns=compact?2:cards.length
  const width=Math.floor((10892000-gap*(columns-1))/columns)
  cards.forEach((m,i)=>{
    const x=650000+(i%columns)*(width+gap),inner=width-400000
    if(compact){
      const y=2200000+Math.floor(i/columns)*1530000
      b.rect('Metric card '+String(i+1),x,y,width,1410000,p.paper,p.line,true)
      b.rect('Metric accent '+String(i+1),x+180000,y+100000,500000,50000,p.accent)
      b.text('Metric label '+String(i+1),m.label,x+200000,y+205000,inner,420000,weight(m.label)>50?1300:1500,p.muted,true)
      b.text('Metric value '+String(i+1),m.value,x+200000,y+620000,inner,425000,weight(m.value)>28?1900:2700,p.ink,true,'l','Aptos Display')
      b.text('Metric detail '+String(i+1),m.detail,x+200000,y+1060000,inner,300000,weight(m.detail)>75?1000:1150,p.muted)
      return
    }
    b.rect('Metric card '+String(i+1),x,2300000,width,2740000,p.paper,p.line,true)
    b.rect('Metric accent '+String(i+1),x+200000,2510000,590000,65000,p.accent)
    b.text('Metric label '+String(i+1),m.label,x+200000,2730000,inner,640000,1800,p.muted,true)
    const valueSize=weight(m.value)>28?2000:weight(m.value)>22?2450:weight(m.value)>13?3050:3750
    b.text('Metric value '+String(i+1),m.value,x+200000,3440000,inner,780000,valueSize,p.ink,true,'l','Aptos Display')
    b.text('Metric detail '+String(i+1),m.detail,x+200000,4230000,inner,750000,weight(m.detail)>100?1250:1400,p.muted)
  })
  b.text('Metrics note',page.body,650000,5300000,10892000,680000,1650,p.muted)
}
function chartPage(b:SlideBuilder,page:Page,p:Palette):void{
  if(!page.chart)throw Error('Missing validated native chart')
  b.chart()
  b.text('Chart caption',page.chart.caption,650000,5470000,10892000,340000,1050,p.ink,true)
  b.text('Chart source',page.chart.source,650000,5830000,10892000,330000,1000,p.muted)
}
function comparison(b:SlideBuilder,page:Page,p:Palette):void{
  const cols=page.columns??[]
  cols.forEach((c,i)=>{
    const x=650000+i*5556000
    b.rect('Comparison card '+String(i+1),x,2200000,5336000,3730000,p.paper,p.line,true)
    b.rect('Comparison label '+String(i+1),x+220000,2400000,4896000,620000,p.pale,undefined,true)
    b.text('Comparison heading '+String(i+1),c.heading,x+390000,2530000,4556000,420000,2100,p.accent,true)
    b.text('Comparison body '+String(i+1),c.items.join('\n'),x+390000,3240000,4556000,2370000,2050,p.ink)
  })
}
function actions(b:SlideBuilder,page:Page,p:Palette):void{
  const items=page.items??[],gap=110000,weights=items.map(item=>Math.max(1,item.split('\n').length)),total=weights.reduce((n,v)=>n+v,0)
  let y=2200000;const available=3730000-gap*(items.length-1)
  items.forEach((item,i)=>{
    const h=Math.floor(available*((weights[i]??1)/Math.max(total,1)))
    b.rect('Action card '+String(i+1),650000,y,10892000,h,p.paper,p.line,true)
    const labelH=Math.min(410000,h-140000)
    if(labelH>0){b.rect('Action number background '+String(i+1),840000,y+70000,540000,labelH,p.pale,undefined,true)
      b.text('Action number '+String(i+1),String(i+1).padStart(2,'0'),910000,y+95000,400000,Math.max(90000,labelH-40000),1500,p.accent,true,'ctr')}
    b.text('Action description '+String(i+1),item,1550000,y+Math.min(110000,Math.floor(h/6)),9650000,h-Math.min(180000,Math.floor(h/3)),2050,p.ink)
    y+=h+gap
  })
}
/** Build an editable native DrawingML page with the chosen layout and palette.
 * @param page Validated page data.
 * @param index Zero-based page index.
 * @param total Physical slide count.
 * @param theme Validated palette.
 * @returns Slide background and shapes XML inside the existing package.
 */
export function renderPresentationPage(page:Page,index:number,total:number,theme:Palette):{ background:string;shapes:string }{
  const b=new SlideBuilder(),dark=page.layout==='cover'
  if(dark)cover(b,page,theme)
  else{header(b,page,theme);if(page.layout==='metrics')metricPage(b,page,theme);else if(page.layout==='comparison')comparison(b,page,theme)
  else if(page.layout==='actions')actions(b,page,theme);else if(page.layout==='chart')chartPage(b,page,theme);else content(b,page,theme)}
  footer(b,page,index,total,theme,dark)
  return { background:'<p:bg><p:bgPr>'+fill(dark?theme.deep:theme.canvas)+'<a:effectLst/></p:bgPr></p:bg>',shapes:b.finish() }
}
