import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import type { GoogleApiRequest } from '@phoenix-ai/dsh-authorization/google'
import { apply } from '../src/index.ts'
import {
  parseDocsCopyAppend, projectPrivateDriveRoot, verifyDocsCopySource, verifyPrivateDocsCopy,
  assertOwnerOnlyPermissions, readEditableDocsTab, buildDocsAppendRequest, verifyDocsAppendReadback,
} from '../src/office-edits.ts'

const sourceId = 'sourceDoc1234'
const copyId = 'privateCopy1234'
const rootId = 'privateRoot1234'
const tabId = 't.0'
const title = 'Copia de prueba'
const docsMime = 'application/vnd.google-apps.document'
const append = '\nInforme de prueba 😀'
const document = (text = 'Hola\n', id = copyId, revision = 'rev-1', tab = tabId) => ({
  documentId: id, title, revisionId: revision,
  tabs: [{ tabProperties: { tabId: tab, title: 'Principal' }, documentTab: { body: { content: [
    { endIndex: 1, sectionBreak: {} },
    { startIndex: 1, endIndex: 1 + text.length, paragraph: { elements: [
      { startIndex: 1, endIndex: 1 + text.length, textRun: { content: text } },
    ] } },
  ] } } }],
})

describe('native Docs copy-first append, pure admission', () => {
  it('requires exact source ID, destination title, tab and reviewable original text', () => {
    expect(parseDocsCopyAppend({ document_id: 'https://docs.google.com/document/d/' + sourceId + '/edit',
      destination_title: title, tab_id: tabId, text: append })).toEqual({ sourceId, title, tabId, text: append })
    for (const change of [{ document_id: 'https://evil.invalid/document/d/' + sourceId }, { tab_id: '../hidden' },
      { destination_title: 'a\nb' }, { text: '  ' }, { text: '\u0000x' }, { text: '\uE000x' },
      { text: 'x'.repeat(9_001) }, { text: '\uD800' }, { text: 'x\r\ny' }, { destination: 'external' }]) {
      expect(() => parseDocsCopyAppend({
        document_id: sourceId, destination_title: title, tab_id: tabId, text: append, ...change,
      })).toThrow()
    }
  })
  it('materializes a separate paragraph without depending on leading whitespace from the model', () => {
    const args = { document_id: sourceId, destination_title: title, tab_id: tabId, text: 'Verificaci\u00f3n: 3 pedidos.' }
    const separate = parseDocsCopyAppend({ ...args, placement: 'new-paragraph' })
    expect(separate.text).toBe('\nVerificaci\u00f3n: 3 pedidos.')
    expect(parseDocsCopyAppend({ ...args, placement: 'new-paragraph', text: '\n' + args.text }).text).toBe(separate.text)
    expect(parseDocsCopyAppend({ ...args, placement: 'literal' }).text).toBe(args.text)
    expect(parseDocsCopyAppend(args).text).toBe(args.text)
    expect(() => parseDocsCopyAppend({ ...args, placement: 'invalid' })).toThrow()
    expect(() => parseDocsCopyAppend({ ...args, placement: 'new-paragraph', text: 'x'.repeat(9000) })).toThrow()
  })
  it('verifies exact source, copy-capability, actual private My Drive root and a distinct copy', () => {
    const source = { id: sourceId, name: 'Original', mimeType: docsMime, trashed: false, capabilities: { canCopy: true } }
    expect(verifyDocsCopySource(source, sourceId)).toEqual({ id: sourceId, name: 'Original' })
    expect(() => verifyDocsCopySource({ ...source, capabilities: { canCopy: false } }, sourceId)).toThrow()
    expect(() => verifyDocsCopySource({ ...source, driveId: 'shared-drive' }, sourceId)).toThrow()
    const root = { id: rootId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false }
    expect(projectPrivateDriveRoot(root)).toBe(rootId)
    expect(() => projectPrivateDriveRoot({ ...root, ownedByMe: false })).toThrow()
    expect(() => projectPrivateDriveRoot({ ...root, driveId: 'shared-drive' })).toThrow()
    const copy = { id: copyId, name: title, mimeType: docsMime, ownedByMe: true, trashed: false, parents: [rootId] }
    expect(verifyPrivateDocsCopy(copy, sourceId, title, rootId)).toEqual({ id: copyId, title })
    for (const change of [{ id: sourceId }, { name: 'Wrong' }, { parents: ['elsewhere123'] }, { parents: [rootId, 'other'] },
      { ownedByMe: false }, { trashed: true }, { driveId: 'shared-drive' }]) {
      expect(() => verifyPrivateDocsCopy({ ...copy, ...change }, sourceId, title, rootId)).toThrow()
    }
  })
  it('refuses any incomplete or non-owner permission before document mutation', () => {
    const owner = { id: 'owner123', type: 'user', role: 'owner' }
    expect(() => assertOwnerOnlyPermissions({ permissions: [owner] })).not.toThrow()
    for (const bad of [{ permissions: [] }, { nextPageToken: 'more', permissions: [owner] },
      { permissions: [owner, { id: 'public1', type: 'anyone', role: 'reader' }] },
      { permissions: [owner, { id: 'external1', type: 'user', role: 'writer' }] },
      { permissions: [{ ...owner, deleted: true }] }, { permissions: [{ ...owner, pendingOwner: true }] }]) {
      expect(() => assertOwnerOnlyPermissions(bad)).toThrow()
    }
  })
  it('uses the exact tab and required revision; checks the full text after the append', () => {
    const before = readEditableDocsTab(document(), copyId, tabId)
    expect(before).toEqual({ tabId, revision: 'rev-1', text: 'Hola\n' })
    expect(buildDocsAppendRequest(before, append)).toEqual({ writeControl: { requiredRevisionId: 'rev-1' },
      requests: [{ insertText: { endOfSegmentLocation: { tabId }, text: append } }] })
    const after = readEditableDocsTab(document('Hola' + append + '\n', copyId, 'rev-2'), copyId, tabId)
    expect(() => { verifyDocsAppendReadback(before, after, append) }).not.toThrow()
    expect(() => { verifyDocsAppendReadback(before, { ...after, text: 'different\n' }, append) }).toThrow()
    expect(() => { verifyDocsAppendReadback(before, { ...after, tabId: 'other' }, append) }).toThrow()
    expect(() => readEditableDocsTab(document('Hola\n', sourceId), copyId, tabId)).toThrow()
    expect(() => readEditableDocsTab(document('Hola\n', copyId, ''), copyId, tabId)).toThrow()
    expect(() => readEditableDocsTab(document('Hola\n', copyId, 'rev-1', 't.other'), copyId, tabId)).toThrow()
  })
  it('rejects non-object arguments, wrong typed IDs and malformed returned file metadata', () => {
    for (const bad of [null, 'text', [], { document_id: 123, destination_title: title, tab_id: tabId, text: append }]) {
      expect(() => parseDocsCopyAppend(bad)).toThrow()
    }
    const valid = { id: rootId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false }
    expect(() => projectPrivateDriveRoot({ ...valid, id: 'bad' })).toThrow()
    expect(() => projectPrivateDriveRoot({ ...valid, id: 123 })).toThrow()
    expect(() => projectPrivateDriveRoot({ ...valid, mimeType: docsMime })).toThrow()
    expect(() => projectPrivateDriveRoot(null)).toThrow()
    expect(() => verifyDocsCopySource({ id: 'wrongSource123', mimeType: docsMime, trashed: false, capabilities: { canCopy: true } }, sourceId)).toThrow()
    expect(() => verifyDocsCopySource({ id: sourceId, mimeType: 'text/plain', trashed: false, capabilities: { canCopy: true } }, sourceId)).toThrow()
    const copy = { id: copyId, name: title, mimeType: docsMime, ownedByMe: true, trashed: false, parents: [rootId] }
    expect(() => verifyPrivateDocsCopy({ ...copy, id: rootId }, sourceId, title, rootId)).toThrow()
    expect(() => verifyPrivateDocsCopy({ ...copy, mimeType: 'text/plain' }, sourceId, title, rootId)).toThrow()
    expect(() => verifyPrivateDocsCopy({ ...copy, parents: null }, sourceId, title, rootId)).toThrow()
  })
  it('walks nested exact tabs and refuses incomplete, excessively deep or wide tab trees', () => {
    const doc = document()
    const child = doc.tabs[0]!
    expect(readEditableDocsTab({ ...doc, tabs: [{ tabProperties: { tabId: 'parent' }, childTabs: [child] }] }, copyId, tabId).text).toBe('Hola\n')
    expect(() => readEditableDocsTab({ ...doc, tabs: null }, copyId, tabId)).toThrow()
    expect(() => readEditableDocsTab({ ...doc, tabs: [{ ...child, childTabs: {} }] }, copyId, tabId)).toThrow()
    let nested: unknown[] = [child]
    for (let i = 0; i < 5; i++) nested = [{ tabProperties: { tabId: 'node.' + String(i) }, childTabs: nested }]
    expect(() => readEditableDocsTab({ ...doc, tabs: nested }, copyId, tabId)).toThrow()
    const wide = Array.from({ length: 65 }, (_, i) => ({ tabProperties: { tabId: 'tab.' + String(i) } }))
    expect(() => readEditableDocsTab({ ...doc, tabs: wide }, copyId, tabId)).toThrow()
  })
  it('rejects incomplete body, section, paragraph and run geometry', () => {
    const base = document(), content = base.tabs[0]!.documentTab.body.content
    const section = content[0]!, para = content[1]!, element = para.paragraph!.elements[0]!
    const withContent = (nodes: unknown) => ({ ...base, tabs: [{ ...base.tabs[0], documentTab: { body: { content: nodes } } }] })
    for (const nodes of [null, [], [section], new Array<unknown>(8_001).fill(null),
      [{ ...section, sectionBreak: undefined }, para], [{ ...section, endIndex: 2 }, para], [{ ...section, startIndex: 2 }, para],
      [section, { ...para, startIndex: 2 }], [section, { ...para, paragraph: { elements: [] } }],
      [section, { ...para, paragraph: { elements: 7 } }], [section, { ...para, endIndex: 900 }]]) {
      expect(() => readEditableDocsTab(withContent(nodes), copyId, tabId)).toThrow()
    }
    for (const run of [{ ...element, startIndex: 2 }, { ...element, endIndex: 1 },
      { ...element, textRun: { content: '' } }, { ...element, textRun: { content: 123 } },
      { ...element, textRun: { content: 'Hi\u0000\n' } }]) {
      expect(() => readEditableDocsTab(withContent([section, { ...para, paragraph: { elements: [run] } }]), copyId, tabId)).toThrow()
    }
    const elements = Array.from({ length: 8_001 }, (_, i) => ({ startIndex: i + 1, endIndex: i + 2, textRun: { content: 'x' } }))
    expect(() => readEditableDocsTab(withContent([section, { ...para, paragraph: { elements } }]), copyId, tabId)).toThrow()
    expect(() => readEditableDocsTab(document('x'.repeat(48_000) + '\n'), copyId, tabId)).toThrow()
    const proper = withContent([{ ...section, startIndex: 0 }, para])
    expect(readEditableDocsTab(proper, copyId, tabId).text).toBe('Hola\n')
  })
  it('refuses oversized appends, missing terminal newline and stale readback revisions', () => {
    const before = readEditableDocsTab(document(), copyId, tabId)
    expect(() => buildDocsAppendRequest({ ...before, text: 'no newline' }, append)).toThrow()
    expect(() => buildDocsAppendRequest({ ...before, text: 'x'.repeat(48_000) + '\n' }, append)).toThrow()
    const after = readEditableDocsTab(document('Hola' + append + '\n', copyId, 'rev-2'), copyId, tabId)
    expect(() => { verifyDocsAppendReadback(before, { ...after, revision: before.revision }, append) }).toThrow()
    expect(() => { verifyDocsAppendReadback(before, { ...after, revision: '' }, append) }).toThrow()
  })
  it('fails closed on suggestions, unsupported elements, missing terminal newline and ambiguous tabs', () => {
    const doc = document()
    const paragraph = doc.tabs[0]!.documentTab.body.content[1]!.paragraph!
    const element = paragraph.elements[0]!
    expect(() => readEditableDocsTab({ ...doc, tabs: [...doc.tabs, ...doc.tabs] }, copyId, tabId)).toThrow()
    expect(() => readEditableDocsTab(document('Hola'), copyId, tabId)).toThrow()
    const suggestion = structuredClone(doc)
    Object.assign(suggestion.tabs[0]!.documentTab.body.content[1]!.paragraph!.elements[0]!, { suggestedInsertionIds: ['suggestion'] })
    expect(() => readEditableDocsTab(suggestion, copyId, tabId)).toThrow()
    const unsupported = structuredClone(doc)
    Object.assign(unsupported.tabs[0]!.documentTab.body.content[1]!.paragraph!.elements[0]!, { inlineObjectElement: { inlineObjectId: 'x' } })
    expect(() => readEditableDocsTab(unsupported, copyId, tabId)).toThrow()
    expect(element.textRun.content).toBe('Hola\n')
  })
})


