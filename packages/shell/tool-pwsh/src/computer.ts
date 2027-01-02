/**
 * Window-aware Windows Computer Use for PHOENIX.
 *
 * The model sees a closed action vocabulary and never supplies executable shell
 * source. All model strings are transported through environment variables into
 * a fixed PowerShell/C# driver. Desktop input is guarded by the session's
 * sandbox authority and, when requested, by an explicit top-level window
 * selector. State-changing actions automatically produce a fresh screenshot so
 * the next model step observes what actually happened instead of trusting that
 * input injection alone meant success.
 *
 * @module @phoenix-ai/dsh-tool-pwsh/computer
 */

import { followWindow, warmDesktop } from './warm-desktop.ts'
import { DESKTOP_APP_OPEN_CSHARP } from './desktop-app-open-source.generated.ts'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import type { Context } from '@phoenix-ai/cordis'
import { createUserMessage } from '@phoenix-ai/dsh-llm'
import type { ContentBlock } from '@phoenix-ai/dsh-llm'
import type { SandboxMode } from '@phoenix-ai/dsh-sandbox'
import type { SandboxPolicyService } from '@phoenix-ai/dsh-sandbox-policy'
import { normalizeCredentialOrigin, originCredentialRef } from '@phoenix-ai/dsh-credentials'
import { defineTool, type ToolRunContext } from '@phoenix-ai/dsh-tools'

/** Delay before observing input, never evidence that the requested operation completed. */
export function desktopObservationDelay(args: Pick<ComputerToolArgs, 'action' | 'keys' | 'target'>, details: string): number {
  if (args.action === 'move') return 0
  const expected = normalizedDesktopTarget(args.target)
  const observed = computerVerificationTarget({}, details)
  if (!expected || !observed || expected.toLowerCase() !== observed.toLowerCase() || observed === 'hwnd:0x0') return 250
  switch (args.action) {
    case 'type': return 60
    case 'scroll': return 100
    case 'click': return 120
    case 'key':
      // Shortcuts, submission, window transitions and navigation keep the full allowance.
      return /^(?:left|right|up|down|home|end|backspace|delete)$/iu.test(args.keys ?? '') ? 60 : 250
    default: return 250
  }
}
const DESKTOP_ACTION_TIMEOUT_MS = 45_000

/** Desktop authority derived from the session's existing permission policy. */
export type ComputerMode = 'off' | 'observe' | 'interact'

/** Closed model-facing action vocabulary. */
export type ComputerAction =
  | 'screenshot'
  | 'windows'
  | 'windows_state'
  | 'focus'
  | 'app_open'
  | 'uia_inspect'
  | 'uia_invoke'
  | 'uia_toggle'
  | 'uia_select'
  | 'uia_expand'
  | 'uia_collapse'
  | 'uia_set_value'
  | 'browser_open'
  | 'browser_close'
  | 'browser_back'
  | 'browser_forward'
  | 'browser_reload'
  | 'browser_focus'
  | 'browser_inspect'
  | 'browser_fill_form'
  | 'browser_click_text'
  | 'browser_login'
  | 'move'
  | 'click'
  | 'double_click'
  | 'drag'
  | 'type'
  | 'key'
  | 'scroll'

/** Mouse buttons accepted by the Windows driver. */
export type ComputerButton = 'left' | 'right' | 'middle'

/** One visible form field value from a prior browser_inspect result. */
export interface BrowserFormValue {
  /** Zero-based visible-field index returned by browser_inspect. */
  field: number
  /** Text/select value. Never use this for password fields; browser_login owns vault secrets. */
  value?: string
  /** Checkbox/radio state. */
  checked?: boolean
}

/** Model-facing arguments for one desktop operation. */
export interface ComputerToolArgs {
  action: ComputerAction
  /** Exact registered Windows application display name for app_open. */
  app_name?: string
  /** Runtime ID from the last scoped UI Automation inspection. */
  element?: string
  /** Internal process identity from the Host receipt; never a model parameter. */
  uiaIdentity?: string
  /**
   * Optional top-level window selector. Supported forms are a title or title
   * substring, pid:1234, and hwnd:0x123ABC. focus requires this field.
   */
  target?: string
  /** URL or search text opened inside the Phoenix embedded browser. */
  url?: string
  /** Canonical page origin for origin-bound browser actions. */
  origin?: string
  /** Visible form values produced from browser_inspect field indexes. */
  fields?: BrowserFormValue[]
  /** Whether browser_fill_form/browser_login should submit after filling. */
  submit?: boolean
  x?: number
  y?: number
  x2?: number
  y2?: number
  button?: ComputerButton
  text?: string
  keys?: string
  delta?: number
}

interface ComputerInvocation {
  file: string
  argv: readonly string[]
  env: Readonly<Record<string, string>>
  stdin: string
  timeoutMs?: number
}

interface DesktopImageAttachment {
  readonly width: number
  readonly height: number
}

interface AttachmentWriter {
  saveImage(input: { data: Buffer; mediaType: 'image/png'; name: string }): Promise<DesktopImageAttachment>
}

/** Resolve the optional attachment capability without adding a hard package edge.
 * @param ctx - Cordis context with optional late-bound attachment service.
 * @returns The image persistence interface, or undefined when not installed.
 */
export function attachmentWriter(ctx: Context): AttachmentWriter | undefined {
  // Cordis service getters require injection. get() is the supported late-bound
  // optional dependency lookup, and returns undefined when not mounted.
  return ctx.get('attachments') as AttachmentWriter | undefined
}


/** Current desktop-control discovery document written by Phoenix.exe. */
export interface DesktopBrowserControlDescriptor {
  schema: 1 | 2
  pipeName: string
  appOpen?: true
}

const LEGACY_DESKTOP_CONTROL_SCHEMA = 1
const RESIDENT_DESKTOP_CONTROL_SCHEMA = 2
const DESKTOP_CONTROL_PIPE_PREFIX = 'PhoenixDesktop.Browser.'
const DESKTOP_CONTROL_DESCRIPTOR_ENV = 'PHOENIX_DESKTOP_CONTROL_DESCRIPTOR'
const DESKTOP_CONTROL_TIMEOUT_MS = 3_000
const MINI_BROWSER_FALLBACK_TIMEOUT_MS = 28_000

type EmbeddedBrowserAction =
  | 'browser_open'
  | 'browser_close'
  | 'browser_back'
  | 'browser_forward'
  | 'browser_reload'
  | 'browser_focus'
  | 'browser_inspect'
  | 'browser_fill_form'
  | 'browser_click_text'
  | 'browser_login'

interface DesktopBrowserCommand {
  type: string
  url?: string
  origin?: string
  fields?: readonly BrowserFormValue[]
  text?: string
  submit?: boolean
  account?: string
  secret?: string
  extras?: Record<string, string>
}

/** Whether this action must travel over the native Phoenix Desktop browser channel. */
/** Semantic UI Automation actions never fall through to pointer input. */
export function isUiaAction(action: ComputerAction): boolean {
  return action.startsWith('uia_')
}

function isEmbeddedBrowserAction(action: ComputerAction): action is EmbeddedBrowserAction {
  return action === 'browser_open'
    || action === 'browser_close'
    || action === 'browser_back'
    || action === 'browser_forward'
    || action === 'browser_reload'
    || action === 'browser_focus'
    || action === 'browser_inspect'
    || action === 'browser_fill_form'
    || action === 'browser_click_text'
    || action === 'browser_login'
}

/**
 * Parse and validate the current-user desktop-control descriptor before connecting.
 * @param raw - JSON descriptor written by Phoenix Desktop.
 * @returns Validated schema-1 or schema-2 desktop-control descriptor.
 */
export function parseDesktopBrowserControlDescriptor(raw: string): DesktopBrowserControlDescriptor {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('Phoenix Desktop control descriptor is not valid JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Phoenix Desktop control descriptor must be an object')
  }
  const candidate = value as Record<string, unknown>
  const schema = candidate.schema
  if (schema !== LEGACY_DESKTOP_CONTROL_SCHEMA && schema !== RESIDENT_DESKTOP_CONTROL_SCHEMA) {
    throw new Error(`Phoenix Desktop control descriptor has unsupported schema ${String(schema)}`)
  }
  const pipeName = candidate.pipeName
  if (typeof pipeName !== 'string'
    || pipeName.length === 0
    || pipeName.length > 128
    || !pipeName.startsWith(DESKTOP_CONTROL_PIPE_PREFIX)
    || !/^[A-Za-z0-9._-]+$/u.test(pipeName)) {
    throw new Error('Phoenix Desktop control descriptor contains an invalid pipe name')
  }
  return { schema, pipeName, ...(schema === LEGACY_DESKTOP_CONTROL_SCHEMA && candidate.appOpen === true ? { appOpen: true as const } : {}) }
}

/**
 * Map model-facing browser actions onto the native WebView command vocabulary.
 * @param args - Validated computer-tool browser action.
 * @returns Native Phoenix Desktop browser command.
 */
export function browserCommandForAction(args: ComputerToolArgs): DesktopBrowserCommand {
  validateComputerArgs(args)
  switch (args.action) {
    case 'browser_open':
      return { type: 'phoenix.browser.open', url: args.url as string }
    case 'browser_close':
      return { type: 'phoenix.browser.close' }
    case 'browser_back':
      return { type: 'phoenix.browser.back' }
    case 'browser_forward':
      return { type: 'phoenix.browser.forward' }
    case 'browser_reload':
      return { type: 'phoenix.browser.reload' }
    case 'browser_focus':
      return { type: 'phoenix.browser.focus' }
    case 'browser_inspect':
      return { type: 'phoenix.browser.inspect' }
    case 'browser_fill_form':
      return {
        type: 'phoenix.browser.fill-form',
        origin: normalizeCredentialOrigin(args.origin as string),
        fields: args.fields as BrowserFormValue[],
        submit: args.submit === true,
      }
    case 'browser_click_text':
      return {
        type: 'phoenix.browser.click-text',
        origin: normalizeCredentialOrigin(args.origin as string),
        text: args.text as string,
      }
    case 'browser_login':
      return {
        type: 'phoenix.browser.login',
        origin: normalizeCredentialOrigin(args.origin as string),
        submit: args.submit !== false,
      }
    default:
      throw new TypeError(`computer action "${args.action}" is not an embedded-browser action`)
  }
}

function desktopControlDescriptorPath(): string {
  const configured = process.env[DESKTOP_CONTROL_DESCRIPTOR_ENV]?.trim()
  if (configured !== undefined && configured.length > 0) return configured
  const localAppData = process.env.LOCALAPPDATA?.trim()
  if (localAppData === undefined || localAppData.length === 0) {
    throw new Error('Phoenix Desktop control is unavailable: LOCALAPPDATA is not set')
  }
  return join(localAppData, 'Phoenix', 'desktop-control.json')
}

/**
 * Build a conversation-isolated MiniBrowser operation when Phoenix.exe is absent.
 * Credential mutations are never downgraded to this fallback.
 * @param args - Validated browser action.
 * @param sessionId - Owning conversation, used to select an isolated CDP browser.
 * @returns A bounded MiniBrowser request; undefined for unsafe/unsupported operations.
 */
export function miniBrowserFallbackCommand(
  args: ComputerToolArgs, sessionId: string,
): { type: string; sessionId: string; url?: string } | undefined {
  if (!/^[A-Za-z0-9._:-]{1,256}$/u.test(sessionId)) {
    throw new TypeError('MiniBrowser fallback requires a valid owning conversation')
  }
  switch (args.action) {
    case 'browser_open':
      if (args.url === undefined) return undefined
      return { type: 'open', sessionId, url: args.url }
    case 'browser_back': return { type: 'back', sessionId }
    case 'browser_forward': return { type: 'forward', sessionId }
    case 'browser_reload': return { type: 'reload', sessionId }
    case 'browser_inspect': return { type: 'inspect', sessionId }
    case 'browser_focus': return { type: 'start', sessionId }
    default: return undefined
  }
}

/**
 * Use the existing loopback-only, conversation-scoped MiniBrowser controller.
 * No credentials or form values are passed through this path.
 * @param args - Browser navigation/observation action.
 * @param sessionId - Current user session.
 * @param signal - Optional cancellation from the tool invocation.
 * @param sender - Injectable network transport for deterministic tests.
 * @returns Actual controller state, including real page evidence for inspect.
 */
/** True only for the browser fallback receipt generated by our trusted local command.
 * @param output - Computer operation result.
 * @returns Whether the result belongs to the isolated MiniBrowser, not the Windows desktop.
 */
export function isMiniBrowserReceipt(output: string): boolean {
  return output.startsWith('{"browser":"phoenix-mini-browser",')
}

