// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { executeBrowserInteraction, browserBatchExpression, browserInteractionExpression } from '../src/browser-interactions.ts'

beforeEach(() => {
  document.body.innerHTML = `
    <form id="web-form" action="/selenium/web/submitted-form.html">
      <label>Text input <input name="my-text" type="text" required></label>
      <label>Password <input name="my-password" type="password"></label>
      <label>Textarea <textarea name="my-textarea"></textarea></label>
      <label>Disabled input <input name="my-disabled" disabled value="locked"></label>
      <label>Readonly input <input name="my-readonly" readonly value="fixed"></label>
      <label>Dropdown (select) <select name="my-select">
        <option value="1">One</option><option value="2">Two</option></select></label>
      <label>Checked checkbox <input name="my-check" type="checkbox" checked></label>
      <label>Default radio <input name="my-radio" type="radio"></label>
      <label>Date picker <input name="my-date" type="date"></label>
      <label>File input <input name="my-file" type="file"></label>
      <input name="secret" type="hidden" value="do-not-touch">
      <button type="submit">Submit</button>
    </form>
    <p id="success" hidden>Received!</p>
  `
})

// JSDOM has no layout or browser hit testing. Explicit geometry/target
// fixtures exercise the serialized policy only, not real pointer timing.
const hitDescriptor = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
afterEach(() => {
  if (hitDescriptor) Object.defineProperty(document, 'elementFromPoint', hitDescriptor)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})
const fixtureHit = (el: Element, hit: Element | null = el, rect = new DOMRect(80, 50, 100, 30)) => {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect)
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit })
}

