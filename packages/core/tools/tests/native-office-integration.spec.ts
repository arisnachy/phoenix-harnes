import { createHash } from 'node:crypto'
import { Context } from '@phoenix-ai/cordis'
import { AttachmentId, exportXlsx, projectFileContent, type FileAttachmentRef } from '@phoenix-ai/dsh-attachment'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { describe, expect, it, vi } from 'vitest'
import ToolRuntime from '../src/index.ts'
import { installOfficeTools } from '../../../llm/llm-pi-ai/src/office-tools.ts'
import { localOneNoteBackend, hasOneNoteSignature } from '../../../llm/llm-pi-ai/src/onenote-local.ts'

type NoteResult = { data: Buffer; sha256: string; verified: boolean }
type NoteAppendResult = NoteResult & {
  sourceSha256: string
  oldPageCount: number
  newPageCount: number
  oldTextPreserved: boolean
  newTextVerified: boolean
}
type NoteBackend = {
  create(input: { title: string; body: string }, signal: AbortSignal): Promise<NoteResult>
  append?: (input: { data: Buffer; sourceSha256: string; title: string; body: string }, signal: AbortSignal) => Promise<NoteAppendResult>
}
async function setup(oneNote?: NoteBackend | null) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const files = new Map<string, { ref: FileAttachmentRef; data: Buffer }>()
  const saveFile = vi.fn(async (input: { data: Uint8Array; name: string; mediaType: string }) => {
    const data = Buffer.from(input.data)
    const ref = { attachmentId: AttachmentId('sha256:' + createHash('sha256').update(data).digest('hex')),
      bytes: data.length, name: input.name, mediaType: input.mediaType }
    files.set(ref.attachmentId, { ref, data })
    return ref
  })
  const readFile = vi.fn(async (ref: FileAttachmentRef) => {
    const stored = files.get(ref.attachmentId)
    if (!stored) throw new Error('missing fixture file')
    return stored
  })
  ctx.provide('attachments', { saveFile, readFile } as never)
  installOfficeTools(ctx, { oneNote: oneNote ?? null })
  let seq = 0
  const run = (name: string, args: unknown, events: unknown[] = []) => ctx.tools.execute({
    name, arguments: args, callId: ('office-' + String(++seq)) as never, signal: new AbortController().signal,
    agent: { ctx, session: { header: {}, events }, options: { provider: 'synthetic-any-provider' } } as never,
  })
  return { ctx, run, files, saveFile, readFile }
}