export async function runMiniBrowserFallback(
  args: ComputerToolArgs, sessionId: string, signal?: AbortSignal,
  sender: typeof fetch = fetch,
): Promise<string> {
  const command = miniBrowserFallbackCommand(args, sessionId)
  if (command === undefined) {
    throw new Error(
      'Native Phoenix Desktop browser control is unavailable for this action. '
      + 'Use the phoenix_browser/chrome connector for secure forms/clicks, or launch Phoenix Desktop. '
      + 'Never send vault credentials through MiniBrowser navigation.',
    )
  }
  const rawPort = process.env.PHOENIX_WEB_PORT?.trim() || '3080'
  if (!/^\d{1,5}$/u.test(rawPort) || Number(rawPort) < 1 || Number(rawPort) > 65535) {
    throw new Error('PHOENIX_WEB_PORT must be a valid local browser port')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('MiniBrowser fallback timed out')) }, MINI_BROWSER_FALLBACK_TIMEOUT_MS)
  const forwardAbort = (): void => { controller.abort(signal?.reason ?? new Error('Computer navigation canceled')) }
  signal?.addEventListener('abort', forwardAbort, { once: true })
  try {
    signal?.throwIfAborted()
    const result = await sender(`http://127.0.0.1:${rawPort}/phoenix-mini-browser/action`, {
      method: 'POST',
      headers: { 'x-phoenix-mini-browser': '1', 'content-type': 'application/json' },
      body: JSON.stringify(command),
      signal: controller.signal,
    })
    const parsed: unknown = await result.json()
    if (!result.ok || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('MiniBrowser unavailable: controller returned HTTP ' + String(result.status))
    }
    const payload = parsed as Record<string, unknown>
    if (payload.available !== true || typeof payload.tabId !== 'string') {
      throw new Error('MiniBrowser did not confirm an available conversation tab')
    }
    // A Page.navigate acknowledgement proves dispatch, not that navigation finished.
    return JSON.stringify({
      browser: 'phoenix-mini-browser',
      action: args.action,
      status: args.action === 'browser_open' ? 'navigation-started; inspect to verify content' : 'observed',
      tabId: payload.tabId,
      ...(typeof payload.url === 'string' ? { url: payload.url } : {}),
      ...(typeof payload.title === 'string' ? { title: payload.title } : {}),
      ...(args.action === 'browser_inspect' ? { inspection: payload.inspection } : {}),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(
      'Integrated MiniBrowser control unavailable; verify Phoenix Web and Chrome/Edge or use phoenix_browser/chrome. '
      + (error instanceof Error ? error.message : String(error)),
      { cause: error },
    )
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

/**
 * A named-pipe connection failure that proves no native command reached the
 * Desktop broker. Only these pre-connect failures are safe to retry through
 * another actuator; EPIPE/timeouts remain ambiguous and are never replayed.
 */
export function desktopControlConnectionWasNeverEstablished(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ECONNREFUSED'
}

async function clearStaleDesktopControlDescriptor(
  descriptor: DesktopBrowserControlDescriptor,
): Promise<void> {
  const path = desktopControlDescriptorPath()
  try {
    const current = parseDesktopBrowserControlDescriptor(await readFile(path, 'utf8'))
    if (current.pipeName === descriptor.pipeName) await unlink(path)
  } catch {
    // Discovery cleanup is best effort and must never mask the original pipe failure.
  }
}

function requestNamedPipeLine(
  pipePath: string, line: string, signal?: AbortSignal, timeoutMs = DESKTOP_CONTROL_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false
    let buffer = ''
    const socket = createConnection(pipePath)
    socket.setEncoding('utf8')

    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    const succeed = (value: string): void => {
      if (settled) return
      settled = true
      cleanup()
      socket.end()
      resolve(value)
    }
    const onAbort = (): void => {
      fail(signal?.reason ?? new Error('Phoenix Desktop browser control aborted'))
    }
    const timer = setTimeout(() => {
      fail(new Error('Phoenix Desktop browser control timed out'))
    }, timeoutMs)

    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    socket.once('connect', () => {
      socket.write(`${line}\n`)
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline >= 0) succeed(buffer.slice(0, newline).trim())
    })
    socket.once('error', fail)
    socket.once('close', () => {
      if (!settled) fail(new Error('Phoenix Desktop browser control closed before replying'))
    })
  })
}

/**
 * Build a schema-2 request for the resident Phoenix Desktop Computer driver.
 * @param args - Validated model-facing Computer action.
 * @param requestId - Correlation identifier returned unchanged by the native host.
 * @returns Credential-free request envelope for the authenticated native control pipe.
 */
export function residentComputerRequestForAction(args: ComputerToolArgs, requestId = randomUUID()): Record<string, unknown> {
  validateComputerArgs(args)
  if (args.action === 'app_open') throw new Error('app_open requires the supported native desktop broker')
  return {
    schema: RESIDENT_DESKTOP_CONTROL_SCHEMA,
    requestId,
    type: args.action,
    ...(args.target === undefined ? {} : { target: normalizedDesktopTarget(args.target) ?? args.target }),
    ...(args.url === undefined ? {} : { url: args.url }),
    ...(args.origin === undefined ? {} : { origin: normalizeCredentialOrigin(args.origin) }),
    ...(args.fields === undefined ? {} : { fields: args.fields }),
    ...(args.text === undefined ? {} : { text: args.text }),
    ...(args.keys === undefined ? {} : { keys: args.keys }),
    ...(args.button === undefined ? {} : { button: args.button }),
    ...(args.x === undefined ? {} : { x: args.x }),
    ...(args.y === undefined ? {} : { y: args.y }),
    ...(args.x2 === undefined ? {} : { x2: args.x2 }),
    ...(args.y2 === undefined ? {} : { y2: args.y2 }),
    ...(args.delta === undefined ? {} : { delta: args.delta }),
    ...(args.submit === undefined ? {} : { submit: args.submit }),
  }
}

/** Build the app-open request for the native, session-owned Desktop broker only.
 * @param args - A validated app_open action carrying a literal display name.
 * @param sessionId - Owning agent conversation; never a model-provided identity.
 * @returns The closed native command, without paths, arguments or URLs.
 */
export function desktopAppOpenCommand(args: ComputerToolArgs, sessionId: string): { type: 'phoenix.desktop.app-open'; appName: string; sessionId: string } {
  validateComputerArgs(args)
  if (args.action !== 'app_open' || args.app_name === undefined || !/^[A-Za-z0-9_:-]{1,128}$/u.test(sessionId)) {
    throw new TypeError('app_open requires a valid owning conversation')
  }
  return { type: 'phoenix.desktop.app-open', appName: args.app_name, sessionId }
}

const APP_OPEN_STATUSES = ['focused_existing', 'existing_verified', 'opened_verified', 'active_unverified', 'not_found', 'ambiguous', 'not_supported', 'blocked'] as const
type AppOpenStatus = typeof APP_OPEN_STATUSES[number]
interface AppOpenReceipt {
  schema: 'phoenix.app-open.v1'
  appName: string
  status: AppOpenStatus
  hwnd?: string
}

/** Validate the exact installed-app receipt. A dispatch is never a verified window.
 * @param raw - The native broker's JSON details, not model output.
 * @param name - Original literal name authorized by the user.
 * @returns Only the bounded, correlated status and optional verified HWND.
 */
export function validateAppOpenReceipt(raw: string, name: string): AppOpenReceipt {
  const value: unknown = JSON.parse(raw)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid application opening receipt')
  const row = value as Record<string, unknown>
  if (row.schema !== 'phoenix.app-open.v1' || row.appName !== name
    || typeof row.status !== 'string' || !APP_OPEN_STATUSES.some(status => status === row.status)
    || Object.keys(row).some(key => key !== 'schema' && key !== 'appName' && key !== 'status' && key !== 'hwnd')) {
    throw new Error('Invalid or mismatched application opening receipt')
  }
  const verified = row.status === 'opened_verified' || row.status === 'focused_existing' || row.status === 'existing_verified'
  if (verified ? typeof row.hwnd !== 'string' || !/^0x[0-9a-f]{1,16}$/iu.test(row.hwnd) || /^0x0+$/iu.test(row.hwnd)
    : row.hwnd !== undefined) throw new Error('Application opening receipt has an unverified window')
  return { schema: 'phoenix.app-open.v1', appName: name, status: row.status as AppOpenStatus,
    ...(typeof row.hwnd === 'string' ? { hwnd: row.hwnd } : {}) }
}


/** Choose the dedicated browser driver only for official local supervision without a native broker.
 * @param descriptor - The strictly checked native broker descriptor.
 * @param supervised - Whether the official local supervisor owns this Host.
 * @returns Whether this browser-only Host may use the specialized driver.
 */
export function browserHostedAppOpenAllowed(descriptor: DesktopBrowserControlDescriptor | undefined, supervised: boolean): boolean {
  return descriptor === undefined && supervised
}

async function readAppOpeningDescriptor(): Promise<DesktopBrowserControlDescriptor | undefined> {
  try {
    return parseDesktopBrowserControlDescriptor(await readFile(desktopControlDescriptorPath(), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    // Never remove an unreadable or incompatible descriptor to open an app.
    throw error
  }
}

/** Fixed Windows PowerShell 5.1 app driver using the same native C# source as Desktop.
 * @param args - The exact user-authorized installed app name.
 * @param descriptorPath - Trusted Host descriptor path, checked again before mutation.
 * @returns A specialized invocation without arbitrary model source or arguments.
 */
export function windowsAppOpenInvocation(args: ComputerToolArgs, descriptorPath: string): ComputerInvocation {
  validateComputerArgs(args)
  if (args.action !== 'app_open' || args.app_name === undefined || descriptorPath.length === 0 || descriptorPath.includes('\0')) {
    throw new TypeError('Invalid browser-hosted application opening invocation')
  }
  const source = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$session = (Get-Process -Id $PID).SessionId',
    "if ($session -eq 0 -or -not @(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }).Count) { throw 'Application opening requires the interactive Windows session' }",
    '$guard = [Action] {',
    "  if ((Test-Path -LiteralPath $env:PHX_APP_DESCRIPTOR) -or @(Get-Process -Name Phoenix -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }).Count) { throw 'Native Desktop broker appeared; use its authorized control instead' }",
    "  if ($env:LOCALAPPDATA -and (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Phoenix\\desktop-control.json'))) { throw 'Native Desktop broker appeared; use its authorized control instead' }",
    '}',
    '$guard.Invoke()',
    "$source = @'",
    DESKTOP_APP_OPEN_CSHARP,
    "'@",
    'Add-Type -TypeDefinition $source',
    '$native = [Phoenix.Desktop.WindowsInstalledAppNative]::new()',
    '$result = [Phoenix.Desktop.DesktopAppOpenService]::OpenAsync($env:PHX_APP_NAME, $native, $guard, 25).GetAwaiter().GetResult()',
    "$receipt = @{ schema='phoenix.app-open.v1'; appName=$env:PHX_APP_NAME; status=$result.Status }",
    "if ($result.Hwnd -ne [IntPtr]::Zero) { $receipt.hwnd = '0x' + $result.Hwnd.ToInt64().ToString('x') }",
    '$receipt | ConvertTo-Json -Compress',
  ].join('\n')
  return {
    file: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    argv: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', stdinScriptCommand],
    env: { PHX_APP_NAME: args.app_name, PHX_APP_DESCRIPTOR: descriptorPath }, stdin: source, timeoutMs: 15_000,
  }
}

async function readDesktopControlDescriptorIfAvailable(): Promise<DesktopBrowserControlDescriptor | undefined> {
  // A CLI launched outside the desktop shell may have no Windows profile.
  // Treat the missing discovery directory as absence, not a fatal browser error.
  if (!process.env[DESKTOP_CONTROL_DESCRIPTOR_ENV]?.trim() && !process.env.LOCALAPPDATA?.trim()) {
    return undefined
  }
  const path = desktopControlDescriptorPath()
  try {
    return parseDesktopBrowserControlDescriptor(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    if (error instanceof Error && error.message.startsWith('Phoenix Desktop control descriptor')) {
      try { await unlink(path) } catch { /* ephemeral discovery record: best effort */ }
      return undefined
    }
    throw error
  }
}

function desktopControlErrorDetail(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (value instanceof Error && value.message.length > 0) return value.message
  if (value === undefined || value === null) return 'unknown error'
  try {
    const serialized = JSON.stringify(value)
    return serialized.length === 0 ? 'unknown error' : serialized
  } catch {
    return 'unknown error'
  }
}

function parseDesktopControlReply(rawReply: string, label: string): Record<string, unknown> {
  let reply: unknown
  try {
    reply = JSON.parse(rawReply)
  } catch {
    throw new Error(`${label} returned invalid JSON`)
  }
  if (typeof reply !== 'object' || reply === null || Array.isArray(reply)) {
    throw new Error(`${label} returned an invalid reply`)
  }
  const response = reply as Record<string, unknown>
  if (response.ok !== true) {
    throw new Error(`${label} rejected the command: ${desktopControlErrorDetail(response.error)}`)
  }
  return response
}

async function runResidentComputerAction(
  args: ComputerToolArgs,
  descriptor: DesktopBrowserControlDescriptor,
  signal?: AbortSignal,
): Promise<string> {
  if (descriptor.schema !== RESIDENT_DESKTOP_CONTROL_SCHEMA) {
    throw new Error('Phoenix Desktop resident Computer requires schema 2')
  }
  const request = residentComputerRequestForAction(args)
  const requestId = request.requestId as string
  const pipePath = `\\\\.\\pipe\\${descriptor.pipeName}`
  const rawReply = await requestNamedPipeLine(pipePath, JSON.stringify(request), signal)
  const response = parseDesktopControlReply(rawReply, 'Phoenix Desktop resident Computer')
  if (response.schema !== RESIDENT_DESKTOP_CONTROL_SCHEMA || response.requestId !== requestId) {
    throw new Error('Phoenix Desktop resident Computer returned an incompatible or uncorrelated reply')
  }
  if (args.action === 'screenshot') {
    return typeof response.screenshotBase64 === 'string' ? response.screenshotBase64 : ''
  }
  return typeof response.details === 'string'
    ? response.details
    : `resident desktop command accepted: ${args.action}`
}

/**
 * Map side-effect-free Computer observations onto the legacy Phoenix Desktop pipe.
 * @param action - Computer action requested by the model.
 * @returns Native pipe command when the legacy desktop shell can own it.
 */
export function legacyDesktopObservationCommandForAction(
  action: ComputerAction,
): { type: 'phoenix.desktop.windows' | 'phoenix.desktop.screenshot' | 'phoenix.desktop.windows-state' } | undefined {
  if (action === 'windows') return { type: 'phoenix.desktop.windows' }
  if (action === 'windows_state') return { type: 'phoenix.desktop.windows-state' }
  if (action === 'screenshot') return { type: 'phoenix.desktop.screenshot' }
  return undefined
}

async function runLegacyDesktopObservation(
  args: ComputerToolArgs,
  descriptor: DesktopBrowserControlDescriptor,
  signal?: AbortSignal,
): Promise<string> {
  if (descriptor.schema !== LEGACY_DESKTOP_CONTROL_SCHEMA
    || (args.action !== 'windows' && args.action !== 'screenshot' && args.action !== 'windows_state')) {
    throw new Error('Legacy Phoenix Desktop observation supports windows, windows_state and screenshot')
  }
  const pipePath = `\\\\.\\pipe\\${descriptor.pipeName}`
  const command = legacyDesktopObservationCommandForAction(args.action)
  if (command === undefined) {
    throw new Error('Legacy Phoenix Desktop observation supports windows, windows_state and screenshot')
  }
  const rawReply = await requestNamedPipeLine(pipePath, JSON.stringify(command), signal)
  const response = parseDesktopControlReply(rawReply, 'Phoenix Desktop native observation')
  return typeof response.details === 'string' ? response.details : ''
}

/** Keep native observation bounded, typed and free from unknown broker fields. */
export function validatedWindowsState(raw: string): string {
  if (raw.length > 4096) throw Error('WINDOWS_STATE_LIMIT')
  const value: unknown = JSON.parse(raw)
  const obj = (x: unknown): Record<string, unknown> => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('WINDOWS_STATE_INVALID')
    return x as Record<string, unknown>
  }
  const root = obj(value), events = obj(root.events), foreground = obj(root.foreground), power = obj(root.power)
  const integer = (x: unknown): number => {
    if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw Error('WINDOWS_STATE_INVALID')
    return x
  }
  if (root.schema !== 'phoenix.windows-state.v1' || root.historyStored !== false
    || root.contentCaptured !== false || root.permissionsGranted !== false
    || !['active','partial','unavailable'].includes(String(events.status))
    || !['Online','Offline','Unknown'].includes(String(power.line))) throw Error('WINDOWS_STATE_INVALID')
  const booleanOrNull = (x: unknown): boolean | null => {
    if (x === null || typeof x === 'boolean') return x
    throw Error('WINDOWS_STATE_INVALID')
  }
  const name = foreground.processName
  if (name !== null && (typeof name !== 'string' || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name))) throw Error('WINDOWS_STATE_INVALID')
  const percent = power.batteryPercent === null ? null : integer(power.batteryPercent)
  if (percent !== null && percent > 100) throw Error('WINDOWS_STATE_INVALID')
  return JSON.stringify({
    schema: root.schema, observedAt: integer(root.observedAt),
    events: { status: events.status, revision: integer(events.revision),
      lastEventAt: events.lastEventAt === null ? null : integer(events.lastEventAt),
      foregroundChanges: integer(events.foregroundChanges), visibilityChanges: integer(events.visibilityChanges),
      geometryChanges: integer(events.geometryChanges), minimizeChanges: integer(events.minimizeChanges) },
    foreground: { processName: name, minimized: booleanOrNull(foreground.minimized) },
    power: { line: power.line, batteryPresent: booleanOrNull(power.batteryPresent), batteryPercent: percent },
    historyStored: false, contentCaptured: false, permissionsGranted: false,
  })
}

