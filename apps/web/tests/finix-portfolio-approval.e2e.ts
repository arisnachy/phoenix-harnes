// Keyless full Web composition. The review contains fictional local goals only;
// refusal proves the browser's real control without activating any initiatives.
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { CallId, createMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import type {} from '@phoenix-ai/dsh-user-approval'
import type {} from '@phoenix-ai/dsh-tools'
import { settingsNamespace } from '@phoenix-ai/dsh-settings'
import { createFinixAutonomyTool } from '../../../packages/hardness/adapters/src/finix-autonomy-tool.ts'
import { MemoryProactivityStore, ProactivityEngine } from '../../../packages/hardness/adapters/src/proactivity-engine.ts'
import { fixtureUserPrompts, launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

it('reviews four exact Finix goals in one answerable browser approval and refuses all of them together', async () => {
  const fixture = fileURLToPath(new URL('./snapshots/question-composer/session.jsonl', import.meta.url))
  const scaffold = await launchWebScaffold({ replayFixture: fixture, paceMs: 15 })
  const browser = await chromium.launch()
  try {
    const page = await newEnglishPage(browser)
    await page.goto(scaffold.baseUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await connectFreshWorkspace(page, scaffold.workspaceCwd)
    const prompt = fixtureUserPrompts(await readFile(fixture, 'utf8'))[0]
    if (prompt === undefined) throw Error('Replay is missing its user input')
    const settled = scaffold.whenTurnSettled(30_000)
    const input = page.locator('textarea').first()
    await input.fill(prompt)
    await input.press('Enter')
    const prior = page.locator('[data-question-key]')
    await prior.waitFor({ timeout: 30_000 })
    await prior.getByRole('checkbox', { name: 'Blue' }).click()
    const custom = prior.getByRole('textbox')
    await custom.fill('Include accessibility notes')
    await custom.press('Enter')
    const sessionId = await settled
    await scaffold.ctx.settings.update(settingsNamespace('locale'), { preference: 'es' })
    await expect.poll(() => page.evaluate(() => document.documentElement.lang), { timeout: 10_000 }).toBe('es')
    const session = scaffold.ctx.sessions.get(sessionId)
    if (session === undefined) throw Error('No live test session')
    const agent = scaffold.ctx.agents.get(session.id)
    if (agent === undefined) throw Error('No live root')
    const initiatives = [
      { name: 'Evolución', goal: 'Diseñar y probar mejoras aisladas de un sistema ficticio.', everyMinutes: 15, drafts: true },
      { name: 'Asistencia', goal: 'Preparar listas de tareas ficticias sin enviar nada.', everyMinutes: 20, drafts: false },
      { name: 'Entorno', goal: 'Observar recursos agregados de laboratorio.', everyMinutes: 30, drafts: false },
      { name: 'Creatividad', goal: 'Proponer prototipos originales basados en ejemplos ficticios.', everyMinutes: 45, drafts: true },
    ]
    const args = { operation: 'start-portfolio', initiatives }
    const callId = CallId('qa-finix-portfolio-review')
    const name = 'phoenix_finix_autonomy'
    // The keyless scaffold deliberately uses the standard preset; mount the
    // same native Finix definition with a private memory ledger in this root.
    const engine = new ProactivityEngine(new MemoryProactivityStore(), { execute: async () => { throw Error('Never run') } })
    agent.ctx.tools.register(createFinixAutonomyTool(engine))
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Review my fictional four-line work portfolio.' }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 2, step: 1 })
    session.append('assistant/message', { turn: 2, step: 1, message: createMessage({
      role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'mock' },
      content: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
    }) }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step: 1, callId, name, arguments: JSON.stringify(args) })
    const executed = agent.ctx.tools.execute({ name, arguments: args, agent, callId, signal: new AbortController().signal })
    const panel = page.locator('[data-approval-key]')
    await Promise.race([
      panel.waitFor({ timeout: 20_000 }),
      executed.then(() => { throw Error('Portfolio returned without owner review') }),
    ])
    const review = panel.locator('[data-approval-scroll]')
    const text = await review.innerText()
    for (const initiative of initiatives) {
      expect(text).toContain(initiative.name)
      expect(text.split(initiative.goal)).toHaveLength(2)
      expect(text).toContain(String(initiative.everyMinutes))
    }
    expect(await panel.count()).toBe(1)
    expect(await panel.innerText()).toContain('Decisi\u00f3n autom\u00e1tica: Rechazar')
    expect(await panel.innerText()).toContain('segundos restantes')
    expect(await review.locator('div').first().evaluate(el => getComputedStyle(el).whiteSpace)).toBe('pre-line')
    expect(await review.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    if (process.env.PHOENIX_PORTFOLIO_QA_SCREENSHOT === '1') {
      await saveFailureShot(page, 'finix-portfolio-review-qualified')
      const cardPath = fileURLToPath(new URL('../../../.artifacts/finix-portfolio-review-card.png', import.meta.url))
      await panel.locator(':scope > div').first().screenshot({ path: cardPath })
    }
    await page.setViewportSize({ width: 500, height: 680 })
    const actionsVisible = await panel.locator('button').evaluateAll(buttons => buttons.every((button) => {
      const bounds = button.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= window.innerHeight && bounds.left >= 0 && bounds.right <= window.innerWidth
    }))
    expect(actionsVisible).toBe(true)
    await panel.getByRole('button', { name: /rechazar/i }).first().click()
    expect((await executed).isError).toBe(true)
    expect(await engine.list()).toEqual([])
    await expect.poll(() => panel.count(), { timeout: 10_000 }).toBe(0)
    expect(session.events.filter(event => event.type === 'approval/decided').at(-1)?.data).toMatchObject({ outcome: 'rejected' })

    // The same approval seat must safely accommodate much longer valid goals.
    // The earlier shell replay is platform-dependent; this proves the exact
    // authored approval with real scrolling and no OS shell side effects.
    const longArgs = { operation: 'start-portfolio', initiatives: initiatives.map(line => ({
      ...line, goal: line.goal + ' ' + 'Compare one synthetic observation with a deliberately bounded reversible test. '.repeat(12),
    })) }
    const longCallId = CallId('qa-finix-portfolio-review-long')
    session.append('assistant/message', { turn: 2, step: 1, message: createMessage({
      role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'mock' },
      content: [{ type: 'tool-call', id: longCallId, name, arguments: JSON.stringify(longArgs) }],
    }) }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 2, step: 1, callId: longCallId, name, arguments: JSON.stringify(longArgs) })
    const longExecution = agent.ctx.tools.execute({
      name, arguments: longArgs, agent, callId: longCallId, signal: new AbortController().signal,
    })
    await Promise.race([
      panel.waitFor({ timeout: 20_000 }),
      longExecution.then(() => { throw Error('Long review returned without owner response') }),
    ])
    expect(await review.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    expect(await panel.locator('button').evaluateAll(buttons => buttons.every((button) => {
      const bounds = button.getBoundingClientRect()
      return bounds.top >= 0 && bounds.bottom <= window.innerHeight && bounds.left >= 0 && bounds.right <= window.innerWidth
    }))).toBe(true)
    await panel.getByRole('button', { name: /rechazar/i }).first().click()
    expect((await longExecution).isError).toBe(true)
    expect(await engine.list()).toEqual([])
    await expect.poll(() => panel.count(), { timeout: 10_000 }).toBe(0)
  } finally {
    await browser.close()
    await scaffold.close()
  }
}, 120_000)
