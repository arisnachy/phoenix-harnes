import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PhoenixSpaceStore, phoenixSpaceRoot, validateSpacePayload } from '../src/space-store.ts'
import { parseSpaceClipboard, syntheticSpaceDataset } from '../src/space-workflows.ts'
import { exportDocx, exportPptx, exportXlsx, zipOffice, exportStaticSpaceApp } from '../src/space-office.ts'
import { projectFileContent } from '@phoenix-ai/dsh-attachment'

const roots:string[]=[]
const stores:PhoenixSpaceStore[]=[]
function store():PhoenixSpaceStore {
  const root=mkdtempSync(join(tmpdir(),'phoenix-space-test-'))
  roots.push(root)
  const instance=new PhoenixSpaceStore(root)
  stores.push(instance)
  return instance
}
afterEach(()=>{
  stores.splice(0).forEach(s=>s.close())
  roots.splice(0).forEach(p=>rmSync(p,{ recursive:true,force:true }))
})
function payload(content='Hola Phoenix'){
  return { kind:'document',space:'docencia',title:'Informe',mime:'text/markdown',content }
}
function parts(buffer:Buffer):Record<string,string> {
  const out:Record<string,string>={}
  let offset=0
  while(offset+30<=buffer.length&&buffer.readUInt32LE(offset)===0x04034b50){
    const size=buffer.readUInt32LE(offset+18)
    const nameLength=buffer.readUInt16LE(offset+26)
    const extraLength=buffer.readUInt16LE(offset+28)
    const name=buffer.subarray(offset+30,offset+30+nameLength).toString('utf8')
    const start=offset+30+nameLength+extraLength
    out[name]=buffer.subarray(start,start+size).toString('utf8')
    offset=start+size
  }
  return out
}

describe('PHOENIX Space local persistence',()=>{
  it('keeps library data out of the repository and accepts explicit isolated root',()=>{
    const root=phoenixSpaceRoot({ LOCALAPPDATA:'C:\\Users\\Local',PHOENIX_SPACE_HOME:'/tmp/phoenix-data' })
    expect(root).toContain('phoenix-data')
  })
  it('validates IDs, MIME, kind, payload size and prototype-shaped unexpected data',()=>{
    expect(()=>validateSpacePayload({ ...payload(),kind:'clinical' })).toThrow()
    expect(()=>validateSpacePayload({ ...payload(),space:'../secrets' })).toThrow()
    expect(()=>validateSpacePayload({ ...payload(),mime:'text/html\nx' })).toThrow()
    expect(()=>validateSpacePayload({ ...payload(),unexpected:'field' })).toThrow()
    expect(()=>validateSpacePayload({ ...payload(),content:'x'.repeat(750001) })).toThrow()
  })
  it('indexes by title, content, type and space with durable reopen',()=>{
    const db=store()
    const one=db.create({ ...payload(),sourceKey:'artifact:abc' })
    const duplicate=db.create({ ...payload('Other revision'),sourceKey:'artifact:abc' })
    expect(one.id).toBe(duplicate.id)
    expect(duplicate.content).toBe('Hola Phoenix')
    expect(db.list({ q:'phoenix' })).toHaveLength(1)
    expect(db.list({ q:'informe',kind:'document',space:'docencia' })).toHaveLength(1)
    expect(db.list({ kind:'sheet' })).toHaveLength(0)
    db.close()
    stores.pop()
    const reopened=new PhoenixSpaceStore(db.root)
    stores.push(reopened)
    expect(reopened.get(one.id)?.content).toBe('Hola Phoenix')
  })
  it('rejects stale edits and supports recovery and soft-delete',()=>{
    const db=store()
    const item=db.create(payload())
    const edited=db.update(item.id,1,{ title:'Informe final',content:'Revisión dos' })
    expect(edited.revision).toBe(2)
    expect(()=>db.update(item.id,1,{ content:'Cambio perdido' })).toThrow('CONFLICT')
    expect(db.history(item.id)).toMatchObject([{ revision:1,title:'Informe' }])
    const restored=db.restore(item.id,1,2)
    expect(restored.content).toBe('Hola Phoenix')
    const deleted=db.update(item.id,3,{ deleted:true })
    expect(deleted.deleted).toBe(true)
    expect(db.list()).toHaveLength(0)
    expect(db.list({ deleted:true })).toHaveLength(1)
    expect(db.update(item.id,4,{ deleted:false }).deleted).toBe(false)
  })
  it('preserves user files without exposing arbitrary filesystem paths',()=>{
    const db=store()
    const data=Buffer.from('Portable content')
    const imported=db.importFile('note.txt','text/plain',data,'personal')
    expect(imported.kind).toBe('file')
    expect(imported.bytes).toBe(data.length)
    expect(db.importedBytes(imported.id)).toEqual(data)
    expect(db.importedBytes('../file')).toBeNull()
    db.update(imported.id,1,{ deleted:true })
    expect(db.importedBytes(imported.id)).toBeNull()
  })
})