/**
 * Show the real Windows application in Phoenix Desktop's side pane before any
 * state-changing PowerShell input. The native toolbar may pause desktop mutations,
 * and an active lease prevents a second conversation taking over the first.
 * Native preview failure does not disable the existing Computer Use fallback when
 * no desktop shell is running; a user pause or occupied lease always fails closed.
 */
export function desktopPreviewCommandForAction(
  args: ComputerToolArgs,
  sessionId: string,
): { type: 'phoenix.desktop.preview'; target?: string; sessionId: string; observe: boolean } {
  validateComputerArgs(args)
  if (!/^[A-Za-z0-9_:-]{1,128}$/u.test(sessionId)) {
    throw new TypeError('Desktop Live requires a valid conversation session id')
  }
  return {
    type: 'phoenix.desktop.preview',
    ...(args.target === undefined ? {} : { target: normalizedDesktopTarget(args.target) ?? args.target }),
    sessionId,
    observe: args.action === 'screenshot' || args.action === 'windows' || args.action === 'windows_state' || args.action === 'uia_inspect',
  }
}

async function prepareDesktopLivePreview(
  args: ComputerToolArgs,
  sessionId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (isEmbeddedBrowserAction(args.action) || args.action === 'windows' || args.action === 'windows_state') return
  const descriptor = await readDesktopControlDescriptorIfAvailable()
  if (descriptor?.schema !== LEGACY_DESKTOP_CONTROL_SCHEMA) return
  const request = desktopPreviewCommandForAction(args, sessionId)
  try {
    const response = await requestNamedPipeLine(
      `\\\\.\\pipe\\${descriptor.pipeName}`,
      JSON.stringify(request),
      signal,
    )
    parseDesktopControlReply(response, 'Phoenix Desktop Live')
  } catch (error) {
    // Permission/pause failures are authoritative. Do not bypass the user's
    // explicit native pause or an ongoing desktop session by using PowerShell.
    if ((isUiaAction(args.action) && args.action !== 'uia_inspect') || (error instanceof Error && /paused by user|occupied by another session/iu.test(error.message))) {
      throw error
    }
    if (desktopControlConnectionWasNeverEstablished(error)) {
      await clearStaleDesktopControlDescriptor(descriptor)
    }
    // An unavailable view is not evidence the PowerShell driver is unavailable.
  }
}

async function runEmbeddedBrowserAction(
  args: ComputerToolArgs,
  signal?: AbortSignal,
  login?: { account: string; secret: string; extras?: Record<string, string> },
): Promise<string> {
  const rawDescriptor = await readFile(desktopControlDescriptorPath(), 'utf8')
  const descriptor = parseDesktopBrowserControlDescriptor(rawDescriptor)
  const pipePath = `\\\\.\\pipe\\${descriptor.pipeName}`

  if (descriptor.schema === RESIDENT_DESKTOP_CONTROL_SCHEMA) {
    return await runResidentComputerAction(args, descriptor, signal)
  }

  const baseCommand = browserCommandForAction(args)
  const command: DesktopBrowserCommand = login === undefined ? baseCommand : { ...baseCommand, ...login }
  const rawReply = await requestNamedPipeLine(pipePath, JSON.stringify(command), signal)

  const response = parseDesktopControlReply(rawReply, 'Phoenix Desktop browser control')
  return typeof response.details === 'string'
    ? response.details
    : `embedded browser command accepted: ${command.type}`
}

/**
 * Preserve the latest selected application for an agent's next desktop action.
 * @param args - Requested action with any explicitly selected window.
 * @param pinnedTarget - Verified HWND remembered in this conversation.
 * @returns The action with the same target until the model selects a different window.
 */
export function computerActionWithPinnedTarget(args: ComputerToolArgs, pinnedTarget: string | undefined): ComputerToolArgs {
  if (pinnedTarget === undefined || args.target !== undefined || args.action === 'focus' || args.action === 'app_open'
    || args.action === 'windows' || args.action === 'windows_state' || isEmbeddedBrowserAction(args.action)) return args
  return { ...args, target: pinnedTarget }
}

/**
 * Map the existing sandbox authority onto desktop authority.
 * @param mode - Effective sandbox mode for the current session/deployment.
 * @returns Desktop authority that is never wider than the sandbox authority.
 */
export function computerModeForSandbox(mode: SandboxMode | undefined): ComputerMode {
  if (mode === 'read-only') return 'observe'
  if (mode === 'workspace-write' || mode === 'danger-full-access') return 'interact'
  return 'off'
}

/**
 * Fail closed when an action is outside the current desktop authority.
 * @param mode - Effective Computer Use authority.
 * @param action - Requested closed-set desktop action.
 */
export function assertComputerActionAllowed(mode: ComputerMode, action: ComputerAction): void {
  if (mode === 'off') {
    throw new Error('Computer Use is disabled by the current permission mode.')
  }
  const observationOnly = action === 'screenshot' || action === 'windows' || action === 'windows_state' || action === 'browser_inspect' || action === 'uia_inspect'
  if (mode === 'observe' && !observationOnly) {
    throw new Error(`Computer action "${action}" requires interact permission; current mode is observe.`)
  }
}

function assertCoordinate(value: number | undefined, name: string): asserts value is number {
  if (value === undefined || !Number.isSafeInteger(value)) {
    throw new TypeError(`computer ${name} must be a safe integer coordinate`)
  }
}

function assertOptionalPointPair(args: ComputerToolArgs): void {
  const one = args.x !== undefined || args.y !== undefined
  if (!one) return
  assertCoordinate(args.x, 'x')
  assertCoordinate(args.y, 'y')
}

function requiredCredentialOrigin(origin: string | undefined, action: string): string {
  if (origin === undefined || origin.trim().length === 0) {
    throw new TypeError(`computer ${action} requires a non-empty origin`)
  }
  return normalizeCredentialOrigin(origin)
}

function validateBrowserFields(fields: BrowserFormValue[] | undefined): void {
  if (fields === undefined || fields.length === 0) {
    throw new TypeError('computer browser_fill_form requires at least one field')
  }
  if (fields.length > 100) throw new RangeError('computer browser_fill_form accepts at most 100 fields')
  for (const entry of fields) {
    if (!Number.isSafeInteger(entry.field) || entry.field < 0) {
      throw new TypeError('computer browser_fill_form field indexes must be non-negative safe integers')
    }
    const hasValue = entry.value !== undefined
    const hasChecked = entry.checked !== undefined
    if (hasValue === hasChecked) {
      throw new TypeError('computer browser_fill_form entries require exactly one of value or checked')
    }
    if (entry.value !== undefined && entry.value.length > 16_384) {
      throw new RangeError('computer browser_fill_form value exceeds 16384 UTF-16 code units')
    }
  }
}

function validateTarget(target: string | undefined, required: boolean): void {
  if (target === undefined) {
    if (required) throw new TypeError('computer focus requires a non-empty target window selector')
    return
  }
  if (target.trim().length === 0) throw new TypeError('computer target must be non-empty')
  if (target.length > 512) throw new RangeError('computer target exceeds 512 UTF-16 code units')
  if (target.includes('\0')) throw new TypeError('computer target contains an unsupported NUL character')
}

const KEY_COMBO = /^[A-Za-z0-9_+\-]+$/u

/**
 * Validate cross-field action requirements before touching the OS.
 * @param args - Model-facing desktop action and its action-specific fields.
 */
export function validateComputerArgs(args: ComputerToolArgs): void {
  validateTarget(args.target, args.action === 'focus')
  if (args.action === 'app_open') {
    if (typeof args.app_name !== 'string' || args.app_name.trim() !== args.app_name
      || !/^[\p{L}\p{N} ._-]{2,80}$/u.test(args.app_name)
      || Object.keys(args).some(key => key !== 'action' && key !== 'app_name')) {
      throw new TypeError('app_open requires one literal registered application name and no other execution fields')
    }
    return
  }
  if (args.app_name !== undefined) throw new TypeError('app_name is only for app_open')
  if (isUiaAction(args.action)) {
    if (!args.target || !/^hwnd:0x[0-9a-f]{1,16}$/iu.test(args.target)) {
      throw new TypeError('UI Automation requires an exact hwnd:0x selector from computer windows')
    }
    if (args.action !== 'uia_inspect' && (!args.element || args.element.length > 256
      || !/^-?\d+(?:,-?\d+){0,31}$/u.test(args.element))) {
      throw new TypeError('UI Automation requires an element runtime ID from the last inspection')
    }
    if (args.action === 'uia_set_value' && (args.text === undefined || args.text.length > 4096 || args.text.includes('\0'))) {
      throw new TypeError('UI Automation set_value requires text of at most 4096 characters')
    }
  }
  switch (args.action) {
    case 'windows_state':
      if (args.target !== undefined) throw new TypeError('windows_state does not take a target')
      return
    case 'uia_inspect':
    case 'uia_invoke':
    case 'uia_toggle':
    case 'uia_select':
    case 'uia_expand':
    case 'uia_collapse':
    case 'uia_set_value':
      return
    case 'screenshot':
    case 'windows':
    case 'focus':
    case 'browser_close':
    case 'browser_back':
    case 'browser_forward':
    case 'browser_reload':
    case 'browser_focus':
    case 'browser_inspect':
      return
    case 'browser_fill_form':
      requiredCredentialOrigin(args.origin, args.action)
      validateBrowserFields(args.fields)
      return
    case 'browser_click_text':
      requiredCredentialOrigin(args.origin, args.action)
      if (args.text === undefined || args.text.trim().length === 0) {
        throw new TypeError('computer browser_click_text requires non-empty text')
      }
      if (args.text.length > 512) {
        throw new RangeError('computer browser_click_text text exceeds 512 UTF-16 code units')
      }
      return
    case 'browser_login':
      requiredCredentialOrigin(args.origin, args.action)
      return
    case 'browser_open':
      if (args.url === undefined || args.url.trim().length === 0) {
        throw new TypeError('computer browser_open requires a non-empty url')
      }
      if (args.url.length > 4096) {
        throw new RangeError('computer browser_open url exceeds 4096 UTF-16 code units')
      }
      if (args.url.includes('\0')) {
        throw new TypeError('computer browser_open url contains an unsupported NUL character')
      }
      return
    case 'move':
    case 'click':
    case 'double_click':
      assertCoordinate(args.x, 'x')
      assertCoordinate(args.y, 'y')
      return
    case 'drag':
      assertCoordinate(args.x, 'x')
      assertCoordinate(args.y, 'y')
      assertCoordinate(args.x2, 'x2')
      assertCoordinate(args.y2, 'y2')
      return
    case 'type':
      if (args.text === undefined || args.text.length === 0) {
        throw new TypeError('computer type requires non-empty text')
      }
      if (args.text.length > 16_384) {
        throw new RangeError('computer type text exceeds 16384 UTF-16 code units')
      }
      return
    case 'key':
      if (args.keys === undefined || args.keys.trim().length === 0) {
        throw new TypeError('computer key requires a non-empty key combo')
      }
      if (args.keys.length > 128 || !KEY_COMBO.test(args.keys)) {
        throw new TypeError('computer key combo contains unsupported characters')
      }
      return
    case 'scroll':
      if (args.delta === undefined || !Number.isSafeInteger(args.delta) || args.delta === 0) {
        throw new TypeError('computer scroll requires a non-zero safe integer delta')
      }
      assertOptionalPointPair(args)
      return
    default: {
      const neverAction: never = args.action
      throw new TypeError(`unsupported computer action: ${String(neverAction)}`)
    }
  }
}

