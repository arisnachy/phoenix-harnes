import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { deliveryPrompt, liveDeliveryTools } from '../src/live-delivery.ts'

function fixture(events: unknown[] = []) {
  const tools = liveDeliveryTools()
  const controller = new AbortController()
  const session = { events, append: (type: string, data: unknown) => events.push({ type, data }) }
  const ctx = { agent: { session }, signal: controller.signal } as unknown as ToolRunContext
  async function call(name: string, args: Record<string, unknown>) {
    const tool = tools.find(t => t.name === name)!
    return await tool.execute(args, ctx) as { id: string; version: number; state: string }
  }
  return { call, events, controller, tools }
}
afterEach(() => { vi.useRealTimers() })

it('keeps version history across session reloads, deduplicates and isolates conversations', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'Build', minutes: 30 })
  const first = { id, version: 0, title: 'Demo', content: '<script>example</script>' }
  const receipt = await a.call('ld_publish', first)
  expect(receipt.version).toBe(1)
  const tool = a.tools.find(t => t.name === 'ld_publish')!
  expect(tool.output.presentationMeta?.(first, receipt)).toMatchObject({ artifact: { mime: 'text/plain', data: first.content } })
  const b = fixture(structuredClone(a.events))
  expect(await b.call('ld_publish', { ...first, version: 1 })).toEqual(receipt)
  expect(b.events).toHaveLength(2)
  await expect(b.call('ld_publish', first)).rejects.toThrow()
  await b.call('ld_publish', { ...first, version: 1, content: 'updated', plan: 'Revised' })
  await b.call('ld_done', { id, version: 2 })
  expect(await b.call('ld_status', { id, version: 1 })).toMatchObject({
    state: 'closed', plan: 'Revised', snapshot: { content: first.content },
  })
  await expect(b.call('ld_publish', { ...first, version: 2 })).rejects.toThrow()
  expect(await fixture().call('ld_status', { id })).toEqual({ state: 'missing' })
})
it('does not reset a budget on repeated begin or accept writes after expiry or abort', async () => {
  vi.useFakeTimers()
  const { call, controller, events } = fixture()
  const args = { plan: 'Demo', minutes: 1 }
  const result = await call('ld_begin', args)
  expect(await call('ld_begin', args)).toEqual(result)
  vi.advanceTimersByTime(60001)
  expect(await call('ld_status', {})).toMatchObject({ state: 'expired' })
  await expect(call('ld_publish', { id: result.id, version: 0, title: 'Demo', content: 'x' })).rejects.toThrow()
  controller.abort()
  await expect(call('ld_begin', args)).rejects.toThrow()
  expect(events).toHaveLength(1)
})
it('activates on explicit multilingual intent without inflating unrelated turns', () => {
  expect(deliveryPrompt({ incomingUserText: 'hola' })).toBe('')
  for (const incomingUserText of ['Entrega en vivo', 'entregas por etapas', 'Live delivery']) {
    expect(deliveryPrompt({ incomingUserText })).toContain('ld_begin')
  }
})

it('respects the user stop across a fresh process without deleting earlier versions', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'Demo', minutes: 5 })
  await a.call('ld_publish', { id, version: 0, title: 'First', content: 'one' })
  a.events.push({ type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  const b = fixture(structuredClone(a.events))
  expect(await b.call('ld_status', { id, version: 1 })).toMatchObject({ state: 'closed', snapshot: { content: 'one' } })
  await expect(b.call('ld_publish', { id, version: 1, title: 'Second', content: 'two' })).rejects.toThrow()
})
