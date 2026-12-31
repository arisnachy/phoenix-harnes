/**
 * Minimal self-contained OOXML exports for native PHOENIX Space presentations
 * and workbooks. ZIP store mode, no external network, macros or dependencies.
 * Shared by Space and native attachment delivery.
 * Imported Office files remain preserved as original binary attachments.
 */
import { buildSheetChartParts, parseSheetCharts, type ChartEntry } from './office-sheet-charts.ts'

const xml=(value:string):string=>value.replace(/&/gu,'&amp;').replace(/</gu,'&lt;')
  .replace(/>/gu,'&gt;').replace(/"/gu,'&quot;').replace(/'/gu,'&apos;')
const XML='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const PR='http://schemas.openxmlformats.org/package/2006/relationships'
const OD='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const P='http://schemas.openxmlformats.org/presentationml/2006/main'
const A='http://schemas.openxmlformats.org/drawingml/2006/main'
const S='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const CT='http://schemas.openxmlformats.org/package/2006/content-types'
const toBytes=(data:string):Buffer=>Buffer.from(data,'utf8')
function crc32(bytes:Buffer):number {
  let n=0xffffffff
  for(const b of bytes){n^=b;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0)}
  return (n^0xffffffff)>>>0
}
/**
 * Build an uncompressed ZIP archive for Office XML parts, enforcing per-entry size bounds.
 * @param entries - Named archive entries containing UTF-8 XML or text.
 * @returns ZIP bytes with local headers and central directory.
 */
export function zipOffice(entries:readonly { name:string;data:string }[]):Buffer {
  const local:Buffer[]=[];const central:Buffer[]=[];let offset=0
  for(const item of entries){
    const name=toBytes(item.name);const data=toBytes(item.data)
    if(name.length>65535||data.length>20_000_000)throw new Error('Archivo Office demasiado grande')
    const crc=crc32(data)
    const header=Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50,0);header.writeUInt16LE(20,4)
    header.writeUInt32LE(crc,14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22)
    header.writeUInt16LE(name.length,26)
    local.push(header,name,data)
    const record=Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50,0);record.writeUInt16LE(20,4);record.writeUInt16LE(20,6)
    record.writeUInt32LE(crc,16);record.writeUInt32LE(data.length,20);record.writeUInt32LE(data.length,24)
    record.writeUInt16LE(name.length,28);record.writeUInt32LE(offset,42)
    central.push(record,name)
    offset+=header.length+name.length+data.length
  }
  const centralSize=central.reduce((a,b)=>a+b.length,0)
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50,0)
  end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10)
  end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16)
  return Buffer.concat([...local,...central,end])
}
function docRel(id:string,type:string,target:string):string {
  return '<Relationship Id="'+id+'" Type="'+OD+'/'+type+'" Target="'+target+'"/>'
}
function packageRel(type:string,target:string):string {
  return XML+'<Relationships xmlns="'+PR+'"><Relationship Id="rId1" Type="'+OD+'/'+type+'" Target="'+target+'"/></Relationships>'
}
function shape(id:number,title:string,x:number,y:number,w:number,h:number,size:number,bold=false):string {
  const lines=title.split(/\r?\n/u).map(line=>
    '<a:p><a:pPr/><a:r><a:rPr lang="es-DO" sz="'+String(size)+'"'+(bold?' b="1"':'')+'/>'+
    '<a:t>'+xml(line)+'</a:t></a:r><a:endParaRPr lang="es-DO"/></a:p>').join('')
  return '<p:sp><p:nvSpPr><p:cNvPr id="'+String(id)+'" name="Text '+String(id)+'"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'+
    '<p:spPr><a:xfrm><a:off x="'+String(x)+'" y="'+String(y)+'"/><a:ext cx="'+String(w)+'" cy="'+String(h)+'"/></a:xfrm>'+
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></p:spPr>'+
    '<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>'+lines+'</p:txBody></p:sp>'
}
const spTree='<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'+
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
/**
 * Export validated native slide title and body data as an editable PowerPoint package.
 * @param content - Serialized presentation with a bounded slides array.
 * @returns PPTX package bytes.
 */