/**
 * Select the exact app that accepted an action before capturing verification evidence.
 * @param args - Explicitly selected Computer window, if any.
 * @param details - Driver's observed HWND recorded immediately after the operation.
 * @returns A pinned HWND or the user-provided selector; undefined for legacy whole-screen capture.
 */
export function computerVerificationTarget(args: Pick<ComputerToolArgs, 'target'>, details: string): string | undefined {
  if (args.target !== undefined) return normalizedDesktopTarget(args.target)
  const match = /\bhwnd=(0x[0-9a-f]+)\b/iu.exec(details)
  return match?.[1] === undefined ? undefined : 'hwnd:' + match[1]
}

/**
 * Explain coordinate mapping for a cropped, window-specific desktop screenshot.
 * @param label - Existing human-readable screenshot label.
 * @param target - Selected target when the screenshot is not a full virtual desktop.
 * @returns Label warning the model to translate local image positions into screen coordinates.
 */
export function desktopScreenshotLabel(label: string, target: string | undefined): string {
  return target === undefined ? label
    : label + ' (window-only capture: image pixel 0,0 is the top-left of ' + target
      + '; mouse actions require absolute screen coordinates. Query computer windows for current bounds before clicking.)'
}

/**
 * Determine whether an action must be followed by a fresh visual observation.
 * @param action - Closed-set Computer Use action.
 * @returns True when the action can change desktop/application state in a way the model must re-observe.
 */
export function shouldCaptureAfterAction(action: ComputerAction): boolean {
  return action === 'focus'
    || (isEmbeddedBrowserAction(action) && action !== 'browser_inspect')
    || action === 'click'
    || action === 'double_click'
    || action === 'drag'
    || action === 'type'
    || action === 'key'
    || action === 'scroll'
}

