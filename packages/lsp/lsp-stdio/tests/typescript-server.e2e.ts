/**
 * Keyless real-server e2e: drives the real `typescript-language-server` through the full
 * `ctx.lsp` â†’ `dsh-lsp-stdio` stack over the base protocol, exercising all four operations. No API
 * key needed â€” the server is a local dev dependency. This establishes one compatibility floor
 * (TypeScript), not a cross-language claim.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, realpath, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Context } from '@phoenix-ai/cordis'
import LocalSubprocessRuntime from '@phoenix-ai/dsh-subprocess-local'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import Lsp, { type LspQueryRequest, type LspQueryResult } from '@phoenix-ai/dsh-lsp'
import * as LspLocal from '@phoenix-ai/dsh-lsp-stdio'

// Invoke the installed server's Node entrypoint directly, avoiding platform-specific .bin shell shims.
const require = createRequire(import.meta.url)
const serverBin = require.resolve('typescript-language-server/lib/cli.mjs')

let root: string
let ws: string
let ctx: Context

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'lsp-ts-e2e-')))
  ws = join(root, 'proj')
  await mkdir(ws)
  await writeFile(join(ws, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext' } }))
  // A small program with a definition, a reference, an interface + implementation, and a typed value.
  await writeFile(join(ws, 'shapes.ts'), [
    'export interface Shape {',
    '  area(): number',
    '}',
    '',
    'export class Circle implements Shape {',
    '  constructor(private r: number) {}',
    '  area(): number { return Math.PI * this.r * this.r }',
    '}',
    '',
    'export function describe(s: Shape): string {',
    '  return `area=${s.area()}`',
    '}',
    '',
    'const c = new Circle(2)',
    'export const text = describe(c)',
    '',
  ].join('\n'))

  ctx = new Context()
  await ctx.plugin(Lsp)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
  await ctx.plugin(LspLocal, {
    servers: {
      typescript: {
        command: process.execPath,
        args: [serverBin, '--stdio'],
        extensionToLanguage: { '.ts': 'typescript', '.tsx': 'typescriptreact' },
      },
    },
  })
}, 60_000)

afterAll(async () => {
  if (ctx) await ctx.fiber.dispose()
  if (root) await rm(root, { recursive: true, force: true })
})

/** One-based helper mirroring the model contract, converted to the seam's zero-based position. */
function at(operation: LspQueryRequest['operation'], line1: number, char1: number, filePath = 'shapes.ts'): LspQueryRequest {
  return { operation, filePath, position: { line: line1 - 1, character: char1 - 1 }, workspaceRoot: ws }
}

function locations(result: LspQueryResult): readonly { uri: string }[] {
  if (result.kind !== 'locations') throw new Error(`expected locations, got ${result.kind}`)
  return result.locations
}

describe('real typescript-language-server', () => {
  it('resolves the definition of a call site to its declaration', async () => {
    // `export const text = describe(c)` (line 15): `describe` begins at column 21.
    const result = await ctx.lsp.query(at('goToDefinition', 15, 22))
    const locs = locations(result)
    expect(locs.length).toBeGreaterThanOrEqual(1)
    expect(locs.some(l => l.uri.endsWith('shapes.ts'))).toBe(true)
  }, 60_000)

  it('finds references to a symbol including its declaration', async () => {
    // References to `describe` from its declaration (line 10, col 17).
    const result = await ctx.lsp.query(at('findReferences', 10, 17))
    const locs = locations(result)
    // At least the declaration plus the call site.
    expect(locs.length).toBeGreaterThanOrEqual(2)
  }, 60_000)

  it('resolves implementations of an interface', async () => {
    // Implementations of `Shape` (line 1, col 18) â†’ Circle.
    const result = await ctx.lsp.query(at('goToImplementation', 1, 18))
    const locs = locations(result)
    expect(locs.length).toBeGreaterThanOrEqual(1)
  }, 60_000)

  it('resolves a named symbol after its declaration moves and identifies a real linked test', async () => {
    const original = await readFile(join(ws, 'shapes.ts'), 'utf8')
    await writeFile(join(ws, 'shapes.spec.ts'), "import { Circle, describe } from './shapes.js'\nimport assert from 'node:assert/strict'\nassert.match(describe(new Circle(1)), /^area=/)\n")
    const query = { ...at('findReferences', 1, 1), symbol: 'describe' }
    const first = await ctx.lsp.query(query)
    expect(first.kind).toBe('locations')
    if (first.kind !== 'locations') throw new Error('Expected references')
    expect(first.locations.some(l => l.uri.endsWith('shapes.spec.ts'))).toBe(true)
    expect(first.locations.some(l => l.uri.endsWith('shapes.ts') && l.range.start.line === 9)).toBe(true)
    try {
      await writeFile(join(ws, 'shapes.ts'), '\n\n\n' + original)
      const moved = await ctx.lsp.query(query)
      if (moved.kind !== 'locations') throw new Error('Expected references')
      expect(moved.locations.some(l => l.uri.endsWith('shapes.ts') && l.range.start.line === 12)).toBe(true)
      expect(moved.locations.some(l => l.uri.endsWith('shapes.spec.ts'))).toBe(true)
      await expect(ctx.lsp.query({ ...query, symbol: 'notARealSymbol' })).rejects.toThrow(/found 0/)
      await expect(ctx.lsp.query({ ...query, symbol: 'area' })).rejects.toThrow(/found 2/)
      await writeFile(join(root, 'outside.ts'), 'export function describe() {}\n')
      await expect(ctx.lsp.query({ ...query, filePath: '../outside.ts' })).rejects.toThrow(/outside the workspace/)
    } finally {
      await writeFile(join(ws, 'shapes.ts'), original)
    }
  }, 60_000)

  it('returns hover information for a typed symbol', async () => {
    // Hover on `Circle` in `new Circle(2)` (line 14, col 15).
    const result = await ctx.lsp.query(at('hover', 14, 15))
    expect(result.kind).toBe('hover')
    if (result.kind === 'hover') {
      expect(result.hover).not.toBeNull()
      expect(result.hover?.contents).toContain('Circle')
    }
  }, 60_000)
})
