import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { projectFileContent, readTextAttachmentPage } from '../src/file-content.ts'

const encoder = new TextEncoder()

function ref(mediaType: string, name: string): { mediaType: string; name: string } {
  return { mediaType, name }
}

describe('projectFileContent', () => {
  it('projects a bounded prefix without cutting a valid UTF-8 character in half', () => {
    const file = ref('text/plain', 'notes.txt')
    const original = encoder.encode('Café 🐦 sigue')
    for (const [limit, text] of [[4, 'Caf'], [8, 'Café '], [10, 'Café 🐦']] as const) {
      expect(projectFileContent(file, original, limit)).toEqual({ text, format: 'text', truncated: true })
    }
    expect(() => projectFileContent(file, Uint8Array.of(0x61, 0xc3), 2)).toThrow()
    expect(() => projectFileContent(file, Uint8Array.of(0x61, 0xc3, 0x28, 0x62), 3)).toThrow()
  })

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
      'xl/worksheets/sheet1.xml': encoder.encode('<worksheet><row><c><v>42</v></c></row></worksheet>'),
    })
    const pptx = zipSync({ 'ppt/slides/slide1.xml': encoder.encode('<p:sld><a:t>Launch plan</a:t></p:sld>') })

    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'brief.docx'), docx, 100)?.text)
      .toBe('Project Phoenix')
    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'data.xlsx'), xlsx, 100)?.text)
      .toBe('Revenue 42')
    expect(projectFileContent(ref('application/vnd.openxmlformats-officedocument.presentationml.presentation', 'plan.pptx'), pptx, 100)?.text)
      .toBe('Launch plan')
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


describe('readTextAttachmentPage', () => {
  it.each([4, 5, 11, 8192])('reconstructs exact UTF-8 by following %s-byte ranges without rereading', (pageBytes) => {
    const source = '\uFEFFinicio こんにちは café 🐦\n' + 'línea intermedia 🧠\n'.repeat(700) + 'fin 🐉'
    const data = encoder.encode(source)
    const file = { ...ref('text/plain', 'registro.txt'), bytes: data.byteLength }
    const pieces: string[] = []
    let offset = 0
    for (let calls = 0; calls <= data.byteLength && offset < data.byteLength; calls++) {
      const page = readTextAttachmentPage(file, data, offset, pageBytes)
      expect(page.startByte).toBe(offset)
      expect(page.endByte).toBeGreaterThan(offset)
      expect(page.endByte - offset).toBeLessThanOrEqual(pageBytes)
      expect(page.totalBytes).toBe(data.byteLength)
      expect(encoder.encode(page.text)).toEqual(data.slice(offset, page.endByte))
      expect(page.nextByte).toBe(page.endByte === data.byteLength ? null : page.endByte)
      offset = page.endByte
      pieces.push(page.text)
    }
    expect(offset).toBe(data.byteLength)
    expect(pieces.join('')).toBe(source)
    expect(readTextAttachmentPage(file, data, offset, pageBytes)).toEqual({
      text: '', startByte: offset, endByte: offset, totalBytes: offset, nextByte: null,
    })
  })

  it('rejects non-text entries, inconsistent sizes, mid-character offsets and invalid page budgets', () => {
    const data = encoder.encode('x🐦y')
    const file = { ...ref('text/plain', 'notes.txt'), bytes: data.byteLength }
    const read = (offset: number, maxBytes: number) => readTextAttachmentPage(file, data, offset, maxBytes)
    expect(() => readTextAttachmentPage({ ...file, bytes: data.byteLength + 1 }, data, 0, 4)).toThrow()
    expect(() => readTextAttachmentPage({ ...ref('application/pdf', 'notes.pdf'), bytes: data.byteLength }, data, 0, 4)).toThrow()
    for (const offset of [-1, 0.5, 2, data.byteLength + 1]) expect(() => read(offset, 4)).toThrow()
    for (const maxBytes of [3, 5.5, 16385, Infinity]) expect(() => read(0, maxBytes)).toThrow()
    const malformed = Uint8Array.of(0x41, 0xc3, 0x28)
    expect(() => readTextAttachmentPage({ ...file, bytes: malformed.byteLength }, malformed, 0, 4)).toThrow()
  })
})