const WINDOWS_DRIVER = String.raw`
$ErrorActionPreference = 'Stop'
$source = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class ClickSequence {
  // The native observations and pointer operations are injected so ordering,
  // rejection and button release can be qualified without real desktop input.
  internal static void Run(int count, Action beforeMove, Action move, Action beforeDown,
      Action down, Action up, Action<int> pause) {
    int dispatched = 0;
    try {
      beforeMove();
      move();
      for (int i = 0; i < count; i++) {
        beforeDown();
        // The dispatch may already have happened if its API throws.
        dispatched++;
        try {
          down();
          pause(35);
        } finally {
          up();
        }
        if (i + 1 < count) pause(70);
      }
    } catch (Exception ex) {
      if (dispatched != 0)
        throw new InvalidOperationException("click partially dispatched or uncertain; inspect before any new action, do not retry the click", ex);
      throw;
    }
  }
}

public static class PhoenixDesktop {
  private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  private const uint MOUSEEVENTF_LEFTUP = 0x0004;
  private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  private const uint MOUSEEVENTF_WHEEL = 0x0800;
  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const uint KEYEVENTF_UNICODE = 0x0004;
  private const uint INPUT_KEYBOARD = 1;
  private const int SW_RESTORE = 9;

  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool SetCursorPos(int x, int y);

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int X;
    public int Y;
  }

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool GetCursorPos(out POINT point);

  [DllImport("user32.dll")]
  private static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extraInfo);

  [DllImport("user32.dll")]
  private static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern uint SendInput(uint count, INPUT[] inputs, int size);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  [DllImport("user32.dll")]
  private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool IsIconic(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  [DllImport("user32.dll")]
  private static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool BringWindowToTop(IntPtr hWnd);

  [DllImport("user32.dll")]
  private static extern bool ShowWindowAsync(IntPtr hWnd, int command);

  // Current-thread IDs belong to kernel32, not user32.
  // Wrong DLL causes EntryPointNotFoundException as soon as focus is attempted.
  [DllImport("kernel32.dll", ExactSpelling = true)]
  private static extern uint GetCurrentThreadId();

  [DllImport("user32.dll")]
  private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);

  [DllImport("user32.dll")]
  private static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

  [DllImport("user32.dll")]
  private static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);

  [DllImport("user32.dll")]
  private static extern IntPtr WindowFromPoint(long point);
  [DllImport("user32.dll")]
  private static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);

  public static bool OwnsPoint(IntPtr hWnd, int x, int y) {
    return GetAncestor(WindowFromPoint(((long)y << 32) | (uint)x), 2) == hWnd;
  }

  public static uint CaptureOwner(IntPtr hWnd) {
    uint pid;
    GetWindowThreadProcessId(hWnd, out pid);
    return pid;
  }

  public static int[] CaptureBounds(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero || !IsWindow(hWnd) || IsIconic(hWnd))
      throw new InvalidOperationException("selected screenshot window is unavailable or minimized");
    RECT rect;
    if (!GetWindowRect(hWnd, out rect)) throw new InvalidOperationException("selected window has no bounds");
    int width = rect.Right - rect.Left;
    int height = rect.Bottom - rect.Top;
    if (width <= 0 || height <= 0 || (long)width * height > 16000000L)
      throw new InvalidOperationException("selected window dimensions are not capturable");
    return new int[] { width, height, rect.Left, rect.Top };
  }

  public static bool SnapshotWindow(IntPtr hWnd, IntPtr hdc) {
    return IsWindow(hWnd) && !IsIconic(hWnd) && PrintWindow(hWnd, hdc, 2);
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct INPUT {
    public uint type;
    public InputUnion U;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct HARDWAREINPUT {
    public uint uMsg;
    public ushort wParamL;
    public ushort wParamH;
  }

  [StructLayout(LayoutKind.Explicit)]
  private struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }

  public static void EnableDpiAwareness() {
    try { SetProcessDPIAware(); } catch { }
  }

  private static string Title(IntPtr hWnd) {
    int length = GetWindowTextLength(hWnd);
    if (length <= 0) return String.Empty;
    var text = new StringBuilder(length + 1);
    GetWindowText(hWnd, text, text.Capacity);
    return text.ToString().Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' ').Trim();
  }

  private static List<IntPtr> VisibleWindows() {
    var result = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      if (IsWindowVisible(hWnd) && Title(hWnd).Length > 0) result.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return result;
  }

  private static string Hex(IntPtr hWnd) {
    return "0x" + hWnd.ToInt64().ToString("X");
  }

  public static string DescribeWindow(IntPtr hWnd) {
    if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return "hwnd=0x0 active=false title=<none>";
    uint pid;
    GetWindowThreadProcessId(hWnd, out pid);
    RECT rect;
    bool hasRect = GetWindowRect(hWnd, out rect);
    bool active = GetForegroundWindow() == hWnd;
    string bounds = hasRect
      ? (" bounds=" + rect.Left + "," + rect.Top + "," + rect.Right + "," + rect.Bottom)
      : String.Empty;
    return "hwnd=" + Hex(hWnd) + " pid=" + pid + " active=" + active.ToString().ToLowerInvariant()
      + bounds + " title=" + Title(hWnd);
  }

  public static string ListWindows() {
    var lines = new List<string>();
    foreach (IntPtr hWnd in VisibleWindows()) lines.Add(DescribeWindow(hWnd));
    if (lines.Count == 0) return "<no visible top-level windows>";
    return String.Join(Environment.NewLine, lines.ToArray());
  }

  private static IntPtr ParseHandle(string raw) {
    string value = (raw ?? String.Empty).Trim();
    long parsed;
    if (value.StartsWith("0x", StringComparison.OrdinalIgnoreCase)) {
      try { parsed = Convert.ToInt64(value.Substring(2), 16); }
      catch { throw new ArgumentException("invalid hwnd selector: " + raw); }
    } else if (!Int64.TryParse(value, out parsed)) {
      throw new ArgumentException("invalid hwnd selector: " + raw);
    }
    IntPtr hWnd = new IntPtr(parsed);
    if (!IsWindow(hWnd)) throw new ArgumentException("window handle does not exist: " + raw);
    return hWnd;
  }

  public static IntPtr ResolveWindow(string selector) {
    string wanted = (selector ?? String.Empty).Trim();
    if (wanted.Length == 0) throw new ArgumentException("empty window selector");

    if (wanted.StartsWith("hwnd:", StringComparison.OrdinalIgnoreCase)) {
      return ParseHandle(wanted.Substring(5));
    }

    if (wanted.StartsWith("pid:", StringComparison.OrdinalIgnoreCase)) {
      uint wantedPid;
      if (!UInt32.TryParse(wanted.Substring(4).Trim(), out wantedPid)) {
        throw new ArgumentException("invalid pid selector: " + selector);
      }
      var matches = new List<IntPtr>();
      IntPtr foreground = GetForegroundWindow();
      foreach (IntPtr hWnd in VisibleWindows()) {
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        if (pid == wantedPid) {
          if (hWnd == foreground) return hWnd;
          matches.Add(hWnd);
        }
      }
      if (matches.Count == 0) throw new ArgumentException("no visible window for " + selector);
      return matches[0];
    }

    var exact = new List<IntPtr>();
    var partial = new List<IntPtr>();
    foreach (IntPtr hWnd in VisibleWindows()) {
      string title = Title(hWnd);
      if (String.Equals(title, wanted, StringComparison.OrdinalIgnoreCase)) exact.Add(hWnd);
      else if (title.IndexOf(wanted, StringComparison.OrdinalIgnoreCase) >= 0) partial.Add(hWnd);
    }
    var candidates = exact.Count > 0 ? exact : partial;
    if (candidates.Count == 0) throw new ArgumentException("no visible window matches target: " + selector);
    if (candidates.Count == 1) return candidates[0];
    IntPtr active = GetForegroundWindow();
    foreach (IntPtr candidate in candidates) if (candidate == active) return candidate;
    throw new ArgumentException("window target is ambiguous; use pid: or hwnd: " + selector);
  }

  /**
   * Focus and verify a top-level target. Input guards refuse to restore a
   * minimized target because restoring changes geometry and invalidates prior
   * screenshot coordinates. Explicit focus may restore it; the caller then
   * receives a fresh screenshot before taking coordinate actions.
   */
  public static string FocusWindow(string selector, bool allowRestore) {
    IntPtr hWnd = ResolveWindow(selector);
    // Background callers must not restore minimized windows: SW_RESTORE can activate them.
    if (Environment.GetEnvironmentVariable("PHX_NO_ACTIVATE") == "1") {
      return DescribeWindow(hWnd) + " restored=false activation=skipped";
    }

    bool restored = false;
    if (IsIconic(hWnd)) {
      if (!allowRestore) {
        throw new InvalidOperationException("target window is minimized; call focus, inspect the fresh screenshot, then retry the input action");
      }
      ShowWindowAsync(hWnd, SW_RESTORE);
      restored = true;
      for (int tick = 0; tick < 12 && IsIconic(hWnd); tick++) Thread.Sleep(10);
    }

    // Windows foreground policy can reject transient focus requests.
    // Retry only the same already-validated HWND; never pick another window.
    for (int attempt = 0; attempt < 3 && GetForegroundWindow() != hWnd; attempt++) {
      IntPtr foreground = GetForegroundWindow();
      uint ignored;
      uint targetThread = GetWindowThreadProcessId(hWnd, out ignored);
      uint currentThread = GetCurrentThreadId();
      uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, out ignored);
      bool attachedTarget = false;
      bool attachedForeground = false;
      try {
        if (targetThread != 0 && targetThread != currentThread)
          attachedTarget = AttachThreadInput(currentThread, targetThread, true);
        if (foregroundThread != 0 && foregroundThread != currentThread && foregroundThread != targetThread)
          attachedForeground = AttachThreadInput(currentThread, foregroundThread, true);
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
      } finally {
        if (attachedForeground) AttachThreadInput(currentThread, foregroundThread, false);
        if (attachedTarget) AttachThreadInput(currentThread, targetThread, false);
      }
      for (int tick = 0; tick < 14 && GetForegroundWindow() != hWnd; tick++) Thread.Sleep(10);
    }
    if (GetForegroundWindow() != hWnd) {
      throw new InvalidOperationException("Windows refused focus for " + DescribeWindow(hWnd)
        + "; foreground is " + DescribeWindow(GetForegroundWindow())
        + ". Do not click or type into another window.");
    }
    return DescribeWindow(hWnd) + " restored=" + restored.ToString().ToLowerInvariant();
  }

  private static IntPtr GuardTarget(string selector) {
    if (String.IsNullOrWhiteSpace(selector)) return IntPtr.Zero;
    // Guarded input never changes window focus: geometry must be fresh.
    IntPtr expected = ResolveWindow(selector);
    if (IsIconic(expected)) throw new InvalidOperationException("target window minimized; focus and recapture first");
    if (GetForegroundWindow() != expected)
      throw new InvalidOperationException("target lost foreground; focus and recapture before input. expected="
        + DescribeWindow(expected) + " actual=" + DescribeWindow(GetForegroundWindow()));
    return expected;
  }

  private static void GuardClickPoint(IntPtr expected, uint owner, int x, int y, bool requireCursor) {
    // Existing unscoped legacy authority is unchanged. Scoped clicks never
    // dispatch to another HWND, including a new foreground or covering popup.
    if (expected == IntPtr.Zero) return;
    if (owner == 0 || !IsWindow(expected) || !IsWindowVisible(expected) || IsIconic(expected)
        || CaptureOwner(expected) != owner || GetForegroundWindow() != expected
        || !OwnsPoint(expected, x, y))
      throw new InvalidOperationException("scoped click target or point ownership changed; recapture before input");
    if (requireCursor) {
      POINT point;
      if (!GetCursorPos(out point) || point.X != x || point.Y != y)
        throw new InvalidOperationException("cursor moved away from scoped click point; recapture before input");
    }
  }

  public static void Move(int x, int y) {
    if (!SetCursorPos(x, y)) throw new InvalidOperationException("SetCursorPos failed");
  }

  private static Tuple<uint, uint> ButtonFlags(string button) {
    switch ((button ?? "left").ToLowerInvariant()) {
      case "left": return Tuple.Create(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
      case "right": return Tuple.Create(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP);
      case "middle": return Tuple.Create(MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP);
      default: throw new ArgumentException("unsupported mouse button: " + button);
    }
  }

  private static void ButtonDown(string button) {
    var flags = ButtonFlags(button);
    mouse_event(flags.Item1, 0, 0, 0, UIntPtr.Zero);
  }

  private static void ButtonUp(string button) {
    var flags = ButtonFlags(button);
    mouse_event(flags.Item2, 0, 0, 0, UIntPtr.Zero);
  }

  public static void Click(int x, int y, string button, int count, string selector) {
    // Resolve once, before moving, and retain the exact HWND/owner for all
    // presses. Recheck ownership and actual cursor as close to down as possible.
    // Windows does not make these checks and global input atomic.
    IntPtr expected = GuardTarget(selector);
    uint owner = expected == IntPtr.Zero ? 0 : CaptureOwner(expected);
    ClickSequence.Run(count,
      () => GuardClickPoint(expected, owner, x, y, false),
      () => Move(x, y),
      () => GuardClickPoint(expected, owner, x, y, true),
      () => ButtonDown(button),
      () => ButtonUp(button),
      ms => Thread.Sleep(ms));
  }

  public static void Drag(int x, int y, int x2, int y2, string button) {
    Move(x, y);
    ButtonDown(button);
    try {
      const int steps = 12;
      for (int i = 1; i <= steps; i++) {
        int nx = x + ((x2 - x) * i / steps);
        int ny = y + ((y2 - y) * i / steps);
        Move(nx, ny);
        Thread.Sleep(18);
      }
    } finally {
      ButtonUp(button);
    }
  }

  public static void Scroll(int delta) {
    mouse_event(MOUSEEVENTF_WHEEL, 0, 0, delta, UIntPtr.Zero);
  }

  public static void TypeText(string text) {
    if (text == null) return;
    foreach (char ch in text) {
      var inputs = new INPUT[2];
      inputs[0].type = INPUT_KEYBOARD;
      inputs[0].U.ki.wScan = ch;
      inputs[0].U.ki.dwFlags = KEYEVENTF_UNICODE;
      inputs[1].type = INPUT_KEYBOARD;
      inputs[1].U.ki.wScan = ch;
      inputs[1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
      uint sent = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != 2) throw new InvalidOperationException("SendInput failed while typing text");
    }
  }

  private static byte KeyCode(string token) {
    string key = token.Trim().ToUpperInvariant();
    var named = new Dictionary<string, byte> {
      { "CTRL", 0x11 }, { "CONTROL", 0x11 }, { "ALT", 0x12 }, { "SHIFT", 0x10 },
      { "WIN", 0x5B }, { "META", 0x5B }, { "ENTER", 0x0D }, { "RETURN", 0x0D },
      { "ESC", 0x1B }, { "ESCAPE", 0x1B }, { "TAB", 0x09 }, { "BACKSPACE", 0x08 },
      { "DELETE", 0x2E }, { "UP", 0x26 }, { "DOWN", 0x28 }, { "LEFT", 0x25 },
      { "RIGHT", 0x27 }, { "HOME", 0x24 }, { "END", 0x23 }, { "PAGEUP", 0x21 },
      { "PAGEDOWN", 0x22 }, { "SPACE", 0x20 }
    };
    byte code;
    if (named.TryGetValue(key, out code)) return code;
    if (key.Length == 1) {
      char ch = key[0];
      if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) return (byte)ch;
    }
    if (key.StartsWith("F")) {
      int number;
      if (Int32.TryParse(key.Substring(1), out number) && number >= 1 && number <= 24) {
        return (byte)(0x70 + number - 1);
      }
    }
    throw new ArgumentException("unsupported key: " + token);
  }

  public static void KeyCombo(string combo) {
    string[] parts = combo.Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
    if (parts.Length == 0) throw new ArgumentException("empty key combo");
    var codes = new List<byte>();
    foreach (string part in parts) codes.Add(KeyCode(part));
    foreach (byte code in codes) keybd_event(code, 0, 0, UIntPtr.Zero);
    Thread.Sleep(25);
    for (int i = codes.Count - 1; i >= 0; i--) keybd_event(codes[i], 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
  }

  public static void Guard(string selector) {
    GuardTarget(selector);
  }

  public static string ForegroundSummary() {
    return DescribeWindow(GetForegroundWindow());
  }
}
"@

if (-not ('PhoenixDesktop' -as [type])) { Add-Type -TypeDefinition $source -Language CSharp }
[PhoenixDesktop]::EnableDpiAwareness()
$action = $env:PHX_ACTION
$button = if ($env:PHX_BUTTON) { $env:PHX_BUTTON } else { 'left' }
$target = $env:PHX_TARGET

# Windows UI Automation: semantic controls, no screen pixels or field values in observations.
if ($action -like 'uia_*') {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $hwnd = [PhoenixDesktop]::ResolveWindow($target)
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root -or $root.Current.IsOffscreen) { throw 'UIA target is unavailable or offscreen' }
  $rootPid = $root.Current.ProcessId
  $processStart = [Diagnostics.Process]::GetProcessById($rootPid).StartTime.ToUniversalTime().Ticks
  $identity = [string]$rootPid + ':' + [string]$processStart
  $patterns = @{
    invoke = [System.Windows.Automation.InvokePattern]::Pattern
    toggle = [System.Windows.Automation.TogglePattern]::Pattern
    select = [System.Windows.Automation.SelectionItemPattern]::Pattern
    expand = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
    collapse = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
    set_value = [System.Windows.Automation.ValuePattern]::Pattern
  }
  function Get-UiaElements($parent) {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = New-Object 'System.Collections.Generic.Queue[System.Windows.Automation.AutomationElement]'
    $queue.Enqueue($parent)
    $queued = 1
    $visited = 0
    while ($queue.Count -gt 0 -and $visited -lt 400) {
      $node = $queue.Dequeue()
      $visited++
      if ($visited -gt 1) { Write-Output $node }
      try {
        $child = $walker.GetFirstChild($node)
        while ($null -ne $child -and $queued -lt 400) {
          $queue.Enqueue($child)
          $queued++
          if ($queued -ge 400) { break }
          $child = $walker.GetNextSibling($child)
        }
      } catch {}
    }
  }
  function Get-UiaRow($node) {
    try {
      $current = $node.Current
      if ($current.IsPassword -or $current.IsOffscreen -or $current.ProcessId -ne $rootPid) { return }
      $rid = ($node.GetRuntimeId() -join ',')
      if (-not $rid -or $rid.Length -gt 256) { return }
      $supported = @($node.GetSupportedPatterns() | ForEach-Object { $_.Id })
      $ops = @($patterns.Keys | Where-Object { $supported -contains $patterns[$_].Id } | Sort-Object)
      $role = [string]$current.ControlType.ProgrammaticName
      if ($ops.Count -eq 0) { return }
      $label = ''
      if ($role -notmatch 'ControlType\.(Edit|Document|Text)$') {
        $label = ([string]$current.Name -replace '[\x00-\x1f\x7f]', ' ').Trim()
        if ($label.Length -gt 100) { $label = $label.Substring(0,100) }
      }
      $automationId = ([string]$current.AutomationId -replace '[\x00-\x1f\x7f]', ' ').Trim()
      if ($automationId.Length -gt 100) { $automationId = $automationId.Substring(0,100) }
      [pscustomobject]@{id=$rid; role=$role; name=$label; automationId=$automationId; enabled=[bool]$current.IsEnabled; actions=$ops}
    } catch {}
  }
  $nodes = @(Get-UiaElements $root)
  if ($action -eq 'uia_inspect') {
    $rows = @($nodes | ForEach-Object { Get-UiaRow $_ } | Select-Object -First 121)
    @{schema='phoenix.uia.v1'; identity=$identity; target=$target; controls=@($rows | Select-Object -First 120); truncated=($nodes.Count -ge 399 -or $rows.Count -gt 120); valuesExposed=$false} | ConvertTo-Json -Depth 6 -Compress
    return
  }
  if ($env:PHX_UIA_IDENTITY -cne $identity) { throw 'UIA target process identity changed; inspect again' }
  $selected = @($nodes | Where-Object { try { ($_.GetRuntimeId() -join ',') -ceq $env:PHX_UIA_ELEMENT } catch { $false } })
  if ($selected.Count -ne 1) { throw 'UIA element disappeared or is ambiguous; inspect again' }
  $node = $selected[0]
  $row = Get-UiaRow $node
  $operation = $action.Substring(4)
  if ($null -eq $row -or -not $row.enabled -or $row.actions -notcontains $operation) { throw 'UIA element or pattern is not currently eligible' }
  [PhoenixDesktop]::Guard($target)
  if ($node.Current.IsPassword -or $node.Current.IsOffscreen -or -not $node.Current.IsEnabled -or $node.Current.ProcessId -ne $rootPid) { throw 'UIA element changed before dispatch' }
  $pattern = $node.GetCurrentPattern($patterns[$operation])
  $observed = $null
  switch ($operation) {
    'invoke' { ([System.Windows.Automation.InvokePattern]$pattern).Invoke() }
    'toggle' {
      $p = [System.Windows.Automation.TogglePattern]$pattern
      $p.Toggle()
      try { $observed = @{toggleState=[string]$p.Current.ToggleState} } catch {}
    }
    'select' {
      $p = [System.Windows.Automation.SelectionItemPattern]$pattern
      $p.Select()
      try { $observed = @{selected=[bool]$p.Current.IsSelected} } catch {}
    }
    'expand' {
      $p = [System.Windows.Automation.ExpandCollapsePattern]$pattern
      $p.Expand()
      try { $observed = @{expandState=[string]$p.Current.ExpandCollapseState} } catch {}
    }
    'collapse' {
      $p = [System.Windows.Automation.ExpandCollapsePattern]$pattern
      $p.Collapse()
      try { $observed = @{expandState=[string]$p.Current.ExpandCollapseState} } catch {}
    }
    'set_value' {
      $p = [System.Windows.Automation.ValuePattern]$pattern
      if ($p.Current.IsReadOnly) { throw 'UIA value is read-only' }
      $value = [string]$env:PHX_TEXT
      $p.SetValue($value)
      try { $observed = @{valueMatchesRequest=($p.Current.Value -ceq $value)} } catch {}
    }
    default { throw 'unsupported UIA pattern' }
  }
  @{schema='phoenix.uia.v1'; action=$action; target=$target; element=$env:PHX_UIA_ELEMENT; dispatched=$true; observed=$observed; applicationGoalVerified=$false; valuesExposed=$false} | ConvertTo-Json -Depth 5 -Compress
  return
}

switch ($action) {
  'screenshot' {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    if ($target) {
      # PrintWindow observes the exact selected HWND even when Phoenix chat has focus.
      # Fail closed rather than returning the foreground/another conversation.
      $hwnd = [PhoenixDesktop]::ResolveWindow($target)
      $size = [PhoenixDesktop]::CaptureBounds($hwnd)
      if ($env:PHX_PREVIEW) {
        $ownerId = [PhoenixDesktop]::CaptureOwner($hwnd)
        if (-not $ownerId -or ($global:previewOwner -and $global:previewOwner -ne $ownerId)) { throw 'Window owner changed' }
        $global:previewOwner = $ownerId
      }
      $bitmap = New-Object System.Drawing.Bitmap -ArgumentList $size[0], $size[1]
    } else {
      $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
      if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw 'desktop has no capturable virtual screen' }
      $bitmap = New-Object System.Drawing.Bitmap -ArgumentList $bounds.Width, $bounds.Height
    }
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      if ($target) {
        $hdc = $graphics.GetHdc()
        try {
          if (-not [PhoenixDesktop]::SnapshotWindow($hwnd, $hdc)) { throw 'selected window refused PrintWindow capture' }
        } finally { $graphics.ReleaseHdc($hdc) }
        $point = [System.Windows.Forms.Cursor]::Position
        if ([PhoenixDesktop]::OwnsPoint($hwnd, $point.X, $point.Y)) {
          $pointer = [System.Windows.Forms.Cursors]::Default
          $box = [System.Drawing.Rectangle]::new(($point.X - $size[2]), ($point.Y - $size[3]), $pointer.Size.Width, $pointer.Size.Height)
          $pointer.Draw($graphics, $box)
        }
      } else {
        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size, [System.Drawing.CopyPixelOperation]::SourceCopy)
      }
      $stream = New-Object System.IO.MemoryStream
      try {
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        [Convert]::ToBase64String($stream.ToArray())
      } finally {
        $stream.Dispose()
      }
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  }
  'windows' { [PhoenixDesktop]::ListWindows() }
  'focus' { [PhoenixDesktop]::FocusWindow($target, $true) }
  'move' {
    [PhoenixDesktop]::Guard($target)
    [PhoenixDesktop]::Move([int]$env:PHX_X, [int]$env:PHX_Y)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'click' {
    [PhoenixDesktop]::Click([int]$env:PHX_X, [int]$env:PHX_Y, $button, 1, $target)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'double_click' {
    [PhoenixDesktop]::Click([int]$env:PHX_X, [int]$env:PHX_Y, $button, 2, $target)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'drag' {
    [PhoenixDesktop]::Guard($target)
    [PhoenixDesktop]::Drag([int]$env:PHX_X, [int]$env:PHX_Y, [int]$env:PHX_X2, [int]$env:PHX_Y2, $button)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'type' {
    [PhoenixDesktop]::Guard($target)
    [PhoenixDesktop]::TypeText($env:PHX_TEXT)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'key' {
    [PhoenixDesktop]::Guard($target)
    [PhoenixDesktop]::KeyCombo($env:PHX_KEYS)
    [PhoenixDesktop]::ForegroundSummary()
  }
  'scroll' {
    [PhoenixDesktop]::Guard($target)
    if ($env:PHX_X -and $env:PHX_Y) { [PhoenixDesktop]::Move([int]$env:PHX_X, [int]$env:PHX_Y) }
    [PhoenixDesktop]::Scroll([int]$env:PHX_DELTA)
    [PhoenixDesktop]::ForegroundSummary()
  }
  default { throw "unsupported PHX_ACTION: $action" }
}
`

