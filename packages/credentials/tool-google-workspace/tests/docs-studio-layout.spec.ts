import { describe, expect, it } from 'vitest'
import { buildStyledDocsRequests, parseStyledDocsPlan, verifyStyledDocsReadback } from '../src/docs-studio-layout.ts'

const request = {
  title: 'Caf\u00e9 \u{1f9ea}', subtitle: 'Informe', kicker: 'OPS', theme: 'executive',
  blocks: [
    { role: 'heading', text: 'Ventas' },
    { role: 'body', text: 'RD$1,725' },
    { role: 'callout', text: '3 pedidos' },
    { role: 'caption', text: 'Datos ficticios' },
  ],
}

describe('native Google Docs styled layout', () => {
  it('compiles the complete text, UTF-16 ranges, named styles and one exact revision-bound batch', () => {
    const plan = parseStyledDocsPlan(request)
    const result = buildStyledDocsRequests(plan, { tabId: 't.0', revision: 'fresh-revision' })
    expect(result.text).toBe('OPS\nCaf\u00e9 \u{1f9ea}\nInforme\nVentas\nRD$1,725\n3 pedidos\nDatos ficticios\n')
    expect(result.batch.writeControl).toEqual({ requiredRevisionId: 'fresh-revision' })
    expect(result.batch.requests[0]).toEqual({
      insertText: { location: { index: 1, tabId: 't.0' }, text: result.text.slice(0, -1) },
    })
    const paragraphs = result.batch.requests.flatMap(entry => 'updateParagraphStyle' in entry ? [entry.updateParagraphStyle] : [])
    expect(paragraphs.map(p => [p.range.startIndex, p.range.endIndex, p.paragraphStyle.namedStyleType])).toEqual([
      [1, 4, 'NORMAL_TEXT'], [5, 12, 'TITLE'], [13, 20, 'SUBTITLE'],
      [21, 27, 'HEADING_1'], [28, 36, 'NORMAL_TEXT'], [37, 46, 'NORMAL_TEXT'], [47, 62, 'NORMAL_TEXT'],
    ])
    expect(paragraphs.every(p => p.range.tabId === 't.0')).toBe(true)
    expect(paragraphs[1]?.paragraphStyle).toHaveProperty('borderBottom')
    expect(paragraphs[5]?.paragraphStyle).toHaveProperty('shading')
    const textStyles = result.batch.requests.flatMap(entry => 'updateTextStyle' in entry ? [entry.updateTextStyle] : [])
    expect(textStyles[1]?.textStyle).toMatchObject({ weightedFontFamily: { fontFamily: 'Arial' }, fontSize: { magnitude: 34, unit: 'PT' }, bold: true })
    expect(textStyles[6]?.textStyle).toMatchObject({ italic: true })
  })

  it.each(['executive', 'editorial', 'scientific', 'creative'])('keeps every line of a callout inside its border on narrow screens (%s)', (theme) => {
    const result = buildStyledDocsRequests(parseStyledDocsPlan({ ...request, theme }), { tabId: 't.0', revision: 'r1' })
    const callout = result.batch.requests.flatMap(entry => 'updateParagraphStyle' in entry ? [entry.updateParagraphStyle] : [])
      .find(entry => entry.paragraphStyle.shading !== undefined)
    expect(callout?.paragraphStyle).toMatchObject({
      indentStart: { magnitude: 18, unit: 'PT' },
      indentFirstLine: { magnitude: 18, unit: 'PT' },
      indentEnd: { magnitude: 10, unit: 'PT' },
      borderLeft: { width: { magnitude: 3, unit: 'PT' }, padding: { magnitude: 6, unit: 'PT' } },
    })
    expect(callout?.fields.split(',')).toEqual(expect.arrayContaining(['indentStart', 'indentFirstLine', 'indentEnd', 'borderLeft', 'shading']))
  })
  it('does not certify a callout when the native readback drops its first-line or right inset', () => {
    const blank = { tabId: 't.0', revision: 'before', text: '\n' }
    const compiled = buildStyledDocsRequests(parseStyledDocsPlan({ ...request, theme: 'editorial' }), blank)
    const ps = compiled.batch.requests.flatMap(entry => 'updateParagraphStyle' in entry ? [entry.updateParagraphStyle] : [])
    const ts = compiled.batch.requests.flatMap(entry => 'updateTextStyle' in entry ? [entry.updateTextStyle] : [])
    const lines = compiled.text.split('\n').slice(0, -1)
    const paragraphs = ps.map((entry, i) => {
      const startIndex = entry.range.startIndex, endIndex = entry.range.endIndex + 1
      return { startIndex, endIndex, paragraph: {
        paragraphStyle: entry.paragraphStyle,
        elements: [{ startIndex, endIndex, textRun: { content: lines[i] + '\n', textStyle: ts[i]?.textStyle } }],
      } }
    })
    const readback = { documentId: 'qaDoc', revisionId: 'after', tabs: [{
      tabProperties: { tabId: 't.0' }, documentTab: {
        body: { content: [{ endIndex: 1, sectionBreak: {} }, ...paragraphs] },
        namedStyles: { styles: [...new Set(ps.map(p => p.paragraphStyle.namedStyleType))]
          .map(namedStyleType => ({ namedStyleType, textStyle: {} })) },
      },
    }] }
    expect(() => verifyStyledDocsReadback(readback, 'qaDoc', blank, compiled)).not.toThrow()
    for (const key of ['indentFirstLine', 'indentEnd'] as const) {
      const faulty = structuredClone(readback)
      const callout = faulty.tabs[0]?.documentTab.body.content.find(entry => 'paragraph' in entry && entry.paragraph?.paragraphStyle.shading)
      if (!callout || !('paragraph' in callout) || !callout.paragraph) throw Error('Missing callout fixture.')
      if (key === 'indentFirstLine') delete callout.paragraph.paragraphStyle.indentFirstLine
      else delete callout.paragraph.paragraphStyle.indentEnd
      expect(() => verifyStyledDocsReadback(faulty, 'qaDoc', blank, compiled)).toThrow()
    }
  })
  it('chooses meaningfully different native typography, accent colors and spacing for other themes', () => {
    const executive = buildStyledDocsRequests(parseStyledDocsPlan(request), { tabId: 't.0', revision: 'r1' })
    const editorial = buildStyledDocsRequests(parseStyledDocsPlan({ ...request, theme: 'editorial' }), { tabId: 't.0', revision: 'r1' })
    const scientific = buildStyledDocsRequests(parseStyledDocsPlan({ ...request, theme: 'scientific' }), { tabId: 't.0', revision: 'r1' })
    const creative = buildStyledDocsRequests(parseStyledDocsPlan({ ...request, theme: 'creative' }), { tabId: 't.0', revision: 'r1' })
    const titleStyle = (result: typeof executive) => result.batch.requests.flatMap(item => 'updateTextStyle' in item ? [item.updateTextStyle.textStyle] : [])[1]
    expect(titleStyle(editorial)).toMatchObject({ weightedFontFamily: { fontFamily: 'Georgia' } })
    expect(titleStyle(scientific)?.foregroundColor).not.toEqual(titleStyle(creative)?.foregroundColor)
    expect(titleStyle(executive)?.fontSize).not.toEqual(titleStyle(creative)?.fontSize)
    expect(editorial.text).toBe(executive.text)
    expect(scientific.text).toBe(executive.text)
  })

  it('rejects unknown operations, unsafe controls, invalid placement and oversized blocks before any transport', () => {
    for (const bad of [
      { ...request, theme: 'arbitrary-css' }, { ...request, destination: 'shared' },
      { ...request, title: 'Bad\nTitle' }, { ...request, kicker: '\u0000x' },
      { ...request, blocks: [] }, { ...request, blocks: [{ role: 'image', text: 'https://example.invalid/file' }] },
      { ...request, blocks: [{ role: 'body', text: 'x'.repeat(2001) }] },
      { ...request, blocks: [{ role: 'body', text: 'Only text', action: 'publish' }] },
    ]) expect(() => parseStyledDocsPlan(bad)).toThrow()
    expect(() => parseStyledDocsPlan({ ...request, blocks: Array.from({ length: 5 }, () => ({ role: 'body', text: 'x'.repeat(1800) })) })).toThrow()
    const plan = parseStyledDocsPlan(request)
    expect(() => buildStyledDocsRequests(plan, { tabId: '../other', revision: 'r1' })).toThrow()
    expect(() => buildStyledDocsRequests(plan, { tabId: 't.0', revision: '' })).toThrow()
  })
})
