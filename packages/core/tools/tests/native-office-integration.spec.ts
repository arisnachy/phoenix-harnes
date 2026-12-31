import { createHash } from 'node:crypto'
import { Context } from '@phoenix-ai/cordis'
import { AttachmentId, exportXlsx, projectFileContent, type FileAttachmentRef } from '@phoenix-ai/dsh-attachment'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { describe, expect, it, vi } from 'vitest'
import ToolRuntime from '../src/index.ts'
import { installOfficeTools } from '../../../llm/llm-pi-ai/src/office-tools.ts'

async function setup() {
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
  installOfficeTools(ctx)
  let seq = 0
  const run = (name: string, args: unknown, events: unknown[] = []) => ctx.tools.execute({
    name, arguments: args, callId: ('office-' + ++seq) as never, signal: new AbortController().signal,
    agent: { ctx, session: { header: {}, events }, options: { provider: 'synthetic-any-provider' } } as never,
  })
  return { ctx, run, files, saveFile, readFile }
}

describe('native Office tools through the real tool registry', () => {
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
