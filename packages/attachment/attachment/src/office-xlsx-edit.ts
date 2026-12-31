/** Copy-only editing of bounded, local, macro-free OOXML spreadsheets. No
 * Office process, arbitrary file path, network, or untrusted code executed. */
import { unzipSync,zipSync } from 'fflate'
import { posix } from 'node:path'
import { isLocalSpreadsheetFormula } from './office-export.ts'
import { officeXmlAttribute as attr,officeXmlStartTags as tags,decodeOfficeXml as decode } from './office-text.ts'

const MAX_ARCHIVE=24*1024*1024,MAX_PART=4*1024*1024,MAX_TOTAL=32*1024*1024
const safePart=new RegExp([
  String.raw`^(?:\[Content_Types\]\.xml|_rels/\.rels|docProps/(?:core|app|custom)\.xml`,
  String.raw`|xl/(?:workbook|styles|sharedStrings|calcChain)\.xml|xl/_rels/workbook\.xml\.rels`,
  String.raw`|xl/worksheets/sheet\d+\.xml|xl/worksheets/_rels/sheet\d+\.xml\.rels|xl/theme/theme\d+\.xml`,
  String.raw`|xl/drawings/drawing\d+\.xml|xl/drawings/_rels/drawing\d+\.xml\.rels`,
  String.raw`|xl/charts/(?:chart|style|colors)\d+\.xml|xl/charts/_rels/chart\d+\.xml\.rels`,
  String.raw`|xl/media/image\d+\.(?:png|jpe?g|gif|bmp|webp))$`,
].join(''),'iu')
const cellAddress=/^[A-Z]{1,3}[1-9]\d{0,6}$/u
const cellPattern=/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c\s*>)/gu
const xml=(s:string):string=>s.replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;').replace(/"/gu,'&quot;').replace(/'/gu,'&apos;')
const encode=(s:string):Uint8Array=>new TextEncoder().encode(s)

type Edit={ sheet:string;cell:string;kind:'number'|'text'|'formula';value:string|number }
function reject(reason:string):never { throw Error('Workbook edit refused: '+reason) }
function parseEdits(raw:unknown):Edit[] {
  if(!Array.isArray(raw)||raw.length<1||raw.length>100)reject('1–100 explicit edits required')
  const keys=new Set<string>()
  return raw.map((item:unknown)=>{
    if(item===null||typeof item!=='object'||Array.isArray(item))reject('invalid cell edit')
    const { sheet,cell,kind,value }=item as Partial<Edit>
    if(typeof sheet!=='string'||!sheet.trim()||sheet.length>31||typeof cell!=='string'||!cellAddress.test(cell))reject('invalid sheet or cell')
    if(kind==='number'&&(typeof value!=='number'||!Number.isFinite(value)))reject('number required')
    if((kind==='text'||kind==='formula')&&(typeof value!=='string'||value.length>3000||Array.from(value).some(c=>(c.codePointAt(0)??0)<32&&!['\t','\r','\n'].includes(c))))reject('invalid text/formula')
    if(kind!=='number'&&kind!=='text'&&kind!=='formula')reject('explicit edit type required')
    const key=JSON.stringify([sheet,cell]);if(keys.has(key))reject('duplicate cell edit');keys.add(key)
    return { sheet,cell,kind,value:value as string|number }
  })
}

