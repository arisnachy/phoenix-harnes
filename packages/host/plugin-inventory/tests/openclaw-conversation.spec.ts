import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenClawConversation, readOpenClawStream, validOpenClawEngine } from '../src/openclaw-conversation.ts'
const stream = (...lines: string[]) => new Response(lines.join('\n') + '\n', { headers: { 'content-type': 'text/event-stream' } })
describe('OpenClaw direct engine', () => {
  it('validates owner engine configuration', () => {
    expect(validOpenClawEngine({ mode: 'direct', agent: 'phoenix-worker', port: 18789 })).toBe(true)
    expect(validOpenClawEngine({ mode: 'hybrid', agent: '../admin', port: 18789 })).toBe(false)
    expect(validOpenClawEngine({ mode: 'direct', agent: 'worker', port: 80 })).toBe(false)
  })
  it('restores valid messages despite malformed persisted entries and configuration', () => {
    const root = mkdtempSync(join(tmpdir(), 'phoenix-openclaw-'))
    try {
      const thread = '12345678-1234-1234-1234-123456789abc'
      writeFileSync(join(root, 'openclaw-engine.json'), JSON.stringify({ mode: 'direct', port: 18789 }))
      writeFileSync(join(root, 'openclaw-conversation.json'), JSON.stringify({
        thread, phase: 'running', messages: [null, 42, { role: 'user', text: 'keep' }, { role: 'assistant', text: 9 }],
      }))
      const state = new OpenClawConversation(async () => undefined, fetch, root).snapshot()
      expect(state.config.mode).toBe('native')
      expect(state.thread).toBe(thread)
      expect(state.messages).toEqual([{ role: 'user', text: 'keep' }])
      expect(state.phase).toBe('unconfirmed')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('receives partial text and requires terminal confirmation', async () => {
    const partial: string[] = []
    const reply = await readOpenClawStream(stream(
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      'data: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}]}',
      'data: [DONE]',
    ), text => partial.push(text))
    expect(reply).toBe('Hello world')
    expect(partial).toEqual(['Hello', 'Hello world'])
  })
  it('rejects error frames and truncated streams', async () => {
    await expect(readOpenClawStream(stream('data: {"error":{"message":"private"}}', 'data: [DONE]'), () => {})).rejects.toThrow('unsuccessful')
    await expect(readOpenClawStream(stream('data: {"choices":[{"delta":{"content":"partial"}}]}'), () => {})).rejects.toThrow('not confirmed')
  })
})
