import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import type { GoogleApiRequest } from '@phoenix-ai/dsh-authorization/google'
import { apply } from '../src/index.ts'

const rootId = 'qaPrivateRoot123'
const documentId = 'qaNewStyledDoc123'
const tabId = 't.0'
const input = { title: 'Bruma Caf\u00e9', subtitle: 'Resumen operativo', theme: 'executive', blocks: [{ role: 'body', text: 'Ventas: RD$100' }] }
const docMime = 'application/vnd.google-apps.document'
const owner = { id: 'owner123', type: 'user', role: 'owner' }
const other = { id: 'other', type: 'anyone', role: 'reader' }
const root = { id: rootId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false }
const created = { id: documentId, name: input.title, mimeType: docMime, ownedByMe: true, trashed: false, parents: [rootId] }
const titleColor = { color: { rgbColor: { red: 20 / 255, green: 45 / 255, blue: 78 / 255 } } }
const mutedColor = { color: { rgbColor: { red: 72 / 255, green: 97 / 255, blue: 116 / 255 } } }
type Fault = 'shared-root' | 'shared-new' | 'not-blank' | 'create-timeout' | 'write-timeout' | 'wrong-text' | 'wrong-style' | 'changed-owner' | 'inherited-size' | 'wrong-inherited-size' | 'missing-inherited-size' | 'malformed-inline-size' | 'ambiguous-named-style' | 'wrong-inherited-emphasis'

function docFixture(written: boolean, fault?: Fault) {
  const para = (start: number, text: string, namedStyleType: string, textStyle: object) => ({
    startIndex: start, endIndex: start + text.length, paragraph: {
      paragraphStyle: { namedStyleType },
      elements: [{ startIndex: start, endIndex: start + text.length, textRun: { content: text, textStyle } }],
    },
  })
  const titleStyle = { weightedFontFamily: { fontFamily: 'Arial' }, fontSize: { magnitude: 34, unit: 'PT' }, foregroundColor: titleColor, bold: true }
  const subtitleStyle = { weightedFontFamily: { fontFamily: 'Arial' }, fontSize: { magnitude: 14, unit: 'PT' }, foregroundColor: mutedColor }
  const inherited = fault === 'inherited-size' || fault === 'wrong-inherited-size' || fault === 'missing-inherited-size'
    || fault === 'malformed-inline-size' || fault === 'ambiguous-named-style' || fault === 'wrong-inherited-emphasis'
  const bodyStyle = { weightedFontFamily: { fontFamily: 'Arial' }, foregroundColor: titleColor,
    ...inherited ? fault === 'malformed-inline-size' ? { fontSize: {} } : {} : { fontSize: { magnitude: 11, unit: 'PT' } } }
  const normal = { namedStyleType: 'NORMAL_TEXT', textStyle: {
    fontSize: { magnitude: fault === 'wrong-inherited-size' ? 12 : 11, unit: 'PT' },
    bold: false, italic: fault === 'wrong-inherited-emphasis', weightedFontFamily: { fontFamily: 'Arial' },
  } }
  const namedStyles = fault !== 'missing-inherited-size' ? { styles: [
    normal, { namedStyleType: 'TITLE', textStyle: { fontSize: { magnitude: 26, unit: 'PT' } } },
    { namedStyleType: 'SUBTITLE', textStyle: { fontSize: { magnitude: 15, unit: 'PT' } } },
    ...(fault === 'ambiguous-named-style' ? [normal] : []),
  ] } : undefined
  const paragraphs = written ? [
    para(1, input.title + '\n', fault === 'wrong-style' ? 'NORMAL_TEXT' : 'TITLE', titleStyle),
    para(12, input.subtitle + '\n', 'SUBTITLE', subtitleStyle),
    para(30, fault === 'wrong-text' ? 'Ventas: RD$999\n' : 'Ventas: RD$100\n', 'NORMAL_TEXT', bodyStyle),
  ] : [para(1, fault === 'not-blank' ? 'Existing\n' : '\n', 'NORMAL_TEXT', {})]
  return { documentId, title: input.title, revisionId: written ? 'rev-2' : 'rev-1',
    tabs: [{ tabProperties: { tabId, title: 'Tab 1' }, documentTab: { body: { content: [{ endIndex: 1, sectionBreak: {} }, ...paragraphs] }, ...namedStyles ? { namedStyles } : {} } }],
  }
}

