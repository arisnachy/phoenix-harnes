/**
 * @phoenix-ai/dsh-web-app — the browser-surface bundle's runtime glue plugin
 * plus the bundle patch (`cordis.patch.yml`, declared by the `dsh.bundle.patch`
 * manifest field). The plugin owns the browser-surface glue: it resolves
 * the built frontend dist (workspace knowledge of this bundle, never user
 * config), mounts the `frontend-static` fallback owner over it, registers the
 * harness-source and web-surface prompt sections, the bash-visible web runtime
 * variable, the URL line, and the default-browser handoff. App command-line
 * values arrive through the `webStartup` service expressions in the bundle
 * patch.
 * @module @phoenix-ai/dsh-web-app
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { networkInterfaces } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { Context } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import { addHarnessSourceSection } from '@phoenix-ai/dsh-app-boot'
import * as FrontendStatic from '@phoenix-ai/dsh-host-frontend-static'
import { launchEnvironmentOf } from '@phoenix-ai/dsh-launch-environment'
import { registerMiniBrowserRoutes } from './mini-browser.ts'
import { registerDesktopLiveRoutes } from './desktop-live.ts'
import { registerDesktopWindowLease } from './desktop-window-lease.ts'
import { registerMemoryRoutes } from './memory-routes.ts'
import { registerMobileRoutes } from './mobile-routes.ts'
import { registerHealthRoutes } from './health-routes.ts'
import { registerLocalImageRoutes } from './local-image-routes.ts'
import { registerSpaceRoutes } from './space-routes.ts'
import { scrubbedParentEnv } from '@phoenix-ai/dsh-subprocess'
import type {} from '@phoenix-ai/cordis-plugin-loader'
import type {} from '@phoenix-ai/dsh-host-webserver'
import type {} from '@phoenix-ai/dsh-system-prompt'
import type {} from '@phoenix-ai/dsh-shell-env'

/** Stable Cordis plugin name. */
export const name = 'web-app'

/** This dsh installation's root, from either this package's source or built entry. */
const SOURCE_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

/** Runtime service that releases Web rows after bind-dependent values resolve. */
const WEB_RUNTIME_SERVICE = 'webRuntime'

/** Services required before the web runtime can mount. */
export const inject = ['webServer']

/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL line on activation; a non-interactive layer can turn it off. */
  printUrl: boolean
  /**
   * Register the model-visible surface context (the `app:web-surface` prompt
   * section and the `DSH_WEB_URL` bash variable). A one-shot non-interactive
   * layer can turn it off when its user is not in the GUI, so the
   * orientation text would be false.
   */
  surfaceContext: boolean
  /** Explicit `--trusted-host` authorities from this invocation. */
  trustedHosts: string[]
}

export const Config: z<Config> = z.object({
  openBrowser: z.boolean().default(true),
  printUrl: z.boolean().default(true),
  surfaceContext: z.boolean().default(true),
  trustedHosts: z.array(String).default([]),
})

/** Bind-dependent Web values shared by the trust fence and URL display. */
export interface WebRuntimeValues {
  /** LAN IPv4 literals sampled once when the server binds all interfaces. */
  lanAddresses: string[]
  /** LAN literals followed by explicit invocation authorities. */
  trustedHosts: string[]
}

/** Environment variable naming the canonical local URL of this Web GUI. */
const DSH_WEB_URL = 'DSH_WEB_URL' as const

// Display-only mirror of the webserver schema's loopback host: the address the
// local URL always prints. Not a source of truth — the schema is.
const LOOPBACK_HOST = '127.0.0.1'
/** The webserver schema's all-interfaces bind literal. */
const ALL_INTERFACES_HOST = '0.0.0.0'

/** Whether this process was launched through SSH, including a forwarded-port session. */
function launchedThroughSsh(ctx: Context): boolean {
  const environment = launchEnvironmentOf(ctx)
  return ['SSH_CONNECTION', 'SSH_TTY'].some((name) => {
    const value = environment.getFrom(name, ['process'])?.value
    return value !== undefined && value !== ''
  })
}

const BROWSER_OPENER_MODULE = import.meta.resolve('open')