const owner = { id: 'owner123', type: 'user', role: 'owner' }
const editArgs = { document_id: sourceId, destination_title: title, tab_id: tabId, text: append }
const source = { id: sourceId, name: 'Original', mimeType: docsMime, trashed: false, capabilities: { canCopy: true } }
const root = { id: rootId, mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, trashed: false }
const copy = { id: copyId, name: title, mimeType: docsMime, ownedByMe: true, trashed: false, parents: [rootId] }
async function workflow(approval: 'allowed-once' | 'rejected' | undefined, fault?: 'shared-root' | 'shared-copy' | 'copy-timeout' | 'write-timeout' | 'wrong-readback' | 'wrong-copy-id' | 'other-owner' | 'wrong-tab' | 'different-source-text' | 'wrong-receipt' | 'shared-after-write' | 'malformed-source-response') {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  let wrote = false
  const request = vi.fn(async (r: GoogleApiRequest) => {
    const path = r.path.split('?')[0]
    const response = (body: unknown) => ({ status: 200, ok: true, body: JSON.stringify(body) })
    if (path === 'files/' + sourceId) return response(fault === 'malformed-source-response' ? 'not-metadata' : source)
    if (path === 'files/root') return response(root)
    if (path === 'files/' + rootId + '/permissions') return response({ permissions: fault === 'shared-root' ? [owner, { id: 'other', type: 'anyone', role: 'reader' }] : [owner] })
    if (path === 'documents/' + sourceId) return response(document('Hola\n', sourceId))
    if (path === 'files/' + sourceId + '/copy') {
      if (fault === 'copy-timeout') throw Error('socket timeout')
      return response(fault === 'wrong-copy-id' ? { ...copy, id: sourceId } : copy)
    }
    if (path === 'files/' + copyId) return response(copy)
    if (path === 'files/' + copyId + '/permissions') return response({ permissions: fault === 'shared-copy' || (fault === 'shared-after-write' && wrote) ? [owner, { id: 'other', type: 'anyone', role: 'reader' }] : fault === 'other-owner' ? [{ ...owner, id: 'otherOwner' }] : [owner] })
    if (path === 'documents/' + copyId) return response(document(wrote ? (fault === 'wrong-readback' ? 'wrong\n' : 'Hola' + append + '\n') : (fault === 'different-source-text' ? 'Otra\n' : 'Hola\n'), copyId, wrote ? 'rev-2' : 'rev-1', fault === 'wrong-tab' ? 't.other' : tabId))
    if (path === 'documents/' + copyId + ':batchUpdate') {
      wrote = true
      if (fault === 'write-timeout') throw Error('socket timeout')
      return response({ documentId: fault === 'wrong-receipt' ? sourceId : copyId, replies: [{}], writeControl: { requiredRevisionId: 'rev-2' } })
    }
    throw Error('Unexpected synthetic request: ' + r.path)
  })
  const transaction = vi.fn(async (_services: string[], action: (r: typeof request) => Promise<unknown>) => action(request))
  const ask = vi.fn(async (_request: { reason?: string }) => approval)
  const fallback = vi.fn(async () => { throw Error('unexpected fallback') })
  ctx.provide('googleApi', { nativeWorkspaceTransaction: transaction, request: fallback } as never)
  if (approval !== undefined) ctx.provide('approval', { request: ask } as never)
  apply(ctx)
  const execute = (args: unknown = editArgs) => ctx.tools.execute({ name: 'google_docs_copy_append', arguments: args,
    callId: 'qa-native-edit' as never, signal: new AbortController().signal, agent: { ctx, session:{ header:{} } } as never })
  return { ctx, request, transaction, ask, fallback, execute }
}

