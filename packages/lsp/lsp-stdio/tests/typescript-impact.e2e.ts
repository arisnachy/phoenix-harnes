/** Real local TypeScript server: check cross-file impact after an on-disk edit. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { Context } from '@phoenix-ai/cordis'
import LocalSubprocessRuntime from '@phoenix-ai/dsh-subprocess-local'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import Lsp from '@phoenix-ai/dsh-lsp'
import * as LspLocal from '@phoenix-ai/dsh-lsp-stdio'

const require = createRequire(import.meta.url)
let workspace: string
let ctx: Context
beforeAll(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'lsp-impact-')))
  await writeFile(join(workspace, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext' } }))
  await writeFile(join(workspace, 'api.ts'), 'export function target() { return 1 }\n')
  await writeFile(join(workspace, 'caller.ts'), 'import { target } from "./api.js"\nexport function caller() { return target() }\n')
  ctx = new Context()
  await ctx.plugin(Lsp)
  await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(LocalFileSystem, { cwd: process.cwd() })
  await ctx.plugin(LspLocal, {
    servers: {
      typescript: {
        command: process.execPath,
        args: [require.resolve('typescript-language-server/lib/cli.mjs'), '--stdio'],
        initializationOptions: { tsserver: { path: require.resolve('typescript/lib/tsserver.js') }, disableAutomaticTypingAcquisition: true },
        extensionToLanguage: { '.ts': 'typescript', '.tsx': 'typescriptreact' },
      },
    },
  })
}, 60_000)

afterAll(async () => {
  if (ctx) await ctx.fiber.dispose()
  if (workspace) await rm(workspace, { recursive: true, force: true })
})

async function refs(filePath = 'api.ts', character = 17) {
  const result = await ctx.lsp.query({ operation: 'findReferences', filePath, position: { line: 0, character }, workspaceRoot: workspace })
  if (result.kind !== 'locations') throw new Error('Expected reference locations')
  return result.locations
}

async function calls(operation: 'incomingCalls' | 'outgoingCalls', filePath: string, symbol: string) {
  const result = await ctx.lsp.query({ operation, filePath, symbol, position: { line: 0, character: 0 }, workspaceRoot: workspace })
  if (result.kind !== 'calls') throw new Error('Expected direct call edges')
  return result.edges
}
describe('real TypeScript server incremental impact', () => {
  it('finds cross-file references and does not retain removed call sites after refreshing edited sources', async () => {
    await ctx.lsp.query({ operation: 'goToDefinition', filePath: 'caller.ts', position: { line: 1, character: 34 }, workspaceRoot: workspace })
    await expect.poll(async () => (await refs()).some(location => location.uri.endsWith('/caller.ts') && location.range.start.line === 1), { timeout: 10000, interval: 100 }).toBe(true)
    const before = await refs()
    expect(before.some(location => location.uri.endsWith('/caller.ts') && location.range.start.line === 1)).toBe(true)
    const incoming = await calls('incomingCalls', 'api.ts', 'target')
    expect(incoming.some(edge => edge.from.name === 'caller' && edge.to.name === 'target' && edge.fromRanges.some(range => range.start.line === 1))).toBe(true)
    const outgoing = await calls('outgoingCalls', 'caller.ts', 'caller')
    expect(outgoing.some(edge => edge.from.name === 'caller' && edge.to.name === 'target')).toBe(true)
    // On-disk change occurs outside the server. Querying the modified document
    // uses the real provider's fresh didOpen lifecycle, not a text-only index.
    await writeFile(join(workspace, 'caller.ts'), 'export function caller() { return 2 }\n')
    await ctx.lsp.query({ operation: 'hover', filePath: 'caller.ts', position: { line: 0, character: 16 }, workspaceRoot: workspace })
    const after = await refs()
    expect(after.some(location => location.uri.endsWith('/caller.ts'))).toBe(false)
    expect(after.some(location => location.uri.endsWith('/api.ts'))).toBe(true)
    expect(await calls('outgoingCalls', 'caller.ts', 'caller')).toEqual([])
    expect((await calls('incomingCalls', 'api.ts', 'target')).some(edge => edge.from.name === 'caller')).toBe(false)
    // Add the call back at a different line; verify the graph has changed.
    await writeFile(join(workspace, 'caller.ts'), 'import { target } from "./api.js"\n\n\nexport function caller() { return target() }\n')
    await ctx.lsp.query({ operation: 'hover', filePath: 'caller.ts', position: { line: 3, character: 16 }, workspaceRoot: workspace })
    const updated = await refs()
    expect(updated.some(location => location.uri.endsWith('/caller.ts') && location.range.start.line === 3)).toBe(true)
    expect(updated.some(location => location.uri.endsWith('/caller.ts') && location.range.start.line === 1)).toBe(false)
    const newEdges = await calls('incomingCalls', 'api.ts', 'target')
    expect(newEdges.some(edge => edge.from.name === 'caller' && edge.fromRanges.some(range => range.start.line === 3))).toBe(true)
    expect(newEdges.some(edge => edge.from.name === 'caller' && edge.fromRanges.some(range => range.start.line === 1))).toBe(false)
    // No explicit didOpen of caller.ts after this edit. The same live TS
    // project index must eventually observe the changed dependency itself.
    const changedAt = Date.now()
    await writeFile(join(workspace, 'caller.ts'), 'export function caller() { return 3 }\n')
    await expect.poll(async () => (await calls('incomingCalls', 'api.ts', 'target')).some(edge => edge.from.name === 'caller'), { timeout: 10000, interval: 100 }).toBe(false)
    console.info('TypeScript dependency invalidation ms:', Date.now() - changedAt)
  }, 60_000)
})
