import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callStrataTool } from '../src/local-model/strata-library.ts'
import { getStrataRuntimeStatus, parseInstalledStrata, runStrataBenchmark, strataHealthMatches } from '../src/local-model/strata-runtime.ts'

vi.mock('../src/local-model/strata-library.ts', () => ({
  callStrataTool: vi.fn(),
  invalidateStrataLibrary: vi.fn(),
}))
const catalog = { families:[{ title:'Qwen',sizes:[
  { id:'q2_0',model:'Q2',installed:true,on_this_pc:'fits',memory_gb:28 },
  { id:'different',model:'Q2',installed:true,on_this_pc:'does not fit' },
  { id:'catalog-only',model:'Q2',installed:true,on_this_pc:'fits' }] }] }
const config = { model:'q2_0',model_name:'Qwen',host:'127.0.0.1',api_key_set:false,ready:true,context:8192,disk_bytes:100 }
describe('Strata exact installed model admission',()=>{
  it('requires the live catalog and installed config, not names',()=>{
    const entries = parseInstalledStrata(catalog,{ installed:{ models:[config] } })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ id:'strata:q2_0',backend:'strata',contextWindow:8192,maxTokens:2048 })
  })
  it('rejects broken, authenticated and non-loopback configs',()=>{
    for(const patch of [{ ready:false },{ api_key_set:true },{ host:'0.0.0.0' },{ context:0 }])
      expect(parseInstalledStrata(catalog,{ installed:{ models:[{ ...config,...patch }] } })).toEqual([])
  })
  it('does not mark another model, unloaded engine or changed context active',()=>{
    const model = parseInstalledStrata(catalog,{ installed:{ models:[config] } })[0]!
    const health = { service:'strata',loaded:true,model:'Qwen',max_context:8192,api_key:false }
    expect(strataHealthMatches(health,model)).toBe(true)
    for(const patch of [{ loaded:false },{ model:'Other' },{ max_context:4096 },{ service:'other' }])
      expect(strataHealthMatches({ ...health,...patch },model)).toBe(false)
  })
})

describe('Strata local measurements',()=>{
  const model = parseInstalledStrata(catalog,{ installed:{ models:[config] } })[0]!
  const status = (patch: object = {}) => ({
    running:[{ port:8123,model:'Qwen',engine_version:'0.8.3',engine_backend:'llama.cpp',busy:false,activity:{ queued:0 },...patch }],
    hardware:{ os:'Windows',machine:'x64',ram_gb:31.9,gpus:[{ name:'AMD UMA',vram_gb:24,unified_gb:31.9,uma:true }] },
  })
  beforeEach(()=>{
    vi.clearAllMocks()
    vi.mocked(callStrataTool).mockResolvedValue(status())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok:true,json:async()=>({ service:'strata',loaded:true,model:'Qwen',max_context:8192,api_key:false }) }))
  })
  afterEach(()=>vi.unstubAllGlobals())
  it('returns exact runtime identity and separate host/GPU resource fields',async()=>{
    const result = await getStrataRuntimeStatus(model,8123)
    expect(result).toMatchObject({ backend:'strata',status:'running',port:8123,engineVersion:'0.8.3',engineBackend:'llama.cpp',resourceProfile:{ hostRamGb:31.9,gpus:[{ vramGb:24,unifiedGb:31.9,uma:true }] } })
    expect(callStrataTool).toHaveBeenCalledWith('strata_status',{ port:8123,hardware:true })
  })
  it('does not launch the benchmark if the request is canceled during preflight', async () => {
    const controller = new AbortController()
    const preflight = Promise.withResolvers<unknown>()
    vi.mocked(callStrataTool).mockResolvedValueOnce(preflight.promise)
    const pending = runStrataBenchmark(model, 8123, controller.signal)
    controller.abort()
    preflight.resolve(status())
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(callStrataTool).toHaveBeenCalledExactlyOnceWith('strata_status', { port: 8123, hardware: false })
  })
  it('does not invoke a benchmark while Strata reports busy or queued work',async()=>{
    vi.mocked(callStrataTool).mockResolvedValue(status({ busy:true,activity:{ queued:1 } }))
    expect(await runStrataBenchmark(model,8123)).toMatchObject({ status:'busy' })
    expect(callStrataTool).toHaveBeenCalledTimes(1)
  })
  it('uses only the bounded explicit benchmark and preserves a busy refusal',async()=>{
    vi.mocked(callStrataTool)
      .mockResolvedValueOnce(status())
      .mockRejectedValueOnce(new Error('Strata control RPC failed'))
      .mockResolvedValueOnce(status({ busy:true }))
    expect(await runStrataBenchmark(model,8123)).toMatchObject({ status:'busy' })
    expect(callStrataTool).toHaveBeenNthCalledWith(2,'strata_benchmark',{ port:8123,max_tokens:64 },120_000)
  })
  it('returns only the measured benchmark fields and revalidates the process',async()=>{
    vi.mocked(callStrataTool)
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce({ prompt_tokens:10,output_tokens:64,wall_s:2,prompt_tok_s:5,output_tok_s:32,wall_tok_s:37,finish_reason:'length',summary:'ignored' })
      .mockResolvedValueOnce(status())
    const result = await runStrataBenchmark(model,8123)
    expect(result).toMatchObject({ status:'completed',benchmark:{ maxTokens:64,promptTokens:10,outputTokens:64,wallSeconds:2,outputTokensPerSecond:32,finishReason:'length' } })
    expect(result).not.toHaveProperty('benchmark.summary')
  })
})
