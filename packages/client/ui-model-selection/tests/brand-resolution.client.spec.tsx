// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BrandGlyph } from '../src/client/BrandGlyph.tsx'
import { modelBrandMark, providerBrandMark } from '../src/client/presentation.ts'

afterEach(cleanup)
describe('offline brand resolution', () => {
  it('uses exact route identity before an ambiguous label', () => {
    expect(providerBrandMark('google-antigravity', 'Google')?.slug).toBe('antigravity')
    expect(providerBrandMark('google-account', 'Google')?.slug).toBe('antigravity')
    expect(providerBrandMark('openai-codex', 'OpenAI')?.slug).toBe('codex')
    expect(providerBrandMark('azure-openai', 'OpenAI')?.slug).toBe('azureai')
    expect(providerBrandMark('custom-openai-compatible', 'Custom Gateway')).toBeUndefined()
  })
  it('keeps aggregator and author identity separate', () => {
    expect(providerBrandMark('openrouter', 'OpenRouter')?.slug).toBe('openrouter')
    expect(modelBrandMark('openrouter', 'OpenRouter', 'anthropic/claude-4')?.slug).toBe('anthropic')
    expect(modelBrandMark('openrouter', 'OpenRouter', 'unknown/model')?.slug).toBe('openrouter')
    expect(modelBrandMark('openrouter', 'OpenRouter', 'google/gemma-4')?.slug).toBe('gemma')
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'allenai/OLMo-3')?.slug).toBe('ai2')
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'vllm:custom')?.slug).toBe('vllm')
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'custom-qwen')?.slug).toBeUndefined()
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'strata:qwen3.8')?.slug).toBe('qwen')
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'ollama:custom')?.slug).toBe('ollama')
    expect(modelBrandMark('phoenix-local', 'PHOENIX', 'custom-artifact')).toBeUndefined()
  })
  it('falls back from failed image to the known vector', () => {
    const mark = providerBrandMark('google-antigravity', 'Antigravity')
    const view = render(<BrandGlyph mark={mark} name="Antigravity" />)
    const image = view.container.querySelector('img')
    expect(image?.getAttribute('src')).toMatch(/^data:image\/svg\+xml/u)
    fireEvent.error(image!)
    expect(view.container.querySelector('svg path')).not.toBeNull()
  })
  it('falls back to a neutral glyph when no vector exists', () => {
    const view = render(<BrandGlyph mark={undefined} name="Custom model" />)
    expect(view.container.querySelector('[data-brand-fallback="monogram"]')?.textContent).toBe('C')
    view.rerender(<BrandGlyph mark={providerBrandMark('groq', 'Groq')} name="Groq" />)
    fireEvent.error(view.container.querySelector('img')!)
    expect(view.container.querySelector('[data-brand-fallback="monogram"]')?.textContent).toBe('G')
  })
})