// Read the complete fixed driver before evaluating: PowerShell -Command - may
// parse multi-line here-strings interactively and exit 0 with empty stdout.
// The script source is trusted; model parameters remain environment variables.
const stdinScriptCommand = '& ([scriptblock]::Create([Console]::In.ReadToEnd()))'


/**
 * Detect only the last genuine user prompt, ignoring plugin context messages.
 * @param events - Immutable conversation events.
 * @returns True while the user requests a native Windows app.
 */
export function nativeDesktopTurnActive(events: readonly { readonly type: string; readonly data: unknown }[]): boolean {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type !== 'user/message') continue
    const msg = event.data as { source?: { kind?: string }; content?: Array<{ type?: string; text?: string }> }
    if (msg.source?.kind !== 'user') continue
    const text = (msg.content ?? []).map(block => block.type === 'text' ? block.text ?? '' : '').join(' ')
      .normalize('NFD').replace(/[\u0300-\u036f]/gu, '').toLowerCase()
    const native = /\b(?:paint|mspaint|bloc de notas|notepad|calculadora|calculator)\b/u.test(text)
      || /\b(?:explorador de windows|file explorer|desktop live)\b/u.test(text)
    const action = /\b(?:abre|abrir|entra|entrar|ingresa|inicia|ejecuta|dibuja|dibujo|trazo|traza)\b/u.test(text)
      || /\b(?:crea|crear|haz|hace|controla|muestra|usa|open|draw|use|launch)\b/u.test(text)
    const web = /\b(?:pagina web|navegador|chrome|youtube|sitio web|tutorial web)\b/u.test(text)
    return native && action && !web
  }
  return false
}

/**
 * Normalize literal window identifiers copied from enumeration output.
 * @param value - Window title, PID or HWND selector.
 * @returns Canonical guarded selector.
 */
export function normalizedDesktopTarget(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  const handle = /^hwnd\s*[=:]\s*(0x[0-9a-f]+)\b/iu.exec(trimmed)
  if (handle?.[1] !== undefined) return 'hwnd:' + handle[1]
  const pid = /^pid\s*[=:]\s*(\d+)\b/iu.exec(trimmed)
  if (pid?.[1] !== undefined) return 'pid:' + pid[1]
  return trimmed
}


/**
 * Block unrelated browser and image-generation fallbacks only for a real user
 * request to control a native Windows application. The restriction is scoped
 * to the latest genuine user prompt and automatically ends on the next prompt.
 * @param toolName - Registered tool being dispatched (including nested Code calls).
 * @param args - Parsed tool arguments.
 * @param events - Current conversation events.
 * @returns An explanatory denial or undefined when allowed.
 */
export function nativeDesktopFallbackDenied(
  toolName: string,
  args: unknown,
  events: readonly { readonly type: string; readonly data: unknown }[],
): string | undefined {
  if (!nativeDesktopTurnActive(events)) return undefined
  const name = toolName.toLowerCase()
  const isWeb = /(?:^|[_:./-])(?:browser|chrome)(?:[_:./-]|$)/u.test(name)
  const isSyntheticImage = /(?:^|[_:./-])(?:image_generation|image-generation|phoenix_3d|phoenix-3d)(?:[_:./-]|$)/u.test(name)
  const isComputerBrowser = name === 'computer' && args !== null
    && typeof args === 'object' && 'action' in args
    && typeof args.action === 'string' && args.action.startsWith('browser_')
  return isWeb || isSyntheticImage || isComputerBrowser
    ? 'Paint is a native Windows desktop task. Browser inspection and image-generation fallbacks are not authorized by this turn. Continue with computer windows/focus/screenshot and report a real blocker if needed.'
    : undefined
}

function putNumber(env: Record<string, string>, key: string, value: number | undefined): void {
  if (value !== undefined) env[key] = String(value)
}

/**
 * Build the injection-safe native invocation; model strings travel only as environment values.
 * The fixed driver is streamed over stdin so its size never consumes the Windows command-line budget.
 * @param args - Validated model-facing Computer Use arguments.
 * @returns Fixed PowerShell executable/argv, isolated environment values, and fixed stdin driver source.
 */
export function windowsComputerInvocation(args: ComputerToolArgs): ComputerInvocation {
  validateComputerArgs(args)
  if (isEmbeddedBrowserAction(args.action)) {
    throw new Error('Embedded browser actions must use the Phoenix Desktop control channel')
  }
  if (args.action === 'app_open') throw new Error('app_open requires the native desktop broker')
  if (args.action === 'windows_state') throw new Error('windows_state requires the native desktop broker')
  const env: Record<string, string> = { PHX_ACTION: args.action }
  putNumber(env, 'PHX_X', args.x)
  putNumber(env, 'PHX_Y', args.y)
  putNumber(env, 'PHX_X2', args.x2)
  putNumber(env, 'PHX_Y2', args.y2)
  putNumber(env, 'PHX_DELTA', args.delta)
  if (args.target !== undefined) env.PHX_TARGET = normalizedDesktopTarget(args.target) ?? args.target
  if (args.button !== undefined) env.PHX_BUTTON = args.button
  if (args.text !== undefined) env.PHX_TEXT = args.text
  if (args.keys !== undefined) env.PHX_KEYS = args.keys
  if (args.element !== undefined) env.PHX_UIA_ELEMENT = args.element
  if (args.uiaIdentity !== undefined) env.PHX_UIA_IDENTITY = args.uiaIdentity
  return {
    file: 'powershell.exe',
    argv: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', stdinScriptCommand],
    env,
    stdin: WINDOWS_DRIVER,
    ...(isUiaAction(args.action) ? { timeoutMs: 12_000 } : {}),
  }
}

const SYSTEM_BROWSER_OPEN_DRIVER = String.raw`
$ErrorActionPreference = 'Stop'
$raw = $env:PHX_URL
$uri = $null
if (-not [Uri]::TryCreate($raw, [UriKind]::Absolute, [ref]$uri)) {
  throw 'browser_open fallback requires an absolute HTTP(S) URL'
}
if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') {
  throw 'browser_open fallback permits only HTTP(S) URLs'
}
Start-Process -FilePath $uri.AbsoluteUri | Out-Null
Write-Output ('Opened system browser: ' + $uri.AbsoluteUri)
`

/** Build an injection-safe fallback that opens an HTTP(S) URL in Windows' default browser. */
export function systemBrowserOpenInvocation(url: string): ComputerInvocation {
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError('computer browser_open fallback permits only HTTP(S) URLs')
  }
  return {
    file: 'powershell.exe',
    argv: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', stdinScriptCommand],
    env: { PHX_URL: parsed.toString() },
    stdin: SYSTEM_BROWSER_OPEN_DRIVER,
  }
}

function executeComputerInvocation(invocation: ComputerInvocation, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // GUI launchers and stripped-down runtimes may omit Windows PowerShell from PATH.
    // Use the same fixed system executable used by Windows proprioception.
    const executable = process.platform === 'win32' && invocation.file === 'powershell.exe'
      ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      : invocation.file
    const child = execFile(executable, [...invocation.argv], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: invocation.timeoutMs ?? DESKTOP_ACTION_TIMEOUT_MS,
      env: { ...process.env, ...invocation.env },
      ...signal === undefined ? {} : { signal },
    }, (error, stdout, stderr) => {
      const detail = typeof stderr === 'string' ? stderr.trim() : ''
      if (error !== null) {
        reject(new Error(
          detail.length > 0 ? `Computer Use PowerShell driver failed: ${detail}` : error.message,
          { cause: error },
        ))
        return
      }
      const output = stdout.trim()
      if (output.length === 0) {
        // Silent zero-exit drivers are not a successful desktop operation.
        reject(new Error(detail.length > 0
          ? `Computer Use PowerShell driver reported: ${detail}`
          : 'Computer Use PowerShell driver produced no output: check the interactive Windows desktop and PowerShell execution.'))
        return
      }
      resolve(output)
    })

    if (child.stdin === null) {
      child.kill()
      reject(new Error('Computer Use PowerShell process did not expose stdin'))
      return
    }

    child.stdin.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'EPIPE') return
      child.kill()
      reject(error)
    })
    child.stdin.end(invocation.stdin, 'utf8')
  })
}

/**
 * Execute one fixed Windows desktop action and return driver stdout.
 * @param args - Validated Computer Use operation to execute.
 * @param signal - Optional cancellation signal forwarded to the PowerShell process.
 * @param sessionId - Owning conversation for the isolated MiniBrowser fallback.
 * @returns Trimmed stdout; screenshots return base64 PNG bytes.
 */
export async function runWindowsComputerAction(args: ComputerToolArgs, signal?: AbortSignal, sessionId?: string): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error(`Computer Use Windows driver is unavailable on ${process.platform}`)
  }
  signal?.throwIfAborted()
  if (args.action === 'browser_login') {
    throw new Error('browser_login requires the origin-bound credential broker')
  }

  if (args.action === 'app_open') {
    if (sessionId === undefined) throw new Error('Application opening requires an owning conversation')
    const descriptor = await readAppOpeningDescriptor()
    const command = desktopAppOpenCommand(args, sessionId)
    if (browserHostedAppOpenAllowed(descriptor, process.env.PHOENIX_UPDATE_SUPERVISED === '1')) {
      const result = await executeComputerInvocation(windowsAppOpenInvocation(args, desktopControlDescriptorPath()), signal)
      return JSON.stringify(validateAppOpenReceipt(result, command.appName))
    }
    if (descriptor?.schema !== LEGACY_DESKTOP_CONTROL_SCHEMA || descriptor.appOpen !== true) {
      throw new Error('app_open requires a compatible native desktop broker and owning conversation')
    }
    const raw = await requestNamedPipeLine(`\\\\.\\pipe\\${descriptor.pipeName}`, JSON.stringify(command), signal, 12_000)
    const reply = parseDesktopControlReply(raw, 'Phoenix Desktop application opening')
    if (typeof reply.details !== 'string') throw new Error('Native application opening receipt absent')
    return JSON.stringify(validateAppOpenReceipt(reply.details, command.appName))
  }
  const descriptor = await readDesktopControlDescriptorIfAvailable()
  if (args.action === 'windows_state') {
    if (descriptor?.schema !== LEGACY_DESKTOP_CONTROL_SCHEMA) {
      throw new Error('Windows event sensor requires a compatible PHOENIX Desktop build')
    }
    // Never invent event history or downgrade to a process-list probe.
    const output = await runLegacyDesktopObservation(args, descriptor, signal)
    return validatedWindowsState(output)
  }
  if (isUiaAction(args.action)) {
    // The schema-2 resident broker has no semantic UIA protocol yet; do not
    // bypass its native pause/ownership policy with a separate actuator.
    if (descriptor?.schema === RESIDENT_DESKTOP_CONTROL_SCHEMA && args.action !== 'uia_inspect') {
      throw new Error('UIA interaction is unavailable with this resident broker version; use its authorized native controls.')
    }
    return await executeComputerInvocation(windowsComputerInvocation(args), signal)
  }
  if (descriptor?.schema === LEGACY_DESKTOP_CONTROL_SCHEMA
    && (args.action === 'windows' || (args.action === 'screenshot' && args.target === undefined))) {
    try {
      const nativeObservation = await runLegacyDesktopObservation(args, descriptor, signal)
      if (nativeObservation.length > 0) return nativeObservation
    } catch (error) {
      if (desktopControlConnectionWasNeverEstablished(error)) {
        await clearStaleDesktopControlDescriptor(descriptor)
      }
      // Rolling upgrades can pair a new runtime with an older/dead Phoenix.exe.
      // Observation is side-effect-free, so the fixed PowerShell driver remains
      // the source-of-truth fallback for the real interactive Windows session.
    }
  }
  if (descriptor?.schema === RESIDENT_DESKTOP_CONTROL_SCHEMA) {
    try {
      const resident = await runResidentComputerAction(args, descriptor, signal)
      if (args.action === 'windows' && resident.trim() === '<no visible top-level windows>') {
        const fallback = await executeComputerInvocation(windowsComputerInvocation(args), signal)
        if (fallback.trim().length > 0 && fallback.trim() !== '<no visible top-level windows>') return fallback
        return resident
      }
      if (args.action !== 'screenshot' || resident.length > 0) return resident
    } catch (error) {
      const neverConnected = desktopControlConnectionWasNeverEstablished(error)
      if (neverConnected) await clearStaleDesktopControlDescriptor(descriptor)

      // Observation calls are always safe to retry. A pre-connect ENOENT /
      // ECONNREFUSED also proves a mutation never reached the broker, so general
      // Windows actions may safely fall back to the fixed PowerShell actuator.
      if (args.action === 'screenshot' || args.action === 'windows') {
        // fall through
      } else if (neverConnected && !isEmbeddedBrowserAction(args.action)) {
        return await executeComputerInvocation(windowsComputerInvocation(args), signal)
      } else if (neverConnected && isEmbeddedBrowserAction(args.action) && sessionId !== undefined) {
        return await runMiniBrowserFallback(args, sessionId, signal)
      } else {
        // Never replay a mutation after an ambiguous lost reply.
        throw error
      }
    }
  }

  if (isEmbeddedBrowserAction(args.action)) {
    if (descriptor === undefined) {
      if (sessionId !== undefined) return await runMiniBrowserFallback(args, sessionId, signal)
      throw new Error('Integrated browser requires an owning conversation; use phoenix_browser/chrome instead.')
    }
    try {
      return await runEmbeddedBrowserAction(args, signal)
    } catch (error) {
      if (!desktopControlConnectionWasNeverEstablished(error)) throw error
      await clearStaleDesktopControlDescriptor(descriptor)
      if (sessionId !== undefined) return await runMiniBrowserFallback(args, sessionId, signal)
      throw new Error(
        'Phoenix Desktop browser broker is offline. Use phoenix_browser/chrome to continue browsing.',
        { cause: error },
      )
    }
  }

  const invocation = windowsComputerInvocation(args)
  if (sessionId && !descriptor && !isUiaAction(args.action)) {
    return warmDesktop(WINDOWS_DRIVER, sessionId, invocation.env, DESKTOP_ACTION_TIMEOUT_MS, signal)
  }
  return await executeComputerInvocation(invocation, signal)
}