describe('native PowerPoint and Excel exports',()=>{
  it('makes a conventional ZIP archive with local and central directory',()=>{
    const zip=zipOffice([{ name:'hello.txt',data:'PHOENIX' }])
    expect(zip.readUInt32LE(0)).toBe(0x04034b50)
    expect(zip.readUInt32LE(zip.length-22)).toBe(0x06054b50)
    expect(parts(zip)['hello.txt']).toBe('PHOENIX')
  })
  it('emits slides and Office relationships with XML-escaped user text',()=>{
    const bytes=exportPptx(JSON.stringify({ slides:[{ title:'Salud & Ciencia',body:'Una <idea>' },
      { title:'Investigación',body:'Resultados medidos' }] }))
    const files=parts(bytes)
    expect(Object.keys(files)).toContain('ppt/slides/slide2.xml')
    expect(files['ppt/presentation.xml']).toContain('rId3')
    expect(files['ppt/slides/slide1.xml']).toContain('Salud &amp; Ciencia')
    expect(files['ppt/slides/slide1.xml']).toContain('&lt;idea&gt;')
    expect(()=>exportPptx(JSON.stringify({ slides:[] }))).toThrow()
  })
  it('exports editable professional worksheet themes, frozen headers, widths and explicit currency formats',()=>{
    const bytes = exportXlsx(JSON.stringify({ sheetName: 'Ventas', theme: 'teal', formats: ['integer', 'currency-dop', 'currency-dop'],
      columns: ['Cantidad', 'Precio RD$', 'Subtotal RD$'], rows: [['9', '125', '=A2*B2'], ['4', '150', '=A3*B3'], ['Total', '', '=SUM(C2:C3)']] }))
    const files = parts(bytes)
    const sheet = files['xl/worksheets/sheet1.xml'] ?? ''
    const styles = files['xl/styles.xml'] ?? ''
    expect(files['xl/workbook.xml']).toContain('name="Ventas"')
    expect(sheet).toContain('state="frozen"')
    expect(sheet).toContain('showGridLines="0"')
    expect(sheet).toContain('<cols>')
    expect(sheet).toMatch(/<c r="A1" s="1"/u)
    expect(sheet).toMatch(/<c r="C2" s="\d+"><f>A2\*B2<\/f><v><\/v><\/c>/u)
    expect(sheet).toContain('<f>SUM(C2:C3)</f><v></v>')
    expect(styles).toContain('FF0F5D5E')
    expect(styles).toContain('RD$')
    expect(styles).toContain('applyNumberFormat="1"')
    expect(() => exportXlsx(JSON.stringify({ columns: ['X'], rows: [['1']], sheetName: 'bad/name' }))).toThrow()
    expect(() => exportXlsx(JSON.stringify({ columns: ['X'], rows: [['1']], theme: 'unknown' }))).toThrow()
  })
  it('creates styled multi-sheet workbooks with verified workbook-local references and no external formula links',()=>{
    const content=JSON.stringify({ theme:'plum', sheets:[
      { sheetName:'Ventas 2026', columns:['Concepto','Importe'], rows:[['Café','125'],['TOTAL','=B2']], totalRow:true, formats:['general','currency-dop'] },
      { sheetName:'Resumen', columns:['Concepto','Total'], rows:[['Ventas',"='Ventas 2026'!B3"]], formats:['general','currency-dop'] },
    ] })
    const bytes=exportXlsx(content,true)
    const files=parts(bytes)
    expect(files['xl/workbook.xml']).toContain('name="Ventas 2026" sheetId="1" r:id="rId1"')
    expect(files['xl/workbook.xml']).toContain('name="Resumen" sheetId="2" r:id="rId2"')
    expect(files['xl/worksheets/sheet2.xml']).toContain('<f>&apos;Ventas 2026&apos;!B3</f><v></v>')
    expect(files['xl/worksheets/sheet2.xml']).toContain('state="frozen"')
    expect(files['xl/styles.xml']).toContain('FF604366')
    expect(projectFileContent({ name:'libro.xlsx',mediaType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },bytes,10000)?.text)
      .toContain('Resumen')
    expect(()=>exportXlsx(JSON.stringify({ sheets:[{ sheetName:'Resumen',columns:['Total'],rows:[["='Ausente'!A1"]] }] }),true)).toThrow()
    expect(()=>exportXlsx(JSON.stringify({ sheets:[{ sheetName:'A',columns:['Total'],rows:[['=[Secret.xlsx]A!A1']] }] }),true)).toThrow()
    expect(()=>exportXlsx(JSON.stringify({ sheets:[{ sheetName:'A',columns:['X'],rows:[] },{ sheetName:'a',columns:['Y'],rows:[] }] }),true)).toThrow()
  })
  it('embeds native editable charts from actual worksheet cells without invented calculated caches',()=>{
    const bytes=exportXlsx(JSON.stringify({ sheetName:'Ventas', theme:'teal',
      columns:['Producto','Cantidad','Precio','Importe'], rows:[['Café','9','125','=B2*C2'],['Té','4','150','=B3*C3'],['Total','','','=SUM(D2:D3)']],
      totalRow:true, charts:[{ type:'column',title:'Ventas por producto',categoryColumn:1,series:[4] },
        { type:'line',title:'Cantidad',categoryColumn:1,series:[2] }, { type:'donut',title:'Distribución',categoryColumn:1,series:[4] }] }),true)
    const files=parts(bytes)
    expect(files['xl/worksheets/sheet1.xml']).toContain('<drawing r:id="rId1"/>')
    expect(files['xl/worksheets/_rels/sheet1.xml.rels']).toContain('../drawings/drawing1.xml')
    expect(files['xl/drawings/_rels/drawing1.xml.rels']).toContain('../charts/chart3.xml')
    expect(files['xl/charts/chart1.xml']).toContain('<c:barChart>')
    expect(files['xl/charts/chart1.xml']).toContain('&apos;Ventas&apos;!$D$2:$D$3')
    expect(files['xl/charts/chart1.xml']).not.toContain('<c:numCache>')
    expect(files['xl/charts/chart2.xml']).toContain('<c:lineChart>')
    expect(files['xl/charts/chart3.xml']).toContain('<c:doughnutChart>')
    expect(files['xl/drawings/drawing1.xml']).toContain('graphicFrame')
    expect(()=>exportXlsx(JSON.stringify({ columns:['X','Valor'],rows:[['a','2']],charts:[{ type:'bar',title:'Mal',categoryColumn:1,series:[3] }] }),true)).toThrow()
    expect(()=>exportXlsx(JSON.stringify({ columns:['X','Valor'],rows:[['a','texto']],charts:[{ type:'bar',title:'Mal',categoryColumn:1,series:[2] }] }),true)).toThrow()
  })
  it('uses distinguishable circular slices, straight lines and true unconnected scatter markers',()=>{
    const bytes=exportXlsx(JSON.stringify({ columns:['X','Y'],rows:[['1','2'],['2','5'],['3','4']],theme:'teal',charts:[
      { type:'pie',title:'Reparto',categoryColumn:1,series:[2] }, { type:'line',title:'Trayectoria',categoryColumn:1,series:[2] },
      { type:'scatter',title:'Dispersión',categoryColumn:1,series:[2],xTitle:'Stock (unidades)',yTitle:'Salidas (unidades)' },
    ] }),true)
    const files=parts(bytes)
    const pie=files['xl/charts/chart1.xml']??''
    expect((pie.match(/<c:dPt>/gu)??[]).length).toBe(3)
    expect(pie).toContain('val="C57A43"')
    expect(files['xl/charts/chart2.xml']).toContain('<c:smooth val="0"/>')
    expect(files['xl/charts/chart3.xml']).toContain('<a:ln><a:noFill/></a:ln>')
    expect(files['xl/charts/chart3.xml']).toContain('<c:scatterStyle val="marker"/>')
    expect(files['xl/charts/chart3.xml']).toContain('Stock (unidades)')
    expect(files['xl/charts/chart3.xml']).toContain('Salidas (unidades)')
    expect(pie).toContain('<c:dLbls><c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/>')
    expect(files['xl/charts/chart2.xml']).toContain('val="DDE5E8"')
  })
  it('exports multirow worksheets and rejects suspicious executable formula prefixes',()=>{
    const bytes=exportXlsx(JSON.stringify({
      columns:['Importe','Observación'],rows:[['12','Ingresos'],['=SUM(A2:A2)','Total'],['=WEBSERVICE("https://example.com")','No ejecutar']],
    }))
    const files=parts(bytes)
    expect(files['xl/worksheets/sheet1.xml']).toContain('<f>SUM(A2:A2)</f>')
    expect(files['xl/worksheets/sheet1.xml']).toContain('WEBSERVICE')
    expect(files['xl/worksheets/sheet1.xml']).not.toContain('<f>WEBSERVICE')
    expect(files['xl/workbook.xml']).toContain('fullCalcOnLoad')
    expect(()=>exportXlsx(JSON.stringify({ columns:[],rows:[] }))).toThrow()
  })
})
describe('connected workspace revisions and provenance',()=>{
  it('does not create revisions for unchanged writes and previews history without mutation',()=>{
    const db=store(), item=db.create(payload('original'))
    expect(db.update(item.id,1,{ content:'original' }).revision).toBe(1)
    expect(db.history(item.id)).toHaveLength(0)
    db.update(item.id,1,{ content:'new' })
    expect(db.version(item.id,1)?.content).toBe('original')
    expect(db.get(item.id)?.content).toBe('new')
  })
  it('forks and merges only explicit unchanged-parent alternatives',()=>{
    const db=store(), parent=db.create(payload('base'))
    const a=db.fork(parent.id,1,'Variant A'), b=db.fork(parent.id,1,'Variant B')
    db.update(a.id,1,{ content:'approved' })
    db.update(b.id,1,{ content:'other' })
    expect(db.get(parent.id)?.content).toBe('base')
    expect(db.mergeFork(a.id,2,1).content).toBe('approved')
    expect(()=>db.mergeFork(b.id,2,2)).toThrow('CONFLICT')
    expect(db.get(parent.id)?.title).toBe(parent.title)
    expect(db.version(parent.id,1)?.content).toBe('base')
  })
  it('detects transitive staleness, rejects cycles and isolates spaces',()=>{
    const db=store(), a=db.create(payload('source')), b=db.create(payload('report')), c=db.create(payload('slides'))
    const other=db.create({ ...payload(),space:'other' })
    db.setDependencies(b.id,1,[{ id:a.id,revision:1 }])
    db.setDependencies(c.id,1,[{ id:b.id,revision:1 }])
    expect(db.dependencies(c.id).stale).toBe(false)
    expect(()=>db.setDependencies(a.id,1,[{ id:c.id,revision:1 }])).toThrow(/cíclica/)
    expect(()=>db.setDependencies(a.id,1,[{ id:other.id,revision:1 }])).toThrow(/inválida/)
    db.update(a.id,1,{ content:'changed' })
    expect(db.dependencies(c.id).stale).toBe(true)
    expect(()=>db.setDependencies(b.id,1,[{ id:a.id,revision:1 }])).toThrow('CONFLICT')
    db.setDependencies(b.id,1,[{ id:a.id,revision:2 }])
    expect(db.dependencies(c.id).stale).toBe(false)
    db.update(a.id,2,{ deleted:true })
    expect(db.dependencies(c.id).stale).toBe(true)
  })
  it('bounds active alternatives and rejects binary forks',()=>{
    const db=store(), parent=db.create(payload())
    for(let i=0;i<8;i++)db.fork(parent.id,1,'Alternative '+i)
    expect(()=>db.fork(parent.id,1,'Overflow')).toThrow(/Límite/)
    const imported=db.importFile('file.txt','text/plain',Buffer.from('x'))
    expect(()=>db.fork(imported.id,1,'Copy')).toThrow()
  })
})