const BROWSER_OPENER_PROGRAM = `
try {
  const { default: open } = await import(${JSON.stringify(BROWSER_OPENER_MODULE)})
  const launcher = await open(process.argv[1])
  if (process.platform === 'win32') {
    // open resolves at PowerShell spawn; keep it referenced until that launcher hands the URL to Windows.
    const code = launcher.exitCode ?? await new Promise((resolve, reject) => {
      function onError(error) {
        launcher.off('close', onClose)
        reject(error)
      }
      function onClose(code) {
        launcher.off('error', onError)
        resolve(code)
      }
      launcher.ref()
      launcher.once('error', onError)
      launcher.once('close', onClose)
    })
    if (code !== 0) throw new Error('browser operating-system launcher exited with code ' + String(code))
  }
  process.exitCode = 0
} catch (error) {
  // The parent turns this exit into the manual-URL warning.
  console.error(error)
  process.exitCode = 1
}
`

/**
 * Resolve one LAN-trust snapshot from the active server bind.
 *
 * Derived entries are port-less IP literals: DNS rebinding needs an
 * attacker-controlled name, while an IP-literal Host is safe on any port and
 * an OS-assigned port is unknowable before bind.
 * @param bindHost - the active webserver bind host.
 * @param extra - explicit `--trusted-host` values, in argument order.
 * @returns the LAN display addresses and invocation-derived fence authorities.
 */
export function resolveLanTrust(bindHost: string, extra: readonly string[]): WebRuntimeValues {
  const lanAddresses = bindHost === ALL_INTERFACES_HOST
    ? Object.values(networkInterfaces()).flat()
      .filter((iface): iface is NonNullable<typeof iface> => iface !== undefined && iface.family === 'IPv4' && !iface.internal)
      .map(iface => iface.address)
    : []
  return { lanAddresses, trustedHosts: [...lanAddresses, ...extra] }
}

/** Model-visible orientation and acceptance boundary for sessions created through `dsh web`. */
function webSurfacePrompt(webUrl: string): string {
  const updateContract = 'The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while '
    + '`pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. '
    + 'Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. '
  return `You are interacting with the user through the PHOENIX Web GUI at ${webUrl}. `
    + 'When the user refers to "this page", "this GUI", or "this app" without naming another target, they mean this GUI. '
    + 'The browser provides no implicit DOM, route, or screenshot context. '
    + 'When the user asks to open or navigate a public website, prefer the available local Chromium MCP browser tools; '
    + 'the same CDP tab is visible as the in-chat MiniBrowser with a full-window expansion for human control. '
    + 'Use one direct browser action for simple navigation and report only the verified outcome. '
    + 'When the user asks to watch or analyze a YouTube tutorial or video, use Chrome MCP youtube_video_inspect with the supplied watch URL or existing tabId, including multiple actual screenshots. '
    + 'When captions are empty, inspect the real local audioSample; if successful, use youtube_video_listen on the same tabId for additional portions needed to understand speech, with exact timecodes. '
    + 'The local faster-whisper model is auto-provisioned via uv on first use; audio is short-lived and not sent to external speech APIs. '
    + 'If sound capture is blocked or local transcription fails, do NOT retry the muted headless player repeatedly. Call video_media_inspect once without a path to check whether an authorized capture already exists; if VIDEO_CAPTURE_NOT_FOUND or VIDEO_CAPTURE_EXPIRED_OR_INVALID, STOP analyzing the unseen video and ask the user to click «Compartir pestaña para Kira» in the MiniBrowser, choose the actually playing Chrome tab in Chrome’s native chooser, enable «Compartir audio», and let the recording finish. The capture button is available in MiniBrowser even when YouTube fails or the tab is not a YouTube watch page. Only after a successful capture, call video_media_inspect again with no path. Do not substitute a speculative Godot/tutorial summary for a request to actually watch and hear that video. '
    + 'For a user-owned local MP4/WebM/MOV, call video_media_inspect with its path only when PHOENIX_VIDEO_ALLOWED_DIRS explicitly authorizes that directory. FFmpeg is resolved locally or via uv/imageio-ffmpeg; never use YouTube scraping, DRM workarounds, unauthorized downloading or paid speech APIs. '
    + 'If sound capture is blocked or local transcription fails, report the exact limitation, never assume the video was heard. '
    + 'Inspect actual timecoded evidence and screenshots before judging Godot workflows or code. '
    + 'If captions are unavailable or video frames cannot be captured, report exactly what evidence is missing and never pretend to have watched or listened to the whole video. '
    + 'Do not open an unrelated OS tab when a working local browser connector is available, '
    + 'and never bypass its configured action permissions. '
    + 'Distinguish a verified page navigation from an in-chat screenshot: if a frame or MiniBrowser view fails, '
    + 'explicitly report that the page may be open in Chromium but is NOT yet visible in the conversation. '
    + 'Never claim the user can see the page inside Phoenix until the MiniBrowser display confirms it. '
    + 'For web forms and browser interaction, prefer the headless Chromium MCP tools over Computer desktop screenshots: '
    + 'inspect_page ONCE for control labels and readonly/disabled flags, fill_form ONCE with all authorized fields, '
    + 'submit_form ONCE only when the user explicitly requested submission, then wait_for the actual confirmation text. '
    + 'Always reuse the exact tabId returned by navigate across inspection, fill, submission and verification; '
    + 'other Kira team members may be operating different Chromium tabs concurrently. '
    + 'If semantic DOM targeting is unavailable, use screenshot once to identify the page, then mouse_action, '
    + 'press_key or type_text on that SAME tab; take a new screenshot only when needed to verify a changed state. '
    + 'For single controls use interact, not a new plan or a subagent. Never fill hidden, disabled, readonly, CAPTCHA '
    + 'or file controls through workarounds. Respect browser-action permissions and do not invent a successful submission. '
    + 'If cross-origin frames, native dialogs, OS-level windows, unexpected login, or anti-bot checks block DOM actions, '
    + 'report the exact blocker and request the minimum human intervention; do not loop through missing desktop windows. '
    + 'Delegate only independent substantive work; avoid unnecessary web validation subagents for simple forms. '

    + updateContract
    + 'Starting another server does not update this GUI. '
    + 'The apps/web Vite entry builds the shell but is not a standalone application because only dsh web injects window.__DSH_BOOT__. '
    + 'Do not start a replacement server unless the user asks; if one is needed, use a managed background job and verify its exact URL.'
}

