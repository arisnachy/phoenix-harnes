import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { installNvidiaSkill, nvidiaDataProbe, nvidiaDoctor, nvidiaSandboxProbe, verifyNvidiaSkill } from '../src/nvidia-capabilities.ts'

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
