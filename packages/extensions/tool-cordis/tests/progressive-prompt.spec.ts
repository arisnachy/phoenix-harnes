import { describe, expect, it } from 'vitest'
import { CORDIS_DISCOVERY_PROMPT, CORDIS_SYSTEM_PROMPT, projectCordisGuidance } from '../src/prompt.ts'

describe('progressive Cordis prompt', () => {
  it('uses the compact entry only on the authorized local discovery path', () => {
    expect(projectCordisGuidance(CORDIS_SYSTEM_PROMPT, 'phoenix-local', ['tool_search'], true)).toBe(CORDIS_DISCOVERY_PROMPT)
    expect(CORDIS_DISCOVERY_PROMPT.length).toBeLessThan(CORDIS_SYSTEM_PROMPT.length / 3)
    expect(CORDIS_DISCOVERY_PROMPT).toContain('cordis_inspect_list')
    expect(CORDIS_DISCOVERY_PROMPT).toContain('native approval rules')
    expect(CORDIS_DISCOVERY_PROMPT).toContain('never for ordinary chat')
  })

  it('hydrates the entire original workflow on discovered schemas and retains it without retrieval authority', () => {
    for (const offered of [['tool_search', 'cordis_inspect_list'], ['tool_search', 'cordis_define'], ['run_code'], []]) {
      expect(projectCordisGuidance(CORDIS_SYSTEM_PROMPT, 'phoenix-local', offered, true)).toBe(CORDIS_SYSTEM_PROMPT)
    }
    expect(projectCordisGuidance(CORDIS_SYSTEM_PROMPT, 'phoenix-local', ['tool_search'], false)).toBe(CORDIS_SYSTEM_PROMPT)
    expect(projectCordisGuidance(CORDIS_SYSTEM_PROMPT, 'openai-codex', ['tool_search'], true)).toBe(CORDIS_SYSTEM_PROMPT)
    expect(projectCordisGuidance(CORDIS_SYSTEM_PROMPT, undefined, ['tool_search'], true)).toBe(CORDIS_SYSTEM_PROMPT)
    expect(projectCordisGuidance('Custom approval rules', 'phoenix-local', ['tool_search'], true)).toBe('Custom approval rules')
  })
})