/** Resolve the canonical loopback URL from the active Web server. */
function localWebUrl(ctx: Context): string {
  const port = ctx.get('webServer')?.port
  if (port === undefined) throw new Error('web-app: webServer service missing while resolving Web runtime')
  return `http://${LOOPBACK_HOST}:${String(port)}`
}

/** Dist location is workspace knowledge of this bundle: resolved through the frontend package exports, not configured. */
function resolveDistIndex(): string {
  const require = createRequire(import.meta.url)
  try {
    return require.resolve('@phoenix-ai/dsh-web-frontend/dist/index.html')
  } catch {
    /* v8 ignore next 2 -- reachable only on a checkout without a built dist; the test tree builds it */
    throw new Error('web-app: frontend dist not built; run pnpm run build from the repository root first')
  }
}

/** Start the maintained platform opener without forwarding Harness credentials. */
function spawnBrowserLauncher(url: string): ChildProcess {
  return spawn(process.execPath, [
    '--input-type=module',
    '--eval', BROWSER_OPENER_PROGRAM,
    '--', url,
  ], {
    env: scrubbedParentEnv(),
    stdio: ['ignore', 'inherit', 'pipe'],
  })
}

/** Hand one URL to the operating system's default browser. */
async function openBrowser(url: string): Promise<void> {
  const launcher = spawnBrowserLauncher(url)
  let launcherStderr = ''
  launcher.stderr?.setEncoding('utf8')
  launcher.stderr?.on('data', (chunk: string) => { launcherStderr += chunk })
  await new Promise<void>((resolve, reject) => {
    function onError(error: Error): void {
      launcher.off('close', onClose)
      reject(error)
    }
    function onClose(code: number | null): void {
      launcher.off('error', onError)
      if (code !== 0) {
        const firstLine = launcherStderr.trim().split(/\r?\n/u)[0]
        const reason = firstLine === undefined || firstLine === ''
          ? `browser launcher exited with code ${String(code)}`
          : firstLine.replace(/^(?:[A-Za-z]*Error):\s*/u, '')
        reject(new Error(reason))
        return
      }
      if (launcherStderr !== '') process.stderr.write(launcherStderr)
      resolve()
    }
    launcher.once('error', onError)
    launcher.once('close', onClose)
  })
}

