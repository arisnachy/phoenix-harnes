import { EventEmitter, once } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { codexProcess, finishProcessSetup } from '../src/codex-discovery.ts'

describe('Codex metadata stdio resilience', () => {
  it('owns child stdin errors so a late EPIPE cannot crash the PHOENIX Host', () => {
    const resume = vi.fn()
    const child = new EventEmitter() as EventEmitter & {
      stderr: { resume(): void }
      stdin: EventEmitter
    }
    child.stderr = { resume }
    child.stdin = new EventEmitter()

    finishProcessSetup(child as never)

    expect(child.stdin.listenerCount('error')).toBeGreaterThan(0)
    expect(() => {
      child.stdin.emit(
        'error',
        Object.assign(new Error('broken pipe'), { code: 'EPIPE' }),
      )
    }).not.toThrow()
    expect(resume).toHaveBeenCalledOnce()
  })
})


describe('Codex metadata teardown source contract', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/codex-discovery.ts', import.meta.url)), 'utf8')

  it('gives app-server EOF time to flush model cache before force-killing the process tree', () => {
    expect(source).toContain('const CODEX_METADATA_EXIT_GRACE_MS = 3_000')
    expect(source).toContain('await waitForNaturalCodexExit(child, CODEX_METADATA_EXIT_GRACE_MS)')
    expect(source).toContain('failed to write models cache: background task failed')
    expect(source.indexOf('await waitForNaturalCodexExit')).toBeLessThan(source.indexOf("spawnSync('taskkill'"))
  })

  it('starts the active managed Codex entrypoint with the discovery arguments', async () => {
    const home = await mkdtemp(join(tmpdir(), 'phoenix managed codex '))
    try {
      const runtime = join(home, 'codex-cli')
      await mkdir(runtime)
      const bin = 'managed codex.cjs'
      await writeFile(join(runtime, 'active.json'), JSON.stringify({ schema: 1, version: '1.2.3', bin }))
      await writeFile(join(runtime, bin), 'console.log(JSON.stringify(process.argv.slice(2)))\n')
      vi.stubEnv('DSH_HOME', home)
      vi.stubEnv('CODEX_HOME', home)
      vi.stubEnv('PHOENIX_CODEX_SQLITE_HOME', home)

      const child = codexProcess(AbortSignal.timeout(5_000))
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => { stdout += chunk })
      await expect(once(child, 'close')).resolves.toEqual([0, null])
      expect(JSON.parse(stdout)).toEqual([
        '-c', 'features.plugins=false', '-c', 'skills.bundled.enabled=false', 'app-server', '--listen', 'stdio://',
      ])
    } finally {
      vi.unstubAllEnvs()
      await rm(home, { recursive: true, force: true })
    }
  })
})
