/**
 * The bundle's substance is its patch file: the `dsh.bundle.patch` manifest
 * field must name a real, parseable patch list.
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as yaml from 'js-yaml'
import { entryListSchema } from '@phoenix-ai/cordis-plugin-include'
import { evaluate } from '@phoenix-ai/cordis-plugin-loader'

describe('dsh-base bundle', () => {
  it('declares a parseable patch list through the dsh.bundle.patch manifest field', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const parsed = yaml.load(
      readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    )
    expect(Array.isArray(parsed)).toBe(true)
    // The base layer is one insert list over the empty profile root.
    const rows = (parsed as { insert?: { id?: string; disabled?: unknown; config?: Record<string, unknown> }[] }[]).flatMap(
      patch => patch.insert ?? [],
    )
    expect(rows.length).toBeGreaterThan(50)
    expect(rows.filter(row => row.id === 'cognitive-runtime')).toHaveLength(1)
    const learningIndex = rows.findIndex(row => row.id === 'session-learning')
    const cognitiveIndex = rows.findIndex(row => row.id === 'cognitive-runtime')
    expect(learningIndex).toBeGreaterThanOrEqual(0)
    expect(cognitiveIndex).toBe(learningIndex + 1)
    const cognitive = rows[cognitiveIndex]
    if (cognitive === undefined) throw new Error('base patch must mount cognitive-runtime')
    expect(cognitive.disabled).toBeUndefined()
    expect(cognitive.config).toEqual({
      maxCandidates: 64,
      activeLimit: 8,
      backgroundLimit: 16,
      weights: {
        importance: 1,
        confidence: 1,
        recency: 1,
        urgency: 1,
        goalRelevance: 1,
        novelty: 1,
      },
    })
    expect(cognitive).not.toHaveProperty('tools')
    expect(cognitive).not.toHaveProperty('permissions')
    expect(rows.some(row => row.id === 'agent-loop')).toBe(true)
    expect(rows.some(row => row.id === 'hardness')).toBe(true)
    expect(rows.some(row => row.id === 'hardness-adapters')).toBe(true)
    const hardnessAdapters = rows.find(row => row.id === 'hardness-adapters')
    expect(hardnessAdapters?.disabled).toBeUndefined()
    expect(hardnessAdapters?.config).toMatchObject({ modelTools: false })
    expect(rows.find(row => row.id === 'session-telemetry-otel')?.config?.['mode']).toEqual({
      __jsExpr: "process.env.DSH_TELEMETRY_MODE || 'DISABLED'",
    })
    // Native Codex owns account authorization even before a delegation preset is selected.
    expect(rows.filter(row => row.id === 'subagent-codex')).toEqual([
      { id: 'subagent-codex', name: '@phoenix-ai/dsh-subagent-codex' },
    ])
    expect(rows.filter(row => row.id === 'subagent-codex-auto-review')).toEqual([
      {
        id: 'subagent-codex-auto-review',
        name: '@phoenix-ai/dsh-subagent-codex',
        config: { providerName: 'codex-auto-review', permissionMode: 'approve-for-me' },
      },
    ])
    expect(rows.filter(row => row.id === 'subagent-claude-code')).toHaveLength(0)
    expect(manifest.dependencies).toHaveProperty('@phoenix-ai/dsh-subagent-codex', 'workspace:^')
    expect(manifest.dependencies).not.toHaveProperty('@phoenix-ai/dsh-subagent-claude-code')
    expect(manifest.dependencies).toHaveProperty('@phoenix-ai/dsh-mcp-connector-registry', 'workspace:^')
    expect(rows.find(row => row.id === 'agent-default-model')?.config).toEqual({
      provider: 'openrouter',
      model: 'openrouter/free',
    })
    expect(rows.find(row => row.id === 'llm-pi-ai')?.config).toEqual({
      providers: {
        'openai-codex': {},
        openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' },
        google: { apiKeyEnv: 'GEMINI_API_KEY' },
        'google-antigravity': {},
        'chatgpt-web': {},
      },
    })
  })

  it('keeps Google Workspace loadable before a Desktop OAuth client id is configured', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const parsed = yaml.load(
      readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'),
      { schema: entryListSchema },
    )
    if (!Array.isArray(parsed)) throw new TypeError('base patch must parse to a patch list')
    const rows = parsed.flatMap((patch): Record<string, unknown>[] =>
      typeof patch === 'object' && patch !== null
        ? (patch as { insert?: Record<string, unknown>[] }).insert ?? []
        : [],
    )
    const google = rows.find(candidate => candidate.id === 'authorization-google')
    if (google === undefined) throw new Error('base patch must mount authorization-google')
    expect(google.disabled).toBeUndefined()
    expect((google.config as Record<string, unknown>)?.clientId).toEqual({
      __jsExpr: 'process.env.PHOENIX_GOOGLE_OAUTH_CLIENT_ID',
    })
  })

  it('keeps the bundled browser actionable in interactive modes while preserving read-only', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const parsed = yaml.load(
      readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'),
      { schema: entryListSchema },
    )
    if (!Array.isArray(parsed)) throw new TypeError('base patch must parse to a patch list')
    const rows = parsed.flatMap((patch): Record<string, unknown>[] =>
      typeof patch === 'object' && patch !== null
        ? (patch as { insert?: Record<string, unknown>[] }).insert ?? []
        : [],
    )
    const browser = rows.find(candidate => candidate.id === 'phoenix-browser')
    if (browser === undefined) throw new Error('base patch must mount phoenix-browser')
    const config = browser.config as Record<string, unknown>
    const env = config.env as Record<string, unknown>
    const expression = (env.PHOENIX_BROWSER_ALLOW_ACTIONS as { __jsExpr?: string } | undefined)?.__jsExpr
    if (expression === undefined) throw new Error('phoenix-browser action policy must be a !!js expression')

    const allowed = (mode?: string, explicit?: string): unknown =>
      evaluate({
        process: {
          env: {
            ...(mode === undefined ? {} : { DSH_PERMISSION_MODE: mode }),
            ...(explicit === undefined ? {} : { PHOENIX_BROWSER_ALLOW_ACTIONS: explicit }),
          },
        },
      }, expression)

    expect(allowed()).toBe('true')
    expect(allowed('workspace-write')).toBe('true')
    expect(allowed('danger-full-access')).toBe('true')
    expect(allowed('read-only')).toBe('false')
    expect(allowed('workspace-write', 'false')).toBe('false')
  })

  it('gates each shell stack by platform with a symmetric disabled expression', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const parsed = yaml.load(
      readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'),
      { schema: entryListSchema },
    )
    if (!Array.isArray(parsed)) throw new TypeError('base patch must parse to a patch list')
    const rows = parsed.flatMap((patch): Record<string, unknown>[] =>
      typeof patch === 'object' && patch !== null
        ? (patch as { insert?: Record<string, unknown>[] }).insert ?? []
        : [],
    )
    // Symmetric gating: each stack's executor and tool rows carry the same
    // platform fact, inverted between the bash and pwsh twins, so exactly one
    // shell stack mounts per host. Evaluate with a platform-scoped context
    // (the `with` scope shadows the global `process`) so both outcomes pin on
    // every host.
    for (const [id, win32, linux] of [
      ['bash-sandbox', true, false],
      ['tool-bash', true, false],
      ['pwsh-sandbox', false, true],
      ['tool-pwsh', false, true],
    ] as const) {
      const row = rows.find(candidate => candidate.id === id)
      if (row === undefined) throw new Error(`base patch must mount ${id}`)
      const expression = (row.disabled as { __jsExpr?: string } | undefined)?.__jsExpr
      if (expression === undefined) throw new Error(`${id} must gate on a !!js disabled expression`)
      expect(Boolean(evaluate({ process: { platform: 'win32' } }, expression)), `${id} on win32`).toBe(win32)
      expect(Boolean(evaluate({ process: { platform: 'linux' } }, expression)), `${id} on linux`).toBe(linux)
    }
    // The platform layer folded into these rows: no separate patch file ships.
    expect(existsSync(resolve(root, 'windows.cordis.patch.yml'))).toBe(false)
  })
})