function textBody(request: GoogleApiRequest | undefined): string {
  if (typeof request?.body !== 'string') throw Error('Expected the exact JSON request body.')
  return request.body
}
describe('native Docs copy-first tool integration', () => {
  it('requests exact approval then edits and verifies only the new private copy', async () => {
    const h = await workflow('allowed-once')
    try {
      const result = await h.execute()
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(h.ask).toHaveBeenCalledOnce()
      for (const part of Object.values(editArgs)) expect(h.ask.mock.calls[0]?.[0].reason).toContain(part)
      expect(h.transaction).toHaveBeenCalledOnce(); expect(h.fallback).not.toHaveBeenCalled()
      const mutations = h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'POST')
      expect(mutations).toHaveLength(2)
      expect(mutations[0]?.path).toContain('files/' + sourceId + '/copy?')
      expect(new URLSearchParams(mutations[0]?.path.split('?')[1]).get('ignoreDefaultVisibility')).toBe('true')
      expect(JSON.parse(textBody(mutations[0]))).toEqual({ name:title, parents:[rootId] })
      expect(mutations[1]?.path).toBe('documents/' + copyId + ':batchUpdate')
      expect(JSON.parse(textBody(mutations[1]))).toEqual(buildDocsAppendRequest({ tabId, revision:'rev-1', text:'Hola\n' },append))
      expect(result.value).toMatchObject({ ok:true,data:{ sourceId,copyId,title,tabId,verified:true } })
      expect(JSON.stringify(result.value)).not.toContain('Hola')
    } finally { await h.ctx.fiber.dispose() }
  })
  it('reviews and sends the same explicit new-paragraph append in the private copy', async () => {
    const h = await workflow('allowed-once')
    try {
      const result = await h.execute({ ...editArgs, text: append.slice(1), placement: 'new-paragraph' })
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(h.ask.mock.calls[0]?.[0].reason).toContain('p\u00e1rrafo nuevo')
      expect(h.ask.mock.calls[0]?.[0].reason).toContain(append)
      const mutations = h.request.mock.calls.map(c => c[0]).filter(r => r.method === 'POST')
      expect(mutations).toHaveLength(2)
      expect(JSON.parse(textBody(mutations[1]))).toEqual({
        writeControl: { requiredRevisionId: 'rev-1' },
        requests: [{ insertText: { endOfSegmentLocation: { tabId: 't.0' }, text: append } }],
      })
      expect(result.value).toMatchObject({ ok: true, data: { sourceId, copyId, verified: true } })
    } finally { await h.ctx.fiber.dispose() }
  })
  it('rejects an invalid source before the approval dialog and presents only safe scope metadata', async () => {
    const h = await workflow('allowed-once')
    try {
      const result = await h.execute({ ...editArgs, document_id: 'https://evil.invalid/not-a-doc' })
      expect(result.isError).toBe(true)
      expect(h.ask).not.toHaveBeenCalled()
      expect(h.transaction).not.toHaveBeenCalled()
      const card = h.ctx.tools.get('google_docs_copy_append')?.presentCall?.(editArgs)
      expect(card).toMatchObject({ card: 'generic', kind: 'execute', rawInput: { document: sourceId, title, tab: tabId } })
      expect(JSON.stringify(card)).not.toContain(append)
    } finally { await h.ctx.fiber.dispose() }
  })
  it.each(['rejected', undefined] as const)('does not even start the native transaction when approval is %s', async (approval) => {
    const h=await workflow(approval)
    try {
      expect((await h.execute()).isError).toBe(true)
      expect(h.transaction).not.toHaveBeenCalled()
      expect(h.request).not.toHaveBeenCalled()
    }
    finally {await h.ctx.fiber.dispose()}
  })
  it.each([['shared-root',0],['shared-copy',1],['copy-timeout',1],['write-timeout',2],['wrong-readback',2],['wrong-copy-id',1],['other-owner',1],['wrong-tab',1],['different-source-text',1],['wrong-receipt',2],['shared-after-write',2],['malformed-source-response',0]] as const)('does not proceed or replay unsafe/ambiguous operation: %s', async (fault,n) => {
    const h=await workflow('allowed-once',fault)
    try {
      const result=await h.execute()
      expect(result.isError).toBe(true)
      expect(h.request.mock.calls.map(c=>c[0]).filter(r=>r.method==='POST')).toHaveLength(n)
      expect(h.fallback).not.toHaveBeenCalled()
      if(n>0) expect(JSON.stringify(result.content)).toMatch(/confirm|verifi|copy|copia/iu)
    } finally {await h.ctx.fiber.dispose()}
  })
})