describe('explicit clipboard and fictional fixtures',()=>{
  it('parses TSV with quoted fields, rejects malformed rows and neutralizes formulas',()=>{
    expect(parseSpaceClipboard('name\tvalue\r\n"A\tB"\t=HYPERLINK("x")')).toEqual({ columns:['name','value'],rows:[['A\tB',"'=HYPERLINK(\"x\")"]] })
    expect(parseSpaceClipboard('x\ty\n-12\t+5').rows).toEqual([['-12','+5']])
    expect(()=>parseSpaceClipboard('a\tb\n1')).toThrow()
    expect(()=>parseSpaceClipboard('a\ta\n1\t2')).toThrow()
  })
  it('generates reproducible clearly fictional and bounded data',()=>{
    const fixture=syntheticSpaceDataset(42,10)
    expect(fixture).toEqual(syntheticSpaceDataset(42,10))
    expect(fixture).not.toEqual(syntheticSpaceDataset(43,10))
    expect(fixture.rows.every(r=>r[5]==='FICTICIO'&&Number(r[4])===Math.max(0,Number(r[2])-Number(r[3])))).toBe(true)
    expect(()=>syntheticSpaceDataset(42,1001)).toThrow()
  })
})

describe('reactive derived library artifacts',()=>{
  const data=(n:string)=>JSON.stringify({ columns:['private label'],rows:[[n],['3'],['=SUM(A1:A2)']] })
  it('regenerates connected reports and slides transactionally and idempotently',()=>{
    const db=store()
    const source=db.create({ kind:'sheet',space:'personal',title:'Source',mime:'application/vnd.phoenix.sheet+json',content:data('1') })
    const report=db.deriveSummary(source.id,1,'document'),slides=db.deriveSummary(source.id,1,'slides')
    expect(report.content).toContain('media=2')
    expect(report.content).not.toContain('private label')
    expect(db.deriveSummary(source.id,1,'document').id).toBe(report.id)
    db.update(source.id,1,{ content:data('5') })
    expect(db.get(report.id)?.content).toContain('media=4')
    expect(db.get(slides.id)?.content).toContain('media=4')
    expect(db.dependencies(report.id).stale).toBe(false)
    expect(db.history(report.id)).toHaveLength(1)
    expect(()=>db.setDependencies(report.id,2,[])).toThrow(/automática/)
    db.update(report.id,2,{ content:'Manual edit' })
    db.update(source.id,2,{ content:data('9') })
    expect(db.get(report.id)?.content).toBe('Manual edit')
    expect(db.dependencies(report.id).stale).toBe(true)
    expect(db.get(slides.id)?.content).toContain('media=6')
    db.update(source.id,3,{ content:'invalid' })
    expect(db.dependencies(slides.id).stale).toBe(true)
  })
})