export function exportPptx(content:string):Buffer {
  let decoded:unknown
  try{decoded=JSON.parse(content)}catch{throw new Error('Presentación inválida')}
  if(decoded===null||typeof decoded!=='object'||Array.isArray(decoded))throw new Error('Diapositivas invalidas')
  const obj=decoded as { slides?:unknown }
  if(!Array.isArray(obj.slides)||obj.slides.length<1||obj.slides.length>100)throw new Error('Diapositivas inválidas')
  const slides=obj.slides.map((value:unknown)=>{
    if(value===null||typeof value!=='object'||Array.isArray(value))throw new Error('Contenido de diapositiva invalido')
    const s=value as { title?:unknown;body?:unknown }
    if(typeof s.title!=='string'||typeof s.body!=='string'||s.title.length>240||s.body.length>6000)
      throw new Error('Contenido de diapositiva inválido')
    return { title:s.title,body:s.body }
  })
  const entries:{ name:string;data:string }[]=[]
  entries.push({ name:'[Content_Types].xml',data:XML+'<Types xmlns="'+CT+'">'+
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
    '<Default Extension="xml" ContentType="application/xml"/>'+
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'+
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'+
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'+
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'+
    slides.map((_,i)=>'<Override PartName="/ppt/slides/slide'+String(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>').join('')+
    '</Types>' })
  entries.push({ name:'_rels/.rels',data:packageRel('officeDocument','ppt/presentation.xml') })
  entries.push({ name:'ppt/presentation.xml',data:XML+'<p:presentation xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+OD+'">'+
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'+
    '<p:sldIdLst>'+slides.map((_,i)=>'<p:sldId id="'+String(256+i)+'" r:id="rId'+String(i+2)+'"/>').join('')+'</p:sldIdLst>'+
    '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>' })
  entries.push({ name:'ppt/_rels/presentation.xml.rels',data:XML+'<Relationships xmlns="'+PR+'">'+
    docRel('rId1','slideMaster','slideMasters/slideMaster1.xml')+
    slides.map((_,i)=>docRel('rId'+String(i+2),'slide','slides/slide'+String(i+1)+'.xml')).join('')+'</Relationships>' })
  entries.push({ name:'ppt/slideMasters/slideMaster1.xml',data:XML+'<p:sldMaster xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+OD+'">'+
    '<p:cSld name="PHOENIX"><p:spTree>'+spTree+'</p:spTree></p:cSld>'+
    '<p:clrMap accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" bg1="lt1" bg2="lt2" tx1="dk1" tx2="dk2" hlink="hlink" folHlink="folHlink"/>'+
    '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>'+
    '<p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>' })
  entries.push({ name:'ppt/slideMasters/_rels/slideMaster1.xml.rels',data:XML+'<Relationships xmlns="'+PR+'">'+
    docRel('rId1','slideLayout','../slideLayouts/slideLayout1.xml')+
    docRel('rId2','theme','../theme/theme1.xml')+'</Relationships>' })
  entries.push({ name:'ppt/slideLayouts/slideLayout1.xml',data:XML+'<p:sldLayout xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+OD+'" type="blank" preserve="1">'+
    '<p:cSld name="En blanco"><p:spTree>'+spTree+'</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>' })
  entries.push({ name:'ppt/slideLayouts/_rels/slideLayout1.xml.rels',data:packageRel('slideMaster','../slideMasters/slideMaster1.xml') })
  const colors=['000000','FFFFFF','272727','F8F8F8','EC6B42','4B77B6','58A780','9568A6','E7B75C','3CA3A6','166EB3','8B468D']
  const names=['dk1','lt1','dk2','lt2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink']
  entries.push({ name:'ppt/theme/theme1.xml',data:XML+'<a:theme xmlns:a="'+A+'" name="PHOENIX"><a:themeElements>'+
    '<a:clrScheme name="PHOENIX">'+names.map((n,i)=>'<a:'+n+'><a:srgbClr val="'+(colors[i]??'000000')+'"/></a:'+n+'>').join('')+'</a:clrScheme>'+
    '<a:fontScheme name="PHOENIX"><a:majorFont><a:latin typeface="Aptos Display"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'+
    '<a:fmtScheme name="PHOENIX"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:fillStyleLst>'+
    '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'+
    '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'+
    '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="lt1"/></a:solidFill><a:solidFill><a:schemeClr val="lt2"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>'+
    '</a:themeElements></a:theme>' })
  slides.forEach((s,i)=>{
    entries.push({ name:'ppt/slides/slide'+String(i+1)+'.xml',data:XML+'<p:sld xmlns:p="'+P+'" xmlns:a="'+A+'" xmlns:r="'+OD+'">'+
      '<p:cSld><p:spTree>'+spTree+
      shape(2,s.title,640000,600000,10900000,1100000,3400,true)+
      shape(3,s.body,720000,1950000,10500000,4500000,2300)+
      '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>' })
    entries.push({ name:'ppt/slides/_rels/slide'+String(i+1)+'.xml.rels',data:packageRel('slideLayout','../slideLayouts/slideLayout1.xml') })
  })
  return zipOffice(entries)
}

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
function wordRuns(value:string,header=false):string {
  return value.split(/(\*\*[^*]+\*\*)/gu).map((part)=>{
    const bold=part.startsWith('**')&&part.endsWith('**')&&part.length>4
    const safe=(bold?part.slice(2,-2):part).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu,'')
    const format=(bold||header?'<w:b/>':'')+(header?'<w:color w:val="FFFFFF"/>':'')
    return '<w:r>'+(format?'<w:rPr>'+format+'</w:rPr>':'')+'<w:t xml:space="preserve">'+xml(safe)+'</w:t></w:r>'
  }).join('')
}
function wordParagraph(line:string):string{
  const heading=/^(#{1,6})\s+(.+)$/u.exec(line)
  const style=heading?'Heading'+String(Math.min((heading[1]??'').length,3)):'Normal'
  const value=heading?.[2]??line.replace(/^\s*[-*]\s+/u,'• ')
  return '<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>'+wordRuns(value)+'</w:p>'
}
type WordAlignment='left'|'center'|'right'

/** Parse a bounded pipe row; escaped pipes remain literal cell content. */
function wordTableRow(line:string):string[]|undefined {
  const input=line.trim()
  if(!input.includes('|'))return undefined
  const cells:string[]=[]
  let current='',separators=0,leading=false,trailing=false
  for(let index=0;index<input.length;index++){
    const ch=input[index]??''
    const next=input[index+1]
    if(ch==='\\'&&(next==='|'||next==='\\')){current+=next;index++;continue}
    if(ch==='|'){
      separators++
      if(index===0)leading=true
      if(index===input.length-1)trailing=true
      cells.push(current.trim());current=''
    }else current+=ch
  }
  cells.push(current.trim())
  if(leading)cells.shift()
  if(trailing)cells.pop()
  return separators>0&&cells.length>0&&cells.length<=16?cells:undefined
}

function wordTableAlignments(line:string|undefined,columns:number):WordAlignment[]|undefined {
  if(line===undefined)return undefined
  const cells=wordTableRow(line)
  if(cells===undefined||cells.length!==columns||!cells.every(cell=>/^:?-{3,}:?$/u.test(cell)))return undefined
  return cells.map(cell=>cell.endsWith(':')?(cell.startsWith(':')?'center':'right'):'left')
}

function wordTable(rows:readonly (readonly string[])[],alignments:readonly WordAlignment[]):string {
  const width=Math.floor(9360/alignments.length)
  const border=['top','left','bottom','right','insideH','insideV'].map(edge=>
    '<w:'+edge+' w:val="single" w:sz="4" w:color="D9E2E8"/>').join('')
  const margins=['top','bottom','left','right'].map(edge=>'<w:'+edge+' w:w="90" w:type="dxa"/>').join('')
  const grid=alignments.map(()=>'<w:gridCol w:w="'+String(width)+'"/>').join('')
  const body=rows.map((row,index)=>{
    const isHeader=index===0
    const fill=isHeader?'23435E':index%2===0?'F3F7FA':'FFFFFF'
    const cells=row.map((value,column)=>'<w:tc><w:tcPr><w:tcW w:w="'+String(width)+'" w:type="dxa"/>'+
      '<w:shd w:val="clear" w:color="auto" w:fill="'+fill+'"/><w:vAlign w:val="center"/></w:tcPr>'+
      '<w:p><w:pPr><w:pStyle w:val="Normal"/><w:spacing w:after="0"/><w:jc w:val="'+(alignments[column]??'left')+'"/></w:pPr>'+
      wordRuns(value,isHeader)+'</w:p></w:tc>').join('')
    return '<w:tr><w:trPr><w:cantSplit/>'+(isHeader?'<w:tblHeader/>':'')+'</w:trPr>'+cells+'</w:tr>'
  }).join('')
  return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>'+border+
    '</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar>'+margins+'</w:tblCellMar></w:tblPr>'+
    '<w:tblGrid>'+grid+'</w:tblGrid>'+body+'</w:tbl>'
}

/** Recognize explicit Markdown table structure before paragraph conversion. */
function wordDocumentBody(content:string):string {
  const lines=content.split(/\r?\n/u),blocks:string[]=[]
  let fence:string|undefined
  for(let index=0;index<lines.length;index++){
    const line=lines[index]??''
    const marker=/^\s{0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1]
    if(marker!==undefined){
      if(fence===undefined)fence=marker
      else if(marker[0]===fence[0]&&marker.length>=fence.length&&line.trim()===marker)fence=undefined
      blocks.push(wordParagraph(line));continue
    }
    if(fence===undefined){
      const header=wordTableRow(line)
      const alignments=header===undefined?undefined:wordTableAlignments(lines[index+1],header.length)
      if(header!==undefined&&alignments!==undefined){
        const rows=[header]
        index++
        while(index+1<lines.length){
          const row=wordTableRow(lines[index+1]??'')
          if(row===undefined||row.length!==header.length)break
          if(rows.length>=1001)throw Error('Tabla Word demasiado grande')
          rows.push(row);index++
        }
        blocks.push(wordTable(rows,alignments));continue
      }
    }
    blocks.push(wordParagraph(line))
  }
  return blocks.join('')
}
/**
 * Export native Markdown to editable Word; advanced layouts belong to dedicated tools. No remote content or macros.
 * @param content - Bounded Markdown document source.
 * @returns DOCX package bytes.
 */
export function exportDocx(content:string):Buffer {
  if(Buffer.byteLength(content,'utf8')>750_000)throw Error('Documento demasiado grande')
  const styles=XML+'<w:styles xmlns:w="'+W+'">'+
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="22"/><w:lang w:val="es-DO"/></w:rPr></w:rPrDefault></w:docDefaults>'+
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:style>'+
    [1,2,3].map(level=>'<w:style w:type="paragraph" w:styleId="Heading'+String(level)+'"><w:name w:val="heading '+String(level)+'"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="'+String(level-1)+'"/></w:pPr><w:rPr><w:b/><w:color w:val="23435E"/><w:sz w:val="'+String(level===1?36:level===2?28:24)+'"/></w:rPr></w:style>').join('')+'</w:styles>'
  const paragraphs=wordDocumentBody(content)
  return zipOffice([
    { name:'[Content_Types].xml',data:XML+'<Types xmlns="'+CT+'"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>' },
    { name:'_rels/.rels',data:packageRel('officeDocument','word/document.xml') },
    { name:'word/document.xml',data:XML+'<w:document xmlns:w="'+W+'"><w:body>'+paragraphs+'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>' },
    { name:'word/styles.xml',data:styles },
    { name:'word/_rels/document.xml.rels',data:packageRel('styles','styles.xml') },
  ])
}

function column(index:number):string {
  let n=index+1;let result=''
  while(n>0){n--;result=String.fromCharCode(65+n%26)+result;n=Math.floor(n/26)}
  return result
}
// Only pure, local worksheet calculation functions. No network, macros,
// external references, defined names, DDE, add-ins, or command dispatch.
const LOCAL_FORMULAS = new Set([
  'SUM','AVERAGE','MIN','MAX','COUNT','COUNTA','COUNTBLANK','PRODUCT','ABS','ROUND','ROUNDUP','ROUNDDOWN',
  'INT','MOD','POWER','SQRT','LOG','LOG10','EXP','SIGN','MEDIAN','STDEV','STDEV.S','STDEV.P','VAR','VAR.S','VAR.P',
  'IF','AND','OR','NOT','IFERROR','SUMIF','SUMIFS','COUNTIF','COUNTIFS','AVERAGEIF','AVERAGEIFS',
  'SUMPRODUCT','SUBTOTAL','LARGE','SMALL','INDEX','MATCH','VLOOKUP','HLOOKUP','TRUE','FALSE',
])
/** Allow only bounded spreadsheet formulas and references to existing local sheets.
 * @param value - Formula including its leading equals sign.
 * @param names - Allowed normalized workbook sheet names.
 * @returns Whether the formula passes the local-only grammar.
 */
export function isLocalSpreadsheetFormula(value:string,names:ReadonlySet<string>):boolean {
  if (!value.startsWith('=') || value.length>151) return false
  const unknownSheets = new Set<string>()
  // Replace only validated, present workbook-local sheet references for the grammar check.
  // Preserve the original formula XML. No path, exterior workbook, 3-D range or INDIRECT.
  const qualified = /(?:'((?:[^']|'')+)'|([A-Z_][A-Z0-9_.]*))!\$?[A-Z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Z]{1,3}\$?[1-9]\d{0,6})?\b/giu
  const localOnly = value.replace(qualified, (_whole: string, quoted: string | undefined, plain: string | undefined) => {
    const name=(quoted?.replace(/''/gu,"'")??plain??'').toUpperCase()
    if(!names.has(name)) unknownSheets.add(name)
    return '0'
  })
  if (unknownSheets.size>0 || !/^=[A-Z0-9$()+*\/,:\s.%<>=-]{1,150}$/iu.test(localOnly)) return false
  const refsRemoved=localOnly.slice(1).replace(/\$?[A-Z]{1,3}\$?[1-9]\d{0,6}\b(?!\s*\()/giu,'0')
  return [...refsRemoved.matchAll(/[A-Z][A-Z0-9.]*/giu)].every((match)=>{
    const name=match[0].toUpperCase()
    return LOCAL_FORMULAS.has(name) && /^\s*\(/u.test(refsRemoved.slice(match.index+match[0].length))
  })
}
const SHEET_THEMES = {
  navy: { header: 'FF23435E', band: 'FFF2F6FA', total: 'FFDFE9F3', ink: 'FF163A57' },
  teal: { header: 'FF0F5D5E', band: 'FFF1F8F6', total: 'FFDCEFEB', ink: 'FF0B5252' },
  plum: { header: 'FF604366', band: 'FFF7F3F8', total: 'FFECE0EF', ink: 'FF51345B' },
  slate: { header: 'FF34445A', band: 'FFF3F5F7', total: 'FFE3E8EF', ink: 'FF253B54' },
} as const
const SHEET_FORMATS = { general: 0, integer: 1, number: 4, percent: 10, 'currency-dop': 164, 'currency-usd': 165 } as const
type SheetFormat = keyof typeof SHEET_FORMATS
type SheetTheme = typeof SHEET_THEMES[keyof typeof SHEET_THEMES]
const formatIds = Object.keys(SHEET_FORMATS) as SheetFormat[]

function sheetStyle(options: { sheetName?: unknown; theme?: unknown; formats?: unknown; totalRow?: unknown }, columns: number) {
  const name = options.sheetName === undefined ? 'PHOENIX' : options.sheetName
  if (typeof name !== 'string' || !name.trim() || name.length > 31 || /[\\/:*?\[\]]/u.test(name)
    || Array.from(name).some(char => (char.codePointAt(0)??0)<32) || name.startsWith("'") || name.endsWith("'") || /^history$/iu.test(name)) {
    throw new Error('Nombre de hoja Excel inválido')
  }
  const key = options.theme === undefined ? 'navy' : options.theme
  if (typeof key !== 'string' || !Object.hasOwn(SHEET_THEMES, key)) throw new Error('Tema Excel inválido')
  const formats = options.formats === undefined ? Array.from({ length: columns }, () => 'general') : options.formats
  if (!Array.isArray(formats) || formats.length !== columns || !formats.every(v => typeof v === 'string' && Object.hasOwn(SHEET_FORMATS, v))) {
    throw new Error('Formatos de columnas Excel inválidos')
  }
  if (options.totalRow !== undefined && typeof options.totalRow !== 'boolean') throw new Error('Fila total Excel inválida')
  return {
    name, theme: SHEET_THEMES[key as keyof typeof SHEET_THEMES],
    formats: formats as SheetFormat[], totalRow: options.totalRow === true,
  }
}

function spreadsheetStyles(theme: SheetTheme): string {
  const fill = (color: string): string => '<fill><patternFill patternType="solid"><fgColor rgb="'+color+'"/><bgColor indexed="64"/></patternFill></fill>'
  const fonts = '<fonts count="3"><font><sz val="11"/><color rgb="FF263342"/><name val="Aptos"/></font>'
    + '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font>'
    + '<font><b/><sz val="11"/><color rgb="'+theme.ink+'"/><name val="Aptos"/></font></fonts>'
  const fills = '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + fill(theme.header)+fill(theme.band)+fill(theme.total)+'</fills>'
  const xf = (num: number, font: number, fillId: number): string => '<xf numFmtId="'+String(num)+'" fontId="'+String(font)+'" fillId="'+String(fillId)
    +'" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1">'
    +'<alignment vertical="center" wrapText="1"/></xf>'
  const variants = formatIds.flatMap((format) => {
    const num = SHEET_FORMATS[format]
    return [xf(num,0,0),xf(num,0,3),xf(num,2,0),xf(num,2,3),xf(num,2,4)]
  })
  return XML+'<styleSheet xmlns="'+S+'"><numFmts count="2">'
    + '<numFmt numFmtId="164" formatCode="&quot;RD$&quot; #,##0.00;[Red](&quot;RD$&quot; #,##0.00)"/>'
    + '<numFmt numFmtId="165" formatCode="&quot;US$&quot; #,##0.00;[Red](&quot;US$&quot; #,##0.00)"/></numFmts>'
    + fonts+fills+'<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="'+String(2+variants.length)+'"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + xf(0,1,2)+variants.join('')+'</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
}

function cellXml(
  value:string,r:number,c:number,strictFormulas:boolean,formats:readonly SheetFormat[],total:boolean,names:ReadonlySet<string>,
):string {
  const addr=column(c)+String(r)
  const formula = r>1 && value.startsWith('=') && isLocalSpreadsheetFormula(value,names)
  const variant = total ? 4 : formula ? 2 + r%2 : r%2
  const style = r===1 ? 1 : 2+formatIds.indexOf(formats[c]??'general')*5+variant
  const cell = '<c r="'+addr+'" s="'+String(style)+'"'
  if(r>1 && value.startsWith('=')) {
    if(formula) return cell+'><f>'+xml(value.slice(1))+'</f><v></v></c>'
    if(strictFormulas) throw new Error('Unsupported or non-local formula in cell '+addr+'. Use a supported local calculation or literal text.')
  }
  if(r>1&&value!==''&&!/^-?0\d/u.test(value)&&/^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value)&&Number.isFinite(Number(value)))
    return cell+'><v>'+xml(value)+'</v></c>'
  return cell+' t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>'
}
type XlsxInput = {
  columns?: unknown
  rows?: unknown
  sheetName?: unknown
  theme?: unknown
  formats?: unknown
  totalRow?: unknown
  sheets?: unknown
  charts?: unknown
}
function parseXlsxSheet(raw:unknown,defaultName:string,theme?:unknown) {
  if(raw===null || typeof raw!=='object' || Array.isArray(raw))throw new Error('Tabla inválida')
  const obj=raw as XlsxInput
  const columns=obj.columns
  const dataRows=obj.rows
  if(!Array.isArray(columns)||!Array.isArray(dataRows)||
    columns.length<1||columns.length>40||dataRows.length>1000 ||
    !columns.every(x=>typeof x==='string'&&x.length<=120)||
    !dataRows.every(row=>Array.isArray(row)&&row.length===columns.length&&
      row.every(x=>typeof x==='string'&&x.length<=1000)))throw new Error('Tabla inválida')
  if(theme!==undefined&&obj.theme!==undefined&&obj.theme!==theme)throw new Error('El libro debe usar un tema común')
  const style=sheetStyle({ ...obj,sheetName:obj.sheetName??defaultName,theme:theme??obj.theme },columns.length)
  return { columns:columns as string[],dataRows:dataRows as string[][],style,charts:obj.charts }
}

function renderWorksheet(
  sheet:ReturnType<typeof parseXlsxSheet>,strictFormulas:boolean,names:ReadonlySet<string>,hasCharts:boolean,
):string {
  const { columns,dataRows,style }=sheet
  const rows=[columns,...dataRows]
  const widths = columns.map((header: string, c: number) => Math.max(14, Math.min(48, Math.max(header.length+4,
    ...rows.slice(1).map(row => (row[c]??'').startsWith('=') ? 16 : (row[c]??'').length+3)))))
  const cols = widths.map((width, c) => '<col min="'+String(c+1)+'" max="'+String(c+1)+'" width="'+String(width)+'" customWidth="1"/>').join('')
  const body=rows.map((cells,i)=>{
    const height = Math.max(i===0?30:23, Math.min(120, 19*Math.max(1,...cells.map((value,c)=>
      value.startsWith('=') ? 1 : Math.ceil(value.length/Math.max(1,(widths[c]??14)-3))))))
    return '<row r="'+String(i+1)+'" ht="'+String(height)+'" customHeight="1">'
      +cells.map((value,c)=>cellXml(value,i+1,c,strictFormulas,style.formats,i>0&&style.totalRow&&i===rows.length-1,names)).join('')+'</row>'
  }).join('')
  const end = column(columns.length-1)+String(rows.length)
  const filterEnd = rows.length-(style.totalRow&&dataRows.length>0?1:0)
  const views = '<sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
    +'<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
  const worksheet = XML+'<worksheet xmlns="'+S+'" xmlns:r="'+OD+'"><dimension ref="A1:'+end+'"/>'+views
    +'<sheetFormatPr defaultRowHeight="23"/><cols>'+cols+'</cols><sheetData>'+body+'</sheetData>'
    +(filterEnd>1?'<autoFilter ref="A1:'+column(columns.length-1)+String(filterEnd)+'"/>':'')
    +(hasCharts?'<drawing r:id="rId1"/>':'')+'</worksheet>'
  return worksheet
}

/**
 * Export one or multiple bounded native tables as an Excel workbook.
 * @param content - Serialized table, or one common theme and up to eight sheets.
 * @param strictFormulas - Reject unsupported formula cells instead of preserving them as literal text.
 * @returns XLSX package bytes.
 */
export function exportXlsx(content:string, strictFormulas=false):Buffer {
  let decoded:unknown
  try{decoded=JSON.parse(content)}catch{throw new Error('Hoja inválida')}
  if(decoded===null || typeof decoded!=='object' || Array.isArray(decoded))throw new Error('Libro inválido')
  const obj=decoded as XlsxInput
  if(obj.sheets!==undefined&&(obj.columns!==undefined||obj.rows!==undefined||obj.charts!==undefined||!Array.isArray(obj.sheets)
    ||obj.sheets.length<1||obj.sheets.length>8))throw new Error('Libro de múltiples hojas inválido')
  const sheets=Array.isArray(obj.sheets)
    ? obj.sheets.map((sheet,i)=>parseXlsxSheet(sheet,'Hoja '+String(i+1),obj.theme??'navy'))
    : [parseXlsxSheet(obj,'PHOENIX')]
  if(sheets.reduce((sum,sheet)=>sum+sheet.columns.length*(sheet.dataRows.length+1),0)>40040)throw new Error('Libro Excel demasiado grande')
  const names=new Set(sheets.map(sheet=>sheet.style.name.toUpperCase()))
  if(names.size!==sheets.length)throw new Error('Nombres de hojas Excel duplicados')
  let nextChart=1
  const chartParts:ChartEntry[]=[]
  const entries=sheets.map((sheet,i)=>{
    const numeric=(value:string):boolean=>value.startsWith('=')?isLocalSpreadsheetFormula(value,names)
      :!/^-?0\d/u.test(value)&&/^-?(?:\d+(?:\.\d+)?|\.\d+)$/u.test(value)&&Number.isFinite(Number(value))
    const charts=parseSheetCharts(sheet.charts,[sheet.columns,...sheet.dataRows],sheet.style.totalRow,numeric)
    if(nextChart+charts.length>9)throw Error('Máximo ocho gráficos por libro')
    chartParts.push(...buildSheetChartParts(
      charts,sheet.style.name,i+1,sheet.dataRows.length+1,nextChart,sheet.style.theme.header.slice(2),
    ))
    nextChart+=charts.length
    return { name:'xl/worksheets/sheet'+String(i+1)+'.xml',data:renderWorksheet(sheet,strictFormulas,names,charts.length>0) }
  })
  const sheetsXml=sheets.map((sheet,i)=>'<sheet name="'+xml(sheet.style.name)+'" sheetId="'+String(i+1)+'" r:id="rId'+String(i+1)+'"/>').join('')
  const types=entries.map(entry=>'<Override PartName="/'+entry.name
    +'" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')
  const chartTypes=chartParts.filter((entry):entry is ChartEntry & { contentType:string }=>typeof entry.contentType==='string').map(entry=>'<Override PartName="/'+entry.name
    +'" ContentType="'+entry.contentType+'"/>').join('')
  const relationships=entries.map((_,i)=>docRel('rId'+String(i+1),'worksheet','worksheets/sheet'+String(i+1)+'.xml')).join('')
  const workbook=XML+'<workbook xmlns="'+S+'" xmlns:r="'+OD+'"><bookViews><workbookView activeTab="0"/></bookViews><sheets>'
    +sheetsXml+'</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>'
  const primary=sheets[0]
  if(!primary)throw new Error('Libro vacío')
  return zipOffice([
    { name:'[Content_Types].xml',data:XML+'<Types xmlns="'+CT+'"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'+
      '<Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+types+chartTypes+
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name:'_rels/.rels',data:packageRel('officeDocument','xl/workbook.xml') },
    { name:'xl/workbook.xml',data:workbook },
    { name:'xl/_rels/workbook.xml.rels',data:XML+'<Relationships xmlns="'+PR+'">'+relationships
      +docRel('rId'+String(sheets.length+1),'styles','styles.xml')+'</Relationships>' },
    { name:'xl/styles.xml',data:spreadsheetStyles(primary.style.theme) },
    ...entries, ...chartParts,
  ])
}
