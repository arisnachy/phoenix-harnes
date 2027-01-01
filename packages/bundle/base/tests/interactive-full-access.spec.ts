import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@phoenix-ai/cordis'
import { evaluate } from '@phoenix-ai/cordis-plugin-loader'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { composeEntries, loadOverlayPatches } from '@phoenix-ai/dsh-app-boot'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import ApprovalService, { setApprovalPolicy, type ApprovalPolicy } from '@phoenix-ai/dsh-user-approval'
import PermissionPresetService, { type Config as PermissionConfig } from '@phoenix-ai/dsh-permission-presets'

const base = loadOverlayPatches('permission regression', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
const web = loadOverlayPatches('permission regression', fileURLToPath(new URL('../../web-app/cordis.patch.yml', import.meta.url)))
const headless = loadOverlayPatches('permission regression', fileURLToPath(new URL('../../headless/cordis.patch.yml', import.meta.url)))

async function fixture(surface: 'web' | 'headless', mode: 'workspace-write' | 'danger-full-access' = 'workspace-write') {
  const rows = composeEntries([base, surface === 'web' ? web : headless])
  const approval = rows.find(row => row.id === 'approval')?.config as { policy: ApprovalPolicy | { __jsExpr: string } }
  const policy = typeof approval.policy === 'string' ? approval.policy
    : evaluate({ process: { env: { DSH_PERMISSION_MODE: mode } } }, approval.policy.__jsExpr) as ApprovalPolicy
  const config = rows.find(row => row.id === 'permission')?.config as PermissionConfig
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(ApprovalService, { policy, timeoutMs: 20 })
  ctx.provide('shell', {
    sandboxMode: mode,
    resolve() { throw Error('No shell calls in this test.') },
    run() { throw Error('No shell calls in this test.') },
    start() { throw Error('No shell calls in this test.') },
  })
  await ctx.plugin(PermissionPresetService, config)
  const session = ctx.sessions.create(SessionId('permission-regression'))
  ctx.permissionPresets.set(session, 'danger-full-access')
  const agent = { session } as unknown as Agent
  const request = () => ctx.approval.request({
    agent, toolName: 'reviewed_external_test', reason: 'Private fictional report, no external write.', risk: 'high',
  })
  return { ctx, session, request }
}

describe('interactive full access and required approvals', () => {
  it.each(['workspace-write', 'danger-full-access'] as const)('keeps full file access while delivering an exact mandatory question in Web (%s)', async (mode) => {
    const h = await fixture('web', mode)
    try {
      const decide = vi.fn(async () => 'allowed-once' as const)
      h.ctx.on('approval/request', decide, { prepend: true })
      expect(h.ctx.permissionPresets.current(h.session.events)).toBe('danger-full-access')
      h.session.append('turn/start', { turn: 1 })
      await expect(h.request()).resolves.toBe('allowed-once')
      expect(decide).toHaveBeenCalledTimes(1)
      expect(h.session.events.filter(event => event.type === 'approval/decided').map(event => event.data.outcome)).toEqual(['allowed-once'])
    } finally { await h.ctx.fiber.dispose() }
  })

  it('does not grant a reviewed action if the interactive answer rejects it', async () => {
    const h = await fixture('web')
    try {
      const decide = vi.fn(async () => 'rejected' as const)
      h.ctx.on('approval/request', decide, { prepend: true })
      h.session.append('turn/start', { turn: 1 })
      await expect(h.request()).resolves.toBe('rejected')
      expect(decide).toHaveBeenCalledTimes(1)
    } finally { await h.ctx.fiber.dispose() }
  })

  it('rejects an unanswered high-risk request at its deadline', async () => {
    const h = await fixture('web')
    vi.useFakeTimers()
    try {
      h.ctx.on('approval/request', () => new Promise<never>(() => {}), { prepend: true })
      h.session.append('turn/start', { turn: 1 })
      const pending = h.request()
      await vi.advanceTimersByTimeAsync(21)
      await expect(pending).resolves.toBe('rejected')
    } finally {
      vi.useRealTimers()
      await h.ctx.fiber.dispose()
    }
  })
  it('preserves explicit never and the headless fail-closed policy', async () => {
    for (const surface of ['web', 'headless'] as const) {
      const h = await fixture(surface)
      try {
        if (surface === 'web') {
          setApprovalPolicy(h.session, 'never')
          expect(h.ctx.permissionPresets.current(h.session.events)).toBe('custom')
        }
        const decide = vi.fn(async () => 'allowed-once' as const)
        h.ctx.on('approval/request', decide, { prepend: true })
        h.session.append('turn/start', { turn: 1 })
        await expect(h.request()).resolves.toBe('rejected')
        expect(decide).not.toHaveBeenCalled()
      } finally { await h.ctx.fiber.dispose() }
    }
  })
})