describe('native Office tools through the real tool registry', () => {
  it.runIf(process.platform === 'win32' && process.env.PHOENIX_TEST_ONENOTE === '1')('uses actual installed Microsoft OneNote to verify and deliver a synthetic editable section', async () => {
    const backend = localOneNoteBackend()
    if (!backend) throw Error('The opt-in real test requires local OneNote Desktop')
    const h = await setup(backend)
    try {
      const result = await h.run('phoenix_onenote_create', { name: 'Nota QA', title: 'Agenda local & notas',
        body: 'Prueba sintética <tag>& ]]>\n\n• Segunda línea en español.' })
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      const file = result.content.find(block => block.type === 'file')
      if (file?.type !== 'file') throw Error('Missing real section attachment')
      const stored = h.files.get(file.attachment.attachmentId)
      if (!stored) throw Error('Missing real section bytes')
      expect(hasOneNoteSignature(stored.data)).toBe(true)
      expect(result.value).toMatchObject({ receipt: { readable: true, format: 'one', sha256: createHash('sha256').update(stored.data).digest('hex') } })
    } finally { await h.ctx.fiber.dispose() }
  }, 45_000)
  it('creates a verified native OneNote section only through the local backend, using literal content', async () => {
    const data = Buffer.alloc(2048)
    Buffer.from('e4525c7b8cd8a74daeb15378d02996d3', 'hex').copy(data)
    const sha256 = createHash('sha256').update(data).digest('hex')
    const create = vi.fn(async () => ({ data, sha256, verified: true }))
    const h = await setup({ create })
    try {
      const body = 'Nota literal <tag>& ]]>\nSegunda línea'
      const result = await h.run('phoenix_onenote_create', { name: 'Mi nota', title: 'Agenda', body })
      expect(result.isError).toBe(false)
      expect(create).toHaveBeenCalledWith({ title: 'Agenda', body }, expect.any(AbortSignal))
      const file = result.content.find(block => block.type === 'file')
      if (file?.type !== 'file') throw Error('missing local section attachment')
      expect(file.attachment.name).toBe('Mi nota.one')
      expect(file.attachment.mediaType).toBe('application/onenote')
      expect(h.files.get(file.attachment.attachmentId)?.data.equals(data)).toBe(true)
      expect(result.value).toMatchObject({ receipt: { format: 'one', readable: true, sha256 } })
      expect((await h.run('phoenix_onenote_create', { name: '../private', title: 'Agenda', body })).isError).toBe(true)
      expect(create).toHaveBeenCalledOnce()
    } finally { await h.ctx.fiber.dispose() }
  })

  it('cannot offer OneNote without a local backend and never delivers unverified bytes', async () => {
    const unavailable = await setup(null)
    try {
      expect(unavailable.ctx.tools.schemas().some(item => item.name === 'phoenix_onenote_create')).toBe(false)
    } finally { await unavailable.ctx.fiber.dispose() }
    const h = await setup({ create: async () => ({ data: Buffer.alloc(2048), sha256: '0'.repeat(64), verified: false }) })
    try {
      expect((await h.run('phoenix_onenote_create', { title: 'Nota', body: 'Prueba' })).isError).toBe(true)
      expect(h.saveFile).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
  it.each([
    ['docx', '# Bruma Café\nResumen de ventas', 'Bruma Café'],
    ['xlsx', JSON.stringify({ columns: ['Cantidad', 'Total'], rows: [['8', '=A2*125']] }), 'B2: =A2*125 [no cached result]'],
    ['pptx', JSON.stringify({ slides: [{ title: 'Bruma Café', body: 'Ventas' }] }), 'Bruma Café'],
    ['pdf', '# Bruma Café\nInformación de ventas – RD$1,725', 'Información de ventas – RD$1,725'],
    ['txt', 'Nota de trabajo', 'Nota de trabajo'],
    ['md', '# Nota de trabajo', 'Nota de trabajo'],
  ])('creates a genuine retrievable %s file and renders the attachment', async (format, content, expected) => {
    const h = await setup()
    try {
      const result = await h.run('phoenix_office_create', { format, name: 'Bruma Café', content })
      expect(result.isError).toBe(false)
      expect(h.saveFile).toHaveBeenCalledOnce()
      expect(h.readFile).toHaveBeenCalledOnce()
      const file = result.content.find(block => block.type === 'file')
      expect(file?.type).toBe('file')
      if (file?.type !== 'file') throw new Error('missing native attachment')
      const stored = h.files.get(file.attachment.attachmentId)
      expect(stored?.ref.name).toBe('Bruma Café.' + format)
      if (!stored) throw new Error('missing stored file')
      expect(projectFileContent(stored.ref, stored.data, 10_000)?.text).toContain(expected)
      expect(result.value).toMatchObject({ receipt: { readable: true, visualReviewed: false, format } })
    } finally { await h.ctx.fiber.dispose() }
  })

  it('rejects a path masquerading as a file display name and unsupported text PDF characters before saving', async () => {
    const h = await setup()
    try {
      expect((await h.run('phoenix_office_create', { format: 'docx', name: '../private', content: 'sample' })).isError).toBe(true)
      expect((await h.run('phoenix_office_create', { format: 'pdf', content: '你好' })).isError).toBe(true)
      expect(h.saveFile).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })

  it('does not turn an untrusted header or an external function into an active Excel formula', async () => {
    const h = await setup()
    try {
      const result = await h.run('phoenix_office_create', { format: 'xlsx', content: JSON.stringify({
        columns: ['=SUM(A2:A3)', 'Unsafe'], rows: [['4', '=RTD(A1)'], ['5', '=SUM(A2:A3)']],
      }) })
      expect(result.isError).toBe(true)
      expect(h.saveFile).not.toHaveBeenCalled()
      const allowed = await h.run('phoenix_office_create', { format: 'xlsx', content: JSON.stringify({
        columns: ['=SUM(A2:A3)', 'Total'], rows: [['4', '=SUM(A2:A2)']],
      }) })
      expect(allowed.isError).toBe(false)
      const file = allowed.content.find(block => block.type === 'file')
      if (file?.type !== 'file') throw new Error('missing workbook')
      const stored = h.files.get(file.attachment.attachmentId)
      if (!stored) throw new Error('missing workbook bytes')
      const text = projectFileContent(stored.ref, stored.data, 10000)?.text ?? ''
      expect(text).toContain('A1: =SUM(A2:A3)')
      expect(text).not.toContain('A1: =SUM(A2:A3) [no cached result]')
      expect(text).toContain('B2: =SUM(A2:A2) [no cached result]')
    } finally { await h.ctx.fiber.dispose() }
  })

  it('edits only selected existing cells in the current workbook, preserves formulas and returns an immutable new copy', async () => {
    const h = await setup()
    try {
      const bytes = exportXlsx(JSON.stringify({ theme:'teal',sheets:[
        { sheetName:'Ventas',columns:['Cantidad','Precio','Total'],rows:[['9','125','=A2*B2'],['4','150','=A3*B3']],
          charts:[{ type:'column',title:'Ventas',categoryColumn:2,series:[3] }] },
        { sheetName:'Resumen',columns:['Total'],rows:[['=SUM(Ventas!C2:C3)']] },
      ] }),true)
      const source=await h.saveFile({ data:bytes,name:'ventas.xlsx',mediaType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      const events=[{ type:'turn/start',data:{} },{ type:'user/message',data:{ source:{ kind:'user' },content:[{ type:'file',attachment:source }] } }]
      const result=await h.run('phoenix_office_edit_xlsx',{ attachment_name:'ventas.xlsx',name:'Ventas revisadas',edits:[{ sheet:'Ventas',cell:'A2',kind:'number',value:10 }] },events)
      expect(result.isError).toBe(false)
      const file=result.content.find(block=>block.type==='file')
      if(file?.type!=='file')throw Error('missing edited copy')
      expect(file.attachment.attachmentId).not.toBe(source.attachmentId)
      const edited=h.files.get(file.attachment.attachmentId)
      if(!edited)throw Error('missing edited bytes')
      expect(projectFileContent(edited.ref,edited.data,10000)?.text).toContain('A2: 10')
      expect(projectFileContent(edited.ref,edited.data,10000)?.text).toContain('C2: =A2*B2 [no cached result]')
      expect(h.files.get(source.attachmentId)?.data.equals(bytes)).toBe(true)
      expect(result.value).toMatchObject({ receipt:{ formulaRecalculated:false,sourceSha256:createHash('sha256').update(bytes).digest('hex'),edits:1 } })
      expect((await h.run('phoenix_office_edit_xlsx',{ attachment_name:'other.xlsx',edits:[{ sheet:'Ventas',cell:'A2',kind:'number',value:500 }] },events)).isError).toBe(true)
      expect((await h.run('phoenix_office_edit_xlsx',{ attachment_name:'ventas.xlsx',edits:[{ sheet:'Ventas',cell:'Z99',kind:'number',value:500 }] },events)).isError).toBe(true)
      expect((await h.run('phoenix_office_edit_xlsx',{ attachment_name:'ventas.xlsx',edits:[{ sheet:'Ventas',cell:'A2',kind:'formula',value:'=RTD(A1)' }] },events)).isError).toBe(true)
    } finally { await h.ctx.fiber.dispose() }
  })

  it('reads only the exact current user attachment, never an unrelated file', async () => {
    const h = await setup()
    try {
      const source = await h.saveFile({ data: Buffer.from('Nota actual'), name: 'nota.txt', mediaType: 'text/plain' })
      const events = [
        { type: 'turn/start', data: {} },
        { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file', attachment: source }] } },
      ]
      expect((await h.run('phoenix_office_read', { attachment_name: 'other.txt' }, events)).isError).toBe(true)
      expect(h.readFile).not.toHaveBeenCalled()
      const result = await h.run('phoenix_office_read', { attachment_name: 'nota.txt' }, events)
      expect(result.isError).toBe(false)
      expect(JSON.stringify(result.value)).toContain('Nota actual')
      expect(JSON.stringify(result.value)).toContain('untrusted')
      expect(h.readFile).toHaveBeenCalledOnce()
    } finally { await h.ctx.fiber.dispose() }
  })
})


describe('OneNote append-only copy through the native tool registry', () => {
  const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
  function section(mark: number) {
    const data = Buffer.alloc(2048, mark)
    Buffer.from('e4525c7b8cd8a74daeb15378d02996d3', 'hex').copy(data)
    return data
  }
  const source = section(1), edited = section(2)
  const valid = { data: edited, sha256: sha(edited), verified: true, sourceSha256: sha(source),
    oldPageCount: 1, newPageCount: 2, oldTextPreserved: true, newTextVerified: true }
  const args = { attachment_name: 'agenda.one', name: 'Agenda ampliada', title: 'Nueva pagina', body: 'Nota literal <tag> & ]]>.' }
  const current = (ref: FileAttachmentRef) => [{ type: 'turn/start', data: {} },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'file', attachment: ref }] } }]
  async function fixture(append = vi.fn(async () => valid)) {
    const create = vi.fn(async () => ({ data: source, sha256: sha(source), verified: true }))
    const h = await setup({ create, append })
    const ref = await h.saveFile({ data: source, mediaType: 'application/onenote', name: 'agenda.one' })
    h.saveFile.mockClear()
    return { ...h, append, create, ref }
  }

  it.runIf(process.platform === 'win32' && process.env.PHOENIX_TEST_ONENOTE_APPEND === '1')(
    'uses real native OneNote to append a verified page to a synthetic attached copy', async () => {
      const backend = localOneNoteBackend()
      if (!backend?.append) throw Error('The opt-in real test requires local OneNote Desktop copy support')
      const h = await setup(backend)
      try {
        const created = await h.run('phoenix_onenote_create', { name: 'Agenda QA', title: 'Pagina inicial',
          body: 'Dato ficticio de control: 8 tareas.\nSegunda linea literal.' })
        expect(created.isError, JSON.stringify(created.content)).toBe(false)
        const sourceFile = created.content.find(block => block.type === 'file')
        if (sourceFile?.type !== 'file') throw Error('Missing synthetic source section')
        const prior = h.files.get(sourceFile.attachment.attachmentId)
        if (!prior) throw Error('Missing native source bytes')
        const before = sha(prior.data)
        const result = await h.run('phoenix_onenote_append_copy', { attachment_name: sourceFile.attachment.name, name: 'Agenda QA copia',
          title: 'Pagina adicional', body: 'Nueva nota sintetica <tag>& ]]>.\nSegunda linea.' }, current(sourceFile.attachment))
        expect(result.isError, JSON.stringify(result.content)).toBe(false)
        const delivered = result.content.find(block => block.type === 'file')
        if (delivered?.type !== 'file') throw Error('Missing native appended section')
        const updated = h.files.get(delivered.attachment.attachmentId)
        if (!updated) throw Error('Missing native copy bytes')
        expect(sha(prior.data)).toBe(before)
        expect(hasOneNoteSignature(updated.data)).toBe(true)
        expect(sha(updated.data)).not.toBe(before)
        expect(result.value).toMatchObject({ receipt: { sourceSha256: before, sha256: sha(updated.data), oldPageCount: 1, newPageCount: 2,
          visualReviewed: false, readable: true } })
      } finally { await h.ctx.fiber.dispose() }
    }, 100_000)

  it('adds exactly one verified page to a different attachment without changing the original', async () => {
    const h = await fixture()
    try {
      const result = await h.run('phoenix_onenote_append_copy', args, current(h.ref))
      expect(result.isError, JSON.stringify(result.content)).toBe(false)
      expect(h.append).toHaveBeenCalledOnce()
      expect(h.append).toHaveBeenCalledWith({ data: source, sourceSha256: sha(source),
        title: args.title, body: args.body }, expect.any(AbortSignal))
      expect(h.create).not.toHaveBeenCalled()
      const file = result.content.find(block => block.type === 'file')
      if (file?.type !== 'file') throw Error('missing verified copy')
      expect(file.attachment.name).toBe('Agenda ampliada.one')
      expect(file.attachment.attachmentId).not.toBe(h.ref.attachmentId)
      expect(h.files.get(h.ref.attachmentId)?.data.equals(source)).toBe(true)
      expect(h.files.get(file.attachment.attachmentId)?.data.equals(edited)).toBe(true)
      expect(result.value).toMatchObject({ receipt: { format: 'one', sourceSha256: sha(source),
        sha256: sha(edited), oldPageCount: 1, newPageCount: 2, visualReviewed: false } })
    } finally { await h.ctx.fiber.dispose() }
  })

  it('rejects older, ambiguous and wrongly named attachments before native access', async () => {
    const h = await fixture()
    try {
      const other = await h.saveFile({ data: section(3), mediaType: 'application/onenote', name: 'agenda.one' })
      const ambiguous = [{ type: 'turn/start', data: {} }, { type: 'user/message', data: { source: { kind: 'user' },
        content: [{ type: 'file', attachment: h.ref }, { type: 'file', attachment: other }] } }]
      expect((await h.run('phoenix_onenote_append_copy', args, [...current(h.ref), { type: 'turn/start', data: {} }])).isError).toBe(true)
      expect((await h.run('phoenix_onenote_append_copy', args, ambiguous)).isError).toBe(true)
      expect((await h.run('phoenix_onenote_append_copy', { ...args, attachment_name: 'other.one' }, current(h.ref))).isError).toBe(true)
      expect(h.readFile).not.toHaveBeenCalled()
      expect(h.append).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })

  it('rejects mismatched hashes or malformed source bytes instead of running OneNote', async () => {
    const h = await fixture()
    try {
      h.files.set(h.ref.attachmentId, { ref: h.ref, data: section(4) })
      expect((await h.run('phoenix_onenote_append_copy', args, current(h.ref))).isError).toBe(true)
      const malformed = await h.saveFile({ data: Buffer.alloc(2048), mediaType: 'application/onenote', name: 'agenda.one' })
      expect((await h.run('phoenix_onenote_append_copy', args, current(malformed))).isError).toBe(true)
      expect(h.append).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })

  it.each([
    { ...valid, oldTextPreserved: false },
    { ...valid, newTextVerified: false },
    { ...valid, newPageCount: 3 },
    { ...valid, sourceSha256: '0'.repeat(64) },
    { ...valid, data: source, sha256: sha(source) },
  ])('does not deliver a section with an invalid append receipt', async (receipt) => {
    const h = await fixture(vi.fn(async () => receipt))
    try {
      expect((await h.run('phoenix_onenote_append_copy', args, current(h.ref))).isError).toBe(true)
      expect(h.append).toHaveBeenCalledOnce()
      expect(h.saveFile).not.toHaveBeenCalled()
    } finally { await h.ctx.fiber.dispose() }
  })
})
