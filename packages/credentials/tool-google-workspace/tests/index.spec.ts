import { describe, expect, it } from 'vitest'
import { apply, inject, name } from '../src/index.ts'

describe('@phoenix-ai/dsh-tool-google-workspace', () => {
  it('declares the host OAuth broker and tool registry as required services', () => {
    expect(name).toBe('tool-google-workspace')
    expect(inject).toEqual(['tools', 'googleApi'])
  })
})

function workspace(status: number, body: string) {
  const paths: string[] = []
  type Tool = { name: string; execute: (args: Record<string, string>, exec: { signal: AbortSignal }) => Promise<unknown> }
  const tools = new Map<string, Tool>()
  apply({
    tools: { register: (tool: Tool) => tools.set(tool.name, tool) },
    googleApi: { request: async ({ path }: { path: string }) => {
      paths.push(path)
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