describe('Kira browser structured controls', () => {
  it('reports only the normalized position of a real visible form action', () => {
    const el = document.querySelector<HTMLInputElement>('[name="my-text"]')!
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 50, 160, 40))
    const filled = executeBrowserInteraction({ operation: 'fill', name: 'my-text', value: 'fixture only' })
    expect(filled.visualPoint).toEqual({ x: 160 / window.innerWidth, y: 70 / window.innerHeight, kind: 'field' })
    expect(JSON.stringify(filled)).not.toContain('fixture only')
    expect(executeBrowserInteraction({ operation: 'verify', name: 'my-text', value: 'fixture only' }).visualPoint).toBeUndefined()
    expect(executeBrowserInteraction({ operation: 'fill', name: 'my-password', value: 'protected' }).visualPoint).toBeUndefined()
  })

  it('serializes source expressions without bundler-only helpers in a fresh DOM realm', () => {
    const fixture = resolve(dirname(fileURLToPath(import.meta.url)), 'browser-interactions.source-smoke.mjs')
    const repoRoot = resolve(dirname(fixture), '../../../..')
    const output = execFileSync(process.execPath, ['--import', 'tsx/esm', fixture], {
      cwd: repoRoot, encoding: 'utf8', timeout: 30_000,
    })
    const expressions = JSON.parse(output.trim()) as Record<'inspect' | 'fill' | 'wait' | 'batch' | 'click', string>
    const dom = new JSDOM(`
      <form><label>Message <input name="message" type="text"></label></form>
      <p>Received!</p>
      <button type="button">Fixture action</button>
    `, { runScripts: 'outside-only', url: 'https://example.test/' })
    try {
      const action = dom.window.document.querySelector('button')!
      const clicked = vi.fn()
      action.addEventListener('click', clicked)
      vi.spyOn(action, 'getBoundingClientRect').mockReturnValue(new DOMRect(80, 50, 100, 30))
      Object.defineProperty(dom.window.document, 'elementFromPoint', { configurable: true, value: () => action })
      expect(dom.window.eval(expressions.click)).toMatchObject({ ok: true, dispatched: true, applicationGoalVerified: false })
      expect(clicked).toHaveBeenCalledOnce()
      expect(dom.window.eval(expressions.inspect)).toMatchObject({ ok: true })
      expect(dom.window.eval(expressions.fill)).toMatchObject({ ok: true })
      expect(dom.window.eval(expressions.wait)).toMatchObject({ ok: true })
      expect(dom.window.eval(expressions.batch)).toMatchObject({ ok: true, completed: 2 })
      expect(dom.window.document.querySelector('[name="message"]')?.getAttribute('value')).toBeNull()
      const message = dom.window.document.querySelector<HTMLInputElement>('[name="message"]')
      expect(message?.value).toBe('Batch Phoenix')
    } finally {
      dom.window.close()
    }
  })

  it('inspects visible fields and flags readonly/disabled without exposing passwords', () => {
    const value = executeBrowserInteraction({ operation: 'inspect' })
    expect(value.ok).toBe(true)
    const controls = JSON.stringify(value.controls)
    expect(controls).toContain('my-text')
    expect(controls).toContain('my-readonly')
    expect(controls).not.toContain('do-not-touch')
    expect(value.forms?.length).toBe(1)
  })
  it('fills text, fictitious password, textarea, selects, checks and dates with observable events', () => {
    const notified: string[] = []
    document.querySelector('[name="my-text"]')?.addEventListener('input', () => { notified.push('input') })
    const values = [
      { operation: 'fill', name: 'my-text', value: 'Phoenix' },
      { operation: 'fill', name: 'my-password', value: 'fake-test-only' },
      { operation: 'fill', name: 'my-textarea', value: 'Example message' },
      { operation: 'select', name: 'my-select', value: 'Two' },
      { operation: 'check', name: 'my-check', checked: false },
      { operation: 'check', name: 'my-radio', checked: true },
      { operation: 'fill', name: 'my-date', value: '2026-10-09' },
    ] as const
    for (const value of values) {
      expect(executeBrowserInteraction(value).ok, value.name).toBe(true)
    }
    expect(notified).toContain('input')
    expect((document.querySelector('[name="my-text"]') as HTMLInputElement).value).toBe('Phoenix')
    expect((document.querySelector('[name="my-select"]') as HTMLSelectElement).value).toBe('2')
    expect((document.querySelector('[name="my-check"]') as HTMLInputElement).checked).toBe(false)
    expect((document.querySelector('[name="my-radio"]') as HTMLInputElement).checked).toBe(true)
    expect((document.querySelector('[name="my-date"]') as HTMLInputElement).value).toBe('2026-10-09')
  })
  it('rejects disabled, readonly, hidden, file and ambiguous targets without touching values', () => {
    for (const name of ['my-disabled','my-readonly','secret','my-file']) {
      expect(executeBrowserInteraction({ operation: 'fill', name, value: 'injected' }).ok).toBe(false)
    }
    expect((document.querySelector('[name="my-readonly"]') as HTMLInputElement).value).toBe('fixed')
    expect((document.querySelector('[name="my-disabled"]') as HTMLInputElement).value).toBe('locked')
    expect((document.querySelector('[name="secret"]') as HTMLInputElement).value).toBe('do-not-touch')
    expect(executeBrowserInteraction({ operation: 'fill', selector: 'input', value: 'oops' }).reason).toBe('TARGET_AMBIGUOUS')
  })
  it('requires a unique form selector and provides a verifiable wait result', () => {
    const button = document.querySelector('button') as HTMLButtonElement
    button.addEventListener('click', (event) => { event.preventDefault(); document.querySelector('#success')?.removeAttribute('hidden') })
    expect(executeBrowserInteraction({ operation: 'click', selector: 'button[type="submit"]' }).reason)
      .toBe('USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION')
    expect(executeBrowserInteraction({ operation: 'submit', selector: 'button[type="submit"]' }).ok).toBe(true)
    expect(executeBrowserInteraction({ operation: 'wait', expectedText: 'Received!' }).ok).toBe(true)
    expect(executeBrowserInteraction({ operation: 'wait', expectedText: 'Absent answer' }).ok).toBe(false)
  })
  it('checks wait text without traversing the full control and form tree', () => {
    const query = vi.spyOn(document, 'querySelectorAll')
    expect(executeBrowserInteraction({ operation: 'wait', expectedText: 'Received!' }).ok).toBe(true)
    expect(query).not.toHaveBeenCalled()
  })
  it('executes a single DOM-snapshot batch and verifies the whole form without screenshots', () => {
    const batch = [
      { operation: 'fill', name: 'my-text', value: 'Kira' },
      { operation: 'fill', name: 'my-textarea', value: 'Encuesta aprobada' },
      { operation: 'select', name: 'my-select', value: 'Two' },
      { operation: 'check', name: 'my-check', checked: false },
    ] as const
    const traversal = vi.spyOn(document, 'querySelectorAll')
    const written = eval(browserBatchExpression([...batch]))
    expect(written).toMatchObject({ ok: true, completed: 4 })
    expect(traversal.mock.calls.filter(([selector]) => selector === '*')).toHaveLength(1)
    traversal.mockRestore()
    const verification = eval(browserBatchExpression([
      { operation: 'verify', name: 'my-text', value: 'Kira' },
      { operation: 'verify', name: 'my-textarea', value: 'Encuesta aprobada' },
      { operation: 'verify', name: 'my-select', value: 'Two' },
      { operation: 'verify', name: 'my-check', checked: false },
    ]))
    expect(verification).toMatchObject({ ok: true, completed: 4 })
    ;(document.querySelector('[name="my-text"]') as HTMLInputElement).value = 'Changed by page'
    const changed = eval(browserBatchExpression([
      { operation: 'verify', name: 'my-text', value: 'Kira' },
    ]))
    expect(changed).toMatchObject({ ok: false, completed: 0, results: [{ reason: 'VALUE_MISMATCH' }] })
    expect((document.querySelector('[name="my-text"]') as HTMLInputElement).value).toBe('Changed by page')
  })
  it('refreshes the shared snapshot if a dynamic form replaces or reveals the next control', () => {
    const extra = document.createElement('input')
    extra.name = 'dynamic-answer'
    const original = document.querySelector('[name="my-text"]') as HTMLInputElement
    original.addEventListener('input', () => {
      original.replaceWith(extra)
    }, { once: true })
    const result = eval(browserBatchExpression([
      { operation: 'fill', name: 'my-text', value: 'step one' },
      { operation: 'fill', name: 'dynamic-answer', value: 'step two' },
    ]))
    expect(result).toMatchObject({ ok: true, completed: 2 })
    expect(extra.value).toBe('step two')
  })
  it('narrows CSS options by exact text and checks committed autocomplete tags rather than draft input', () => {
    document.body.insertAdjacentHTML('beforeend', `
      <section id="subjects">
        <input id="subjectsInput" value="Maths">
        <button type="button" id="suggestion">Maths</button>
        <button type="button">Physics</button>
        <div class="chosen"><span class="chip">No subject</span></div>
      </section>
    `)
    const subject = document.querySelector('#subjects') as HTMLElement
    fixtureHit(subject.querySelector('#suggestion')!)
    subject.querySelector('#suggestion')?.addEventListener('click', () => {
      const chip = subject.querySelector('.chip')
      if (chip) chip.textContent = 'Maths'
    })
    expect(executeBrowserInteraction({ operation: 'verify', selector: '#subjectsInput', value: 'Maths' }).ok).toBe(true)
    expect(executeBrowserInteraction({ operation: 'verify', selector: '#subjects .chip', value: 'Maths' }))
      .toMatchObject({ ok: false, reason: 'VALUE_MISMATCH' })
    expect(executeBrowserInteraction({ operation: 'click', selector: '#subjects button', text: 'Maths' }))
      .toMatchObject({ ok: true, matched: 1 })
    expect(executeBrowserInteraction({ operation: 'verify', selector: '#subjects .chip', value: 'Maths' }).ok).toBe(true)
    expect(executeBrowserInteraction({ operation: 'click', selector: '#subjects button', text: 'Math' }))
      .toMatchObject({ ok: false, reason: 'TARGET_NOT_FOUND' })
  })
  it('dispatches exactly one visible exact click and does not claim the application goal', () => {
    document.body.innerHTML = '<button type="button" id="target">Save</button><button type="button">Save draft</button>'
    const button = document.querySelector('#target')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({
      ok: true, matched: 1, dispatched: true, applicationGoalVerified: false,
    })
    expect(dispatched).toHaveBeenCalledOnce()
    expect(executeBrowserInteraction({ operation: 'click', text: 'Sav' })).toMatchObject({ ok: false, reason: 'TARGET_NOT_FOUND' })
    expect(dispatched).toHaveBeenCalledOnce()
  })
  it('refuses ambiguous visible exact matches even if the batch snapshot predates a duplicate', () => {
    document.body.innerHTML = '<button type="button" id="target">Save</button>'
    const button = document.querySelector('#target')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    const cache = {}
    executeBrowserInteraction({ operation: 'inspect' }, cache)
    document.body.insertAdjacentHTML('beforeend', '<button type="button">Save</button>')
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' }, cache)).toMatchObject({
      ok: false, reason: 'TARGET_AMBIGUOUS',
    })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it.each([
    ['<div style="display:none"><button type="button">Save</button></div>', 'TARGET_NOT_FOUND'],
    ['<div inert><button type="button">Save</button></div>', 'TARGET_NOT_FOUND'],
    ['<fieldset disabled><button type="button">Save</button></fieldset>', 'FIELD_PROTECTED'],
    ['<div aria-disabled="true"><button type="button">Save</button></div>', 'FIELD_PROTECTED'],
    ['<div style="opacity:0"><button type="button">Save</button></div>', 'TARGET_NOT_FOUND'],
    ['<div style="pointer-events:none"><button type="button">Save</button></div>', 'TARGET_NOT_ACTIONABLE'],
    ['<form><button>Save</button></form>', 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION'],
  ])('refuses hidden, inherited disabled, inert, transparent, pointer-blocked and submit controls: %s', (html, reason) => {
    document.body.innerHTML = html
    const button = document.querySelector('button')!
    const dispatched = vi.fn((event: Event) => { event.preventDefault() })
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('refuses an offscreen, zero-size or occluded target without dispatch', () => {
    document.body.innerHTML = '<button type="button">Save</button><div id="overlay"></div>'
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    const overlay = document.querySelector('#overlay')!
    fixtureHit(button, overlay)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_OCCLUDED' })
    fixtureHit(button, button, new DOMRect(window.innerWidth + 5, 50, 100, 30))
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_OFFSCREEN' })
    fixtureHit(button, button, new DOMRect(80, 50, 0, 0))
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_OFFSCREEN' })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('uses rendered labels rather than hidden descendant text, and rejects an absent hit test', () => {
    document.body.innerHTML = '<button type="button">Save<span hidden> hidden</span></button>'
    const button = document.querySelector('button')!
    Object.defineProperty(button, 'innerText', { value: 'Save', configurable: true })
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save hidden' })).toMatchObject({ ok: false, reason: 'TARGET_NOT_FOUND' })
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: undefined })
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_HIT_TEST_UNAVAILABLE' })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('requires explicit submission for image inputs too', () => {
    document.body.innerHTML = '<form><input type="image" aria-label="Save"></form>'
    const input = document.querySelector('input')!
    const dispatched = vi.fn((event: Event) => { event.preventDefault() })
    input.addEventListener('click', dispatched)
    fixtureHit(input)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION' })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('binds serialization to the exact observed document URL before scan and dispatch', () => {
    document.body.innerHTML = '<button type="button">Save</button>'
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    const observed = window.location.href
    const expression = browserInteractionExpression({ operation: 'click', text: 'Save' }, observed)
    expect(() => browserInteractionExpression({ operation: 'click', text: 'Save' })).toThrow('CLICK_DOCUMENT_EXPECTATION_REQUIRED')
    expect(() => browserBatchExpression([{ operation: 'click', text: 'Save' }])).toThrow('CLICK_DOCUMENT_EXPECTATION_REQUIRED')
    // Synthetic same-tab route changes only; no real navigation or input.
    try {
      window.history.pushState(null, '', '/different-route')
      expect(eval(expression)).toMatchObject({ ok: false, reason: 'CLICK_DOCUMENT_CHANGED' })
      expect(dispatched).not.toHaveBeenCalled()
      window.history.replaceState(null, '', observed)
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: () => { window.history.pushState(null, '', '/changed-during-hit'); return button },
      })
      expect(eval(expression)).toMatchObject({ ok: false, reason: 'CLICK_DOCUMENT_CHANGED' })
      expect(dispatched).not.toHaveBeenCalled()
      window.history.replaceState(null, '', observed)
      fixtureHit(button)
      expect(eval(expression)).toMatchObject({ ok: true, dispatched: true })
      expect(dispatched).toHaveBeenCalledOnce()
    } finally { window.history.replaceState(null, '', observed) }
  })
  it.each(['javascript:void(0)', 'data:text/html,fixture'])('rejects prohibited native link schemes: %s', (href) => {
    document.body.innerHTML = '<a id="target">Open</a>'
    const link = document.querySelector<HTMLAnchorElement>('#target')!
    link.href = href
    const dispatched = vi.fn((event: Event) => { event.preventDefault() })
    link.addEventListener('click', dispatched)
    fixtureHit(link)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Open' })).toMatchObject({ ok: false, reason: 'CLICK_LINK_SCHEME_BLOCKED' })
    expect(dispatched).not.toHaveBeenCalled()
    link.href = 'https://example.test/regular'
    expect(executeBrowserInteraction({ operation: 'click', text: 'Open' })).toMatchObject({ ok: true, dispatched: true })
    expect(dispatched).toHaveBeenCalledOnce()
  })
  it('never activates an ancestor native submit through an inner semantic button', () => {
    document.body.innerHTML = '<form><button type="submit">Send order <span id="inner" role="button">Send</span></button></form>'
    const target = document.querySelector('#inner')!
    const submitted = vi.fn((event: Event) => { event.preventDefault() })
    const clicked = vi.fn()
    document.querySelector('form')!.addEventListener('submit', submitted)
    document.querySelector('button')!.addEventListener('click', clicked)
    fixtureHit(target)
    for (const locator of [{ text: 'Send' }, { selector: '#inner' }]) {
      expect(executeBrowserInteraction({ operation: 'click', ...locator })).toMatchObject({
        ok: false, reason: 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION',
      })
    }
    expect(clicked).not.toHaveBeenCalled()
    expect(submitted).not.toHaveBeenCalled()
  })
  it.each([
    ['file', 'FILE_UPLOAD_REQUIRES_EXPLICIT_FILE_PICKER'],
    ['password', 'FIELD_PROTECTED'],
    ['hidden', 'FIELD_PROTECTED'],
  ])('blocks activation through a label referring to a %s field', (kind, reason) => {
    document.body.innerHTML = '<input id="field" type="' + kind + '"><label for="field"><span role="button" id="inner">Choose</span></label>'
    const target = document.querySelector('#inner')!
    const field = document.querySelector('input')!
    const activated = vi.fn((event: Event) => { event.preventDefault() })
    field.addEventListener('click', activated)
    fixtureHit(target)
    expect(executeBrowserInteraction({ operation: 'click', selector: '#inner' })).toMatchObject({ ok: false, reason })
    expect(executeBrowserInteraction({ operation: 'click', text: 'Choose' })).toMatchObject({ ok: false, reason })
    expect(activated).not.toHaveBeenCalled()
  })
  it('rejects a distinct native action at the tested hit point inside the selected target', () => {
    document.body.innerHTML = '<div id="target" role="button"><button type="button">Different action</button></div>'
    const target = document.querySelector('#target')!
    const inner = document.querySelector('button')!
    const clicked = vi.fn()
    target.addEventListener('click', clicked)
    fixtureHit(target, inner)
    expect(executeBrowserInteraction({ operation: 'click', selector: '#target' })).toMatchObject({ ok: false, reason: 'NESTED_NATIVE_ACTIVATION' })
    expect(clicked).not.toHaveBeenCalled()
  })
  it('checks the composed native ancestor across an open shadow root', () => {
    document.body.innerHTML = '<form><button type="submit"><span id="host"></span></button></form>'
    const host = document.querySelector('#host')!
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = '<span id="inner" role="button">Send</span>'
    const target = root.querySelector('#inner')!
    const clicked = vi.fn()
    const submitted = vi.fn((event: Event) => { event.preventDefault() })
    document.querySelector('button')!.addEventListener('click', clicked)
    document.querySelector('form')!.addEventListener('submit', submitted)
    fixtureHit(target, host)
    expect(executeBrowserInteraction({ operation: 'click', selector: '#inner' })).toMatchObject({
      ok: false, reason: 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION',
    })
    expect(clicked).not.toHaveBeenCalled()
    expect(submitted).not.toHaveBeenCalled()
  })
  it('accepts one exact actionable target on an ordinary larger noninteractive page', () => {
    document.body.innerHTML = '<span></span>'.repeat(2500) + '<button type="button" aria-label="Menu">☰</button>'
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Menu' })).toMatchObject({ ok: true, dispatched: true })
    expect(dispatched).toHaveBeenCalledOnce()
    document.body.insertAdjacentHTML('beforeend', '<button type="button">Menu</button>')
    expect(executeBrowserInteraction({ operation: 'click', text: 'Menu' })).toMatchObject({ ok: false, reason: 'TARGET_AMBIGUOUS' })
    expect(dispatched).toHaveBeenCalledOnce()
  })
  it('refuses incomplete time and actionable-candidate budgets before dispatch', () => {
    document.body.innerHTML = '<button type="button">Save</button>' + '<button type="button">Other</button>'.repeat(2000)
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_SCAN_INCOMPLETE' })
    document.body.innerHTML = '<button type="button">Save</button>' + '<span></span>'.repeat(150)
    const fresh = document.querySelector('button')!
    fresh.addEventListener('click', dispatched)
    fixtureHit(fresh)
    const timer = vi.spyOn(window.performance, 'now').mockReturnValueOnce(0).mockReturnValue(751)
    try {
      expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_SCAN_INCOMPLETE' })
    } finally { timer.mockRestore() }
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('resolves a bounded aria-labelledby icon name in the same document', () => {
    document.body.innerHTML = '<span id="menu-name">Open menu</span><button type="button" aria-labelledby="menu-name">☰</button>'
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Open menu' })).toMatchObject({ ok: true, dispatched: true })
    expect(dispatched).toHaveBeenCalledOnce()
  })
  it('fails closed if the bounded document search cannot establish uniqueness', () => {
    document.body.innerHTML = '<button type="button">Save</button>' + '<span></span>'.repeat(20_001)
    const button = document.querySelector('button')!
    const dispatched = vi.fn()
    button.addEventListener('click', dispatched)
    fixtureHit(button)
    expect(executeBrowserInteraction({ operation: 'click', text: 'Save' })).toMatchObject({ ok: false, reason: 'TARGET_SCAN_INCOMPLETE' })
    expect(dispatched).not.toHaveBeenCalled()
  })
  it('never reveals protected or password values through the verifier', () => {
    expect(executeBrowserInteraction({ operation: 'verify', name: 'my-password', value: 'fake-test-only' }))
      .toMatchObject({ ok: false, reason: 'SENSITIVE_FIELD_VERIFICATION_UNAVAILABLE' })
    const hidden = executeBrowserInteraction({ operation: 'verify', name: 'secret', value: 'do-not-touch' })
    expect(hidden).toMatchObject({ ok: false, reason: 'TARGET_NOT_FOUND' })
    expect(JSON.stringify(hidden)).not.toContain('do-not-touch')
    expect(executeBrowserInteraction({ operation: 'verify', name: 'my-disabled', value: 'locked' }))
      .toMatchObject({ ok: false, reason: 'FIELD_PROTECTED' })
  })
  it('only serializes bounded declared operations, never free-form model JS', () => {
    expect(browserInteractionExpression({ operation: 'fill', name: 'my-text', value: 'x' })).toContain('executeBrowserInteraction')
    expect(browserBatchExpression([{ operation: 'fill', name: 'my-text', value: 'x' }])).toContain('results')
    expect(() => browserBatchExpression([])).toThrow()
    expect(() => browserBatchExpression(Array.from({ length: 31 }, () => ({ operation: 'scroll', selector: '#web-form' })))).toThrow()
  })
})