it('exports real web ZIP entries without installing dependencies and rejects unsafe paths',()=>{
  const bundle={ entry:'index.html',files:{ 'index.html':'<!doctype html><html><script src="main.js"></script></html>','main.js':'document.body.textContent="Hello"' } }
  const files=parts(exportStaticSpaceApp(JSON.stringify(bundle)))
  expect(files['app/index.html']).toBe(bundle.files['index.html'])
  expect(files['app/main.js']).toBe(bundle.files['main.js'])
  expect(parts(exportStaticSpaceApp('<html>Standalone</html>'))['app/index.html']).toContain('Standalone')
  expect(()=>exportStaticSpaceApp(JSON.stringify({ ...bundle,files:{ ...bundle.files,'../escape.js':'x' } }))).toThrow()
  expect(()=>exportStaticSpaceApp(JSON.stringify({ ...bundle,files:{ ...bundle.files,'CON.js':'x' } }))).toThrow()
  expect(()=>exportStaticSpaceApp(JSON.stringify({ ...bundle,files:{ ...bundle.files,'secret.js':'phoenix-control://v1?token=secret' } }))).toThrow()
})

it('bounds large revision history without deleting active content or bypassing fork quota through trash',()=>{
  const db=store(), item=db.create(payload('x'.repeat(700000)))
  for(let i=1;i<=14;i++)db.update(item.id,i,{ content:String(i).padEnd(700000,'x') })
  expect(db.history(item.id).length).toBeLessThanOrEqual(11)
  expect(db.get(item.id)?.revision).toBe(15)
  expect(db.version(item.id,14)?.content.startsWith('13')).toBe(true)
  const forks=Array.from({ length:8 },(_,i)=>db.fork(item.id,15,'Variant '+i))
  db.update(forks[0]!.id,1,{ deleted:true })
  expect(()=>db.fork(item.id,15,'Overflow')).toThrow(/Límite/)
})

