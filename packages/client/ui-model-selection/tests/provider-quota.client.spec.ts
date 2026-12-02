import { describe, expect, it } from 'vitest'
import { projectProviderQuota } from '../src/client/ProviderQuota.tsx'
import { localModelBrandMark, providerBrandMark } from '../src/client/presentation.ts'

describe('provider identity and quota routing', () => {
  const entries = [
    { key: 'subagent-codex/account', telemetry: { provider: 'Codex', primaryLimit: { usedPercent: 100, windowDurationMins: 300 } } },
    { key: 'llm-pi-ai/google-account', telemetry: { provider: 'Google Antigravity CLI', quotaGroups: [
      { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', remainingPercent: 78, durationMinutes: 300 }] },
      { name: 'Claude Models', buckets: [{ id: 'claude-5h', remainingPercent: 12, durationMinutes: 300 }] },
    ] } },
  ]
  it('never borrows Codex quota for another provider', () => {
    expect(projectProviderQuota(entries, 'openai-codex').meters[0]?.percent).toBe(0)
    expect(projectProviderQuota(entries, 'google').meters).toEqual([])
    expect(projectProviderQuota(entries, 'openrouter').meters).toEqual([])
    expect(projectProviderQuota(entries, 'phoenix-local').local).toBe(true)
  })
  it('keeps native groups separate and does not invent a model mapping', () => {
    expect(projectProviderQuota(entries, 'google-antigravity', 'gemini-4').meters[0]?.percent).toBe(78)
    expect(projectProviderQuota(entries, 'google-account', 'claude-opus').meters[0]?.percent).toBe(12)
    expect(projectProviderQuota(entries, 'google-antigravity', 'unknown').meters).toEqual([])
  })
  it('rejects expired or stale values', () => {
    expect(projectProviderQuota([{ key: 'x/openai-codex', telemetry: { provider: 'Codex', primaryLimit: { usedPercent: 20, resetsAt: 1 } } }], 'openai-codex', '', 2000).meters).toEqual([])
  })
  it('recognizes additional local model families and ChatGPT Web', () => {
    expect(localModelBrandMark('gpt-oss:20b', '')?.slug).toBe('openai')
    expect(localModelBrandMark('kimi-k2', '')?.slug).toBe('kimi')
    expect(localModelBrandMark('minimax-m2', '')?.slug).toBe('minimax')
    expect(providerBrandMark('chatgpt-web', 'ChatGPT Web')?.slug).toBe('openai')
    expect(providerBrandMark('google-antigravity', 'Google Antigravity')?.slug).toBe('antigravity')
    expect(localModelBrandMark('gemma-4', '')?.asset).toContain('gemma-mark.png')
  })
})
