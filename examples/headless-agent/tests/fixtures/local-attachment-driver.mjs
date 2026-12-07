/** Run one synthetic attachment turn through the real headless Loader. */
import { boot, resolveConfigPath } from '@phoenix-ai/dsh-app-boot'
import { createUserMessage } from '@phoenix-ai/dsh-llm'

const origin = 'http://127.0.0.1:17842'
const evidence = 'ATTACHMENT_REVIEWED_C7'
const requests = []
const multiple = process.argv[3] === 'multiple'
const lead = multiple ? 126 : 510
const selectedModel = 'ollama:synthetic-attachment'
const reply = (delta, stop) => ({
  id: 'attachment-replay', object: 'chat.completion.chunk', created: 0,
  model: 'phoenix-local', choices: [{ index: 0, delta, finish_reason: stop }],
})

// Never delegate to the real fetch. There is no listening server, secret,
// account, local inference runner or external address in this replay.
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init)
  const url = new URL(req.url)
  if (url.origin !== origin || req.headers.get('authorization') !== 'Bearer phoenix-local') {
    throw new Error('Attachment replay rejected unexpected provider transport.')
  }
  if (req.method === 'GET' && url.pathname === '/v1/phoenix-local/metadata') {
    return Response.json({ selectedModelId: selectedModel, contextWindow: 4096, maxTokens: 256 })
  }
  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions' || requests.length >= 3) {
    throw new Error('Attachment replay rejected unexpected request.')
  }
  const body = await req.json()
  const userText = body.messages.filter(item => item.role === 'user').map(item =>
    typeof item.content === 'string' ? item.content : item.content.map(block => block.text ?? '').join('\n'),
  ).join('\n')
  const cursor = /read_attachment_page\(\{"fileIndex":(\d+),"offset":(\d+)\}\)/u.exec(userText)
  const hasEvidence = body.messages.some(item => item.role === 'tool' && String(item.content).includes(evidence))
  const hasEvidenceInUser = userText.includes(evidence)
  requests.push({ cursor: cursor?.[0] ?? null, hasEvidence, hasEvidenceInUser })
  const call = cursor !== null && requests.length < 3
    ? { name: 'read_attachment_page', arguments: { fileIndex: Number(cursor[1]), offset: Number(cursor[2]) } }
    : requests.length === 1 ? { name: 'tool_search', arguments: { query: 'read_attachment_page' } } : undefined
  const delta = call === undefined
    ? { role: 'assistant', content: hasEvidence ? evidence : 'NO_VERIFIED_ATTACHMENT' }
    : { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + requests.length, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }
  return new Response('data: ' + JSON.stringify(reply(delta, null))
    + '\n\ndata: ' + JSON.stringify(reply({}, call === undefined ? 'stop' : 'tool_calls'))
    + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

const config = process.argv[2]
if (config === undefined) throw new Error('Expected an absolute Loader config path.')
const ctx = await boot('local-attachment-replay', resolveConfigPath(config))
try {
  const [agent] = ctx.agents.roots()
  if (agent === undefined || ctx.agents.roots().length !== 1) throw new Error('Expected one root')
  const cover = await ctx.attachments.saveFile({ name: 'cover.bin', mediaType: 'application/octet-stream', data: Uint8Array.of(1, 2, 3) })
  const file = await ctx.attachments.saveFile({
    name: 'review.txt', mediaType: 'text/plain',
    data: new TextEncoder().encode('a'.repeat(lead) + '🐦' + 'b'.repeat(100) + evidence + 'b'.repeat(4800)),
  })
  const extraFiles = multiple ? await Promise.all([1, 2, 3].map(index => ctx.attachments.saveFile({
    name: 'supplement-' + index + '.txt', mediaType: 'text/plain',
    data: new TextEncoder().encode('c'.repeat(5200) + 'supplement-' + index),
  }))) : []
  // All other tools remain denied for this fixture, independently of the transcript.
  ctx.on('tools/pre-execute', async (invocation, next) =>
    invocation.name === 'tool_search' || invocation.name === 'read_attachment_page'
      ? next() : { kind: 'deny', reason: 'Not allowed in the attachment replay.' })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'file', attachment: cover }, { type: 'file', attachment: file },
    ...extraFiles.map(attachment => ({ type: 'file', attachment })),
    { type: 'text', text: 'Read the text attachment and report only its evidence marker.' },
  ] }))
  await agent.whenIdle()
  const events = agent.session.events
  const answer = events.findLast(item => item.type === 'assistant/message')?.data.message
  process.stdout.write(JSON.stringify({
    requests, provider: answer?.source.provider ?? null,
    tools: events.filter(item => item.type === 'tool/call').map(item => item.data.name),
    answer: answer?.content.filter(item => item.type === 'text').map(item => item.text).join('') ?? null,
    result: events.findLast(item => item.type === 'turn/end')?.data.reason.kind ?? null,
  }) + '\n')
} finally {
  await ctx.fiber.dispose()
}