it('reconciles independent edits while refusing overlapping cells, structural changes and stale missing bases',()=>{
  const db=store()
  const content=(a:string,b:string)=>JSON.stringify({ columns:['a','b'],rows:[[a,b]] })
  const item=db.create({ kind:'sheet',space:'personal',title:'Sheet',mime:'application/vnd.phoenix.sheet+json',content:content('1','2') })
  db.update(item.id,1,{ content:content('3','2') })
  const merged=db.reconcileEdit(item.id,1,{ title:'Sheet renamed',space:'personal',content:content('1','4') })
  expect(merged.title).toBe('Sheet renamed')
  expect(merged.content).toBe(content('3','4'))
  expect(()=>db.reconcileEdit(item.id,1,{ title:'Sheet',space:'personal',content:content('5','2') })).toThrow('CONFLICT')
  expect(()=>db.reconcileEdit(item.id,1,{ title:'Sheet',space:'other',content:content('1','2') })).toThrow('CONFLICT')
  expect(db.get(item.id)?.revision).toBe(3)
})

it('reopens genuine Space Office exports as structured model-readable text', () => {
  const word = exportDocx('# Resultados\nResumen de ingresos')
  const workbook = exportXlsx(JSON.stringify({ columns: ['Importe', 'Total'], rows: [['12', '=SUM(A2:A2)']] }))
  const deck = exportPptx(JSON.stringify({ slides: [{ title: 'Informe', body: 'Resultado medido' }, { title: 'Siguiente', body: 'Acciones' }] }))
  const read = (data: Uint8Array, name: string) => projectFileContent({ mediaType: 'application/octet-stream', name }, data, 10_000)?.text
  expect(read(word, 'resultado.docx')).toContain('# Resultados\nResumen de ingresos')
  expect(read(workbook, 'resultado.xlsx')).toContain('B2: =SUM(A2:A2) [no cached result]')
  expect(read(deck, 'resultado.pptx')).toContain('Slide 2')
  expect(read(deck, 'resultado.pptx')).toContain('Acciones')
})

it('emits the mandatory DrawingML theme style counts for PowerPoint compatibility', () => {
  const packageBytes = exportPptx(JSON.stringify({ slides: [{ title: 'Office', body: 'Native presentation' }] }))
  const theme = parts(packageBytes)['ppt/theme/theme1.xml'] ?? ''
  const font = (name: string) => theme.match(new RegExp('<a:' + name + '>([\\s\\S]*?)</a:' + name + '>'))?.[1] ?? ''
  for (const name of ['majorFont', 'minorFont']) {
    expect(font(name)).toContain('<a:ea ')
    expect(font(name)).toContain('<a:cs ')
  }
  for (const [list, element] of [['fillStyleLst','solidFill'], ['lnStyleLst','ln'], ['effectStyleLst','effectStyle'], ['bgFillStyleLst','solidFill']]) {
    const child = theme.match(new RegExp('<a:' + list + '>([\\s\\S]*?)</a:' + list + '>'))?.[1] ?? ''
    expect([...child.matchAll(new RegExp('<a:' + element + '(?:\\s|>)','g'))]).toHaveLength(3)
  }
})
