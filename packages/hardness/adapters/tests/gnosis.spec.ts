import { describe, expect, it } from 'vitest'
import type { HardnessService } from '@phoenix-ai/dsh-hardness'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { ToolRunContext } from '@phoenix-ai/dsh-tools'
import { buildGnosisGraph, checkGnosis, searchGnosis, traceGnosis, createGnosisTool } from '../src/gnosis.ts'
type Atlas = ReturnType<HardnessService['snapshot']>
function atlas(capabilities: unknown[] = [], evidence: unknown[] = []): Atlas {
  return { formatVersion: 1, capabilities, evidence } as Atlas
}
const schemas = [
  { name: 'image_generation', description: 'Create a raster photo or image' },
  { name: 'web_search', description: 'Search public web pages' },
  { name: 'file_read', description: 'Read a file document' },
]
function descriptor(name: string, dependencies: string[] = [], status = 'verified') {
  return { id: 'tool:' + name, version: '1.0.0', status, dependencies }
}
function proof(name: string, outcome: string, version = '1.0.0', caseId = outcome) {
  return { capabilityId: 'tool:' + name, descriptorVersion: version, outcome, caseId, inputSummary: 'PRIVATE', artifactRefs: ['PRIVATE'] }
}
describe('PHOENIX GNOSIS', () => {
  it('uses the calling agent scope for every registry projection, including local-only tools', async () => {
    const local = { id: 'local-owner' } as Agent
    const restricted = { id: 'restricted-owner' } as Agent
    const globalSchemas = [{ name: 'shared', description: 'shared fixture' }, { name: 'private_global', description: 'restricted fixture' }]
    const scopedSchemas = (exec?: ToolRunContext) => exec?.agent === local
      ? [globalSchemas[0]!, { name: 'local_only', description: 'session fixture' }]
      : exec?.agent === restricted ? [globalSchemas[0]!] : globalSchemas
    const tool = createGnosisTool({ snapshot: () => atlas([descriptor('shared', ['tool:private_global']), descriptor('private_global'),
      descriptor('local_only')]) }, scopedSchemas)
    const run = async (agent: Agent, operation: string, query?: string) => tool.execute(
      { operation, ...(query === undefined ? {} : { query }) },
      { agent, signal: new AbortController().signal } as ToolRunContext)
    const localInventory = await run(local, 'inspect')
    expect(localInventory).toMatchObject({ result: { total: 2, nodes: [{ name: 'local_only' }, { name: 'shared' }] } })
    expect(JSON.stringify(localInventory)).not.toContain('private_global')
    const restrictedInventory = await run(restricted, 'inspect')
    expect(restrictedInventory).toMatchObject({ result: { total: 1, nodes: [{ name: 'shared' }] } })
    expect(JSON.stringify(await run(restricted, 'search', 'private_global'))).not.toContain('private_global')
    expect(JSON.stringify(await run(restricted, 'trace', 'shared'))).not.toContain('private_global')
    expect(await run(restricted, 'check', 'local_only')).toMatchObject({ result: { state: 'unknown', candidates: [] } })
  })
  it('finds bilingual tool concepts without a model call', () => {
    const graph = buildGnosisGraph(schemas, atlas())
    expect(searchGnosis(graph, 'quiero crear una imagen')[0]?.name).toBe('image_generation')
    expect(searchGnosis(graph, 'buscar')[0]?.name).toBe('web_search')
    expect(searchGnosis(graph, 'file_read')[0]?.name).toBe('file_read')
    expect(searchGnosis(graph, 'no-such-entity')).toEqual([])
    expect(searchGnosis(graph, 'constructor')).toEqual([])
  })
  it('does not disclose hidden capability records, evidence payloads or raw descriptions', () => {
    const graph = buildGnosisGraph(schemas, atlas([descriptor('image_generation', ['tool:hidden']), descriptor('hidden')], [proof('image_generation','passed'), proof('hidden','passed')]))
    expect(graph.nodes).toHaveLength(3)
    expect(JSON.stringify(graph.nodes)).not.toContain('PRIVATE')
    expect(JSON.stringify(graph.nodes)).not.toContain('tool:hidden')
    expect(graph.nodes.find(n => n.name === 'image_generation')?.unresolvedDependencies).toBe(1)
    expect(checkGnosis(graph,'image_generation').state).toBe('recheck-required')
  })
  it('separates conflicting, stale and current version evidence', () => {
    const graph = buildGnosisGraph(schemas, atlas(schemas.map(s => descriptor(s.name)), [
      proof('image_generation','passed'), proof('image_generation','failed'),
      proof('web_search','passed','0.1.0'), proof('file_read','denied'),
    ]))
    expect(graph.nodes.find(n => n.name === 'image_generation')?.evidence).toBe('conflicting')
    expect(graph.nodes.find(n => n.name === 'web_search')?.evidence).toBe('stale')
    expect(graph.nodes.find(n => n.name === 'file_read')?.evidence).toBe('denied')
    expect(checkGnosis(graph,'file_read').state).toBe('recheck-required')
  })
  it('does not keep a repaired case in conflict or overweight duplicate receipts', () => {
    const graph = buildGnosisGraph(schemas, atlas([descriptor('image_generation')], [
      proof('image_generation', 'failed', '1.0.0', 'render-fixture'),
      proof('image_generation', 'failed', '1.0.0', 'render-fixture'),
      proof('image_generation', 'passed', '1.0.0', 'render-fixture'),
      proof('image_generation', 'passed', '1.0.0', 'render-fixture'),
      proof('image_generation', 'failed', '0.9.0', 'render-fixture'),
    ]))
    const node = graph.nodes.find(n => n.name === 'image_generation')
    expect(node?.evidence).toBe('passed')
    expect(node?.evidenceCounts).toEqual({ passed: 1, failed: 0, denied: 0, stale: 1 })
    expect(checkGnosis(graph, 'image_generation').state).toBe('registered-not-probed')
  })

  it('does not claim execution or authorization from historical success', () => {
    const graph = buildGnosisGraph(schemas, atlas([descriptor('image_generation')], [proof('image_generation','passed')]))
    expect(checkGnosis(graph,'image_generation').state).toBe('registered-not-probed')
    expect(checkGnosis(graph,'imagen').state).toBe('candidates')
    expect(checkGnosis(graph,'unobtainium').state).toBe('unknown')
  })
  it('traces declared visible dependencies and terminates cycles', () => {
    const graph = buildGnosisGraph(schemas, atlas([descriptor('image_generation',['tool:file_read']),descriptor('file_read',['tool:image_generation'])]))
    expect(traceGnosis(graph,'image_generation').nodes.map(n => n.name)).toEqual(['image_generation','file_read'])
    expect(traceGnosis(graph,'hidden').nodes).toEqual([])
    expect(traceGnosis(graph,'image_generation').truncated).toBe(false)
  })
  it('matches resolver readiness for indirect unavailable dependencies without exposing hidden ids', () => {
    const graph = buildGnosisGraph(schemas, atlas([descriptor('image_generation', ['tool:file_read']),
      descriptor('file_read', ['tool:private-leaf']), descriptor('private-leaf')]))
    expect(checkGnosis(graph, 'image_generation').state).toBe('recheck-required')
    expect(graph.nodes.find(n => n.name === 'image_generation')?.unresolvedDependencies).toBe(1)
    expect(JSON.stringify(graph.nodes)).not.toContain('private-leaf')
    const recovered = buildGnosisGraph([...schemas, { name: 'private-leaf', description: 'fixture' }],
      atlas([descriptor('image_generation', ['tool:file_read']), descriptor('file_read', ['tool:private-leaf']), descriptor('private-leaf')]))
    expect(checkGnosis(recovered, 'image_generation').state).toBe('registered-not-probed')
    const cyclic = buildGnosisGraph(schemas, atlas([descriptor('image_generation', ['tool:file_read']),
      descriptor('file_read', ['tool:image_generation'])]))
    expect(checkGnosis(cyclic, 'image_generation').state).toBe('recheck-required')
  })

  it('reflects removal on the next observation and bounds returned candidates', () => {
    const many = Array.from({ length:60 },(_,i)=>({ name:'tool_'+i,description:'image' }))
    expect(searchGnosis(buildGnosisGraph(many,atlas()),'image',100)).toHaveLength(20)
    expect(searchGnosis(buildGnosisGraph([],atlas()),'image')).toEqual([])
  })
})
