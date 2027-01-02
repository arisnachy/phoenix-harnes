/**
 * Bounded, permission-gated browser DOM operations for Phoenix Kira agents.
 *
 * Only these fixed operations may execute in the inspected tab. No model
 * supplied JavaScript, no private browser storage, password extraction,
 * protected/hidden field writes, file input bypass, or cross-origin iframe
 * spoofing. The same controller works with headless Chromium in the chat.
 */
export type BrowserTarget = {
  selector?: string | undefined
  name?: string | undefined
  label?: string | undefined
  placeholder?: string | undefined
  text?: string | undefined
}
/** Bounded, typed DOM operation and locator accepted by the Chrome connector. */
export type BrowserInteraction = BrowserTarget & {
  operation: 'inspect' | 'fill' | 'select' | 'check' | 'click' | 'submit' | 'scroll' | 'wait' | 'verify'
  value?: string | undefined
  checked?: boolean | undefined
  expectedText?: string | undefined
}
/** Redacted success/failure receipt for a real browser interaction. */
export type BrowserInteractionResult = {
  ok: boolean
  reason?: string | undefined
  title?: string
  url?: string
  controls?: unknown[]
  forms?: unknown[]
  frames?: unknown[]
  matched?: number
  tag?: string
  type?: string
  disabled?: boolean
  readOnly?: boolean
  protected?: boolean
  submitted?: boolean
  dispatched?: boolean
  applicationGoalVerified?: false
  visualPoint?: { x: number; y: number; kind: 'click' | 'field' }
  foundText?: boolean
}

/**
 * This function is serialized to a CDP Runtime.evaluate expression. It must
 * not reference any module variables; everything it uses is browser DOM.
 * Keep results bounded and never return sensitive field values.
 * @param input - Validated locator, operation and bounded user-intended value.
 * @param cache - Browser-local lookup cache for one batch.
 * @param reportPoint - Report only the last actionable field in a batch, avoiding layout per field.
 * @param expectedClickUrl - Connector-observed URL, never model input; required by serialized click callers.
 * @returns A sanitized DOM action result without credentials or field secrets.
 */
