import { readFile } from 'node:fs/promises'
import yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'

const PRESET_ROOT = new URL('../config/agent-presets/', import.meta.url)
const schema = yaml.JSON_SCHEMA.extend(new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar' }))
const worker = { provider: 'openai-codex', model: 'gpt-6-luna', reasoningEffort: 'max' }

describe('Phoenix Auto parallel Luna delegation', () => {
  it.each(['standard', 'code', 'cordis'])('pins the %s worker routes and bounds workflow fan-out', async (name) => {
    const content = await readFile(new URL(`${name}/agent.cordis.yml`, PRESET_ROOT), 'utf8')
    const rows = yaml.load(content, { schema }) as { id: string; config?: { id: string }[] }[]
    const delegation = rows.find(row => row.id === 'delegation')?.config
    const plugin = (id: string) => delegation?.find(row => row.id === id)

    expect(plugin('tool-agent-team')).toMatchObject({
      name: '@phoenix-ai/dsh-tool-agent-team',
      config: { defaultModelProfile: 'luna-max', modelProfiles: { 'luna-max': worker } },
    })
    const childRoute = { whenProvider: 'openai-codex', ...worker }
    expect(plugin('tool-subagent')).toMatchObject({ config: { childRoute } })
    expect(plugin('tool-subagent-fork')).toMatchObject({ config: { childRoute } })
    expect(plugin('workflow-worker-thread')).toMatchObject({
      config: { childRoute, maxConcurrentAgents: 2, maxTotalAgents: 2 },
    })
    expect(plugin('tool-workflow')).toMatchObject({ name: '@phoenix-ai/dsh-tool-workflow' })
  })
})
