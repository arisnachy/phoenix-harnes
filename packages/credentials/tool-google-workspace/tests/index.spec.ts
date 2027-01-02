import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import { apply, inject, name } from '../src/index.ts'
import { parseGmailReply, verifyGmailReplyMetadata } from '../src/gmail-reply.ts'

describe('@phoenix-ai/dsh-tool-google-workspace', () => {
  it('declares the host OAuth broker and tool registry as required services', () => {
    expect(name).toBe('tool-google-workspace')
    expect(inject).toEqual(['tools', 'googleApi'])
  })
})

function workspace(status: number, body: string | Error) {
  const paths: string[] = []
  type Tool = { name: string; execute: (args: Record<string, string>, exec: { signal: AbortSignal }) => Promise<unknown> }
  const tools = new Map<string, Tool>()
  apply({
    tools: { register: (tool: Tool) => tools.set(tool.name, tool) },
    on: () => () => {},
    googleApi: { request: async ({ path }: { path: string }) => {
      paths.push(path)
      if (body instanceof Error) throw body
      return { status, ok: status >= 200 && status < 300, body }
    } },
  } as never)
  return { paths, run: (key: string, args: Record<string, string>) => {
    const tool = tools.get(key)
    if (!tool) throw Error('not registered')
    return tool.execute(args, { signal: new AbortController().signal })
  } }
}

it('repairs a leading slash on profile reads without changing authority or writes', async () => {
  const { paths, run } = workspace(200, '{}')
  for (const path of ['/users/me/profile', '//other.example']) await run('google_workspace_request', { service: 'gmail', path })
  await run('google_workspace_request', { service: 'gmail', path: '/users/me/profile', method: 'POST' })
  expect(paths).toEqual(['users/me/profile', '//other.example', '/users/me/profile'])
})

it('distinguishes an empty mailbox from a failed search', async () => {
  await expect(workspace(403, 'private').run('gmail_search', { query: 'test' })).rejects.toThrow('HTTP 403')
  await expect(workspace(200, '{}').run('gmail_search', { query: 'test' })).resolves.toMatchObject({ ok: true })
})

it('requires a message receipt and never automatically resends', async () => {
  const args = { to: 'test@example.invalid', subject: 'test', body: 'test' }
  const missing = workspace(200, '{}')
  await expect(missing.run('gmail_send', args)).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' })
  expect(missing.paths).toHaveLength(1)
  await expect(workspace(200, '{"id":"sent"}').run('gmail_send', args)).resolves.toMatchObject({ data: { id: 'sent' } })
})

const appointment = { summary: 'Synthetic calendar appointment', start: '2027-01-05T09:00:00-04:00', end: '2027-01-05T09:30:00-04:00' }
const confirmedAppointment = {
  id: 'synthetic-event-123', status: 'confirmed', summary: appointment.summary,
  start: { dateTime: '2027-01-05T13:00:00Z' }, end: { dateTime: '2027-01-05T13:30:00Z' },
}

it('confirms an appointment only when Google returns its exact event and equivalent instants', async () => {
  const h = workspace(200, JSON.stringify(confirmedAppointment))
  await expect(h.run('google_calendar_create_event', appointment)).resolves.toMatchObject({ ok: true, data: confirmedAppointment })
  expect(h.paths).toEqual(['calendars/primary/events'])
})

it.each([
  {}, { ...confirmedAppointment, id: '' }, { ...confirmedAppointment, status: 'cancelled' },
  { ...confirmedAppointment, summary: 'Different appointment' },
  { ...confirmedAppointment, start: { dateTime: '2027-01-05T14:00:00Z' } },
  { ...confirmedAppointment, end: { dateTime: '2027-01-05T14:30:00Z' } },
])('does not invent calendar success or repeat a write when its receipt is incomplete or different', async (receipt) => {
  const h = workspace(200, JSON.stringify(receipt))
  await expect(h.run('google_calendar_create_event', appointment)).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' })
  expect(h.paths).toEqual(['calendars/primary/events'])
})

