import { describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'node:path'
import { hydrateMemoryMcpEnvironment } from '../src/transport.ts'

const config = { serverName: 'memory', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }

describe('Memory MCP persistent environment', () => {
  it('uses the harness home instead of the active runtime or npm cache', () => {
    const home = resolve('test-home')
    const ensureDirectory = vi.fn()
    const env = hydrateMemoryMcpEnvironment(config, {}, { home, configuredHome: '', ensureDirectory })
    expect(env['MEMORY_FILE_PATH']).toBe(join(home, '.dsh', 'mcp', 'memory', 'memory.jsonl'))
    expect(ensureDirectory).toHaveBeenCalledWith(join(home, '.dsh', 'mcp', 'memory'))
  })
  it('respects the configured harness home and explicit absolute memory file', () => {
    const home = resolve('test-home')
    const ensureDirectory = vi.fn()
    const explicit = join(home, 'other', 'graph.jsonl')
    const options = { home, configuredHome: '~/profile', ensureDirectory }
    expect(hydrateMemoryMcpEnvironment(config, {}, options)['MEMORY_FILE_PATH'])
      .toBe(join(home, 'profile', 'mcp', 'memory', 'memory.jsonl'))
    expect(hydrateMemoryMcpEnvironment(config, { MEMORY_FILE_PATH: explicit }, options)['MEMORY_FILE_PATH']).toBe(explicit)
    expect(() => hydrateMemoryMcpEnvironment(config, { MEMORY_FILE_PATH: 'relative.jsonl' }, options)).toThrow(/absolute/)
  })
  it.each(['npx.cmd', 'npx.exe', 'C:\\tools\\npx.cmd'])('recognizes the Windows launcher %s', command => {
    const home = resolve('test-home')
    const ensureDirectory = vi.fn()
    expect(hydrateMemoryMcpEnvironment({ ...config, command }, {}, { home, configuredHome: '', ensureDirectory })['MEMORY_FILE_PATH'])
      .toBe(join(home, '.dsh', 'mcp', 'memory', 'memory.jsonl'))
    expect(ensureDirectory).toHaveBeenCalledOnce()
  })
  it('never changes an unrelated or custom launch', () => {
    const ensureDirectory = vi.fn()
    const env = { OTHER: 'value' }
    expect(hydrateMemoryMcpEnvironment({ ...config, args: ['-y', '@example/server'] }, env, { ensureDirectory })).toEqual(env)
    expect(hydrateMemoryMcpEnvironment({ ...config, serverName: 'another' }, env, { ensureDirectory })).toEqual(env)
    expect(ensureDirectory).not.toHaveBeenCalled()
  })
})