async function mount(approval: 'allowed-once' | 'rejected', fault?: Fault) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  let wrote = false
  const request = vi.fn(async (r: GoogleApiRequest) => {
    const path = r.path.split('?')[0]
    const response = (body: unknown) => ({ status: 200, ok: true, body: JSON.stringify(body) })
    if (path === 'files/root') return response(root)
    if (path === 'files/' + rootId + '/permissions') return response({ permissions: fault === 'shared-root' ? [owner, other] : [owner] })
    if (r.method === 'POST' && path === 'files') {
      if (fault === 'create-timeout') throw Error('unknown creation')
      return response(created)
    }
    if (path === 'files/' + documentId) return response(created)
    if (path === 'files/' + documentId + '/permissions') return response({ permissions: fault === 'shared-new' || (fault === 'changed-owner' && wrote) ? [owner, other] : [owner] })
    if (path === 'documents/' + documentId) return response(docFixture(wrote, fault))
    if (r.method === 'POST' && path === 'documents/' + documentId + ':batchUpdate') {
      if (fault === 'write-timeout') throw Error('unknown write')
      if (typeof r.body !== 'string') throw Error('Expected JSON')
      const body = JSON.parse(r.body) as { requests: unknown[] }
      wrote = true
      return response({ documentId, replies: body.requests.map(() => ({})) })
    }
    throw Error('Unexpected API request: ' + r.path)
  })
  const ask = vi.fn(async (_request: { reason?: string }) => approval)
  const transaction = vi.fn(async (_services: string[], action: (r: typeof request) => Promise<unknown>) => action(request))
  const fallback = vi.fn(async () => { throw Error('Unsafe fallback') })
  ctx.provide('googleApi', { nativeWorkspaceTransaction: transaction, request: fallback } as never)
  ctx.provide('approval', { request: ask } as never)
  apply(ctx)
  const execute = () => ctx.tools.execute({ name: 'google_docs_create_styled', arguments: input, callId: 'qa-create-styled' as never,
    signal: new AbortController().signal, agent: { ctx, session: { header: {} } } as never })
  return { ctx, execute, ask, request, transaction, fallback }
}

describe('new native private styled Google Docs', () => {
  it('presents the full composition for approval and creates a single verified native styled document', async () => {
    const h = await mount('allowed-once')
    try {
      const result = await h.execute()
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain('Ventas: RD$100')
      expect(h.ask.mock.calls[0]?.[0].reason).toContain('executive')
      const writes = h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'POST')
      expect(writes).toHaveLength(2)
      expect(writes[0]?.path).toContain('ignoreDefaultVisibility=true')
      if (typeof writes[0]?.body !== 'string' || typeof writes[1]?.body !== 'string') throw Error('Expected JSON writes.')
      expect(JSON.parse(writes[0].body)).toEqual({ name: input.title, mimeType: docMime, parents: [rootId] })
      expect(writes[1]?.path).toBe('documents/' + documentId + ':batchUpdate')
      const batch = JSON.parse(writes[1].body) as { writeControl: object; requests: unknown[] }
      expect(batch.writeControl).toEqual({ requiredRevisionId: 'rev-1' })
      expect(batch.requests[0]).toEqual({ insertText: { location: { index: 1, tabId }, text: 'Bruma Caf\u00e9\nResumen operativo\nVentas: RD$100' } })
      expect(result.value).toMatchObject({ ok: true, data: { documentId, tabId, textVerified: true, styleVerified: true, visualReviewed: false, url: 'https://docs.google.com/document/d/' + documentId + '/edit' } })
      expect(h.fallback).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
  it('verifies provider-normalized text styles inherited from the exact native named style', async () => {
    const h = await mount('allowed-once', 'inherited-size')
    try {
      const result = await h.execute()
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(result.value).toMatchObject({ ok: true, data: { textVerified: true, styleVerified: true } })
      const reads = h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'GET' && r.service === 'docs')
      expect(reads.every(r => new URLSearchParams(r.path.split('?')[1]).get('fields')?.includes('namedStyles'))).toBe(true)
      expect(h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'POST')).toHaveLength(2)
    } finally { await h.ctx.fiber.dispose() }
  })
  it('never dispatches an external request on rejection', async () => {
    const h = await mount('rejected')
    try {
      expect((await h.execute()).isError).toBe(true)
      expect(h.transaction).not.toHaveBeenCalled()
      expect(h.request).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
  it.each([['shared-root',0], ['shared-new',1], ['not-blank',1], ['create-timeout',1], ['write-timeout',2], ['wrong-text',2], ['wrong-style',2], ['changed-owner',2], ['wrong-inherited-size',2], ['missing-inherited-size',2], ['malformed-inline-size',2], ['ambiguous-named-style',2], ['wrong-inherited-emphasis',2]] as const)('refuses or stops ambiguous/unsafe writes: %s', async (fault, count) => {
    const h = await mount('allowed-once', fault)
    try {
      const result = await h.execute()
      expect(result.isError).toBe(true)
      expect(h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'POST')).toHaveLength(count)
      expect(h.fallback).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
})