/**
 * Check the selected website identity before consulting legacy credentials.
 * @param ctx - Browser executor context.
 * @param rawOrigin - Site whose unattended browser actions are being authorized.
 * @returns Whether the human allowed unattended use on this exact origin.
 */
export async function computerOriginAuthorized(ctx: Context, rawOrigin: string): Promise<boolean> {
  const origin = normalizeCredentialOrigin(rawOrigin)
  const status = await ctx.serial('credentials/web-login-status', origin)
  if (status !== undefined) return status.saved && status.automatic
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return false
  const grant = await credentials.resolve(originCredentialRef(origin, 'autonomous'))
  return grant?.value === '1'
}

async function browserActionPreauthorized(ctx: Context, args: ComputerToolArgs): Promise<boolean> {
  if (args.action === 'browser_inspect') return true
  if (args.action === 'browser_login'
    || args.action === 'browser_fill_form'
    || args.action === 'browser_click_text') {
    return await computerOriginAuthorized(ctx, requiredCredentialOrigin(args.origin, args.action))
  }
  if (args.action === 'browser_open' && args.url !== undefined) {
    try {
      return await computerOriginAuthorized(ctx, normalizeCredentialOrigin(args.url))
    } catch {
      return false
    }
  }
  return false
}

async function runOriginBoundBrowserLogin(
  ctx: Context,
  args: ComputerToolArgs,
  signal?: AbortSignal,
): Promise<string> {
  const descriptor = await readDesktopControlDescriptorIfAvailable()
  if (descriptor === undefined) {
    throw new Error(
      'Phoenix Desktop credential broker is absent. Use the authorized '
      + 'phoenix_browser/chrome login route; never send credentials through MiniBrowser.',
    )
  }
  if (descriptor.schema === RESIDENT_DESKTOP_CONTROL_SCHEMA) {
    // Schema 2 owns credential prompting/fill in the native host. Do not resolve
    // or put account/secret values on the general Computer pipe.
    return await runEmbeddedBrowserAction(args, signal)
  }

  const origin = requiredCredentialOrigin(args.origin, args.action)
  return await runEmbeddedBrowserAction(args, signal, await resolveComputerWebLogin(ctx, origin))
}

/**
 * Resolve private browser login values from Secure Ask, retaining legacy access only when absent.
 * Values belong only on the current-user browser pipe and never in model or session output.
 * @param ctx - Trusted browser executor context.
 * @param rawOrigin - Exact site origin verified again by the native browser before filling.
 * @returns Private login values for one authorized browser operation.
 */
export async function resolveComputerWebLogin(
  ctx: Context,
  rawOrigin: string,
): Promise<{ account: string; secret: string; extras?: Record<string, string> }> {
  const origin = normalizeCredentialOrigin(rawOrigin)
  const selected = await ctx.serial('credentials/web-login-resolve', origin)
  if (selected !== undefined) {
    if (!selected.authorized) throw new Error(`Authorize automatic access for ${origin} in Secure Ask first.`)
    const { account, secret, extras } = selected
    return { account, secret, ...(extras === undefined ? {} : { extras }) }
  }
  const credentials = ctx.get('credentials')
  if (credentials === undefined) {
    throw new Error('browser_login requires the Phoenix credential vault')
  }
  const [account, secret, grant] = await Promise.all([
    credentials.resolve(originCredentialRef(origin, 'account')),
    credentials.resolve(originCredentialRef(origin, 'secret')),
    credentials.resolve(originCredentialRef(origin, 'autonomous')),
  ])
  if (grant?.value !== '1' || account === undefined || secret === undefined) {
    throw new Error(`No unattended login is configured for ${origin}; open Secure Ask and authorize automatic access.`)
  }
  return {
    account: account.value,
    secret: secret.value,
  }
}

function inputRisk(action: ComputerAction): { risk: 'low' | 'medium' | 'high'; reversible: boolean } {
  if (action === 'move' || action === 'scroll' || action === 'focus' || action === 'browser_focus') return { risk: 'low', reversible: true }
  if (action === 'app_open' || isEmbeddedBrowserAction(action)) return { risk: 'medium', reversible: true }
  if (action === 'click' || action === 'double_click' || action === 'drag') return { risk: 'medium', reversible: false }
  return { risk: 'high', reversible: false }
}

/**
 * Whether a permitted desktop interaction still needs an approval prompt.
 * Full access is deliberately no-prompt authority; read-only cannot interact at all.
 * @param sandboxMode - Effective sandbox mode for the current session or deployment.
 * @param action - Computer action being authorized.
 * @returns True only when the action must go through the approval service.
 */
export function computerActionNeedsApproval(
  sandboxMode: SandboxMode | undefined,
  action: ComputerAction,
): boolean {
  if (action === 'app_open') return computerModeForSandbox(sandboxMode) === 'interact'
  if (action === 'screenshot' || action === 'windows' || action === 'windows_state' || action === 'browser_inspect' || action === 'uia_inspect') return false
  return computerModeForSandbox(sandboxMode) === 'interact' && sandboxMode !== 'danger-full-access'
}

