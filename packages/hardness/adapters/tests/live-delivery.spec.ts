import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { deliveryPrompt, liveDeliveryTools } from '../src/live-delivery.ts'

function fixture(events: unknown[] = [], flush = vi.fn(async () => true)) {
  const tools = liveDeliveryTools()
  const controller = new AbortController()
  const session = { events, append: (type: string, data: unknown) => events.push({ type, data }) }
  const ctx = { agent: { session, ctx: { sessions: { flush } } }, signal: controller.signal } as unknown as ToolRunContext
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
  expect(await b.call('ld_publish', first)).toEqual(receipt)
  await expect(b.call('ld_publish', { ...first, content: 'stale conflict' })).rejects.toThrow()
  expect(b.events).toHaveLength(2)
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

it('binds only a Goal created during the current human turn to live delivery', async () => {
  const events = [
    { type: 'turn/start', data: {} },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Activa entrega en vivo para crear un informe' }] } },
    { type: 'goal/change', data: { operation: 'create', goal: { id: 'goal-a', phase: 'active' } } },
  ]
  const a = fixture(events)
  const receipt = await a.call('ld_begin', { plan: 'Informe', minutes: 20, goal_id: 'goal-a' })
  expect(receipt).toMatchObject({ goalId: 'goal-a' })
  expect(events.at(-1)).toMatchObject({ type: 'hardness/delivery', data: { goalId: 'goal-a' } })
  const unrelated = fixture([{ type: 'goal/change', data: { operation: 'create', goal: { id: 'goal-b', phase: 'active' } } }, { type: 'turn/start', data: {} }])
  await expect(unrelated.call('ld_begin', { plan: 'Informe', minutes: 20, goal_id: 'goal-b' })).rejects.toThrow()
})

it('keeps the same delivery active following a genuine steering interruption', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'First', minutes: 5 })
  await a.call('ld_publish', { id, version: 0, title: 'First', content: 'one' })
  a.events.push({ type: 'turn/end', data: { steering: true, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  const b = fixture(structuredClone(a.events))
  expect(await b.call('ld_status', { id })).toMatchObject({ state: 'active', version: 1 })
  expect(await b.call('ld_publish', { id, version: 1, title: 'Second', content: 'two', plan: 'Updated from feedback' })).toMatchObject({ version: 2 })
})

it('requires a title on the first publication but allows revisions to reuse it', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'Report', minutes: 5 })
  await expect(a.call('ld_publish', { id, version: 0, content: 'first' })).rejects.toThrow()
  await a.call('ld_publish', { id, version: 0, title: 'Report', content: 'first' })
  const revision = await a.call('ld_publish', { id, version: 1, content: 'corrected' })
  expect(revision).toMatchObject({ version: 2, title: 'Report' })
})

function visualReceipt(callId: string, value: number,
  options: { error?: boolean; mime?: string; executable?: boolean; tool?: string } = {}) {
  return [
    { type: 'tool/call', data: { callId, name: options.tool ?? 'phoenix_visualize' } },
    { type: 'tool/result', data: {
      message: { source: { kind: 'tool', callId }, content: [{ type: 'tool-result', isError: options.error ?? false }] },
      ...(options.error ? { error: { name: 'Error', code: 'FAILED' } } : {}),
      meta: { artifact: {
        id: 'phoenix-visual:' + callId, title: 'Visits', mime: options.mime ?? 'application/vnd.phoenix.visual+json',
        executable: options.executable ?? false,
        data: { visualType: 'chart', chartType: 'bar', xKey: 'month', series: [{ dataKey: 'value', label: 'Visits' }],
          data: [{ month: 'Jan', value }] },
      } },
    } },
  ]
}

it('publishes immutable chart bundles from actual same-conversation receipts and retains previous releases', async () => {
  const a = fixture(visualReceipt('chart-1', 42))
  const { id } = await a.call('ld_begin', { plan: 'Report', minutes: 5 })
  const args = { id, version: 0, title: 'Report', content: '# Report', artifact_ids: ['phoenix-visual:chart-1'] }
  const v1 = await a.call('ld_publish', args)
  expect(v1.version).toBe(1)
  const tool = a.tools.find(t => t.name === 'ld_publish')!
  const meta = tool.output.presentationMeta?.(args, v1)
  expect(meta).toMatchObject({ artifact: { mime: 'application/vnd.phoenix.delivery+json', executable: false,
    data: { document: '# Report', visuals: [{ id: 'phoenix-visual:chart-1', data: { data: [{ value: 42 }] } }] } } })
  expect(JSON.stringify(tool.output.render(args, v1))).not.toContain('"data":[{"month"')
  expect(await a.call('ld_publish', { ...args, version: 1 })).toEqual(v1)
  a.events.push(...visualReceipt('chart-2', 51))
  const v2 = await a.call('ld_publish', { ...args, version: 1, artifact_ids: ['phoenix-visual:chart-2'] })
  expect(v2.version).toBe(2)
  expect(await fixture(structuredClone(a.events)).call('ld_status', { id, version: 1 })).toMatchObject({
    snapshot: { visuals: [{ id: 'phoenix-visual:chart-1', data: { data: [{ value: 42 }] } }] },
  })
})

