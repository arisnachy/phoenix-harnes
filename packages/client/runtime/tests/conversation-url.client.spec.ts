// @vitest-environment jsdom
import { Context } from '@phoenix-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionId } from '@phoenix-ai/dsh-api-remotes/client'
import { SessionRuntime } from '../src/client/sessions/service.ts'
import { FakeApiClient, fakeRemote, ok } from './fake-api.client.ts'

const sid = (id: string): SessionId => id as SessionId
const contexts: Context[] = []

function createRuntime(): SessionRuntime {
  const ctx = new Context()
  contexts.push(ctx)
  const api = new FakeApiClient()
  api.onList = () => Promise.resolve(ok({
    items: ['one', 'two'].map(id => ({
      sessionId: sid(id), updatedAt: 1, running: false, blank: false,
    })),
  }) as never)
  return new SessionRuntime(ctx, api, fakeRemote())
}

async function hydrate(runtime: SessionRuntime): Promise<void> {
  await runtime.refresh()
  await Promise.resolve()
}

function navigate(url: string): void {
  window.history.replaceState(null, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('conversation URL navigation', () => {
  it('opens an explicit authorized session instead of the previous tab selection', async () => {
    window.sessionStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'one' }))
    window.history.replaceState(null, '', '/?conversation=two')
    const runtime = createRuntime()
    expect(runtime.list.getSnapshot().current).toBeUndefined()
    await hydrate(runtime)
    expect(runtime.list.getSnapshot().current).toBe('two')
  })

  it('preserves unrelated URL state and changes history only when the session changes', async () => {
    window.history.replaceState(null, '', '/?theme=dark#panel')
    const runtime = createRuntime()
    await hydrate(runtime)
    const before = window.history.length
    runtime.open(sid('one'))
    expect(window.location.search).toBe('?theme=dark&conversation=one')
    expect(window.location.hash).toBe('#panel')
    expect(window.history.length).toBe(before + 1)
    runtime.open(sid('one'))
    expect(window.history.length).toBe(before + 1)
    runtime.open(sid('two'))
    expect(window.history.length).toBe(before + 2)
    navigate('/?theme=dark&conversation=one#panel')
    expect(runtime.list.getSnapshot().current).toBe('one')
    expect(window.history.length).toBe(before + 2)
    navigate('/?theme=dark#panel')
    expect(runtime.list.getSnapshot().current).toBeUndefined()
  })

  it('does not fall back to another session when a link is unknown', async () => {
    window.sessionStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'one' }))
    window.history.replaceState(null, '', '/?conversation=unknown')
    const runtime = createRuntime()
    await hydrate(runtime)
    expect(runtime.list.getSnapshot().current).toBeUndefined()
    expect(window.location.search).toBe('?conversation=unknown')
    runtime.open(sid('two'))
    expect(window.location.search).toBe('?conversation=two')
    runtime.clear()
    expect(window.location.search).toBe('')
  })

  it('upgrades an existing tab-local selection without adding a history entry', async () => {
    window.history.replaceState(null, '', '/')
    window.sessionStorage.setItem('dsh.sessions.current', JSON.stringify({ sessionId: 'one' }))
    const before = window.history.length
    const runtime = createRuntime()
    await hydrate(runtime)
    expect(runtime.list.getSnapshot().current).toBe('one')
    expect(window.location.search).toBe('?conversation=one')
    expect(window.history.length).toBe(before)
  })

  it('defers history navigation until the first successful session list', async () => {
    const runtime = createRuntime()
    navigate('/?conversation=two')
    expect(runtime.list.getSnapshot().current).toBeUndefined()
    await hydrate(runtime)
    expect(runtime.list.getSnapshot().current).toBe('two')
  })
})
