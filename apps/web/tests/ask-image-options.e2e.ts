// Real keyless Web composition, scoped attachment bytes, and pending Ask UI.
// No LLM, external resource, or private photo participates in this test.
import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type {} from '@phoenix-ai/dsh-attachment'
import type {} from '@phoenix-ai/dsh-user-questions'
import { fixtureUserPrompts, launchWebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot } from './support.ts'

it('renders real session-owned raster options in Ask and returns the label', async () => {
  // A completed keyless replay binds the same real resident chat as the user does.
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
    const initial = page.locator('[data-question-key]')
    await initial.waitFor({ timeout: 30_000 })
    await initial.getByRole('checkbox', { name: 'Blue' }).click()
    const custom = initial.getByRole('textbox')
    await custom.fill('Include accessibility notes')
    await custom.press('Enter')
    const sessionId = await settled
    await expect.poll(() => initial.count(), { timeout: 10_000 }).toBe(0)
    const session = scaffold.ctx.sessions.get(sessionId)
    if (session === undefined) throw Error('No live session')
    const agent = scaffold.ctx.agents.get(session.id)
    if (agent === undefined) throw Error('No live root')
    const images = await Promise.all(['sage', 'sand'].map(async (name) => {
      const encoded = await page.evaluate((theme) => {
        const canvas = document.createElement('canvas')
        canvas.width = 240
        canvas.height = 144
        const g = canvas.getContext('2d')
        if (g === null) throw Error('Canvas unavailable')
        const sage = theme === 'sage'
        g.fillStyle = sage ? '#1b3029' : '#eee4d0'
        g.fillRect(0, 0, 240, 144)
        g.fillStyle = sage ? '#b8cf9f' : '#a75b39'
        g.fillRect(12, 12, 216, 22)
        g.fillRect(12, 45, 78, 77)
        g.fillRect(102, 45, 126, 9)
        g.fillRect(102, 62, 108, 6)
        g.fillRect(102, 74, 116, 6)
        g.fillRect(102, 96, 57, 24)
        return canvas.toDataURL('image/png').split(',')[1] ?? ''
      }, name)
      return scaffold.ctx.attachments.saveImage({ data: Buffer.from(encoded, 'base64'), mediaType: 'image/png', name: name + '.png' })
    }))
    session.append('turn/start', { turn: 2 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Compare these two synthetic designs.' },
        ...images.map(attachment => ({ type: 'image' as const, attachment }))],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const asked = scaffold.ctx.userQuestions.ask({
      agent, questions: [{
        id: 'design', header: 'Design review', question: 'Choose a visual direction', requireHuman: true,
        options: [
          { label: 'Sage', visual: { kind: 'image', attachmentId: images[0]!.attachmentId, caption: 'Sage editorial' } },
          { label: 'Sand', visual: { kind: 'image', attachmentId: images[1]!.attachmentId, caption: 'Sand editorial' } },
        ],
      }],
    })
    // Show a Host admission failure immediately instead of waiting on the UI.
    const composer = page.locator('[data-question-key]')
    await Promise.race([
      composer.waitFor({ timeout: 20_000 }),
      asked.then(() => { throw Error('Question finished before its preview rendered') }),
    ])
    for (const caption of ['Sage editorial', 'Sand editorial']) {
      const image = composer.getByRole('img', { name: caption })
      await image.waitFor({ timeout: 15_000 })
      await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBe(240)
      expect(await image.getAttribute('src')).toMatch(/^blob:/u)
    }
    // Comparisons should show both previews together at a wide desktop seat.
    const positions = await composer.locator('img').evaluateAll(elements => elements.map((el) => {
      const rect = el.getBoundingClientRect()
      return { x: rect.x, y: rect.y, bottom: rect.bottom }
    }))
    expect(positions).toHaveLength(2)
    expect(Math.abs(positions[0]!.y - positions[1]!.y)).toBeLessThan(5)
    expect(positions[1]!.x).toBeGreaterThan(positions[0]!.x)
    const bodyBottom = await composer.locator('[data-question-scroll]').evaluate(el => el.getBoundingClientRect().bottom)
    expect(Math.max(...positions.map(p => p.bottom))).toBeLessThanOrEqual(bodyBottom)
    if (process.env.PHOENIX_ASK_QA_SCREENSHOT === '1') await saveFailureShot(page, 'ask-image-options-qualified')
    const desktopViewport = page.viewportSize() ?? { width: 1680, height: 1000 }
    await page.setViewportSize({ width: 500, height: 900 })
    await expect.poll(() => composer.locator('img').evaluateAll((elements) => {
      const boxes = elements.map(el => el.getBoundingClientRect())
      return boxes.length === 2 && Math.abs(boxes[0]!.x - boxes[1]!.x) < 5
        && boxes[1]!.y > boxes[0]!.y
        && boxes.every(box => box.width <= window.innerWidth)
    }), { timeout: 10_000 }).toBe(true)
    await page.setViewportSize(desktopViewport)
    await composer.getByRole('radio', { name: 'Sand' }).click()
    await composer.getByRole('button', { name: 'Submit' }).click()
    expect(await asked).toEqual({ answers: [{ id: 'design', selected: ['Sand'] }] })
    await expect.poll(() => composer.count(), { timeout: 10_000 }).toBe(0)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  } finally {
    await browser.close()
    await scaffold.close()
  }
}, 120_000)
