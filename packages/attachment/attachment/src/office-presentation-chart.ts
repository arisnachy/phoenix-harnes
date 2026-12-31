/** Validated, literal source data for one editable native PowerPoint chart. */
import type { SheetChart } from './office-sheet-charts.ts'

const CT='http://schemas.openxmlformats.org/package/2006/content-types'
const PR='http://schemas.openxmlformats.org/package/2006/relationships'
const R='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const S='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const TYPES=['column','bar','line','pie','donut','scatter'] as const
const xml=(v:string)=>v.replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;').replace(/"/gu,'&quot;').replace(/'/gu,'&apos;')
const unsafe=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u
/** The chart data and its explicit editorial metadata. */
export interface PresentationChart {
  readonly spec:SheetChart
  readonly rows:readonly (readonly (string|number)[])[]
  readonly caption:string
  readonly source:string
}
function record(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw Error('Invalid presentation chart')
  return value as Record<string,unknown>
}
function label(value:unknown,max:number,optional=false):string{
  if(value===undefined&&optional)return ''
  if(typeof value!=='string'||!value.trim()||value.length>max||unsafe.test(value))throw Error('Invalid chart label or source')
  return value
}
function number(value:unknown):value is number{
  return typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e150&&(value===0||Math.abs(value)>=1e-300)
    &&(!Number.isInteger(value)||Number.isSafeInteger(value))
}
/** Enforce the input shape and source series without computing or inventing new values.
 * @param value Untrusted chart request.
 * @returns Bounded literal data suitable for an internal native workbook.
 */
export function parsePresentationChart(value:unknown):PresentationChart{
  const input=record(value),type=input.type
  if(typeof type!=='string'||!TYPES.includes(type as typeof TYPES[number]))throw Error('Invalid native chart type')
  const rawCategories:unknown=input.categories,rawSeries:unknown=input.series
  if(!Array.isArray(rawCategories)||rawCategories.length<1||rawCategories.length>12
    ||!Array.isArray(rawSeries)||rawSeries.length<1||rawSeries.length>4)
    throw Error('Use 1-12 categories and 1-4 data series')
  const categories:readonly (string|number)[]=rawCategories.map((item:unknown)=>{
    if(type==='scatter'){if(!number(item))throw Error('Scatter X values must be finite numbers');return item}
    return label(item,80)
  })
  const series=rawSeries.map((raw:unknown)=>{
    const row=record(raw),name=label(row.name,80),values:unknown=row.values
    if(!Array.isArray(values)||values.length!==categories.length||!values.every(number))throw Error('Each series needs exact finite numeric values')
    return { name,values }
  })
  if(new Set(series.map(s=>s.name)).size!==series.length)throw Error('Series names must be distinct')
  if((type==='pie'||type==='donut')&&(series.length!==1||series[0]?.values.some(v=>v<0)||!series[0]?.values.some(v=>v>0)))
    throw Error('Circular chart needs one non-negative, non-zero series')
  const x=label(input.xTitle,90,true),y=label(input.yTitle,90,true)
  const categoryTitle=label(input.categoryTitle,90,true),valueTitle=label(input.valueTitle,90,true)
  if((categoryTitle||valueTitle)&&(x||y||type==='scatter'))throw Error('Use category/value labels or physical X/Y labels, not both')
  const xTitle=type==='bar'?x||valueTitle:x||categoryTitle
  const yTitle=type==='bar'?y||categoryTitle:y||valueTitle
  const spec:SheetChart={ type:type as SheetChart['type'],title:label(input.title,100),categoryColumn:1,
    series:series.map((_,i)=>i+2),firstRow:2,lastRow:categories.length+1,...(xTitle?{ xTitle }:{}),...(yTitle?{ yTitle }:{}) }
  const rows:(string|number)[][]=[['Category',...series.map(row=>row.name)]]
  categories.forEach((category,i)=>rows.push([category,...series.map((row)=>{
    const value=row.values[i]
    if(value===undefined)throw Error('Missing chart value')
    return value
  })]))
  return { spec,rows,caption:label(input.caption,180,true).replace(/\s+/gu,' '),source:label(input.source,180,true).replace(/\s+/gu,' ') }
}
function relationship(type:string,target:string):string{
  return XML+'<Relationships xmlns="'+PR+'"><Relationship Id="rId1" Type="'+R+'/'+type+'" Target="'+target+'"/></Relationships>'
}
/** Minimal internal workbook parts with literal strings and numeric cells; no formulas, macros or external links.
 * @param rows Validated chart data.
 * @returns OOXML entries for the embedded editable chart data.
 */
export function presentationChartWorkbook(rows:PresentationChart['rows']):readonly { name:string;data:string }[]{
  const body=rows.map((row,r)=>'<row r="'+String(r+1)+'">'+row.map((value,c)=>{
    const addr=String.fromCharCode(65+c)+String(r+1)
    return typeof value==='number'?'<c r="'+addr+'"><v>'+String(value)+'</v></c>'
      :'<c r="'+addr+'" t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>'
  }).join('')+'</row>').join('')
  return [
    { name:'[Content_Types].xml',data:XML+'<Types xmlns="'+CT+'">'
      +'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      +'<Default Extension="xml" ContentType="application/xml"/>'
      +'<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      +'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      +'</Types>' },
    { name:'_rels/.rels',data:relationship('officeDocument','xl/workbook.xml') },
    { name:'xl/workbook.xml',data:XML+'<workbook xmlns="'+S+'" xmlns:r="'+R+'"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name:'xl/_rels/workbook.xml.rels',data:relationship('worksheet','worksheets/sheet1.xml') },
    { name:'xl/worksheets/sheet1.xml',data:XML+'<worksheet xmlns="'+S+'"><sheetData>'+body+'</sheetData></worksheet>' },
  ]
}
