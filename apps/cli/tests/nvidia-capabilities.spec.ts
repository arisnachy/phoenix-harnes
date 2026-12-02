import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chooseNvidiaRoute, refreshNvidiaCatalog, installNvidiaSkill, nvidiaDataProbe, nvidiaDoctor, nvidiaSandboxProbe, verifyNvidiaSkill } from '../src/nvidia-capabilities.ts'

const pass = () => ({ ok: true, elapsedMs: 1, output: '' })
const fail = () => ({ ok: false, elapsedMs: 1, output: '' })

describe('optional NVIDIA capability bridge', () => {
  it('reports missing tools and failed GPU calculations without fabricating readiness', () => {
    expect(Object.values(nvidiaDoctor(fail)).every(item => !item.available)).toBe(true)
    expect(Object.values(nvidiaDataProbe(fail)).every(item => !item.passed)).toBe(true)
  })

  it('requires an explicit sandbox and an actual execution marker', () => {
    expect(() => nvidiaSandboxProbe('--help', pass)).toThrow()
    expect(nvidiaSandboxProbe('test', fail).executionPassed).toBe(false)
    expect(nvidiaSandboxProbe('test', pass).executionPassed).toBe(false)
    expect(nvidiaSandboxProbe('test', (program, args) => ({
      ok: program === 'openshell', elapsedMs: 1, output: args.includes('exec') ? 'PHOENIX_NVIDIA_PROBE' : '',
    })).executionPassed).toBe(true)
  })

  it('rejects mismatched certificates and failed OMS; installs exact bytes only once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phoenix-nvidia-test-'))
    try {
      const source = join(dir, 'test-skill')
      mkdirSync(source)
      const body = '---\nname: test-skill\ndescription: Test\n---\n'
      writeFileSync(join(source, 'SKILL.md'), body)
      writeFileSync(join(source, 'skill.oms.sig'), 'fixture-signature')
      const cert = join(dir, 'cert.pem')
      writeFileSync(cert, 'fixture-cert')
      const pin = createHash('sha256').update('fixture-cert').digest('hex')
      const root = join(dir, 'skills')
      expect(() => installNvidiaSkill(source, cert, '0'.repeat(64), root, pass)).toThrow(/pin mismatch/)
      expect(() => verifyNvidiaSkill(source, cert, pin, fail)).toThrow(/verification failed/)
      expect(existsSync(root)).toBe(false)
      const target = installNvidiaSkill(source, cert, pin, root, pass)
      expect(readFileSync(join(target, 'SKILL.md'), 'utf8')).toBe(body)
      expect(() => installNvidiaSkill(source, cert, pin, root, pass)).toThrow(/already exists/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('NVIDIA catalog and adaptive resource advice', () => {
  it('never selects GPU without verified capability or memory headroom', () => {
    expect(chooseNvidiaRoute(16000, 12000, 4000, true).backend).toBe('gpu')
    expect(chooseNvidiaRoute(16000, 12000, 4000, false).backend).toBe('cpu')
    expect(chooseNvidiaRoute(16000, 4500, 4000, true).backend).toBe('cpu')
    expect(chooseNvidiaRoute(1000, 12000, 4000, true).backend).toBe('defer')
  })
  it('stores official metadata without treating signatures as verified', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'phoenix-nvidia-catalog-'))
    try {
      const snapshot = await refreshNvidiaCatalog(dir, async () => new Response(JSON.stringify({
        sha: 'a'.repeat(40), truncated: false, tree: [
          { type: 'blob', path: 'skills/test/SKILL.md' }, { type: 'blob', path: 'skills/test/skill.oms.sig' },
        ],
      })))
      expect(snapshot.skills).toEqual([{ path: 'skills/test', signaturePresent: true, verified: false }])
      await expect(refreshNvidiaCatalog(dir, async () => new Response(JSON.stringify({ truncated: true })))).rejects.toThrow()
      expect(JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8'))).toEqual(snapshot)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('NVIDIA local services', () => {
  it('does not allow remote addresses or follow redirects', async () => {
    const { probeNvidiaService, rerankNvidia } = await import('../src/nvidia-services.ts')
    const request = async () => { throw new Error('unexpected network') }
    expect((await probeNvidiaService('cuopt', 'https://example.com', request)).reachable).toBe(false)
    await expect(rerankNvidia('https://example.com', { model: 'm', query: 'q', passages: ['a'] }, request)).rejects.toThrow(/loopback/)
  })
  it('reranks via documented endpoint and rejects duplicate indexes', async () => {
    const { rerankNvidia } = await import('../src/nvidia-services.ts')
    const input = { model: 'm', query: 'q', passages: ['a', 'b'] }
    const result = await rerankNvidia('http://127.0.0.1:8000', input, async (url, options) => {
      expect(url).toBe('http://127.0.0.1:8000/v1/ranking')
      expect(options?.redirect).toBe('error')
      expect((JSON.parse(typeof options?.body === 'string' ? options.body : '{}') as { truncate?: unknown }).truncate).toBe('NONE')
      return new Response(JSON.stringify({ rankings: [{ index: 0, logit: 0 }, { index: 1, logit: 2 }] }))
    })
    expect(result.map(row => row.index)).toEqual([1, 0])
    await expect(rerankNvidia('http://127.0.0.1:8000', input, async () => new Response(JSON.stringify({
      rankings: [{ index: 0, logit: 0 }, { index: 0, logit: 2 }],
    })))).rejects.toThrow(/Invalid ranking/)
  })
})

describe('NVIDIA inference and optimization operations', () => {
  it('returns actual inference text and distinguishes truncation', async () => {
    const { nvidiaChat } = await import('../src/nvidia-services.ts')
    const answer = await nvidiaChat('http://127.0.0.1:8000', { model: 'm', prompt: 'q' }, async (url, init) => {
      expect(url).toBe('http://127.0.0.1:8000/v1/chat/completions')
      expect((JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { stream?: unknown }).stream).toBe(false)
      return new Response(JSON.stringify({ choices: [{ message: { content: 'answer' }, finish_reason: 'length' }] }))
    })
    expect(answer).toEqual({ content: 'answer', complete: false })
  })
  it('does not confuse queued optimization with solved optimization', async () => {
    const { submitCuopt, readCuoptSolution } = await import('../src/nvidia-services.ts')
    const origin = 'http://127.0.0.1:5000'
    const result = await submitCuopt(origin, { test: 1 }, async () => new Response(JSON.stringify({ reqId: 'job-1' })))
    expect(result.requestId).toBe('job-1')
    expect((await readCuoptSolution(origin, 'job-1', async () => new Response('{}'))).state).toBe('unconfirmed')
    expect((await readCuoptSolution(origin, 'job-1', async () => new Response(JSON.stringify({ response: { solver_response: { status: 0 } } })))).state).toBe('solved')
    await expect(readCuoptSolution(origin, '../bad')).rejects.toThrow()
  })
})
