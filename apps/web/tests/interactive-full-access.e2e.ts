// Local keyless integration: verify the modern composer menu and its actual
// Host policy without contacting any provider or invoking an external tool.
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'
import { effectiveApprovalPolicy } from '@phoenix-ai/dsh-user-approval'
import type {} from '@phoenix-ai/dsh-permission-presets'
import type {} from '@phoenix-ai/dsh-sandbox-policy'

it('enables full local access through the actual menu while preserving interactive authorization', async () => {
  const scaffold = await launchWebScaffold()
  const browser = await chromium.launch()
  try {
    const page = await newEnglishPage(browser)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    await page.getByRole('button', { name: 'Access mode, current: Workspace Write' }).click()
    await page.getByRole('menuitem', { name: 'Full access' }).click()
    const dialog = page.getByRole('dialog', { name: 'Enable Full access?' })
    await dialog.waitFor({ timeout: 10_000 })
    expect(await dialog.getByText('Operations that require authorization still ask for confirmation.', { exact: false }).count()).toBe(1)
    const enable = dialog.getByRole('button', { name: 'Enable Full access' })
    expect(await enable.isDisabled()).toBe(true)
    await dialog.getByRole('checkbox').check()
    await enable.click()
    await page.getByRole('button', { name: 'Access mode, current: Full access' }).waitFor({ timeout: 10_000 })
    const active = scaffold.ctx.sessions.list().find(session => scaffold.ctx.permissionPresets.current(session.events) === 'danger-full-access')
    expect(active).toBeDefined()
    expect(effectiveApprovalPolicy(active?.events ?? []) ?? scaffold.ctx.approval.config.policy).toBe('ask')
    expect(active?.events.some(event => event.type === 'sandbox/mode' && event.data.mode === 'danger-full-access')).toBe(true)
  } finally {
    await browser.close()
    await scaffold.close()
  }
}, 120_000)
