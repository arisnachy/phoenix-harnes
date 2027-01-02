// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBrowserFormWorkflow } from '../src/form-workflow.ts'

const hitDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  if (hitDescriptor) Object.defineProperty(document, 'elementFromPoint', hitDescriptor)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})
beforeEach(() => {
  document.body.innerHTML = `
    <form id="survey">
      <input id="name" name="name">
      <input id="subject" name="subject">
      <button type="button" class="suggestion">Maths</button>
      <div class="chosen"></div>
      <button type="submit">Send</button>
    </form>
    <div id="receipt"></div>
  `
})
const evaluate = async (expression: string): Promise<unknown> => eval(expression)
const instantPause = async (_milliseconds: number): Promise<void> => {}

describe('one-call form workflow', () => {
  it('fills and verifies a simple unsent form in one browser call', async () => {
    const submit = vi.fn((event: Event) => event.preventDefault())
    document.querySelector('form')!.addEventListener('submit', submit)
    const operation = vi.fn(evaluate)
    const result = await runBrowserFormWorkflow({
      phases: [[{ operation: 'fill', name: 'name', value: 'Kira' }]],
      checks: [{ operation: 'verify', selector: '#name', value: 'Kira' }],
    }, operation, instantPause)
    expect(result).toMatchObject({ ok: true, stage: 'verified', checksPassed: 1, submitted: false })
    expect(operation).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
  })

  it('detects a reactive field reset before reporting a verified fill', async () => {
    const input = document.querySelector<HTMLInputElement>('#name')!
    input.addEventListener('change', () => queueMicrotask(() => { input.value = '' }))
    const result = await runBrowserFormWorkflow({
      phases: [[{ operation: 'fill', name: 'name', value: 'Kira' }]],
      checks: [{ operation: 'verify', selector: '#name', value: 'Kira' }],
    }, evaluate, instantPause)
    expect(result).toMatchObject({ ok: false, stage: 'verification', submitted: false })
  })

  it('fills, selects, verifies a committed chip and submits exactly once', async () => {
    const submit = vi.fn((event: Event) => {
      event.preventDefault()
      document.querySelector('#receipt')!.textContent = 'Submission confirmed. Maths'
    })
    document.querySelector('form')!.addEventListener('submit', submit)
    const suggestion = document.querySelector('.suggestion')!
    vi.spyOn(suggestion, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 50, 100, 30))
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => suggestion })
    suggestion.addEventListener('click', () => {
      document.querySelector('.chosen')!.innerHTML = '<span class="chip">Maths</span>'
    })
    const operation = vi.fn(evaluate)
    const result = await runBrowserFormWorkflow({
      phases: [
        [{ operation: 'fill', name: 'name', value: 'Kira' },
          { operation: 'fill', name: 'subject', value: 'Maths' }],
        [{ operation: 'click', selector: '#survey button.suggestion', text: 'Maths' }],
      ],
      checks: [
        { operation: 'verify', selector: '#name', value: 'Kira' },
        { operation: 'verify', selector: '.chosen .chip', value: 'Maths' },
      ],
      submit: { selector: '#survey', confirmation: true },
      expectedReceiptText: 'Submission confirmed',
    }, operation, instantPause, window.location.href)
    expect(result).toMatchObject({
      ok: true, stage: 'receipt', actionsCompleted: 3,
      checksPassed: 2, submitted: true, receiptConfirmed: true,
    })
    expect(submit).toHaveBeenCalledTimes(1)
    // Two phases, one verification, one submit and one receipt: no model callbacks.
    expect(operation).toHaveBeenCalledTimes(5)
  })
  it('refuses a click phase after an earlier reactive phase changes the observed route', async () => {
    const observed = window.location.href
    const input = document.querySelector<HTMLInputElement>('#subject')!
    const suggestion = document.querySelector('.suggestion')!
    const clicked = vi.fn()
    const submitted = vi.fn((event: Event) => { event.preventDefault() })
    suggestion.addEventListener('click', clicked)
    document.querySelector('form')!.addEventListener('submit', submitted)
    input.addEventListener('change', () => { window.history.pushState(null, '', '/different-form') })
    try {
      const result = await runBrowserFormWorkflow({
        phases: [[{ operation: 'fill', name: 'subject', value: 'Maths' }],
          [{ operation: 'click', selector: '.suggestion', text: 'Maths' }]],
        checks: [{ operation: 'verify', selector: '.chosen', value: 'Maths' }],
        submit: { selector: '#survey', confirmation: true },
      }, evaluate, instantPause, observed)
      expect(result).toMatchObject({ ok: false, stage: 'actions', phase: 2, actionsCompleted: 1,
        submitted: false, reason: 'CLICK_DOCUMENT_CHANGED' })
      expect(clicked).not.toHaveBeenCalled()
      expect(submitted).not.toHaveBeenCalled()
    } finally { window.history.replaceState(null, '', observed) }
  })
  it('does not submit when an autocomplete is only a typed draft', async () => {
    const submit = vi.fn((event: Event) => { event.preventDefault() })
    document.querySelector('form')!.addEventListener('submit', submit)
    const operation = vi.fn(evaluate)
    const result = await runBrowserFormWorkflow({
      phases: [[{ operation: 'fill', selector: '#subject', value: 'Maths' }]],
      checks: [{ operation: 'verify', selector: '.chosen .chip', value: 'Maths' }],
      submit: { selector: '#survey', confirmation: true },
    }, operation, instantPause)
    expect(result).toMatchObject({
      ok: false, stage: 'verification', actionsCompleted: 1, checksPassed: 0,
      submitted: false, reason: 'TARGET_NOT_FOUND',
    })
    expect(submit).not.toHaveBeenCalled()
    expect(operation).toHaveBeenCalledTimes(2)
  })
  it('never retries a submission when confirmation text does not match', async () => {
    const submit = vi.fn((event: Event) => {
      event.preventDefault()
      document.querySelector('#receipt')!.textContent = 'We received your request'
    })
    document.querySelector('form')!.addEventListener('submit', submit)
    const result = await runBrowserFormWorkflow({
      phases: [[{ operation: 'fill', selector: '#name', value: 'Demo' }]],
      checks: [{ operation: 'verify', selector: '#name', value: 'Demo' }],
      submit: { selector: '#survey', confirmation: true },
      expectedReceiptText: 'Submitted successfully',
    }, evaluate, instantPause)
    expect(result).toMatchObject({
      ok: false, stage: 'receipt', submitted: true, receiptConfirmed: false,
      reason: 'RECEIPT_TEXT_NOT_FOUND',
    })
    expect(submit).toHaveBeenCalledTimes(1)
  })
})
