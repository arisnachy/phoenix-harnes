import { describe,expect,it } from 'vitest'
import { unzipSync,zipSync } from 'fflate'
import { exportXlsx } from '../src/office-export.ts'
import { editXlsxCopy } from '../src/office-xlsx-edit.ts'
import { projectFileContent } from '../src/file-content.ts'
const text=(v:Uint8Array|undefined):string=>new TextDecoder().decode(v)
const encode=(v:string)=>new TextEncoder().encode(v)
const fixture=()=>exportXlsx(JSON.stringify({ sheetName:'Ventas',columns:['Cantidad','Precio','Total'],rows:[['9','125','=A2*B2']],
  charts:[{ type:'column',title:'Ventas',categoryColumn:2,series:[3] }] }),true)
const edits=[{ sheet:'Ventas',cell:'A2',kind:'number',value:10 }]
const modify=(archive:Uint8Array,path:string,transform:(value:string)=>string):Uint8Array=>{
  const parts=unzipSync(archive);parts[path]=encode(transform(text(parts[path])));return zipSync(parts)
}

describe('safe XLSX copy editor',()=>{
  it('preserves unchanged styles/chart geometry and drops stale cell and chart cache data',()=>{
    const original=modify(modify(fixture(),'xl/worksheets/sheet1.xml',s=>s.replace('<f>A2*B2</f><v></v>','<f>A2*B2</f><v>1125</v>')),
      'xl/charts/chart1.xml',s=>s.replace('</c:numRef>','<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>1125</c:v></c:pt></c:numCache></c:numRef>'))
    const result=editXlsxCopy(original,edits),before=unzipSync(original),after=unzipSync(result.data)
    expect(text(after['xl/styles.xml'])).toBe(text(before['xl/styles.xml']))
    expect(text(after['xl/drawings/drawing1.xml'])).toBe(text(before['xl/drawings/drawing1.xml']))
    expect(text(after['xl/charts/chart1.xml'])).not.toContain('1125')
    expect(text(after['xl/charts/chart1.xml'])).toContain('$C$2:$C$2')
    expect(text(after['xl/workbook.xml'])).toContain('forceFullCalc="1"')
    expect(text(after['xl/worksheets/sheet1.xml'])).toContain('<f>A2*B2</f><v></v>')
    expect(text(before['xl/worksheets/sheet1.xml'])).toContain('<v>1125</v>')
    expect(result.edits).toBe(1)
  })
  it('makes formula-looking text literal and refuses edits to protected sheets',()=>{
    const original=fixture()
    const output=editXlsxCopy(original,[{ sheet:'Ventas',cell:'A2',kind:'text',value:'=HYPERLINK(A1)' }]).data
    const worksheet=text(unzipSync(output)['xl/worksheets/sheet1.xml'])
    expect(worksheet).toContain('t="inlineStr"');expect(worksheet).not.toContain('<f>HYPERLINK')
    expect(projectFileContent({ name:'x.xlsx',mediaType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },output,10000)?.text)
      .toContain('A2: =HYPERLINK(A1)')
    const protectedSheet=modify(original,'xl/worksheets/sheet1.xml',s=>s.replace('</sheetData>','</sheetData><sheetProtection sheet="1"/>'))
    expect(()=>editXlsxCopy(protectedSheet,edits)).toThrow(/protected sheet/)
  })
  it('rejects active or malformed packages instead of rewrapping them',()=>{
    const original=fixture(),parts=unzipSync(original)
    expect(()=>editXlsxCopy(zipSync({ ...parts,'xl/vbaProject.bin':new Uint8Array([1]) }),edits)).toThrow()
    expect(()=>editXlsxCopy(zipSync({ ...parts,'XL/WORKBOOK.XML':parts['xl/workbook.xml']! }),edits)).toThrow()
    const external=modify(original,'xl/_rels/workbook.xml.rels',s=>s.replace('</Relationships>','<Relationship Id="evil" Type="hyperlink" Target="https://example.invalid" TargetMode="External"/></Relationships>'))
    expect(()=>editXlsxCopy(external,edits)).toThrow(/external/)
    const malicious=modify(original,'xl/worksheets/sheet1.xml',s=>s.replace('<f>A2*B2</f>','<f>RTD(A2)</f>'))
    expect(()=>editXlsxCopy(malicious,edits)).toThrow(/unsupported/)
    const secondData=modify(original,'xl/worksheets/sheet1.xml',s=>s.replace('</sheetData>','</sheetData><sheetData><row><c r="A2"><v>77</v></c></row></sheetData>'))
    expect(()=>editXlsxCopy(secondData,edits)).toThrow()
  })
})
