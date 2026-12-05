import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HealthClinicStore } from '../src/health-store.ts'

describe('clinical storage path', () => {
  it('rejects the SQLite memory sentinel instead of starting a non-persistent clinic', () => {
    expect(() => new HealthClinicStore(':memory:')).toThrow('La clínica requiere una ruta persistente privada')
  })

  it('creates the requested durable database before any clinic is configured', () => {
    const root = mkdtempSync(join(tmpdir(), 'phoenix-clinic-path-'))
    const path = join(root, 'private', 'clinic.sqlite')
    try {
      const store = new HealthClinicStore(path)
      try {
        expect(store.initialized()).toBe(false)
        expect(existsSync(path)).toBe(true)
      } finally {
        store.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