export function executeBrowserInteraction(
  input: BrowserInteraction,
  cache?: { elements?: Element[]; candidates?: Element[] },
  reportPoint = true,
  expectedClickUrl?: string,
): BrowserInteractionResult {
  const doc = document
  const win = window
  const clean = (value: string | null | undefined) => (value || '').replace(/\s+/g, ' ').trim().slice(0, 250)
  const lower = (value: string | null | undefined) => clean(value).toLocaleLowerCase()
  const children = (root: Document | Element | ShadowRoot): Element[] => {
    const found: Element[] = []
    const visit = (scope: Document | Element | ShadowRoot, depth: number): void => {
      if (depth > 4 || found.length > 1500) return
      for (const el of Array.from(scope.querySelectorAll('*'))) {
        if (found.length > 1500) return
        found.push(el)
        if (el.shadowRoot) visit(el.shadowRoot, depth + 1)
      }
    }
    visit(root, 0)
    return found
  }
  const basic = { title: clean(doc.title), url: win.location.href }
  const clickDocumentMatches = () => expectedClickUrl === undefined || win.location.href === expectedClickUrl
  if (input.operation === 'click' && !clickDocumentMatches()) {
    return { ...basic, ok: false, reason: 'CLICK_DOCUMENT_CHANGED' }
  }
  if (input.operation === 'wait') {
    const expected = lower(input.expectedText || '')
    if (!expected) return { ...basic, ok: false, reason: 'EXPECTED_TEXT_REQUIRED' }
    const foundText = lower(doc.body?.innerText || doc.body?.textContent || '').includes(expected)
    return { ...basic, ok: foundText, foundText, reason: foundText ? undefined : 'TEXT_NOT_YET_VISIBLE' }
  }
  // A single 30-field batch shares one DOM snapshot instead of performing
  // up to 30 full-document traversals, style scans and shadow-root walks.
  // Detached controls are refused rather than silently updated on a stale DOM.
  const candidate = (el: Element) => el.matches('input,textarea,select,button,a[href],[role="button"],[role="checkbox"],[role="radio"],[contenteditable="true"]')
  const clickControl = (el: Element) => el instanceof HTMLElement && el.matches(
    'button,a[href],input[type="button"],input[type="submit"],input[type="image"],input[type="reset"],'
    + 'input[type="checkbox"],input[type="radio"],'
    + '[role="button"],[role="link"],[role="option"],[role="tab"],[role="menuitem"],'
    + '[role="menuitemcheckbox"],[role="menuitemradio"],[role="checkbox"],[role="radio"],[role="switch"]',
  )
  // Fresh exact click search: retain only actionable candidates, not the
  // entire page. Independently cap scanned nodes, candidates, depth and time.
  // The time check is cooperative; a single browser layout operation can
  // take longer, but no partial scan may authorize a click.
  const clickElements: Element[] = []
  let scanned = 0
  let clickScanComplete = true
  const clickDeadline = input.operation === 'click' ? win.performance.now() + 750 : 0
  const clickWithinDeadline = (): boolean => {
    if (win.performance.now() >= clickDeadline) clickScanComplete = false
    return clickScanComplete
  }
  const scanClick = (root: Document | ShadowRoot, depth: number): void => {
    if (depth > 4) { clickScanComplete = false; return }
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
    let next = walker.nextNode()
    while (next !== null && clickScanComplete) {
      if (++scanned > 20_000 || (scanned % 128 === 0 && !clickWithinDeadline())) {
        clickScanComplete = false
        return
      }
      const item = next as Element
      if (clickControl(item)) {
        if (clickElements.length >= 2_000) { clickScanComplete = false; return }
        clickElements.push(item)
      }
      if (item.shadowRoot) scanClick(item.shadowRoot, depth + 1)
      next = walker.nextNode()
    }
  }
  if (input.operation === 'click') {
    scanClick(doc, 0)
    if (!clickWithinDeadline()) return { ...basic, ok: false, reason: 'TARGET_SCAN_INCOMPLETE' }
  }
  const elements = input.operation === 'click' ? clickElements : cache?.elements ?? children(doc)
  const candidates = input.operation === 'click' ? clickElements : cache?.candidates ?? elements.filter(candidate)
  if (input.operation !== 'click' && cache !== undefined && cache.elements === undefined) {
    cache.elements = elements
    cache.candidates = candidates
  }
  const fieldLabel = (el: Element): string => {
    const value = el as HTMLInputElement
    const fromLabels = value.labels === undefined || value.labels === null ? '' : Array.from(value.labels)
      .map(label => clean(label.textContent)).join(' ')
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => clean(doc.getElementById(id)?.textContent)).join(' ').trim()
    return clean(el.getAttribute('aria-label') || fromLabels || labelledBy
      || el.closest('label')?.textContent || '')
  }
  const visible = (el: Element): boolean => {
    const node = el as HTMLElement
    const css = win.getComputedStyle(node)
    return css.display !== 'none' && css.visibility !== 'hidden' && !el.closest('[hidden], [inert], [aria-hidden="true"]')
  }
  const parentOf = (el: Element): Element | null => {
    if (el.assignedSlot) return el.assignedSlot
    if (el.parentElement) return el.parentElement
    const root = el.getRootNode()
    return root instanceof ShadowRoot ? root.host : null
  }
  const clickAncestors = (el: Element): Element[] | null => {
    const chain: Element[] = []
    let node: Element | null = el
    while (node !== null) {
      if (chain.length >= 64) return null
      chain.push(node)
      node = parentOf(node)
    }
    return chain
  }
  const clickVisible = (el: Element): boolean => {
    if (!el.isConnected || el.ownerDocument !== doc) return false
    const chain = clickAncestors(el)
    return chain !== null && chain.every((node) => {
      const css = win.getComputedStyle(node)
      return !node.matches('[hidden],[inert],[aria-hidden="true"]')
        && css.display !== 'none' && css.visibility !== 'hidden' && css.visibility !== 'collapse'
        && css.opacity !== '0'
    })
  }
  const exactClickLabelMatches = (el: Element, wanted: string): boolean => {
    const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase()
    const node = el as HTMLElement
    const text = el instanceof HTMLInputElement
      ? (['button', 'submit', 'reset'].includes(el.type) ? el.value : '')
      : (typeof node.innerText === 'string' ? node.innerText : el.textContent || '')
    const expected = normalize(wanted)
    if (normalize(text) === expected || normalize(el.getAttribute('aria-label') || '') === expected) return true
    const ids = (el.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean)
    if (ids.length === 0 || ids.length > 8) return false
    const root = el.getRootNode()
    if (!(root instanceof Document || root instanceof ShadowRoot)) return false
    const references = ids.map(id => root.getElementById(id))
    if (references.some(ref => ref === null)) return false
    return normalize(references.map(ref => ref?.textContent || '').join(' ')) === expected
  }
  const protectedField = (el: Element): boolean => {
    const node = el as HTMLInputElement
    return Boolean(node.disabled || node.readOnly || el.hasAttribute('readonly')
      || el.getAttribute('aria-readonly') === 'true' || el.getAttribute('aria-disabled') === 'true')
  }
  const describe = (el: Element) => {
    const node = el as HTMLInputElement
    const type = clean(node.type || el.getAttribute('role') || el.tagName.toLowerCase())
    const options = el instanceof HTMLSelectElement
      ? Array.from(el.options).slice(0, 40).map(o => ({ text: clean(o.textContent), value: o.value }))
      : undefined
    return {
      tag: el.tagName.toLowerCase(), type, name: el.getAttribute('name') || '',
      id: el.id || '', label: fieldLabel(el), placeholder: el.getAttribute('placeholder') || '',
      text: clean(el.tagName === 'BUTTON' || el.tagName === 'A' ? el.textContent : ''),
      required:  node.required, disabled: protectedField(el),
      readonly: Boolean(node.readOnly || el.hasAttribute('readonly')),
      checked:  node.checked, visible: visible(el),
      ...(options === undefined ? {} : { options }),
    }
  }
  if (input.operation === 'inspect') {
    const frames = elements.filter(el => el.tagName.toLowerCase() === 'iframe')
      .slice(0, 25).map(el => ({ title: el.getAttribute('title') || '', src: el.getAttribute('src') || '',
        accessible: (() => { try { return Boolean((el as HTMLIFrameElement).contentDocument) } catch { return false } })() }))
    const forms = Array.from(doc.forms).slice(0, 30).map(form => ({
      id: form.id, name: form.getAttribute('name') || '',
      method: (form.method || 'get').toLowerCase(), action: form.action,
      fields: Array.from(form.elements).slice(0, 90).filter(el => el instanceof Element).map(el => describe(el)),
    }))
    return { ...basic, ok: true, controls: candidates.filter(visible).slice(0, 100).map(describe), forms, frames }
  }
  const findMatches = (all: Element[], controls: Element[]): Element[] => {
    const pool = input.selector ? all.filter(el => el.matches(input.selector || '')) : controls
    return pool.filter((el) => {
      if (input.operation === 'click' && !clickWithinDeadline()) return false
      if (input.name && lower(el.getAttribute('name')) !== lower(input.name)) return false
      if (input.label && lower(fieldLabel(el)) !== lower(input.label)) return false
      if (input.placeholder && lower(el.getAttribute('placeholder')) !== lower(input.placeholder)) return false
      if (input.text) {
        if (input.operation === 'click') {
          if (!clickControl(el) || !exactClickLabelMatches(el, input.text)) return false
        } else if (el.matches('input,textarea,select,[contenteditable="true"]')
          || lower(el.textContent) !== lower(input.text)) return false
      }
      return Boolean(input.selector || input.name || input.label || input.placeholder || input.text)
    })
  }
  let matches: Element[]
  try {
    matches = findMatches(elements, candidates).filter(input.operation === 'click'
      ? el => clickWithinDeadline() && clickVisible(el) : visible)
    if (input.operation === 'click' && !clickWithinDeadline()) {
      return { ...basic, ok: false, reason: 'TARGET_SCAN_INCOMPLETE' }
    }
    // A prior action may synchronously replace/reveal controls in a dynamic form.
    // Refresh only when the shared snapshot became stale, never per field.
    if (input.operation !== 'click' && cache && (matches.length === 0 || matches.some(el => !el.isConnected))) {
      cache.elements = children(doc)
      cache.candidates = cache.elements.filter(candidate)
      matches = findMatches(cache.elements, cache.candidates).filter(visible)
    }
  } catch { return { ...basic, ok: false, reason: 'INVALID_SELECTOR' } }
  if (matches.length !== 1) {
    return { ...basic, ok: false, matched: matches.length,
      reason: matches.length === 0 ? 'TARGET_NOT_FOUND' : 'TARGET_AMBIGUOUS' }
  }
  const el = matches[0]
  if (!el) return { ...basic, ok: false, reason: 'TARGET_NOT_FOUND' }
  const node = el as HTMLInputElement
  const kind = (node.type || '').toLowerCase()
  const common = { ...basic, matched: 1, tag: el.tagName.toLowerCase(), type: kind }
  if (!el.isConnected) return { ...common, ok: false, reason: 'TARGET_CHANGED_DURING_BATCH' }
  const visiblePoint = (kind: 'click' | 'field'): Pick<BrowserInteractionResult, 'visualPoint'> => {
    if (!reportPoint || !el.isConnected || el.ownerDocument !== doc) return {}
    const rect = el.getBoundingClientRect()
    const x = (rect.left + rect.width / 2) / win.innerWidth
    const y = (rect.top + rect.height / 2) / win.innerHeight
    return rect.width > 0 && rect.height > 0 && x > 0 && y > 0 && x < 1 && y < 1
      ? { visualPoint: { x, y, kind } } : {}
  }
  if (protectedField(el)) return { ...common, ok: false, disabled: Boolean(node.disabled),
    readOnly: Boolean(node.readOnly), protected: true, reason: 'FIELD_PROTECTED' }
  if (el.getAttribute('type') === 'file' || kind === 'file') {
    return { ...common, ok: false, protected: true, reason: 'FILE_UPLOAD_REQUIRES_EXPLICIT_FILE_PICKER' }
  }
  if (kind === 'hidden' || el.hasAttribute('hidden')) {
    return { ...common, ok: false, protected: true, reason: 'HIDDEN_FIELD_PROTECTED' }
  }
  try {
    if (input.operation === 'verify') {
      // Compare only caller-supplied expectations. Never return actual field
      // contents; especially no password or hidden-input value oracle.
      if (kind === 'password' || (el instanceof HTMLInputElement
        && (el.autocomplete === 'username'
          || (el.form?.querySelector('input[type="password"]')
            && /user|email|login|account/i.test((el.name || '') + ' ' + (el.id || '')))))) {
        return { ...common, ok: false, reason: 'SENSITIVE_FIELD_VERIFICATION_UNAVAILABLE' }
      }
      if (typeof input.checked === 'boolean') {
        if (kind !== 'checkbox' && kind !== 'radio') return { ...common, ok: false, reason: 'NOT_CHECKABLE' }
        return node.checked === input.checked
          ? { ...common, ok: true }
          : { ...common, ok: false, reason: 'CHECKED_MISMATCH' }
      }
      if (input.value === undefined) return { ...common, ok: false, reason: 'EXPECTED_VALUE_REQUIRED' }
      if (kind === 'checkbox' || kind === 'radio') return { ...common, ok: false, reason: 'USE_CHECKED_EXPECTATION' }
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable)) {
        // Autocomplete draft text does not prove the suggestion became a tag.
        if (!input.selector) return { ...common, ok: false, reason: 'SELECTOR_REQUIRED_FOR_RENDERED_TEXT' }
        return clean(el.textContent) === clean(input.value)
          ? { ...common, ok: true } : { ...common, ok: false, reason: 'VALUE_MISMATCH' }
      }
      const actual = (el as HTMLElement).isContentEditable ? el.textContent ?? '' : node.value
      const expected = el instanceof HTMLSelectElement
        ? Array.from(el.options).find(o => o.value === input.value || clean(o.textContent) === clean(input.value))?.value
        : input.value
      return actual === expected ? { ...common, ok: true } : { ...common, ok: false, reason: 'VALUE_MISMATCH' }
    }
    if (input.operation === 'scroll') {
      el.scrollIntoView({ block: 'center', inline: 'nearest' })
      return { ...common, ok: true }
    }
    if (input.operation === 'click') {
      // A CSS locator is not, by itself, proof that an element is clickable.
      if (!clickControl(el) || !(el instanceof HTMLElement) || !clickVisible(el)) {
        return { ...common, ok: false, reason: 'TARGET_NOT_ACTIONABLE' }
      }
      const chain = clickAncestors(el)
      if (chain === null) return { ...common, ok: false, reason: 'TARGET_NOT_ACTIONABLE' }
      // Native activation follows the composed event path, not merely the
      // selected element. A role=button nested under a submit button or
      // label must not become a back door to submission or file selection.
      const nativeActivation = (target: Element): string | undefined => {
        if (target instanceof HTMLAnchorElement && ['javascript:', 'data:'].includes(target.protocol.toLowerCase())) {
          return 'CLICK_LINK_SCHEME_BLOCKED'
        }
        if ((target instanceof HTMLButtonElement && target.type === 'submit')
          || (target instanceof HTMLInputElement && ['submit', 'image'].includes(target.type))) {
          return 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION'
        }
        if (target instanceof HTMLInputElement) {
          if (target.type === 'file') return 'FILE_UPLOAD_REQUIRES_EXPLICIT_FILE_PICKER'
          if (['password', 'hidden'].includes(target.type)) return 'FIELD_PROTECTED'
        }
        if (target instanceof HTMLLabelElement) {
          // Hidden inputs are not labelable, but an explicit for= reference
          // to a sensitive input is still not an authorized click target.
          const root = target.getRootNode()
          const control = target.control ?? (root instanceof Document || root instanceof ShadowRoot
            ? root.getElementById(target.htmlFor) : null)
          if (control instanceof HTMLInputElement && control.type === 'file') return 'FILE_UPLOAD_REQUIRES_EXPLICIT_FILE_PICKER'
          if (control instanceof HTMLInputElement && ['password', 'hidden'].includes(control.type)) return 'FIELD_PROTECTED'
          if ((control instanceof HTMLButtonElement && control.type === 'submit')
            || (control instanceof HTMLInputElement && ['submit', 'image'].includes(control.type))) {
            return 'USE_EXPLICIT_SUBMIT_FORM_CONFIRMATION'
          }
          if (control !== null) return 'NESTED_NATIVE_ACTIVATION'
        }
        if (target !== el && target.matches('button,input,a[href],label,select,textarea,summary')) {
          return 'NESTED_NATIVE_ACTIVATION'
        }
        return undefined
      }
      const blockedActivation = chain.map(nativeActivation).find(reason => reason !== undefined)
      if (blockedActivation !== undefined) return { ...common, ok: false, reason: blockedActivation }
      if (el.matches(':disabled') || chain.some(ancestor => ancestor.getAttribute('aria-disabled') === 'true')) {
        return { ...common, ok: false, protected: true, reason: 'FIELD_PROTECTED' }
      }
      if (chain.some(ancestor => win.getComputedStyle(ancestor).pointerEvents === 'none')) {
        return { ...common, ok: false, reason: 'TARGET_NOT_ACTIONABLE' }
      }
      const rect = el.getBoundingClientRect()
      const left = Math.max(0, rect.left)
      const top = Math.max(0, rect.top)
      const right = Math.min(win.innerWidth, rect.right)
      const bottom = Math.min(win.innerHeight, rect.bottom)
      if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top) {
        return { ...common, ok: false, reason: 'TARGET_OFFSCREEN' }
      }
      const x = (left + right) / 2
      const y = (top + bottom) / 2
      // Verify the same CSS-pixel hit point through any open shadow hosts.
      // If the browser cannot prove the hit, do not bypass it with .click().
      if (typeof doc.elementFromPoint !== 'function') return { ...common, ok: false, reason: 'TARGET_HIT_TEST_UNAVAILABLE' }
      let hit = doc.elementFromPoint(x, y)
      const shadows = chain.filter(ancestor => ancestor.shadowRoot !== null).reverse()
      for (const host of shadows) {
        if (hit !== host || host === el) continue
        const root = host.shadowRoot
        if (!root || typeof root.elementFromPoint !== 'function') {
          return { ...common, ok: false, reason: 'TARGET_HIT_TEST_UNAVAILABLE' }
        }
        hit = root.elementFromPoint(x, y)
      }
      const hitChain = hit === null ? null : clickAncestors(hit)
      if (hitChain === null || !hitChain.includes(el)) {
        return { ...common, ok: false, reason: 'TARGET_OCCLUDED' }
      }
      const hitActivation = hitChain.slice(0, hitChain.indexOf(el)).map(nativeActivation).find(reason => reason !== undefined)
      if (hitActivation !== undefined) return { ...common, ok: false, reason: hitActivation }
      // A single DOM dispatch is not a verified application outcome or
      // physical input. Never retry automatically after uncertain delivery.
      if (!clickWithinDeadline()) return { ...common, ok: false, reason: 'TARGET_SCAN_INCOMPLETE' }
      if (!clickDocumentMatches()) return { ...common, ok: false, reason: 'CLICK_DOCUMENT_CHANGED' }
      HTMLElement.prototype.click.call(el)
      return { ...common, ok: true, dispatched: true, applicationGoalVerified: false,
        ...(reportPoint ? { visualPoint: { x: x / win.innerWidth, y: y / win.innerHeight, kind: 'click' } } : {}) }
    }
    if (input.operation === 'submit') {
      const form = el instanceof HTMLFormElement ? el : el.closest('form')
      if (!form) return { ...common, ok: false, reason: 'FORM_NOT_FOUND' }
      if (form.querySelector('[type="file"]')) {
        // File upload isn't bypassed; other fields may still submit if empty.
      }
      if (el !== form && ((el as HTMLElement).matches('button,input[type="submit"]'))) {
        (el as HTMLElement).click()
      } else form.requestSubmit()
      return { ...common, ok: true, submitted: true }
    }
    if (input.operation === 'check') {
      const want = input.checked
      if (typeof want !== 'boolean') return { ...common, ok: false, reason: 'CHECKED_REQUIRED' }
      if (kind !== 'checkbox' && kind !== 'radio' && el.getAttribute('role') !== 'checkbox' && el.getAttribute('role') !== 'radio') {
        return { ...common, ok: false, reason: 'NOT_CHECKABLE' }
      }
      if (kind === 'radio' && !want) return { ...common, ok: false, reason: 'RADIO_CANNOT_UNCHECK' }
      if (node.checked !== want) node.click()
      return { ...common, ...visiblePoint('field'), ok: node.checked === want, reason: node.checked === want ? undefined : 'CHECK_NOT_APPLIED' }
    }
    if (input.operation === 'select') {
      if (!(el instanceof HTMLSelectElement)) return { ...common, ok: false, reason: 'NOT_SELECT' }
      const wanted = input.value
      if (wanted === undefined) return { ...common, ok: false, reason: 'VALUE_REQUIRED' }
      const found = Array.from(el.options).find(o => o.value === wanted || clean(o.textContent) === clean(wanted))
      if (!found || found.disabled) return { ...common, ok: false, reason: 'OPTION_NOT_FOUND_OR_DISABLED' }
      el.value = found.value
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
      el.dispatchEvent(new win.Event('change', { bubbles: true }))
      return { ...common, ...visiblePoint('field'), ok: el.value === found.value }
    }
    if (input.operation === 'fill') {
      if (input.value === undefined || input.value.length > 4096) {
        return { ...common, ok: false, reason: 'VALUE_REQUIRED_OR_TOO_LONG' }
      }
      if (kind === 'checkbox' || kind === 'radio' || el instanceof HTMLSelectElement) {
        return { ...common, ok: false, reason: 'USE_CHECK_OR_SELECT' }
      }
      if (el instanceof HTMLInputElement && ['button','submit','reset','image','color','range'].includes(kind)) {
        return { ...common, ok: false, reason: 'UNSUPPORTED_INPUT_TYPE' }
      }
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable)) {
        return { ...common, ok: false, reason: 'NOT_EDITABLE' }
      }
      if ((el as HTMLElement).isContentEditable) {
        (el as HTMLElement).textContent = input.value
      } else {
        const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
        if (setter) setter.call(el, input.value)
        else node.value = input.value
      }
      el.dispatchEvent(new win.Event('input', { bubbles: true }))
      el.dispatchEvent(new win.Event('change', { bubbles: true }))
      return { ...common, ...visiblePoint('field'), ok: (el as HTMLElement).isContentEditable
        ? el.textContent === input.value : node.value === input.value }
    }
    return { ...common, ok: false, reason: 'UNSUPPORTED_ACTION' }
  } catch (error) {
    return { ...common, ok: false, reason: 'DOM_ACTION_FAILED: ' + String(error).slice(0,150) }
  }
}

