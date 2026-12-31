import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { projectFileContent } from '../src/file-content.ts'

const encoder = new TextEncoder()

function ref(mediaType: string, name: string): { mediaType: string; name: string } {
  return { mediaType, name }
}

describe('projectFileContent', () => {
  it('projects bounded UTF-8 text and marks truncation', () => {
    const projection = projectFileContent(ref('text/plain', 'notes.txt'), encoder.encode('alpha beta'), 5)

    expect(projection).toEqual({ text: 'alpha', format: 'text', truncated: true })
  })

  it('rejects malformed UTF-8 declared as text', () => {
    expect(() => projectFileContent(ref('text/plain', 'notes.txt'), Uint8Array.of(0xc3, 0x28), 100))
      .toThrow()
  })

  it('extracts readable PDF text from an uncompressed text stream', () => {
    const data = encoder.encode('%PDF-1.7\nBT\n(Hello \\(Phoenix\\)) Tj\n(World) Tj\nET')

    expect(projectFileContent(ref('application/pdf', 'brief.pdf'), data, 100)).toMatchObject({
      format: 'pdf',
      text: 'Hello (Phoenix) World',
      truncated: false,
    })
  })

  it('extracts text from DOCX, XLSX, and PPTX Open XML parts', () => {
    const docx = zipSync({ 'word/document.xml': encoder.encode('<w:document><w:t>Project Phoenix</w:t></w:document>') })
    const xlsx = zipSync({
      'xl/sharedStrings.xml': encoder.encode('<sst><si><t>Revenue</t></si></sst>'),
      'xl/worksheets/sheet1.xml': encoder.encode('<worksheet><row><c t="s"><v>0</v></c><c><v>42</v></c></row></worksheet>'),
    })
    const pptx = zipSync({ 'ppt/slides/slide1.xml': encoder.encode('<p:sld><a:t>Launch plan</a:t></p:sld>') })

    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'brief.docx'), docx, 100)?.text)
      .toBe('Project Phoenix')
    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'data.xlsx'), xlsx, 100)?.text)
      .toBe('Sheet 1\nA1: Revenue | B1: 42')
    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'plan.pptx'), pptx, 100)?.text)
      .toBe('Slide 1\nLaunch plan')
  })

  it('recovers long printable runs from otherwise unsupported binary files', () => {
    const data = Uint8Array.from([0, ...encoder.encode('embedded diagnostic text'), 0, 255])

    expect(projectFileContent(ref('application/octet-stream', 'dump.bin'), data, 100)).toMatchObject({
      format: 'printable-binary',
      text: 'embedded diagnostic text',
    })
  })

  it('does not invent content for opaque binary data', () => {
    expect(projectFileContent(ref('application/octet-stream', 'blob.bin'), Uint8Array.of(0, 1, 2, 3), 100))
      .toBeUndefined()
  })
})

it('preserves workbook sheet names, cell coordinates, shared strings and formula cache evidence', () => {
  const data = zipSync({
    'xl/workbook.xml': encoder.encode('<workbook><sheets><sheet name="Ventas &amp; gastos" sheetId="1" r:id="rId2"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': encoder.encode('<Relationships><Relationship Id="rId2" Target="worksheets/sheet3.xml"/></Relationships>'),
    'xl/sharedStrings.xml': encoder.encode('<sst><si><t>Nombre</t></si><si><r><t>José </t></r><r><t>Gómez</t></r></si><si><t>UNUSED PRIVATE</t></si></sst>'),
    'xl/worksheets/sheet3.xml': encoder.encode('<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Valor</t></is></c></row>'
      + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c>'
      + '<c r="C2"><f>SUM(B2:B2)</f><v>42</v></c><c r="D2"><f>B2*2</f></c></row>'
      + '</sheetData></worksheet>'),
    'xl/media/image1.png': Uint8Array.of(1, 2, 3),
  })
  const result = projectFileContent(ref('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'ventas.xlsx'), data, 2000)
  expect(result?.text).toContain('Ventas & gastos')
  expect(result?.text).toContain('A1: Nombre')
  expect(result?.text).toContain('A2: José Gómez')
  expect(result?.text).toContain('B2: 42')
  expect(result?.text).toContain('C2: =SUM(B2:B2) [cached: 42; not recalculated]')
  expect(result?.text).toContain('D2: =B2*2 [no cached result]')
  expect(result?.text).not.toContain('UNUSED PRIVATE')
})

it('keeps paragraphs, headings and table rows from Word without collapsing them into a bag of words', () => {
  const data = zipSync({
    'word/document.xml': encoder.encode('<w:document><w:body>'
      + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Resultados</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Texto principal.</w:t></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Concepto</w:t></w:r></w:p></w:tc>'
      + '<w:tc><w:p><w:r><w:t>Valor</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Ingresos</w:t></w:r></w:p></w:tc>'
      + '<w:tc><w:p><w:r><w:t>42</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '</w:body></w:document>'),
  })
  const result = projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'report.docx'), data, 2000)
  expect(result?.text).toContain('# Resultados\nTexto principal.')
  expect(result?.text).toContain('| Concepto | Valor |\n| Ingresos | 42 |')
})

it('follows PowerPoint presentation order from internal slide relationships rather than filename sorting', () => {
  const data = zipSync({
    'ppt/presentation.xml': encoder.encode('<p:presentation><p:sldIdLst><p:sldId r:id="rId7"/><p:sldId r:id="rId3"/></p:sldIdLst></p:presentation>'),
    'ppt/_rels/presentation.xml.rels': encoder.encode('<Relationships><Relationship Id="rId7" Target="slides/slide10.xml"/><Relationship Id="rId3" Target="slides/slide2.xml"/></Relationships>'),
    'ppt/slides/slide2.xml': encoder.encode('<p:sld><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:sld>'),
    'ppt/slides/slide10.xml': encoder.encode('<p:sld><a:p><a:r><a:t>First</a:t></a:r></a:p></p:sld>'),
    'ppt/slides/slide3.xml': encoder.encode('<p:sld><a:t>Hidden orphan</a:t></p:sld>'),
  })
  const result = projectFileContent(ref('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'talk.pptx'), data, 2000)
  expect(result?.text).toContain('Slide 1\nFirst\n\nSlide 2\nSecond')
  expect(result?.text).not.toContain('Hidden orphan')
})

it('fails closed on unreadable recognized Office/PDF content rather than supplying binary garbage', () => {
  const zip = zipSync({ 'word/media/photo.png': encoder.encode('PRIVATE BINARY EMBEDDED CONTENT') })
  expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'empty.docx'), zip, 1000)).toBeUndefined()
  expect(projectFileContent(ref('application/pdf', 'scanned.pdf'), encoder.encode('%PDF-1.7\nfont binary printable fake text'), 1000)).toBeUndefined()
})

it('does not inflate oversized Office XML or read XML entity declarations', () => {
  const big = zipSync({ 'word/document.xml': encoder.encode('<w:t>' + 'Z'.repeat(5_000_001) + '</w:t>') })
  expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'large.docx'), big, 1000)).toBeUndefined()
  const dtd = zipSync({ 'word/document.xml': encoder.encode('<!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///private">]><w:document><w:t>&x;</w:t></w:document>') })
  expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'unsafe.docx'), dtd, 1000)).toBeUndefined()
})