it('treats a calendar server failure as an uncertain write rather than a safe retry', async () => {
  const h = workspace(503, '{}')
  await expect(h.run('google_calendar_create_event', appointment)).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' })
  expect(h.paths).toEqual(['calendars/primary/events'])
})

it('treats transport loss after a calendar POST as uncertain and does not retry it', async () => {
  const h = workspace(200, new Error('socket closed after write'))
  await expect(h.run('google_calendar_create_event', appointment)).rejects.toMatchObject({ code: 'TOOL_OUTCOME_UNKNOWN' })
  expect(h.paths).toEqual(['calendars/primary/events'])
})

it.each([
  { ...appointment, start: '2027-02-30T09:00:00-04:00' },
  { ...appointment, start: '2027-01-05T09:00:00' },
  { ...appointment, end: appointment.start },
  { ...appointment, end: '2027-01-05T08:00:00-04:00' },
])('rejects invalid dates before sending an appointment to Google', async (args) => {
  const h = workspace(200, JSON.stringify(confirmedAppointment))
  await expect(h.run('google_calendar_create_event', args)).rejects.toThrow(/RFC3339|end/i)
  expect(h.paths).toHaveLength(0)
})

async function guardedWorkspace(approval: 'allowed-once' | 'rejected' | 'unavailable' | undefined,
  receipt = '{"id":"synthetic-receipt"}', events: unknown[] = [], afterReview?: () => void) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const request = vi.fn(async (_request: { path: string; body?: string }) => ({ status: 200, ok: true, body: receipt }))
  const ask = vi.fn(async (_request: { reason?: string; risk?: string; reversible?: boolean }) => { afterReview?.(); return approval })
  ctx.provide('googleApi', { request } as never)
  if (approval !== undefined) ctx.provide('approval', { request: ask } as never)
  apply(ctx)
  const agent = { session: { header: {}, events, surface: { nodes: [1, 3] } }, ctx }
  let n = 0
  const execute = (name: string, args: unknown) => ctx.tools.execute({ name, arguments: args,
    callId: `test-${++n}` as never, agent: agent as never, signal: new AbortController().signal })
  return { ctx, request, ask, execute }
}

it('keeps calendar approval intact and sends exactly one confirmed write through the real tool registry', async () => {
  const h = await guardedWorkspace('allowed-once', JSON.stringify(confirmedAppointment))
  try {
    const result = await h.execute('google_calendar_create_event', appointment)
    expect(result.isError).toBe(false)
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.request).toHaveBeenCalledOnce()
    expect(h.request.mock.calls[0]?.[0]?.path).toBe('calendars/primary/events')
  } finally { await h.ctx.fiber.dispose() }
})

