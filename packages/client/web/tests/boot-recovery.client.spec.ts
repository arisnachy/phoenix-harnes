// @vitest-environment jsdom
// @vitest-environment-options {"url":"http://127.0.0.1:3080/"}
import * as modulesClient from '@phoenix-ai/dsh-client-modules/client'
import type { ClientBundleRegistration, ClientModuleLoaderTarget, DshWindow, WebBootGraph } from '@phoenix-ai/dsh-client-modules/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppWebEntry } from '../src/boot.ts'
import { BootRecovery } from '../src/boot-recovery.ts'

const MODULES = '@phoenix-ai/dsh-client-modules'
const THEME = '@phoenix-ai/dsh-client-ui-theme'
const OLD = '0123456789ab'
const NEW = 'abcdef012345'
const ATTEMPT = 'phoenix-boot-recovery-attempt'
const win = globalThis as DshWindow

function graph(rev: string, bundleRev = rev): WebBootGraph {
  return { rev, entries: [
    { id: MODULES, rev: OLD, url: `/plugins/${MODULES}/client.js?rev=${OLD}` },
    { id: THEME, rev: bundleRev, url: `/plugins/${THEME}/client.js?rev=${bundleRev}` },
  ] }
}

function freshResponse(value: WebBootGraph, url = location.origin + '/'): Response {
  const response = new Response('<html><head><script>globalThis["__DSH_BOOT__"] = ' + JSON.stringify(value) + '</script></head></html>', {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
  Object.defineProperty(response, 'url', { value: url })
  return response
}

interface BootOptions { failScript?: boolean; missingBootstrap?: boolean; draft?: boolean; remoteResponse?: boolean }
async function boot(next: WebBootGraph, options: BootOptions = {}) {
  const container = document.createElement('div')
  document.body.append(container)
  if (options.draft) {
    const draft = document.createElement('textarea')
    draft.value = 'Unsaved draft'
    container.append(draft)
  }
  const reloadPage = vi.fn()
  const fetchRoot = vi.fn(async () => freshResponse(next, options.remoteResponse ? 'https://example.org/' : undefined))
  vi.stubGlobal('fetch', fetchRoot)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const pendingQueue: ClientBundleRegistration[] = []
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue,
    load: (registration) => { pendingQueue.push(registration) },
    create: (input) => {
      if (options.missingBootstrap) throw new Error('client-modules: HTML did not preload @phoenix-ai/dsh-client-modules/client.js')
      return modulesClient.createClientModuleSystem(target, {
        id: MODULES, exports: modulesClient,
      }, input)
    },
  }
  win.__ModuleLoader__ = target
  win.__DSH_BOOT__ = graph(OLD)
  const append = document.head.append.bind(document.head)
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    append(...nodes)
    for (const node of nodes) {
      if (node instanceof HTMLScriptElement) {
        // Real default script transport, simulated resource event (not an injected plugin loader).
        queueMicrotask(() => node.dispatchEvent(new Event(options.failScript === false ? 'load' : 'error')))
      }
    }
  })
  const entry = new AppWebEntry(container, { reloadPage })
  await entry.run()
  await entry.dispose()
  return { container, reloadPage, fetchRoot }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete win.__DSH_BOOT__
  delete win.__ModuleLoader__
  sessionStorage.clear()
  localStorage.clear()
  document.body.innerHTML = ''
})

describe('local boot revision recovery', () => {
  it('reloads once after the exact failed script is superseded in the verified fresh root', async () => {
    const { reloadPage, fetchRoot } = await boot(graph(NEW))
    expect(fetchRoot).toHaveBeenCalledWith('/', expect.objectContaining({
      cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    }))
    expect(reloadPage).toHaveBeenCalledOnce()
    expect(sessionStorage.getItem(ATTEMPT)).not.toBeNull()
  })
  it('does not reload when another graph changed but the failed bundle revision did not', async () => {
    const { reloadPage, fetchRoot } = await boot(graph(NEW, OLD))
    expect(fetchRoot).toHaveBeenCalledOnce()
    expect(reloadPage).not.toHaveBeenCalled()
  })
  it('does not treat a loaded script with a missing registration as a stale transport failure', async () => {
    const { reloadPage, fetchRoot } = await boot(graph(NEW), { failScript: false })
    expect(fetchRoot).not.toHaveBeenCalled()
    expect(reloadPage).not.toHaveBeenCalled()
  })
  it('does not reload twice across a still-failed startup', async () => {
    sessionStorage.setItem(ATTEMPT, OLD)
    const { reloadPage, fetchRoot } = await boot(graph(NEW))
    expect(fetchRoot).not.toHaveBeenCalled()
    expect(reloadPage).not.toHaveBeenCalled()
  })
  it('does not reload or discard an unsaved draft', async () => {
    const { reloadPage, fetchRoot, container } = await boot(graph(NEW), { draft: true })
    expect(fetchRoot).not.toHaveBeenCalled()
    expect(reloadPage).not.toHaveBeenCalled()
    expect(container.querySelector('textarea')?.value).toBe('Unsaved draft')
  })
  it('rejects a fresh response from another origin', async () => {
    const { reloadPage } = await boot(graph(NEW), { remoteResponse: true })
    expect(reloadPage).not.toHaveBeenCalled()
  })
  it('recovers a proven outdated parser-preloaded module when bootstrap never loaded', async () => {
    const changed = graph(NEW, OLD)
    changed.entries[0] = { id: MODULES, rev: NEW, url: `/plugins/${MODULES}/client.js?rev=${NEW}` }
    const { reloadPage } = await boot(changed, { missingBootstrap: true })
    expect(reloadPage).toHaveBeenCalledOnce()
  })
})

