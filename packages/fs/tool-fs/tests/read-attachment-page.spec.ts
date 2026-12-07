import { expect, it, vi } from 'vitest'
import { AttachmentId, readTextAttachmentPage } from '@phoenix-ai/dsh-attachment'
import type { AttachmentStore } from '@phoenix-ai/dsh-attachment'
import { CallId, createAssistantMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { readCurrentLocalAttachmentPage } from '../src/read-attachment-page.ts'

const callId = CallId('fixture-call')
const data = new TextEncoder().encode('Café\nFinal de prueba')
const file = {
  type: 'file' as const,
  attachment: { attachmentId: AttachmentId('sha256:' + 'a'.repeat(64)), name: 'sample.txt', mediaType: 'text/plain', bytes: data.byteLength },
}

function execution(provider: string, state: 'active' | 'previous' | 'plugin' | 'ended' | 'wrongStep' = 'active'): ToolRunContext {
  const user = {
    type: 'user/message',
    data: createUserMessage({ content: [file], source: state === 'plugin' ? { kind: 'plugin', plugin: 'fixture' } : { kind: 'user' } }),
  }
  const events = [
    ...(state === 'previous' ? [user] : []),
    { type: 'turn/start', data: { turn: 2 } },
    ...(state !== 'previous' ? [user] : []),
    { type: 'step/start', data: { turn: 2, step: 1 } },
    {
      type: 'assistant/message',
      data: { turn: 2, step: 1, message: createAssistantMessage({
        content: [{ type: 'tool-call', id: callId, name: 'read_attachment_page', arguments: '{}' }],
        source: { provider, model: 'fixture' },
      }) },
    },
    ...(state === 'ended' ? [{ type: 'turn/end', data: { turn: 2 } }] : []),
    ...(state === 'wrongStep' ? [{ type: 'step/start', data: { turn: 2, step: 2 } }] : []),
  ]
  return { callId, rootCallId: callId, agent: { session: { events } }, signal: new AbortController().signal } as unknown as ToolRunContext
}

it('reads only the selected local turn attachment and returns the exact next cursor', async () => {
  const readFileTextPage = vi.fn(async (_ref: typeof file.attachment, start: number, max: number) =>
    readTextAttachmentPage(file.attachment, data, start, max))
  const store = { readFileTextPage } as unknown as AttachmentStore
  const current = execution('phoenix-local')
  const page = await readCurrentLocalAttachmentPage(store, current, { fileIndex: 1, offset: 0, maxBytes: 6 })
  expect(page).toMatchObject({ fileIndex: 1, text: 'Café\n', startByte: 0, endByte: 6, nextByte: 6, totalBytes: data.length })
  expect(readFileTextPage).toHaveBeenCalledExactlyOnceWith(file.attachment, 0, 6, current.signal)
  const remainder = await readCurrentLocalAttachmentPage(store, current, { fileIndex: 1, offset: 6, maxBytes: 256 })
  expect(remainder).toMatchObject({ text: 'Final de prueba', startByte: 6, endByte: data.length, nextByte: null })
})

it('refuses cloud, old turns, injected files, ended turns, mismatched steps and unknown indexes before reading', async () => {
  const readFileTextPage = vi.fn()
  const store = { readFileTextPage } as unknown as AttachmentStore
  await expect(readCurrentLocalAttachmentPage(store, execution('cloud'), { fileIndex: 1 })).rejects.toThrow()
  for (const state of ['previous', 'plugin', 'ended', 'wrongStep'] as const) {
    await expect(readCurrentLocalAttachmentPage(store, execution('phoenix-local', state), { fileIndex: 1 })).rejects.toThrow()
  }
  await expect(readCurrentLocalAttachmentPage(store, execution('phoenix-local'), { fileIndex: 2 })).rejects.toThrow()
  await expect(readCurrentLocalAttachmentPage(store, execution('phoenix-local'), { fileIndex: 1, maxBytes: 16_385 })).rejects.toThrow()
  expect(readFileTextPage).not.toHaveBeenCalled()
})

it('does not release a page when cancellation occurs during the store read', async () => {
  const controller = new AbortController()
  const exec = { ...execution('phoenix-local'), signal: controller.signal }
  const readFileTextPage = vi.fn(async () => {
    controller.abort(new Error('Local turn cancelled'))
    return readTextAttachmentPage(file.attachment, data, 0, 2_048)
  })
  await expect(readCurrentLocalAttachmentPage({ readFileTextPage }, exec, { fileIndex: 1 })).rejects.toThrow('Local turn cancelled')
  expect(readFileTextPage).toHaveBeenCalledExactlyOnceWith(file.attachment, 0, 2_048, controller.signal)
})

it('does not release a page after the local step has ended during verification', async () => {
  const exec = execution('phoenix-local')
  const readFileTextPage = vi.fn(async () => {
    const events = exec.agent?.session.events as unknown as { type: string; data: unknown }[]
    events.push({ type: 'turn/end', data: { turn: 2 } })
    return readTextAttachmentPage(file.attachment, data, 0, 2_048)
  })
  await expect(readCurrentLocalAttachmentPage({ readFileTextPage }, exec, { fileIndex: 1 })).rejects.toThrow()
})


it('rejects a mismatched page and a cursor that does not advance', async () => {
  const page = readTextAttachmentPage(file.attachment, data, 0, 4)
  for (const invalid of [
    { ...page, text: page.text + 'unexpected extra content' },
    { ...page, text: '', endByte: 0, nextByte: 0 },
  ]) {
    const readFileTextPage = vi.fn(async () => invalid)
    await expect(readCurrentLocalAttachmentPage({ readFileTextPage }, execution('phoenix-local'), {
      fileIndex: 1, offset: 0, maxBytes: 4,
    })).rejects.toThrow(/could not be verified/u)
  }
})