/** Test hooks for the built dist and native browser handoff; production never mutates them. */
export const internals: {
  resolveDistIndex: () => string
  openBrowser: (url: string) => Promise<void>
} = { resolveDistIndex, openBrowser }

/**
 * Mount the Web runtime: dist serving, surface prompt, the bash runtime
 * variable, the URL line, and the default-browser handoff.
 * @param ctx - plugin context carrying the webServer service.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const runtime = resolveLanTrust(ctx.webServer.host, config.trustedHosts)
  // The loopback URL belongs to this host. Under SSH, the operator reaches it
  // through a local forwarding address that this process cannot derive.
  const handoffBrowser = config.openBrowser && !launchedThroughSsh(ctx)
  // Release dependent rows only after bind-dependent trust has been sampled once.
  ctx.provide(WEB_RUNTIME_SERVICE, runtime)
  ctx.plugin(FrontendStatic, { distIndex: internals.resolveDistIndex() })
  // A local Chromium session shared with Phoenix's MCP Chrome connector. Never a remote iframe.
  registerMiniBrowserRoutes(ctx)
  registerDesktopLiveRoutes(ctx)
  const desktopWindow = registerDesktopWindowLease(ctx)
  ctx.inject(['webServer', 'agents', 'attachments'], (mobileCtx) => {
    registerMobileRoutes(mobileCtx)
  })
  ctx.inject(['webServer', 'learningMemory'], registerMemoryRoutes)
  registerHealthRoutes(ctx)
  registerLocalImageRoutes(ctx)
  registerSpaceRoutes(ctx)
  if (config.surfaceContext) {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      addHarnessSourceSection(promptCtx, SOURCE_ROOT)
      promptCtx.systemPrompt.section({
        name: 'app:web-surface',
        order: -98,
        text: () => webSurfacePrompt(localWebUrl(promptCtx)),
      })
    })
    ctx.inject(['shellEnv'], (runtimeCtx) => {
      runtimeCtx.shellEnv.register({
        name: 'web-runtime',
        variables: {
          [DSH_WEB_URL]: { description: 'Canonical local URL of the PHOENIX Web GUI serving this session.' },
        },
        resolve: () => ({ [DSH_WEB_URL]: localWebUrl(runtimeCtx) }),
      })
    })
  }
  if (config.printUrl || handoffBrowser) {
    // The URL line and browser handoff are readiness signals: supervisors RPC
    // as soon as they observe the line, while a browser requests the page as
    // soon as it opens. Neither may run while sibling rows such as the /api
    // route owner are still mounting. Await Loader settlement first; a
    // hand-built tree without a Loader is already the complete tree.
    const announceReady = (): void => {
      const webUrl = localWebUrl(ctx)
      // Reuse the exact LAN snapshot provided to the /api trust fence.
      const lanCandidate = runtime.lanAddresses[0]
      const port = ctx.webServer.port
      if (config.printUrl) {
        console.log(`dsh web: ${webUrl}${lanCandidate === undefined ? '' : ` (LAN: http://${lanCandidate}:${String(port)})`}`)
      }
      if (handoffBrowser) {
        const windowDecision = desktopWindow?.requestOpen(false)
        if(windowDecision==='reused'||windowDecision==='opening'){
          console.log('dsh web: using the existing Phoenix desktop window')
          return
        }
        console.log('dsh web: opening the default browser; pass --no-open to disable')
        void internals.openBrowser(webUrl).catch((error: unknown) => {
          desktopWindow?.openFailed()
          const reason = error instanceof Error ? error.message : String(error)
          console.error(`web-app: could not open the default browser because ${reason}; visit ${webUrl} manually`)
        })
      }
    }
    // This row's own activation can precede a sibling failure. The app owns
    // readiness by waiting for its Loader tree, or announces at once in a
    // hand-built context without Loader.
    const settled = ctx.get('loader')?.await()
    if (settled === undefined) announceReady()
    else {
      void settled.then(() => {
        // The tree can be disposed while the boot was in flight (early
        // SIGTERM); a URL line or browser tab for a dead server would only
        // mislead, and reading the torn-down port would turn a clean shutdown
        // into a crash.
        if (ctx.get('webServer') !== undefined) announceReady()
      // Loader reports a failed boot; this row only stays quiet.
      }, () => {})
    }
  }
}