function nativeRecovery(native = true) {
  const el = document.createElement('div')
  const bootMarker = document.createElement('div')
  bootMarker.dataset.dshBoot = ''
  el.append(bootMarker)
  document.body.append(el)
  const reload = vi.fn()
  const recovery = new BootRecovery(el, reload)
  recovery.start(native)
  const script = document.createElement('script')
  script.src = graph(OLD).entries[1]!.url
  document.head.append(script)
  script.dispatchEvent(new Event('error'))
  script.remove()
  return { recovery, reload, el }
}
function rawRoot(html: string, options: ResponseInit = {}): Response {
  const result = new Response(html, { headers: { 'content-type': 'text/html' }, ...options })
  Object.defineProperty(result, 'url', { value: location.origin + '/' })
  return result
}
const inlineGraph = (value: unknown) => '<script>globalThis["__DSH_BOOT__"] = ' + JSON.stringify(value) + '</script>'
describe('bounded stale boot admission', () => {
  it.each([
    () => rawRoot(inlineGraph(graph(NEW)) + inlineGraph(graph(NEW))),
    () => rawRoot('<script>globalThis["__DSH_BOOT__"] = bad-json</script>'),
    () => rawRoot(inlineGraph(graph(NEW)), { headers: { 'content-type': 'text/plain' } }),
    () => rawRoot(inlineGraph(graph(NEW)), { status: 500 }),
    () => rawRoot(inlineGraph(graph(NEW)), { headers: { 'content-type': 'text/html', 'content-length': '999999' } }),
    () => rawRoot('x'.repeat(256 * 1024 + 1) + inlineGraph(graph(NEW))),
    () => rawRoot(inlineGraph({ ...graph(NEW), entries: [...graph(NEW).entries, graph(NEW).entries[0]] })),
    () => rawRoot(inlineGraph({ ...graph(NEW), entries: [{ ...graph(NEW).entries[1], url: 'https://example.org/client.js' }] })),
    () => {
      const response = freshResponse(graph(NEW))
      Object.defineProperty(response,'redirected',{ value:true })
      return response
    },
  ])('refuses an oversized, redirected, malformed or non-canonical fresh root (case %#)', async (makeResponse) => {
    const { recovery,reload } = nativeRecovery()
    vi.stubGlobal('fetch',vi.fn(async()=>makeResponse()))
    try {
      expect(await recovery.recover(graph(OLD),new Error('failed plugin'))).toBe(false)
      expect(reload).not.toHaveBeenCalled()
    } finally { recovery.stop() }
  })
  it('never requests or retries a root when the transport owns its own bytes', async () => {
    const { recovery,reload } = nativeRecovery(false)
    const fetcher = vi.fn(async()=>freshResponse(graph(NEW)))
    vi.stubGlobal('fetch',fetcher)
    try {
      expect(await recovery.recover(graph(OLD),new Error('failed plugin'))).toBe(false)
      expect(recovery.retryAvailable()).toBe(false)
      recovery.retry()
      expect(reload).not.toHaveBeenCalled()
      expect(fetcher).not.toHaveBeenCalled()
    } finally { recovery.stop() }
  })
  it('clears the one-shot marker only after mount and permits a deliberate local retry', () => {
    const { recovery,reload } = nativeRecovery()
    try {
      sessionStorage.setItem(ATTEMPT,OLD)
      expect(sessionStorage.getItem(ATTEMPT)).toBe(OLD)
      recovery.mounted()
      expect(sessionStorage.getItem(ATTEMPT)).toBeNull()
      recovery.retry()
      expect(reload).toHaveBeenCalledOnce()
    } finally { recovery.stop() }
  })
  it('rechecks for a draft that arrives while the fresh root is loading', async () => {
    const { recovery,reload,el } = nativeRecovery()
    vi.stubGlobal('fetch',vi.fn(async()=>{
      const draft=document.createElement('textarea')
      draft.value='Still typing'
      el.append(draft)
      return freshResponse(graph(NEW))
    }))
    try {
      expect(await recovery.recover(graph(OLD),new Error('failed plugin'))).toBe(false)
      expect(recovery.retryAvailable()).toBe(false)
      recovery.retry()
      expect(reload).not.toHaveBeenCalled()
      expect(el.querySelector('textarea')?.value).toBe('Still typing')
    } finally { recovery.stop() }
  })
  it('keeps failure visible when the root is unavailable or storage is denied',async()=>{
    const { recovery,reload }=nativeRecovery()
    const fetcher=vi.fn(async()=>{throw Error('host offline')})
    vi.stubGlobal('fetch',fetcher)
    try{
      expect(await recovery.recover(graph(OLD),new Error('failed plugin'))).toBe(false)
      vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('Storage denied')})
      expect(await recovery.recover(graph(OLD),new Error('failed plugin'))).toBe(false)
      expect(fetcher).toHaveBeenCalledOnce()
      expect(reload).not.toHaveBeenCalled()
    }finally{ recovery.stop() }
  })
})