async function authorizeComputerAction(
  ctx: Context,
  exec: ToolRunContext,
  args: ComputerToolArgs,
  sandboxMode: SandboxMode | undefined,
): Promise<void> {
  const mode = computerModeForSandbox(sandboxMode)
  assertComputerActionAllowed(mode, args.action)
  if (await browserActionPreauthorized(ctx, args)) return
  if (!computerActionNeedsApproval(sandboxMode, args.action)) return
  const action = args.action
  const agent = exec.agent
  if (agent === undefined) throw new Error('Computer input requires an owning agent session')
  const approval = ctx.get('approval')
  if (approval === undefined) throw new Error('Computer input requires the approval service; refusing action')
  const risk = inputRisk(action)
  const outcome = await approval.request({
    agent,
    toolName: 'computer',
    callId: exec.callId,
    reason: action === 'app_open' ? `Allow PHOENIX to open or focus the installed app '${args.app_name}'?`
      : `Allow PHOENIX to perform desktop ${action.replace('_', ' ')}?`,
    risk: risk.risk,
    reversible: risk.reversible,
    signal: exec.signal,
  })
  if (outcome !== 'allowed-once') {
    throw new Error(`Computer action "${action}" was not approved (${outcome}).`)
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    if (signal === undefined) return
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

/**
 * Publish a bounded actual Computer screenshot to the local chat viewer.
 * This supplements (never replaces) the authenticated desktop host pipe
 * when Phoenix is launched through pnpm without Phoenix.exe. A snapshot is
 * created only AFTER the computer tool has passed its normal permissions.
 */
/** @param sessionId - Owning conversation id.
 * @returns Path scoped by a SHA-256 digest rather than a raw user input.
 */
export function desktopObservationPath(sessionId: string): string {
  const file = createHash('sha256').update(sessionId).digest('hex') + '.png'
  return join(tmpdir(), 'phoenix-desktop-observations', file)
}

async function publishDesktopObservation(sessionId: string, png: Buffer): Promise<void> {
  const path = desktopObservationPath(sessionId)
  await mkdir(join(tmpdir(), 'phoenix-desktop-observations'), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, png, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
  } finally {
    try { await unlink(temporary) } catch { /* Atomic temp can already have been renamed. */ }
  }
}

async function attachDesktopScreenshot(
  ctx: Context,
  exec: ToolRunContext,
  base64Png: string,
  label: string,
  target?: string,
): Promise<boolean> {
  if (exec.agent === undefined) throw new Error('Computer screenshot requires an owning agent session')
  if (base64Png.length === 0) throw new Error('Computer screenshot driver returned no image bytes')
  const bytes = Buffer.from(base64Png, 'base64')
  if (bytes.length === 0) throw new Error('Computer screenshot decoded to an empty image')
  const pngSignature = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  if (bytes.length < pngSignature.length || !bytes.subarray(0, pngSignature.length).equals(pngSignature)) {
    throw new Error('Computer screenshot driver returned invalid PNG bytes')
  }
  // Keep the genuine Desktop Live frame observable in the conversation even
  // when no durable model-image store has been mounted yet.
  try {
    const id = String(exec.agent.session.header.id)
    await publishDesktopObservation(id, bytes)
    void followWindow(WINDOWS_DRIVER, desktopObservationPath(id), target).catch(() => undefined)
  } catch {
    // User-facing preview is best-effort, not proof the desktop capture failed.
  }
  const attachments = attachmentWriter(ctx)
  if (attachments === undefined) {
    exec.deferContext(createUserMessage({
      content: [{ type: 'text', text:
        `${label} captured for Desktop Live, but the model image attachment backend is unavailable. Do not claim to have visually verified the result.` }],
      source: { kind: 'plugin', plugin: 'computer-use' },
    }))
    return false
  }
  const attachment = await attachments.saveImage({
    data: bytes,
    mediaType: 'image/png',
    name: 'phoenix-desktop.png',
  })
  const imageBlock = { type: 'image', attachment } as unknown as ContentBlock
  exec.deferContext(createUserMessage({
    content: [
      {
        type: 'text',
        text: `${label} (${attachment.width}x${attachment.height}). Treat this fresh observation as the source of truth; do not infer success from input injection alone.`,
      },
      imageBlock,
    ],
    source: { kind: 'plugin', plugin: 'computer-use' },
  }))
  return true
}

/**
 * Register the model-facing Computer Use tool on Windows compositions.
 * @param ctx - PHOENIX composition carrying tools, shell policy, and optional attachments/approval capabilities.
 */
export function registerComputerTool(ctx: Context): void {
  if (process.platform !== 'win32') return
  const sandboxPolicy: SandboxPolicyService | undefined = ctx.get('sandboxPolicy')
  const deploymentDefault = ctx.shell.sandboxMode
  // Weak keys keep window selectors session-owned without a global desktop lease leak.
  const selectedDesktopTargets = new WeakMap<object, string>()
  // Semantic element receipts are scoped to a root conversation and expire.
  const uiaReceipts = new WeakMap<object, { target: string; identity: string; elements: Set<string>; expiresAt: number }>()

  // Monotonic registry guard covers direct tool calls AND nested run_code
  // sub-dispatches, including external Chrome/Browser MCPs. No prompt-only lock.
  ctx.tools.guard(exec => exec.agent === undefined ? undefined
    : nativeDesktopFallbackDenied(exec.name, exec.arguments, exec.agent.session.events))

  ctx.systemPrompt.section({
    name: 'tool:computer:embedded-browser',
    order: 106,
    text: [
      'On Windows Phoenix Desktop, prefer computer browser_open/browser_inspect/browser_fill_form/browser_click_text/browser_login',
      'for structured web work in the embedded WebView2 pane.',
      'browser_login resolves an origin-bound vault login internally: never ask the user to paste stored secrets.',
      'Secure Ask automatic access applies only to the exact approved origin; other actions keep normal approvals.',
      'browser_inspect returns read-only field metadata, never current input values.',
      'When the Desktop broker is absent or stale, computer browser_open/back/forward/reload/inspect uses',
      'this conversation\'s isolated MiniBrowser CDP controller automatically (requires Phoenix Web and Chrome/Edge).',
      'Use phoenix_browser/chrome for approved form edits, clicks, and credentials; never downgrade credential actions.',
      'If navigation fails, report the actual controller error and continue with other authorized web tools.',
      'Native Windows windows/focus/click/type/key/scroll retain the fixed PowerShell fallback.',
      'Use windows_state for live Windows foreground process name, native event counters and battery/AC state when relevant. No screenshots or PowerShell process needed; this is current state, not a recording of user activity. Compare revisions only during the same host lifetime and never poll repeatedly or launch model work for every event.',
      'Desktop Live is the automatic viewer for computer. Use action=windows then action=screenshot with target=hwnd:0x... '
      + 'from that list. This observes a covered window without focus. Do not search for another viewer tool or capture the full screen.',
      'For an explicit request to open an installed Windows app, use system_app_search to resolve its exact display name, then computer app_open with app_name. Do not infer permission, submit paths/URLs/arguments, or retry an unverified launch. This requires compatible native Desktop or the official supervised local browser Host, and one-time approval.',
      'For native Windows apps, prefer semantic uia_inspect on an exact hwnd from windows, then uia_invoke/toggle/select/expand/collapse/set_value on a returned enabled element and supported pattern.',
      'UIA mutations require foreground focus, a fresh same-session inspection, and normal permissions; re-inspect after every action. No password fields or field values are exposed.',
      'UIA returns semantic receipts instead of automatic image attachments. Use screenshot when visual verification is needed; never equate dispatch with application-level success.',
    ].join(' '),
  })

  ctx.tools.register(defineTool({
    name: 'computer',
    description: 'Control the Windows desktop with window-aware actions. For web work in Phoenix Desktop, prefer browser_inspect/browser_fill_form/browser_click_text/browser_login over coordinate typing when possible. browser_login uses the origin-bound vault internally and never exposes the stored account secret to the model; browser_inspect returns labels/indexes but never current field values. An origin authorized for automatic access in Secure Ask has a one-time grant for unattended open/login/form/click work on that exact origin. The other browser_* actions command Phoenix\'s embedded WebView2 pane directly through the native desktop channel and never intentionally launch the system browser. Then use screenshot/click/type/key/scroll against the Phoenix window for full visual control. For an explicitly requested app, app_open uses the exact installed app_name, only with compatible native Desktop or supervised local browser Host and one-time authorization; never pass a path/URI/arguments. Before controlling any other external application, prefer windows -> focus(target) -> screenshot, then act. target may be a visible title/title substring, pid:1234, or hwnd:0x123ABC; when supplied, PHOENIX verifies that target is foreground before injecting input. A minimized target is never clicked from stale coordinates: call focus first, inspect its automatic fresh screenshot, then act. State-changing actions automatically attach a fresh post-action screenshot. Treat that screenshot as the source of truth and verify the visible outcome before the next action; status ok means the OS accepted the tool operation, not that the application-level goal succeeded. read-only is observe-only; workspace-write uses normal approval; danger-full-access is no-prompt desktop authority.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['screenshot', 'windows', 'windows_state', 'focus', 'app_open', 'uia_inspect', 'uia_invoke', 'uia_toggle', 'uia_select', 'uia_expand', 'uia_collapse', 'uia_set_value', 'browser_open', 'browser_close', 'browser_back', 'browser_forward', 'browser_reload', 'browser_focus', 'browser_inspect', 'browser_fill_form', 'browser_click_text', 'browser_login', 'move', 'click', 'double_click', 'drag', 'type', 'key', 'scroll'],
        description: 'Desktop operation. browser_inspect reads visible text/form metadata without values; browser_fill_form fills inspected indexes; browser_click_text clicks visible button/link text; browser_login uses the origin-bound vault. Other browser_* actions control Phoenix\'s embedded WebView2 directly.',
      },
      app_name: { type: 'string', description: 'Exact installed app name from system_app_search; only for app_open. No paths, URLs or arguments.' },
      target: { type: 'string', description: 'Top-level window selector: title/title substring, pid:1234, or hwnd:0x123ABC. Required for focus; embedded browser actions do not need it.' },
      element: { type: 'string', description: 'UIA element runtime ID from the last uia_inspect of this exact HWND.' },
      url: { type: 'string', description: 'URL or search text for browser_open. Phoenix validates it and navigates the embedded WebView2 directly.' },
      origin: { type: 'string', description: 'Expected HTTPS page origin for browser_login/browser_fill_form/browser_click_text. It must match the live WebView origin.' },
      fields: {
        type: 'array',
        description: 'For browser_fill_form: visible field indexes from browser_inspect and one value or checked state each. Password/file inputs are protected and rejected.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            field: { type: 'integer', required: true },
            value: { type: 'string' },
            checked: { type: 'boolean' },
          },
        },
      },
      submit: { type: 'boolean', description: 'Submit the containing form after browser_fill_form/browser_login. browser_login defaults true; browser_fill_form defaults false.' },
      x: { type: 'integer', description: 'Screen X coordinate. Required for move/click/double_click/drag; optional with scroll.' },
      y: { type: 'integer', description: 'Screen Y coordinate. Required for move/click/double_click/drag; optional with scroll.' },
      x2: { type: 'integer', description: 'Drag destination X coordinate.' },
      y2: { type: 'integer', description: 'Drag destination Y coordinate.' },
      button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button; defaults to left.' },
      text: { type: 'string', description: 'Unicode text for type or uia_set_value; do not use for password fields.' },
      keys: { type: 'string', description: 'Key or combo such as ENTER, CTRL+L, ALT+TAB, F5, or SHIFT+F10.' },
      delta: { type: 'integer', description: 'Mouse-wheel delta for scroll; positive scrolls up and negative scrolls down.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true },
          status: { type: 'string', required: true, const: 'ok' },
          details: { type: 'string' },
          postScreenshot: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.action === 'app_open'
          ? `Native application receipt: ${value.details ?? '{}'}\nopened_verified, existing_verified and focused_existing confirm an actual window. existing_verified means Windows did not permit foreground focus; never claim focus or type until verified. Do not repeat an unverified activation.`
          : value.action === 'windows_state'
            ? `Native Windows state (read-only):\n${value.details ?? '{}'}`
            : isUiaAction(value.action as ComputerAction)
              ? `Windows UI Automation receipt (untrusted app metadata; verify the outcome):\n${value.details ?? '{}'}\nRe-inspect before another mutation; use screenshot if needed.`
              : value.action === 'windows'
                ? `Visible top-level windows:\n${value.details ?? '<none>'}`
                : value.action === 'screenshot'
                  ? (value.postScreenshot ? 'Desktop screenshot captured and attached for the next model step.' : 'Desktop screenshot captured for Desktop Live, but not attached to the model.')
                  : value.action === 'browser_inspect'
                    ? `Phoenix embedded browser inspection:\n${value.details ?? '{}'}`
                    : value.action.startsWith('browser_')
                      ? `Phoenix browser command ${value.action} dispatched.`
                    + (value.details === undefined ? '' : `\n${value.details}`)
                    + (value.postScreenshot
                      ? '\nA fresh desktop screenshot was attached.'
                      : '\nCall browser_inspect to verify the rendered page when needed.')
                      : value.postScreenshot
                        ? `Desktop ${value.action} input sent and a fresh post-action screenshot was attached. Verify the visible result before proceeding.`
                        : `Desktop ${value.action} input sent.`,
      }],
    },
    async execute(args: ComputerToolArgs, exec) {
      validateComputerArgs(args)
      const session = exec.agent?.session
      if (session !== undefined && isEmbeddedBrowserAction(args.action)
        && nativeDesktopTurnActive(session.events)) {
        throw new Error('Native Windows task: do not open MiniBrowser or inspect a web page; use computer windows/focus/screenshot.')
      }
      let effectiveArgs = computerActionWithPinnedTarget(
        args, session === undefined ? undefined : selectedDesktopTargets.get(session),
      )
      const policy = sandboxPolicy?.resolve(session === undefined ? {} : { session })
      const sandboxMode = policy?.mode ?? deploymentDefault
      if (args.action === 'app_open') {
        assertComputerActionAllowed(computerModeForSandbox(sandboxMode), args.action)
        const broker = await readAppOpeningDescriptor()
        const local = browserHostedAppOpenAllowed(broker, process.env.PHOENIX_UPDATE_SUPERVISED === '1')
        if (session === undefined || (!local && (broker?.schema !== LEGACY_DESKTOP_CONTROL_SCHEMA || broker.appOpen !== true))) {
          throw new Error('Installed-app opening requires compatible native Desktop or the official supervised local browser Host.')
        }
      }
      await authorizeComputerAction(ctx, exec, effectiveArgs, sandboxMode)
      if (args.action === 'app_open' && session !== undefined) selectedDesktopTargets.delete(session)
      if (isUiaAction(args.action)) {
        if (session === undefined || exec.agent?.session.header.origin === 'subagent') throw Error('UIA_OWNER_REQUIRED')
        const receipt = uiaReceipts.get(session)
        uiaReceipts.delete(session)
        if (args.action !== 'uia_inspect') {
          if (!receipt || receipt.expiresAt <= Date.now()
            || receipt.target !== effectiveArgs.target?.toLowerCase()
            || !receipt.elements.has(args.element ?? '')) throw Error('UIA_FRESH_INSPECTION_REQUIRED')
          effectiveArgs = { ...effectiveArgs, uiaIdentity: receipt.identity }
        }
      } else if (session !== undefined) uiaReceipts.delete(session)
      if (!isEmbeddedBrowserAction(args.action) && args.action !== 'app_open' && args.action !== 'windows' && args.action !== 'windows_state') {
        const owner = String(exec.agent?.session.header.id ?? '')
        if (owner.length > 0) await prepareDesktopLivePreview(effectiveArgs, owner, exec.signal)
      }

      const output = args.action === 'browser_login'
        ? await runOriginBoundBrowserLogin(ctx, effectiveArgs, exec.signal)
        : await runWindowsComputerAction(effectiveArgs, exec.signal,
          session === undefined ? undefined : String(session.header.id))
      if (args.action === 'uia_inspect' && session !== undefined) {
        const receipt = JSON.parse(output) as { schema?: unknown; target?: unknown; identity?: unknown; controls?: unknown }
        if (receipt.schema !== 'phoenix.uia.v1' || typeof receipt.target !== 'string'
          || receipt.target.toLowerCase() !== effectiveArgs.target?.toLowerCase()
          || typeof receipt.identity !== 'string' || !/^\d+:\d{1,20}$/u.test(receipt.identity)
          || !Array.isArray(receipt.controls) || receipt.controls.length > 120) throw Error('UIA_INVALID_RECEIPT')
        const elements = new Set<string>()
        for (const row of receipt.controls as unknown[]) {
          if (typeof row !== 'object' || row === null) continue
          const control = row as Record<string, unknown>
          if (typeof control.id === 'string' && control.id.length <= 256
            && /^-?\d+(?:,-?\d+){0,31}$/u.test(control.id) && control.enabled === true) elements.add(control.id)
        }
        uiaReceipts.set(session, {
          target: receipt.target.toLowerCase(), identity: receipt.identity, elements, expiresAt: Date.now() + 60_000,
        })
      }
      if (session !== undefined && args.action === 'app_open') {
        selectedDesktopTargets.delete(session)
        const receipt = validateAppOpenReceipt(output, args.app_name ?? '')
        if (receipt.hwnd !== undefined) selectedDesktopTargets.set(session, 'hwnd:' + receipt.hwnd)
      } else if (session !== undefined && !isEmbeddedBrowserAction(args.action)
        && args.action !== 'windows' && args.action !== 'windows_state' && args.action !== 'screenshot') {
        const observed = computerVerificationTarget({}, output)
        const selected = observed ?? normalizedDesktopTarget(effectiveArgs.target)
        if (selected !== undefined) selectedDesktopTargets.set(session, selected)
      }
      let postScreenshot = false

      if (args.action === 'screenshot') {
        postScreenshot = await attachDesktopScreenshot(ctx, exec, output,
          desktopScreenshotLabel('PHOENIX desktop screenshot', effectiveArgs.target), effectiveArgs.target)
      } else if (!isMiniBrowserReceipt(output) && (shouldCaptureAfterAction(args.action)
        || (args.action === 'move' && computerVerificationTarget(effectiveArgs, output) !== undefined))) {
        const settle = desktopObservationDelay(effectiveArgs, output)
        if (settle > 0) await delay(settle, exec.signal)
        // Bind the verification image to the window that accepted the action,
        // not whatever application the user foregrounds while we capture it.
        const screenshotTarget = computerVerificationTarget(effectiveArgs, output)
        const fresh = await runWindowsComputerAction({
          action: 'screenshot', ...(screenshotTarget === undefined ? {} : { target: screenshotTarget }),
        }, exec.signal, session === undefined ? undefined : String(session.header.id))
        postScreenshot = await attachDesktopScreenshot(ctx, exec, fresh,
          desktopScreenshotLabel(`PHOENIX post-${args.action} desktop screenshot`, screenshotTarget), screenshotTarget)
      }

      return {
        action: args.action,
        status: 'ok' as const,
        ...output.length > 0 && args.action !== 'screenshot' ? {
          details: args.action === 'windows'
            ? output + '\nDesktop Live: use computer action=screenshot target=hwnd:0x... from this list. No focus needed.'
            : output,
        } : {},
        postScreenshot,
      }
    },
  }))
}