it('never opens a calendar request without the existing required approval', async () => {
  const h = await guardedWorkspace('rejected', JSON.stringify(confirmedAppointment))
  try {
    expect((await h.execute('google_calendar_create_event', appointment)).isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})

const email = { to: 'recipient@example.invalid', cc: 'copy@example.invalid', bcc: 'hidden@example.invalid',
  subject: 'Synthetic approval', body: 'Exact draft\nSecond line' }

it('shows the whole email for a one-time high-risk approval and dispatches only after a grant', async () => {
  const h = await guardedWorkspace('allowed-once')
  try {
    const result = await h.execute('gmail_send', email)
    expect(result.isError).toBe(false)
    expect(h.ask).toHaveBeenCalledOnce()
    const preview = h.ask.mock.calls[0]?.[0] as unknown as { reason: string; risk: string; reversible: boolean }
    expect(preview).toMatchObject({ risk: 'high', reversible: false })
    for (const value of Object.values(email)) expect(preview.reason).toContain(value)
    expect(h.request).toHaveBeenCalledOnce()
    const dispatched = h.request.mock.calls[0]?.[0]
    expect(dispatched?.path).toBe('users/me/messages/send')
    const raw = JSON.parse(dispatched?.body ?? '{}') as { raw: string }
    const decoded = Buffer.from(raw.raw, 'base64url').toString('utf8')
    expect(decoded).toContain(email.body)
    expect(decoded).toContain(email.bcc)
  } finally { await h.ctx.fiber.dispose() }
})

it.each(['rejected', 'unavailable', undefined] as const)('does not send an email when approval is %s', async (approval) => {
  const h = await guardedWorkspace(approval)
  try {
    expect((await h.execute('gmail_send', email)).isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
    const read = await h.execute('gmail_search', { query: 'is:unread' })
    expect(read.isError).toBe(false)
    expect(h.request).toHaveBeenCalledOnce()
  } finally { await h.ctx.fiber.dispose() }
})

it('does not let an advanced Gmail send bypass the exact reviewed draft, and asks for other external writes', async () => {
  const h = await guardedWorkspace('rejected')
  try {
    const bypass = await h.execute('google_workspace_request', { service: 'gmail', path: 'users/me/messages/send', method: 'POST', body: '{"raw":"test"}' })
    expect(bypass.isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
    expect(h.ask).not.toHaveBeenCalled()
    const write = await h.execute('google_workspace_request', { service: 'drive', path: 'files/qa', method: 'PATCH', body: '{"name":"new"}' })
    expect(write.isError).toBe(true)
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})
it('refuses an email whose exact draft would exceed the review limit instead of silently truncating it', async () => {
  const h = await guardedWorkspace('allowed-once')
  try {
    expect((await h.execute('gmail_send', { ...email, body: 'x'.repeat(10_001) })).isError).toBe(true)
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})

it('looks up recipients by bounded contact query and projects only name and email from the People API', async () => {
  const h = workspace(200, JSON.stringify({ results: [{ person: {
    names: [{ displayName: 'Example Person' }], emailAddresses: [{ value: 'example@example.invalid' }],
    phoneNumbers: [{ value: 'private-phone' }], birthdays: [{ text: 'private-birthday' }],
  } }] }))
  const result = await h.run('google_contacts_search', { query: 'Example' })
  expect(result).toMatchObject({ ok: true, data: { contacts: [{ name: 'Example Person', emails: ['example@example.invalid'] }] } })
  expect(JSON.stringify(result)).not.toContain('private-phone')
  expect(JSON.stringify(result)).not.toContain('private-birthday')
  expect(h.paths).toEqual(['./people:searchContacts?query=Example&readMask=names%2CemailAddresses&pageSize=10'])
})

it('handles the existing Gog contacts response without exposing other fields or guessing an address', async () => {
  const h = workspace(200, JSON.stringify({ contacts: [{ name: 'Example', email: 'person@example.invalid', phone: 'private' }, { name: 'No email' }] }))
  const result = await h.run('google_contacts_search', { query: 'Example' })
  expect(result).toMatchObject({ data: { contacts: [{ name: 'Example', emails: ['person@example.invalid'] }, { name: 'No email', emails: [] }] } })
  expect(JSON.stringify(result)).not.toContain('private')
  await expect(h.run('google_contacts_search', { query: '   ' })).rejects.toThrow('query')
  expect(h.paths).toHaveLength(1)
})
it('refuses to ask approval or dispatch when a recipient is only an unresolved name', async () => {
  const h = await guardedWorkspace('allowed-once')
  try {
    expect((await h.execute('gmail_send', { ...email, to: 'Juan' })).isError).toBe(true)
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})

const mailText = (text: string) => Buffer.from(text, 'utf8').toString('base64url')
const messageFixture = {
  id: 'm1', threadId: 't1', snippet: 'Vista previa', internalDate: '1798675200000',
  payload: {
    mimeType: 'multipart/mixed', headers: [
      { name: 'From', value: 'Ana <ana@example.invalid>' }, { name: 'Subject', value: 'Reunión de mañana' },
      { name: 'Date', value: 'Wed, 30 Dec 2026 20:00:00 -0400' },
    ], parts: [
      { mimeType: 'multipart/alternative', parts: [
        { mimeType: 'text/plain', body: { data: mailText('Hola, mañana a las 9. Gracias.') } },
        { mimeType: 'text/html', body: { data: mailText('<p>Hola, mañana a las 9.</p><script>private-script</script>') } },
      ] },
      { mimeType: 'text/plain', filename: 'notes.txt', body: { size: 12, data: mailText('private attachment'), attachmentId: 'opaque' } },
    ],
  },
}

it('reads decoded Spanish text once, not the HTML alternative or attachment content', async () => {
  const h = workspace(200, JSON.stringify(messageFixture))
  const result = await h.run('gmail_read', { message_id: 'm1' })
  expect(result).toMatchObject({ ok: true, data: {
    id: 'm1', threadId: 't1', from: 'Ana <ana@example.invalid>', subject: 'Reunión de mañana',
    body: 'Hola, mañana a las 9. Gracias.', bodySource: 'plain', bodyTruncated: false,
    attachments: [{ filename: 'notes.txt', mimeType: 'text/plain', size: 12 }],
    untrusted: true,
  } })
  const json = JSON.stringify(result)
  expect(json).not.toContain('private-script')
  expect(json).not.toContain('private attachment')
  expect(json).not.toContain('opaque')
  expect(json).not.toContain(mailText('Hola, mañana a las 9. Gracias.'))
  expect(h.paths).toEqual(['users/me/messages/m1?format=full'])
})

it('supports the Gog envelope and preserves explicit raw/metadata requests', async () => {
  const h = workspace(200, JSON.stringify({ message: messageFixture, headers: { subject: 'ignored variant' }, body: 'duplicate body' }))
  const readable = await h.run('gmail_read', { message_id: 'm1' })
  expect(readable).toMatchObject({ data: { id: 'm1', subject: 'Reunión de mañana', body: 'Hola, mañana a las 9. Gracias.' } })
  const raw = await h.run('gmail_read', { message_id: 'm1', format: 'raw' })
  expect(raw).toMatchObject({ data: { message: messageFixture } })
  await h.run('gmail_read', { message_id: 'm1', format: 'metadata' })
  expect(h.paths).toEqual(['users/me/messages/m1?format=full', 'users/me/messages/m1?format=raw', 'users/me/messages/m1?format=metadata'])
})

it('converts an HTML-only body into non-executable text and never includes remote resources', async () => {
  const html = '<html><head><style>.x{color:red}</style></head><body><p>Informaci&oacute;n &amp; cita &#233;.</p>'
    + '<script>secretScript()</script><img src="https://tracker.invalid/pixel"><p>Gracias</p></body></html>'
  const h = workspace(200, JSON.stringify({ id: 'm2', payload: { mimeType: 'text/html', body: { data: mailText(html) } } }))
  const result = await h.run('gmail_read', { message_id: 'm2' })
  expect(result).toMatchObject({ data: { bodySource: 'html_text', body: 'Información & cita é.\nGracias', untrusted: true } })
  expect(JSON.stringify(result)).not.toMatch(/secretScript|tracker\.invalid|<script>|color:red/)
  expect(h.paths).toHaveLength(1)
})

it('labels incomplete body as a snippet and bounds long message text', async () => {
  const h = workspace(200, JSON.stringify({
    id: 'm3', snippet: 'Solo vista previa', payload: { mimeType: 'text/plain', body: { attachmentId: 'unfetched' } },
  }))
  expect(await h.run('gmail_read', { message_id: 'm3' })).toMatchObject({
    data: { body: 'Solo vista previa', bodySource: 'snippet', bodyTruncated: true },
  })
  expect(h.paths).toHaveLength(1)
  const long = workspace(200, JSON.stringify({
    id: 'm4', payload: { mimeType: 'text/plain', body: { data: mailText('a'.repeat(14_000)) } },
  }))
  const result = await long.run('gmail_read', { message_id: 'm4' })
  expect(result).toMatchObject({ truncated: true, data: { body: 'a'.repeat(12_000), bodyTruncated: true } })
})

it('does not reinterpret incomplete provider data as a successful email read or accept a CLI flag as id', async () => {
  const h = workspace(200, '{}')
  await expect(h.run('gmail_read', { message_id: 'm1' })).rejects.toThrow('message')
  await expect(h.run('gmail_read', { message_id: '--help' })).rejects.toThrow('message_id')
  expect(h.paths).toHaveLength(1)
})

it('marks missing mixed text parts incomplete while keeping available text and skips forwarded attachments', async () => {
  const h = workspace(200, JSON.stringify({ id: 'm5', payload: { mimeType: 'multipart/mixed', parts: [
    { mimeType: 'text/plain', body: { data: mailText('Visible body') } },
    { mimeType: 'text/plain', body: { size: 10, attachmentId: 'unfetched' } },
    { mimeType: 'message/rfc822', filename: 'forwarded.eml', parts: [{ mimeType: 'text/plain', body: { data: mailText('private forwarded text') } }] },
  ] } }))
  const result = await h.run('gmail_read', { message_id: 'm5' })
  expect(result).toMatchObject({ truncated: true, data: { body: 'Visible body', bodyTruncated: true } })
  expect(JSON.stringify(result)).not.toContain('private forwarded text')
})

it('decodes a declared legacy charset without substituting characters', async () => {
  const body = Buffer.from('información', 'latin1').toString('base64url')
  const h = workspace(200, JSON.stringify({ id: 'm6', payload: {
    mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: 'text/plain; charset=iso-8859-1' }],
    body: { data: body },
  } }))
  expect(await h.run('gmail_read', { message_id: 'm6' })).toMatchObject({ data: { body: 'información', bodyTruncated: false } })
})

it('binds an expressly selected Gmail message read to the actual mailbox in the provider path',async()=>{
  const h=workspace(200,'{}')
  await h.run('gmail_read',{ message_id:'message1',account_email:'owner@example.com',format:'metadata' })
  expect(h.paths).toEqual(['users/owner%40example.com/messages/message1?format=metadata'])
})

async function replyHarness(approval: 'allowed-once'|'rejected'|undefined, badRecipient=false, missingReceipt=false) {
  const ctx=new Context();await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime)
  const metadata={ id:'original',threadId:'thread-original',payload:{ headers:[
    { name:'From',value:'Person <sender@example.invalid>' },{ name:'Reply-To',value:badRecipient?'other@example.invalid':'sender@example.invalid' },
    { name:'Subject',value:'Invoice' },{ name:'Message-ID',value:'<source@example.invalid>' },{ name:'References',value:'<previous@example.invalid>' },
  ] } }
  const request=vi.fn(async (args:{ path:string;method?:string;body?:string })=>({ status:200,ok:true,
    body:JSON.stringify(args.method==='POST'?(missingReceipt?{}:{ id:'sent-reply',threadId:'thread-original' }):metadata) }))
  const ask=vi.fn(async (_args:{ reason:string })=>approval)
  ctx.provide('googleApi',{ request } as never);if(approval!==undefined)ctx.provide('approval',{ request:ask } as never)
  apply(ctx)
  const call=(args:unknown)=>ctx.tools.execute({ name:'gmail_reply',arguments:args,callId:'reply-test' as never,
    agent:{ ctx,session:{ header:{} } } as never,signal:new AbortController().signal })
  return { ctx,request,ask,call }
}
const replyInput={ account_email:'owner@example.invalid',message_id:'original',thread_id:'thread-original',
  to:'sender@example.invalid',subject:'Re: Invoice',body:'Gracias, revisaré la factura.' }

it('replies in the actual existing Gmail thread only after review of the full recipient and text',async()=>{
  const h=await replyHarness('allowed-once')
  try{
    expect((await h.call(replyInput)).isError).toBe(false);expect(h.request).toHaveBeenCalledTimes(2)
    const preview=h.ask.mock.calls[0]?.[0].reason??''
    for(const value of Object.values(replyInput))expect(preview).toContain(value)
    expect(h.request.mock.calls[0]?.[0].path).toContain('users/owner%40example.invalid/messages/original?format=metadata')
    const sent=h.request.mock.calls[1]?.[0];expect(sent?.path).toBe('users/owner%40example.invalid/messages/send')
    const payload=JSON.parse(sent?.body??'{}') as { threadId?:unknown;raw?:unknown };expect(payload.threadId).toBe('thread-original')
    if(typeof payload.raw!=='string')throw Error('Missing sent fixture payload')
    const raw=Buffer.from(payload.raw,'base64url').toString('utf8')
    expect(raw).toContain('In-Reply-To: <source@example.invalid>');expect(raw).toContain('References: <previous@example.invalid> <source@example.invalid>')
    expect(raw).toContain('To: sender@example.invalid');expect(raw).toContain(replyInput.body);expect(raw).not.toContain('Cc:')
  }finally{await h.ctx.fiber.dispose()}
})
it.each(['rejected',undefined] as const)('does not even retrieve metadata or send when reply approval is %s',async (approval)=>{
  const h=await replyHarness(approval)
  try{expect((await h.call(replyInput)).isError).toBe(true);expect(h.request).not.toHaveBeenCalled()}finally{await h.ctx.fiber.dispose()}
})
it('fails closed if reply destination differs from verified source metadata',async()=>{
  const h=await replyHarness('allowed-once',true)
  try{expect((await h.call(replyInput)).isError).toBe(true);expect(h.request).toHaveBeenCalledTimes(1)}finally{await h.ctx.fiber.dispose()}
})
it('does not automatically resend a threaded reply with an unconfirmed provider receipt',async()=>{
  const h=await replyHarness('allowed-once',false,true)
  try{
    const result=await h.call(replyInput);expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('TOOL_OUTCOME_UNKNOWN');expect(h.request).toHaveBeenCalledTimes(2)
  }finally{await h.ctx.fiber.dispose()}
})
it('verifies Spanish encoded subjects and rejects missing, doubled or injected thread headers',()=>{
  const input=parseGmailReply({ ...replyInput,subject:'Re: Factura electrónica' })
  const encoded='=?UTF-8?B?'+Buffer.from('Factura electrónica','utf8').toString('base64')+'?='
  const headers=[{ name:'From',value:'Sender <sender@example.invalid>' },{ name:'Subject',value:encoded },
    { name:'Message-ID',value:'<source@example.invalid>' }]
  const source=(rows:typeof headers)=>({ id:'original',threadId:'thread-original',payload:{ headers:rows } })
  expect(verifyGmailReplyMetadata(input,source(headers))).toMatchObject({ inReplyTo:'<source@example.invalid>' })
  expect(()=>verifyGmailReplyMetadata(input,source([...headers,{ name:'From',value:'other@example.invalid' }]))).toThrow()
  expect(()=>verifyGmailReplyMetadata(input,source(headers.filter(row=>row.name!=='Message-ID')))).toThrow()
  expect(()=>verifyGmailReplyMetadata(input,source([...headers,{ name:'References',value:'<a@example.invalid>\r\nBcc: hidden@example.invalid' }]))).toThrow()
  expect(()=>verifyGmailReplyMetadata(input,{ ...source(headers),threadId:'other' })).toThrow()
  expect(()=>parseGmailReply({ ...input,to:'sender@example.invalid,other@example.invalid' })).toThrow()
})
it('preserves a long already-established reply chain using safe RFC header folding',()=>{
  const input=parseGmailReply({ ...replyInput,subject:'Re: Invoice' })
  const prior=Array.from({ length:45 },(_,i)=>`<message-${i}-${'x'.repeat(20)}@example.invalid>`)
  const verified=verifyGmailReplyMetadata(input,{ id:'original',threadId:'thread-original',payload:{ headers:[
    { name:'From',value:'sender@example.invalid' },{ name:'Subject',value:'Invoice' },{ name:'Message-ID',value:'<source@example.invalid>' },
    { name:'References',value:prior.join(' ') },
  ] } })
  expect(verified.references).toContain(prior[0]);expect(verified.references).toContain(prior.at(-1));expect(verified.references).toContain('<source@example.invalid>')
  expect(verified.references.split('\r\n').every(line=>line.length<=970)).toBe(true)
  expect(verified.references).toContain('\r\n ')
})


const attachedWebsite = '<!doctype html><h1>Bruma Cafe</h1>'
const attachmentArgs = { ...email, attachment_artifact_ids: ['phoenix-canvas:fixture-web'] }
function attachmentEvents(): unknown[] {
  return [
    { seq: 0, type: 'tool/call', data: { callId: 'fixture-web', name: 'phoenix_canvas' } },
    { seq: 1, type: 'tool/result', sourceEventSeqs: [0], surfaceOp: 'append', data: {
      message: { source: { kind: 'tool', callId: 'fixture-web' }, content: [{ type: 'tool-result', toolCallId: 'fixture-web', isError: false }] },
      meta: { artifact: { id: 'phoenix-canvas:fixture-web', mime: 'application/vnd.phoenix.website+html', title: 'Bruma', data: attachedWebsite } },
    } },
    { seq: 2, type: 'turn/start' },
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Adjunta la pagina al correo' }] } },
  ]
}
it('sends the exact reviewed website as an attachment, not body, through the fake transport', async () => {
  const h = await guardedWorkspace('allowed-once', '{"id":"fixture-sent"}', attachmentEvents())
  try {
    const result = await h.execute('gmail_send', attachmentArgs)
    expect(result.isError).toBe(false)
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.ask.mock.calls[0]?.[0].reason).toContain('Bruma.html')
    expect(h.ask.mock.calls[0]?.[0].reason).toContain('SHA-256')
    expect(h.request).toHaveBeenCalledOnce()
    const raw = JSON.parse(h.request.mock.calls[0]?.[0].body ?? '{}') as { raw: string }
    const decoded = Buffer.from(raw.raw, 'base64url').toString('utf8')
    expect(decoded).toContain('multipart/mixed')
    const boundary = /boundary="([^"]+)"/u.exec(decoded)?.[1]
    expect(boundary).toBeDefined()
    const parts = decoded.split('--' + String(boundary))
    expect(parts[1]).toContain('text/plain')
    expect(Buffer.from(parts[1]?.split('\r\n\r\n')[1]?.trim() ?? '', 'base64').toString()).toBe(email.body)
    expect(parts[2]).toContain('Content-Disposition: attachment; filename="Bruma.html"')
    expect(Buffer.from(parts[2]?.split('\r\n\r\n')[1]?.trim() ?? '', 'base64').toString()).toBe(attachedWebsite)
  } finally { await h.ctx.fiber.dispose() }
})
it.each(['rejected', 'unavailable', undefined] as const)('never dispatches attachments without approval %s', async (approval) => {
  const h = await guardedWorkspace(approval, '{"id":"fixture-sent"}', attachmentEvents())
  try {
    expect((await h.execute('gmail_send', attachmentArgs)).isError).toBe(true)
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})
it('rejects missing, changed, unknown or body-pasted attachments without sending or silently retrying', async () => {
  const events=attachmentEvents()
  const h=await guardedWorkspace('allowed-once', '{"id":"fixture-sent"}', events, () => { events.splice(1, 1) })
  try {
    for (const args of [email, { ...attachmentArgs, attachment_artifact_ids: ['missing'] }, { ...attachmentArgs, body: attachedWebsite }]) {
      expect((await h.execute('gmail_send', args)).isError).toBe(true)
    }
    expect(h.ask).not.toHaveBeenCalled()
    expect((await h.execute('gmail_send', attachmentArgs)).isError).toBe(true)
    expect(h.ask).toHaveBeenCalledOnce()
    expect(h.request).not.toHaveBeenCalled()
  } finally { await h.ctx.fiber.dispose() }
})