/** Execute several fields in one CDP round-trip, stopping at the first mismatch.
 * @param inputs - One to thirty validated DOM interactions.
 * @param expectedClickUrl - Exact connector-observed URL for every click phase.
 * @returns Self-contained CDP expression that stops at the first failed action.
 */
export function browserBatchExpression(inputs: BrowserInteraction[], expectedClickUrl?: string): string {
  if (inputs.some(input => input.operation === 'click') && !expectedClickUrl) {
    throw new Error('CLICK_DOCUMENT_EXPECTATION_REQUIRED')
  }
  if (inputs.length === 0 || inputs.length > 30) throw new Error('Expected 1–30 bounded browser actions')
  // tsx/esm may emit __name calls inside toString(); define the metadata helper
  // locally so a source-mode expression remains executable in the browser realm.
  return '(() => { const __name = (fn) => fn; const run = (' + executeBrowserInteraction.toString() + '); '
    + 'const actions = ' + JSON.stringify(inputs) + '; const results = []; const cache = {}; '
    + 'for (const [index, action] of actions.entries()) { const result = run(action, cache, index === actions.length - 1, ' + (expectedClickUrl === undefined ? 'undefined' : JSON.stringify(expectedClickUrl)) + '); results.push(result); '
    + 'if (!result.ok) return {ok:false,completed:results.length-1,results}; } '
    + 'return {ok:true,completed:results.length,results}; })()'
}