function unpack(data:Uint8Array):Record<string,Uint8Array> {
  if(data.byteLength<4||data.byteLength>MAX_ARCHIVE)reject('input archive exceeds bounded size')
  let total=0
  const names=new Set<string>()
  return unzipSync(data,{ filter:(file)=>{
    if(file.name.endsWith('/')&&file.originalSize===0)return false
    if(!safePart.test(file.name)||names.has(file.name.toLowerCase())||names.size>=256||file.originalSize>MAX_PART
      ||total+file.originalSize>MAX_TOTAL)reject('unsupported package part or size')
    names.add(file.name.toLowerCase());total+=file.originalSize;return true
  } })
}
function verifyXml(bytes:Uint8Array):string {
  const text=new TextDecoder('utf-8',{ fatal:true }).decode(bytes)
  if(/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(text))reject('DTD or entity declaration')
  return text
}
function requirePart(parts:ReadonlyMap<string,string>,path:string):string {const value=parts.get(path);if(value===undefined)reject('missing workbook part');return value}
function targetPath(rels:string,target:string):string {
  if(/[\\:#?%]/u.test(target)||target.startsWith('//'))reject('external or noncanonical relationship')
  const base=rels==='_rels/.rels'?'':posix.dirname(posix.dirname(rels))
  const path=posix.normalize(target.startsWith('/')?target.slice(1):posix.join(base,target))
  if(!safePart.test(path))reject('unsupported relationship target')
  return path
}
function sheetMap(parts:ReadonlyMap<string,string>,entries:Record<string,Uint8Array>,workbook:string)
  :Map<string,{ path:string;hidden:boolean }> {
  const result=new Map<string,{ path:string;hidden:boolean }>(),relationships=new Map<string,string>()
  for(const [name,content] of parts){
    if(!name.endsWith('.rels'))continue
    for(const row of tags(content,'Relationship')){
      if(attr(row,'TargetMode')?.toLowerCase()==='external')reject('external links are not supported')
      const target=attr(row,'Target'),id=attr(row,'Id'),type=attr(row,'Type')
      if(!target||!id||!type)reject('malformed relationship')
      const path=targetPath(name,target);if(!Object.hasOwn(entries,path))reject('missing relationship target')
      if(name==='xl/_rels/workbook.xml.rels'&&type.endsWith('/worksheet')){
        if(!/^xl\/worksheets\/sheet\d+\.xml$/u.test(path)||relationships.has(id))reject('ambiguous worksheet relationship')
        relationships.set(id,path)
      }
    }
  }
  for(const row of tags(workbook,'sheet')){
    const name=attr(row,'name'),id=attr(row,'r:id'),path=id===undefined?undefined:relationships.get(id)
    if(!name||!path||result.has(name)||[...result.values()].some(v=>v.path===path))reject('invalid or duplicated worksheet')
    result.set(name,{ path,hidden:!['visible',undefined].includes(attr(row,'state')) })
  }
  if(result.size<1||result.size>30)reject('unsupported worksheet count')
  return result
}
function checkedFormula(body:string,names:ReadonlySet<string>):void {
  if(!isLocalSpreadsheetFormula('='+decode(body),names))reject('existing workbook contains an unsupported or non-local formula')
}
function newCell(attrs:string,edit:Edit,names:ReadonlySet<string>):string {
  // Only ordinary existing cells. Do not modify array formulas, rich metadata or protected sheets.
  const style=attr(attrs,'s')
  const other=attrs.replace(/\s*(?:r|s|t)\s*=\s*(?:"[^"]*"|'[^']*')/gu,'').trim()
  if(other||style!==undefined&&!/^\d+$/u.test(style))reject('unsupported target cell metadata')
  const start='<c r="'+edit.cell+'"'+(style===undefined?'':' s="'+style+'"')
  if(edit.kind==='number')return start+'><v>'+String(edit.value)+'</v></c>'
  if(edit.kind==='text')return start+' t="inlineStr"><is><t xml:space="preserve">'+xml(String(edit.value))+'</t></is></c>'
  const formula=String(edit.value);if(!isLocalSpreadsheetFormula(formula,names))reject('unsupported or non-local replacement formula')
  return start+'><f>'+xml(formula.slice(1))+'</f><v></v></c>'
}
function updateSheet(source:string,edits:readonly Edit[],names:ReadonlySet<string>):{ xml:string;count:number } {
  if(/<\w+:c\b|<\w+:f\b|<!--/u.test(source))reject('unsupported worksheet XML variants')
  if(edits.length&&/<sheetProtection\b/u.test(source))reject('protected sheet; use owner-approved native editor')
  const pending=new Map(edits.map(edit=>[edit.cell,edit]))
  const seen=new Set<string>()
  const dataBlocks=[...source.matchAll(/<sheetData\b[^>]*>[\s\S]*?<\/sheetData\s*>/gu)]
  if(dataBlocks.length!==1)reject('expected one canonical sheetData block')
  const formulas=[...source.matchAll(/<f\b/gu)].length
  let verified=0
  let updated=0
  // Conditional/data validation formulas can also be evaluated by Excel.
  for(const match of source.matchAll(/<(formula|formula1|formula2)\b[^>]*>([\s\S]*?)<\/\1\s*>/gu))checkedFormula(match[2]??'',names)
  const result=source.replace(/<sheetData\b[^>]*>[\s\S]*?<\/sheetData\s*>/gu,(sheetData)=>{
    return sheetData.replace(cellPattern,(full:string,attrs:string,body:string|undefined)=>{
      const address=attr(attrs,'r')
      if(!address||!cellAddress.test(address)||seen.has(address))reject('ambiguous worksheet cell')
      seen.add(address)
      const formulaTag=/<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f\s*>)/u.exec(body??'')
      if(formulaTag){
        if(formulaTag[1]?.trim()||formulaTag[2]===undefined)reject('shared, array or advanced formulas are not supported')
        checkedFormula(formulaTag[2],names);verified++
      }
      const edit=pending.get(address)
      if(edit){pending.delete(address);updated++;return newCell(attrs,edit,names)}
      if(!formulaTag)return full
      // Remove stale cached values; never claim a recomputed result.
      return full.replace(/<v\b[^>]*?(?:\/>|>[\s\S]*?<\/v\s*>)/gu,'<v></v>')
    })
  })
  if(verified!==formulas)reject('unexpected formula location')
  if(pending.size)reject('target cell must already exist')
  return { xml:result,count:updated }
}

/** Update approved existing cells, retaining untouched Office parts and all chart definitions.
 * This is not a redaction or native Excel recalculation tool.
 * @param data - Original workbook bytes.
 * @param rawEdits - Untrusted explicit cell edits.
 * @returns New workbook data and the verified edit count.
 */
export function editXlsxCopy(data:Uint8Array,rawEdits:unknown):{ data:Uint8Array;edits:number } {
  const edits=parseEdits(rawEdits),entries=unpack(data),parts=new Map<string,string>()
  for(const [path,bytes] of Object.entries(entries))if(/\.(?:xml|rels)$/iu.test(path))parts.set(path,verifyXml(bytes))
  const typePath='[Content_Types].xml',workbookPath='xl/workbook.xml',relPath='xl/_rels/workbook.xml.rels'
  const workbook=requirePart(parts,workbookPath),types=requirePart(parts,typePath)
  if(/macroEnabled|vbaProject|externalLink|oleObject|activeX/iu.test(types))reject('active or external workbook content')
  if(!/<workbook\b/u.test(workbook)||!workbook.includes('</workbook>'))reject('unsupported workbook XML variant')
  if(/<definedName\b/u.test(workbook))reject('defined names require native owner-approved editing')
  const sheets=sheetMap(parts,entries,workbook),names=new Set([...sheets.keys()].map(name=>name.toUpperCase()))
  const linkedPaths=new Set([...sheets.values()].map(part=>part.path))
  for(const path of parts.keys())if(/^xl\/worksheets\/sheet\d+\.xml$/iu.test(path)&&!linkedPaths.has(path))reject('unlinked worksheet part')
  for(const edit of edits){const target=sheets.get(edit.sheet);if(!target||target.hidden)reject('unknown or hidden target sheet')}
  let count=0
  for(const [name,part] of sheets){
    const result=updateSheet(requirePart(parts,part.path),edits.filter(edit=>edit.sheet===name),names)
    entries[part.path]=encode(result.xml);count+=result.count
  }
  if(count!==edits.length)reject('edit count mismatch')
  for(const [path,source] of parts){
    if(!/^xl\/charts\/chart\d+\.xml$/u.test(path))continue
    if(!/<c:chartSpace\b/u.test(source)||/<(?:[\w.-]+:)?externalData\b/iu.test(source))reject('external or unsupported chart data')
    for(const match of source.matchAll(/<c:f\b[^>]*>([\s\S]*?)<\/c:f>/gu))checkedFormula(match[1]??'',names)
    entries[path]=encode(source.replace(/<c:(numCache|strCache|multiLvlStrCache)\b[^>]*>[\s\S]*?<\/c:\1\s*>/gu,''))
  }
  // Excel owns recalculation when opened. Remove stale dependency scheduling and caches.
  const calc='<calcPr calcId="191029" calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>'
  const revised=/<calcPr\b[^>]*\/>/u.test(workbook)?workbook.replace(/<calcPr\b[^>]*\/>/u,calc):workbook.replace('</workbook>',calc+'</workbook>')
  entries[workbookPath]=encode(revised)
  if(Object.hasOwn(entries,'xl/calcChain.xml')){
    delete entries['xl/calcChain.xml']
    entries[relPath]=encode(requirePart(parts,relPath).replace(/<Relationship\b[^>]*\/>/gu,tag=>attr(tag,'Type')?.endsWith('/calcChain')?'':tag))
    entries[typePath]=encode(types.replace(/<Override\b[^>]*\/>/gu,tag=>attr(tag,'PartName')==='/xl/calcChain.xml'?'':tag))
  }
  const output=zipSync(entries,{ level:6 })
  if(output.byteLength>MAX_ARCHIVE)reject('output archive exceeds bound')
  return { data:output,edits:count }
}
