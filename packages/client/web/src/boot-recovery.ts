/** One safe reload after a failed local boot references an obsolete immutable bundle. */
const ATTEMPT = 'phoenix-boot-recovery-attempt'
const MAX_ROOT_BYTES = 256 * 1024
const MAX_ROWS = 512
const REV = /^[0-9a-f]{12}$/u
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]{0,127}\/)?[a-z0-9][a-z0-9._-]{0,127}$/u
const BOOTSTRAP_ID = '@phoenix-ai/dsh-client-modules'

interface RevisionRow {
  id: string
  rev: string
  url: string
}
interface RevisionGraph {
  rev: string
  rows: Map<string, RevisionRow>
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function readGraph(value: unknown): RevisionGraph | undefined {
  if (!record(value) || typeof value.rev !== 'string' || !REV.test(value.rev)
    || !Array.isArray(value.entries) || value.entries.length > MAX_ROWS) return undefined
  const rows = new Map<string, RevisionRow>()
  for (const entry of value.entries as unknown[]) {
    if (!record(entry) || typeof entry.id !== 'string' || !PACKAGE.test(entry.id)
      || typeof entry.rev !== 'string' || !REV.test(entry.rev) || rows.has(entry.id)) return undefined
    const url = '/plugins/' + entry.id + '/client.js?rev=' + entry.rev
    if (entry.url !== url) return undefined
    rows.set(entry.id, { id: entry.id, rev: entry.rev, url })
  }
  return { rev: value.rev, rows }
}
function localDesktop(): boolean {
  return location.protocol === 'http:' && location.port === '3080'
    && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
}

/** Do not navigate away from even a partially mounted user's unsaved input. */
function hasDraft(): boolean {
  return [...document.querySelectorAll('textarea, input:not([type=hidden]), [contenteditable=true]')].some((el) => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value.trim().length > 0
    return el.textContent.trim().length > 0
  })
}

async function readRootHtml(response: Response): Promise<string | undefined> {
  if (!response.ok || response.redirected || response.url !== location.origin + '/'
    || !/^text\/html(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')
    || response.body === null) return undefined
  const declared = response.headers.get('content-length')
  if (declared !== null && Number(declared) > MAX_ROOT_BYTES) return undefined
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let html = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return html + decoder.decode()
      bytes += value.byteLength
      if (bytes > MAX_ROOT_BYTES) {
        void reader.cancel().catch(() => {})
        return undefined
      }
      html += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function graphFromRoot(html: string): RevisionGraph | undefined {
  // This is the host's exact inline JSON injection. Never parse the page into
  // DOM, evaluate scripts, or follow any URL supplied by the downloaded HTML.
  const matches = [...html.matchAll(/<script>globalThis\["__DSH_BOOT__"\] = ([\s\S]*?)<\/script>/gu)]
  if (matches.length !== 1 || matches[0]?.[1] === undefined) return undefined
  return readGraph(JSON.parse(matches[0][1]) as unknown)
}

/**
 * Native script-load evidence scoped to the pre-mount boot. The host may
 * replace its whole plugin graph during an update; old bundle revisions must
 * not be mixed with new ones. Only a verified newer failed bundle can reload.
 */
export class BootRecovery {
  private readonly errors = new Set<string>()
  private enabled = false

  /**
   * @param container - Root containing the boot page until the real UI mounts.
   * @param reload - Browser navigation hook.
   */
  constructor(private readonly container: HTMLElement, private readonly reload: () => void) {}

  /** @param nativeTransport - True only when the browser owns the default script transport. */
  start(nativeTransport: boolean): void {
    this.enabled = nativeTransport && localDesktop()
    if (this.enabled) window.addEventListener('error', this.collectError, true)
  }

  stop(): void {
    window.removeEventListener('error', this.collectError, true)
  }

  private readonly collectError = (event: Event): void => {
    if (event.target instanceof HTMLScriptElement && this.errors.size < MAX_ROWS) this.errors.add(event.target.src)
  }

  /** Whether a manual retry can safely be offered at the local boot page. */
  retryAvailable(): boolean {
    return this.enabled && this.container.querySelector('[data-dsh-boot]') !== null && !hasDraft()
  }

  /** Clear the one-shot guard only when the complete application mounted. */
  mounted(): void {
    if (!this.enabled) return
    try { sessionStorage.removeItem(ATTEMPT) } catch { /* no-store recovery remains disabled */ }
  }

  /** Allow a deliberate retry from the boot error UI without discarding a draft. */
  retry(): void {
    if (this.retryAvailable()) this.reload()
  }

  /**
   * @param rawGraph - Original Host graph, never changed or executed here.
   * @param reason - The actual boot failure.
   * @returns True only if one verified replacement was scheduled for reload.
   */
  async recover(rawGraph: unknown, reason: unknown): Promise<boolean> {
    if (!this.retryAvailable()) return false
    try {
      if (sessionStorage.getItem(ATTEMPT) !== null) return false
      const old = readGraph(rawGraph)
      if (old === undefined) return false
      const candidates = [...old.rows.values()].filter(row => this.errors.has(location.origin + row.url))
      if (reason instanceof Error && reason.message === 'client-modules: HTML did not preload @phoenix-ai/dsh-client-modules/client.js') {
        const bootstrap = old.rows.get(BOOTSTRAP_ID)
        if (bootstrap !== undefined) candidates.push(bootstrap)
      }
      if (candidates.length === 0) return false
      const response = await fetch('/', {
        cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(2500),
      })
      const html = await readRootHtml(response)
      if (html === undefined) return false
      const fresh = graphFromRoot(html)
      if (fresh === undefined || fresh.rev === old.rev || !candidates.some((row) => {
        const replacement = fresh.rows.get(row.id)
        return replacement !== undefined && replacement.rev !== row.rev
      })) return false
      if (!this.retryAvailable() || sessionStorage.getItem(ATTEMPT) !== null) return false
      sessionStorage.setItem(ATTEMPT, old.rev)
      this.reload()
      return true
    } catch {
      // Unavailable or malformed fresh root, inaccessible storage, or a
      // failed navigation all retain the existing diagnostic, never loop.
      return false
    }
  }
}