/**
 * Fill a single non-submitting phase and verify it after the browser paints.
 * @param actions - One to thirty bounded form writes.
 * @param checks - One to thirty read-only verification operations.
 * @returns One asynchronous CDP expression with separate write/check receipts.
 */
export function browserFillAndVerifyExpression(actions: BrowserInteraction[], checks: BrowserInteraction[]): string {
  const writes = browserBatchExpression(actions)
  const reads = browserBatchExpression(checks)
  return '(async () => { const writes = ' + writes + '; if (!writes.ok) return {writes}; '
    + 'await new Promise(resolve => { '
    + 'const timer = setTimeout(resolve, 100); '
    + 'if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(); })); '
    + '}); return {writes, checks: ' + reads + '}; })()'
}

/** Accepts typed, bounded action input only, never model-supplied JavaScript.
 * @param input - Validated single DOM operation and locator.
 * @param expectedClickUrl - Exact connector-observed URL, required for click.
 * @returns Serializable expression for a single real browser action.
 */
export function browserInteractionExpression(input: BrowserInteraction, expectedClickUrl?: string): string {
  if (input.operation === 'click' && !expectedClickUrl) throw new Error('CLICK_DOCUMENT_EXPECTATION_REQUIRED')
  // Keep this wrapper self-contained for tsx/esm source fallback and CDP eval.
  return '(() => { const __name = (fn) => fn; return (' + executeBrowserInteraction.toString() + ')('
    + JSON.stringify(input) + ', undefined, true, ' + (expectedClickUrl === undefined ? 'undefined' : JSON.stringify(expectedClickUrl)) + '); })()'
}