it('rejects missing, duplicate, failed, executable and impersonated visual references before publication', async () => {
  const a = fixture([
    ...visualReceipt('good', 42), ...visualReceipt('failed', 42, { error: true }),
    ...visualReceipt('html', 42, { mime: 'text/html' }), ...visualReceipt('exec', 42, { executable: true }),
    ...visualReceipt('impersonator', 42, { tool: 'something_else' }),
  ])
  const { id } = await a.call('ld_begin', { plan: 'Report', minutes: 5 })
  for (const artifact_ids of [
    ['phoenix-visual:foreign'], ['phoenix-visual:failed'], ['phoenix-visual:html'], ['phoenix-visual:exec'],
    ['phoenix-visual:impersonator'], ['phoenix-visual:good', 'phoenix-visual:good'],
  ]) {
    await expect(a.call('ld_publish', { id, version: 0, title: 'Report', content: 'Text', artifact_ids })).rejects.toThrow()
  }
  expect(await a.call('ld_status', { id })).toMatchObject({ version: 0 })
})

it('embeds observed user or tool raster attachments with immutable scientific notes, never paths or external images', async () => {
  const attachment = { attachmentId: 'real-image-1', mediaType: 'image/png', bytes: 100, width: 32, height: 24, name: 'Seedling.png' }
  const a = fixture([{ type: 'user/message', data: { source: { kind: 'user' },
    content: [{ type: 'image', attachment }] } }])
  const { id } = await a.call('ld_begin', { plan: 'Report', minutes: 5 })
  expect(await a.call('ld_status', { id, available_images: true })).toMatchObject({ images: [{ id: attachment.attachmentId }] })
  const args = { id, version: 0, title: 'Study', content: '# Study', artifact_ids: [attachment.attachmentId],
    figure_notes: [{ artifact_id: attachment.attachmentId, caption: 'Seedling at day 1',
      source: 'User photograph', note: 'Illustrative only' }] }
  const value = await a.call('ld_publish', args)
  expect(value).toMatchObject({ presentation: { visuals: [{ caption: 'Seedling at day 1', source: 'User photograph',
    data: { visualType: 'image', attachment: { attachmentId: attachment.attachmentId, mediaType: 'image/png' } } }] } })
  await expect(a.call('ld_publish', { ...args, version: 1, artifact_ids: ['https://host/foreign.png'] })).rejects.toThrow()
  await expect(a.call('ld_publish', { ...args, version: 1,
    figure_notes: [{ artifact_id: 'foreign', caption: 'Wrong' }] })).rejects.toThrow()
  const v2 = await a.call('ld_publish', { id, version: 1, content: '# Revised', figure_notes: [
    { artifact_id: attachment.attachmentId, caption: 'New caption' },
  ] })
  expect(v2.version).toBe(2)
  expect(await a.call('ld_status', { id, version: 1 })).toMatchObject({ snapshot: { visuals: [{ caption: 'Seedling at day 1' }] } })
})
it('repairs the exact text-chart failure with a native visual instruction, without rejecting ordinary text', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'Report', minutes: 5 })
  await expect(a.call('ld_publish', { id, version: 0, title: 'Report',
    content: '4. GRÁFICOS EN TEXTO: Ene 3 ■■■ Feb 5 ■■■■■' })).rejects.toThrow('phoenix_visualize')
  expect(await a.call('ld_publish', { id, version: 0, title: 'Report',
    content: 'A normal code example: ███' })).toMatchObject({ version: 1 })
})

it('preserves a plan revision and exactly-once receipt after interrupted staged delivery', async () => {
  const a = fixture()
  const { id } = await a.call('ld_begin', { plan: 'First phase', minutes: 30 })
  const initial = { id, version: 0, title: 'Version one', content: 'working first deliverable' }
  const v1 = await a.call('ld_publish', initial)
  const b = fixture(structuredClone(a.events))
  expect(await b.call('ld_publish', initial)).toEqual(v1)
  const revise = { id, version: 1, title: 'Version two', content: initial.content, plan: 'Adapted to human feedback' }
  const v2 = await b.call('ld_publish', revise)
  expect(v2).toMatchObject({ version: 2, plan: revise.plan, title: revise.title })
  const c = fixture(structuredClone(b.events))
  expect(await c.call('ld_publish', revise)).toEqual(v2)
  expect(c.events.filter(event => (event as { type: string }).type === 'hardness/delivery')).toHaveLength(3)
  const stopped = await c.call('ld_done', { id, version: 2 })
  expect(await c.call('ld_done', { id, version: 2 })).toEqual(stopped)
  await expect(c.call('ld_publish', { ...revise, version: 2, content: 'must not create v3' })).rejects.toThrow()
  expect(await c.call('ld_status', { id, version: 1 })).toMatchObject({ snapshot: { title: initial.title, content: initial.content } })
})
it('does not expose a version receipt until the session durability barrier settles', async () => {
  const flush = vi.fn(async () => true)
  const a = fixture([], flush)
  const { id } = await a.call('ld_begin', { plan: 'Durable stages', minutes: 5 })
  flush.mockRejectedValueOnce(new Error('disk flush failed'))
  const args = { id, version: 0, title: 'Stage one', content: 'verified artifact' }
  await expect(a.call('ld_publish', args)).rejects.toThrow('disk flush failed')
  const count = a.events.length
  expect(await a.call('ld_publish', args)).toMatchObject({ version: 1 })
  expect(a.events).toHaveLength(count)
  expect(flush).toHaveBeenCalledTimes(3)
})
