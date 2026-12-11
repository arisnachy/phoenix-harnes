import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import yaml from 'js-yaml'
const schema = yaml.JSON_SCHEMA.extend(new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: value => String(value) }))
const ids = ["kira-instant","kira-research","software-engineering","local-intelligence","server-infrastructure","healthia-clinical","data-science","creative-design","persistent-autonomy"]
describe('intelligence profiles', () => {
  for (const id of ids) it('ships ' + id, async () => {
    const root = new URL('../config/agent-presets/' + id + '/', import.meta.url)
    const rows = yaml.load(await readFile(new URL('agent.cordis.yml', root), 'utf8'), { schema }) as Array<{ id: string }>
    expect(Array.isArray(rows)).toBe(true)
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
    expect(rows.some(row => row.id === 'persona')).toBe(true)
    expect(rows.some(row => row.id === 'delegation')).toBe(id !== 'kira-instant')
    expect(rows.some(row => row.id === 'hardness-model-tools')).toBe(id !== 'kira-instant')
    if (id !== 'kira-instant') expect(await readFile(new URL('skills/clinical-guidance/SKILL.md', root), 'utf8')).toBeTruthy()
  })
  it('integrates all domains in Kira Max', async () => {
    const max = await readFile(new URL('../config/agent-presets/kira-max/agent.cordis.yml', import.meta.url), 'utf8')
    expect(max).toContain('Perfiles integrados de inteligencia')
    expect(max).toContain('Finix')
    const rows = yaml.load(max, { schema }) as Array<{ id: string; config?: { text?: string } }>
    const prompt = rows.find(row => row.id === 'persona')?.config?.text ?? ''
    expect(prompt.length).toBeGreaterThan(25_000)
    expect(prompt.length).toBeLessThan(32_000)
    for (const contract of ['{{model}}', '{{cwd}}', 'clinical-guidance', 'game-development',
      'hackathon-autopilot', 'complete_form', 'autorización específica', 'verify_form',
      'memory_search', 'memory_remember', 'phoenix_3d', 'mission_completion_contract',
      'nunca cambies proveedor silenciosamente']) expect(prompt).toContain(contract)
  })
})
