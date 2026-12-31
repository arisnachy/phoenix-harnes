import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { apply } from '../src/index.ts'

const fileId = 'synthetic_ID1234'
const pageId = 'page_QA1234'
const contexts: Context[] = []
async function fixture(body: unknown, status = 200) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const request = vi.fn(async (_request: { service: string; path: string; method?: string }) => ({
    status, ok: status >= 200 && status < 300, body: JSON.stringify(body),
  }))
  ctx.provide('googleApi', { request } as never)
  apply(ctx)
  let n = 0
  const execute = (name: string, args: unknown) => ctx.tools.execute({ name, arguments: args,
    callId: 'qa-read-' + String(++n) as never, signal: new AbortController().signal,
    agent: { ctx, session: { header: {} } } as never })
  return { ctx, request, execute }
}
afterEach(async () => {
  while (contexts.length) await contexts.pop()?.fiber.dispose()
})
const paragraph = (content: string) => ({ paragraph: { elements: [{ textRun: { content } }] } })
const slideText = (text: string) => ({ textElements: [{ textRun: { content: text } }] })

describe('dedicated Google Workspace read tools', () => {
  it('reads document tabs, nested tabs and tables through a fixed Docs GET', async () => {
    const h = await fixture({ documentId: fileId, title: 'Synthetic document', privateExtra: 'do-not-return',
      tabs: [{ tabProperties: { tabId: 't.1', title: 'Introduction' },
        documentTab: { body: { content: [paragraph('Overview\n'), { table: { tableRows: [
          { tableCells: [{ content: [paragraph('Item')] }, { content: [paragraph('Value')] }] },
          { tableCells: [{ content: [paragraph('Coffee')] }, { content: [paragraph('12')] }] },
        ] } }] }, headers: { ignored: 'do-not-return' } },
        childTabs: [{ tabProperties: { tabId: 't.2', title: 'Child' },
          documentTab: { body: { content: [paragraph('Nested note')] } } }],
      }] })
    const r = await h.execute('google_docs_read', { document_id: 'https://docs.google.com/document/d/' + fileId + '/edit?usp=sharing' })
    expect(r.isError, JSON.stringify(r.content)).toBe(false)
    expect(h.request).toHaveBeenCalledOnce()
    const call = h.request.mock.calls[0]?.[0]
    expect(call).toMatchObject({ service: 'docs', method: 'GET' })
    expect(call?.path).toMatch(/^documents\/synthetic_ID1234\?/u)
    const query = new URLSearchParams(call?.path.split('?')[1])
    expect(query.get('includeTabsContent')).toBe('true')
    expect(query.get('fields')).toContain('tabs(')
    expect(r.value).toMatchObject({ ok: true, data: { documentId: fileId, title: 'Synthetic document',
      source: 'untrusted', tabs: [{ id: 't.1', title: 'Introduction' }, { id: 't.2', title: 'Child', parentId: 't.1' }] } })
    const value = JSON.stringify(r.value)
    expect(value).toContain('Coffee')
    expect(value).toContain('Nested note')
    expect(value).toContain('12')
    expect(value).not.toContain('do-not-return')
  })

  it('counts table separators inside the requested document text budget', async () => {
    const cells = Array.from({ length: 700 }, () => ({ content: [paragraph('x')] }))
    const h = await fixture({ documentId: fileId, title: 'Bounded table', tabs: [
      { tabProperties: { tabId: 't.1', title: 'Main' }, documentTab: { body: {
        content: [{ table: { tableRows: [{ tableCells: cells }] } }],
      } } },
    ] })
    const result = await h.execute('google_docs_read', { document_id: fileId, max_chars: 1000 })
    expect(result.isError).toBe(false)
    const data = (result.value as { data: { tabs: Array<{ text: string }>; partial: boolean }; truncated: boolean })
    expect(data.data.tabs[0]?.text.length).toBeLessThanOrEqual(1000)
    expect(data.data.partial).toBe(true)
    expect(data.truncated).toBe(true)
  })

  it('reports authorization failures without returning private API response text', async () => {
    const h = await fixture({ detail: 'private-unknown-content' }, 403)
    const result = await h.execute('google_sheets_metadata', { spreadsheet_id: fileId })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).not.toContain('private-unknown-content')
    expect(h.request).toHaveBeenCalledOnce()
  })

  it('marks deepest metadata-only tabs partial rather than promising an unbounded tab tree', async () => {
    let tab: unknown = { tabProperties: { tabId: 't.4', title: 'Leaf metadata' } }
    for (let i = 3; i >= 0; i--) {
      tab = { tabProperties: { tabId: 't.' + String(i), title: 'Level ' + String(i) }, childTabs: [tab] }
    }
    const h = await fixture({ documentId: fileId, title: 'Nested metadata', tabs: [tab] })
    const result = await h.execute('google_docs_read', { document_id: fileId, metadata_only: true })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ truncated: true, data: { metadataOnly: true, partial: true } })
  })

  it('distinguishes a genuinely empty presentation from an invalid response', async () => {
    const h = await fixture({ presentationId: fileId, title: 'Empty presentation' })
    const result = await h.execute('google_slides_metadata', { presentation_id: fileId })
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ ok: true, data: { slides: [], partial: false } })
  })

  it('reads document metadata without requesting body content', async () => {
    const h = await fixture({ documentId: fileId, title: 'Metadata only', tabs: [{ tabProperties: { tabId: 't.1', title: 'Main' } }] })
    const result = await h.execute('google_docs_read', { document_id: fileId, metadata_only: true })
    expect(result.isError).toBe(false)
    expect(new URLSearchParams(h.request.mock.calls[0]?.[0].path.split('?')[1]).get('fields')).not.toContain('documentTab')
    expect(result.value).toMatchObject({ data: { metadataOnly: true, tabs: [{ id: 't.1', title: 'Main' }] } })
  })

  it.each(['https://docs.google.com.evil.invalid/document/d/synthetic_ID1234/edit',
    'https://docs.google.com/document/d/synthetic_ID1234/edit/extra',
    'https://docs.google.com/document/d/synthetic_ID1234%2Fother/edit',
    'https://evil.invalid/document/d/synthetic_ID1234/edit', '../synthetic_ID1234',
  ])('rejects an invalid Docs destination before calling the broker: %s', async (documentId) => {
    const h = await fixture({})
    expect((await h.execute('google_docs_read', { document_id: documentId })).isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
  })

  it('never returns malformed or oversized raw document content', async () => {
    const h = await fixture({ documentId: fileId, title: 'Synthetic', tabs: 'PRIVATE_RAW_' + 'x'.repeat(210_000) })
    const result = await h.execute('google_docs_read', { document_id: fileId })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).not.toContain('PRIVATE_RAW_')
  })

  it('reads sheet metadata with a fixed mask and no cell data', async () => {
    const h = await fixture({ spreadsheetId: fileId, properties: { title: 'Sales', locale: 'es_DO' }, sheets: [
      { properties: { sheetId: 0, title: 'Ventas 2026', gridProperties: { rowCount: 100, columnCount: 20 } },
        data: [{ private: 'do-not-return' }] },
    ] })
    const result = await h.execute('google_sheets_metadata', { spreadsheet_id: fileId })
    expect(result.isError).toBe(false)
    const call = h.request.mock.calls[0]?.[0]
    expect(call).toMatchObject({ service: 'sheets', method: 'GET' })
    const fields = new URLSearchParams(call?.path.split('?')[1]).get('fields')
    expect(fields).toContain('gridProperties')
    expect(fields).not.toContain('data')
    expect(result.value).toMatchObject({ data: { spreadsheetId: fileId, title: 'Sales', source: 'untrusted',
      sheets: [{ id: 0, title: 'Ventas 2026', rowCount: 100, columnCount: 20 }] } })
    expect(JSON.stringify(result.value)).not.toContain('do-not-return')
  })

  it('reads a small exact sheet rectangle and retains typed values, never executes formulas', async () => {
    const h = await fixture({ range: "'Ventas 2026'!A1:B2", majorDimension: 'ROWS', values: [[8, true], ['=literal', 12.5]] })
    const result = await h.execute('google_sheets_read_range', { spreadsheet_id: fileId,
      range: "'Ventas 2026'!A1:B2", value_render: 'UNFORMATTED_VALUE' })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    const call = h.request.mock.calls[0]?.[0]
    expect(call).toMatchObject({ service: 'sheets', method: 'GET' })
    expect(decodeURIComponent(call?.path.split('?')[0] ?? '')).toBe('spreadsheets/' + fileId + "/values/'Ventas 2026'!A1:B2")
    expect(new URLSearchParams(call?.path.split('?')[1]).get('valueRenderOption')).toBe('UNFORMATTED_VALUE')
    expect(result.value).toMatchObject({ data: { range: "'Ventas 2026'!A1:B2", values: [[8, true], ['=literal', 12.5]],
      source: 'untrusted' } })
  })
  it.each(['Ventas!A:A', 'Ventas!A1:ZZZ1000000', 'A1:B2', 'Ventas!B2:A1', 'Ventas!A0:B2',
    'Ventas!A1:B2?valueRenderOption=FORMULA', 'namedRange',
  ])('refuses an unbounded or invalid range before any request: %s', async (range) => {
    const h = await fixture({})
    const result = await h.execute('google_sheets_read_range', { spreadsheet_id: fileId, range })
    expect(result.isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
  })
  it('refuses a returned sheet range or shape outside requested bounds', async () => {
    const h = await fixture({ range: 'Different!A1:B2', majorDimension: 'ROWS', values: [[1, 2], [3, 4]] })
    expect((await h.execute('google_sheets_read_range', { spreadsheet_id: fileId, range: 'Ventas!A1:B2' })).isError).toBe(true)
    const tooWide = await fixture({ range: 'Ventas!A1:B2', majorDimension: 'ROWS', values: [[1, 2, 3]] })
    expect((await tooWide.execute('google_sheets_read_range', { spreadsheet_id: fileId, range: 'Ventas!A1:B2' })).isError).toBe(true)
  })

  it('lists slide IDs without requesting speaker notes or content', async () => {
    const h = await fixture({ presentationId: fileId, title: 'Synthetic slides', slides: [
      { objectId: pageId, slideProperties: { notesPage: { private: 'do-not-return' } } },
    ] })
    const r = await h.execute('google_slides_metadata', { presentation_id: fileId })
    expect(r.isError).toBe(false)
    const c = h.request.mock.calls[0]?.[0]
    expect(c).toMatchObject({ service: 'slides', method: 'GET' })
    const fields = new URLSearchParams(c?.path.split('?')[1]).get('fields')
    expect(fields).toBe('presentationId,title,slides(objectId)')
    expect(r.value).toMatchObject({ data: { title: 'Synthetic slides', slides: [{ index: 1, id: pageId }], source: 'untrusted' } })
    expect(JSON.stringify(r.value)).not.toContain('do-not-return')
  })

  it('reads only one exact slide and projects text, tables and groups without exposing image URLs or notes', async () => {
    const h = await fixture({ objectId: pageId, pageElements: [
      { objectId: 'shape1', shape: { text: slideText('Title') } },
      { objectId: 'table1', table: { tableRows: [{ tableCells: [{ text: slideText('A') }, { text: slideText('B') }] }] } },
      { objectId: 'group1', elementGroup: { children: [{ objectId: 'shape2', shape: { text: slideText('Nested') } }] } },
      { objectId: 'image1', image: { contentUrl: 'https://private.invalid/do-not-return' } },
    ], slideProperties: { notesPage: { private: 'do-not-return' } } })
    const r = await h.execute('google_slides_read_page', { presentation_id: fileId, page_id: pageId })
    expect(r.isError, JSON.stringify(r.content)).toBe(false)
    const c = h.request.mock.calls[0]?.[0]
    expect(c).toMatchObject({ service: 'slides', method: 'GET' })
    expect(c?.path).toMatch(/^presentations\/synthetic_ID1234\/pages\/page_QA1234\?/u)
    const value = JSON.stringify(r.value)
    expect(value).toContain('Title')
    expect(value).toContain('Nested')
    expect(value).toContain('"A"')
    expect(value).not.toContain('do-not-return')
    expect(r.value).toMatchObject({ data: { pageId, source: 'untrusted', nonTextCount: 1 } })
  })

  it('does not bypass the runtime when a dedicated read tool is explicitly denied', async () => {
    const h = await fixture({})
    const restriction = h.ctx.on('tools/pre-execute', (exec, next) =>
      exec.name === 'google_docs_read' ? Promise.resolve({ kind: 'deny' as const, reason: 'Synthetic test denial' }) : next())
    try {
      expect((await h.execute('google_docs_read', { document_id: fileId })).isError).toBe(true)
      expect(h.request).not.toHaveBeenCalled()
    } finally { restriction() }
  })
})
