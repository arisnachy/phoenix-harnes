/** Telegram Bot API gateway: owner-paired long polling to the real Phoenix Agent inbox.
 * There is intentionally no Codex microphone or realtime voice activity here.
 */
import { transcribeNote } from './phone-note.js'
import { randomInt, randomUUID } from 'node:crypto'
import type { Context } from '@phoenix-ai/cordis'
import { credentialRef } from '@phoenix-ai/dsh-credentials'
import { SessionId } from '@phoenix-ai/dsh-session'
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { TelegramBotSnapshot } from './types.ts'

export const TELEGRAM_BOT_TOKEN_REF = 'PHOENIX_TELEGRAM_BOT_TOKEN'
const OWNER_REF = 'PHOENIX_TELEGRAM_OWNER_CHAT_ID'
const OFFSET_REF = 'PHOENIX_TELEGRAM_UPDATE_OFFSET'
const SESSION_REF = 'PHOENIX_TELEGRAM_SESSION_ID'
const SESSION_GATEWAY_REF = 'PHOENIX_TELEGRAM_SESSION_GATEWAY_ID'
const PAIR_REF = 'PHOENIX_TELEGRAM_PAIRING'
const BOT_TOKEN_PATTERN = /^[0-9]{6,16}:[A-Za-z0-9_-]{25,}$/
const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{4,31}$/
const POLL_WAIT_SECONDS = 15
const PAIR_TTL_MS = 15 * 60_000
const MAX_TEXT = 12_000

interface Credentials {
  describe(ref: ReturnType<typeof credentialRef>): Promise<{ configured: boolean }>
  resolve(ref: ReturnType<typeof credentialRef>): Promise<{ value: string } | undefined>
  set(ref: ReturnType<typeof credentialRef>, value: string): Promise<void>
  unset(ref: ReturnType<typeof credentialRef>): Promise<void>
}

function vault(ctx: Context): Credentials | undefined {
  return (ctx.get as (name: string) => unknown)('credentials') as Credentials | undefined
}
function ref(value: string): ReturnType<typeof credentialRef> { return credentialRef(value) }
async function stored(creds: Credentials, key: string): Promise<string | undefined> {
  return (await creds.resolve(ref(key)))?.value
}
async function persist(creds: Credentials, key: string, value: string): Promise<void> {
  await creds.set(ref(key), value)
}

type TelegramApiResponse = { ok: boolean; result?: unknown; description?: string; error_code?: number }
interface TelegramUpdate {
  update_id: number
  message?: {
    message_id: number
    voice?: { file_id: string; duration: number; file_size?: number }
    forward_origin?: unknown
    text?: string
    from?: { id?: number; is_bot?: boolean }
    chat?: { id?: number; type?: string }
  }
}

/** Use the same gateway as the Phoenix chat: it owns model selection, session presets,
 * persistence, admission and user-message attribution. A raw agents.create() omits
 * that setup and produces a model-less Agent that silently ends with no reply.
 */
interface TelegramGateway {
  sessions: {
    create(request: { rpcId: string; payload: { sessionId: ReturnType<typeof SessionId> } }): Promise<{
      result: { ok: true; value: { sessionId: ReturnType<typeof SessionId> } } | { ok: false; error: { code: string } }
    }>
    prompt(request: { rpcId: string
      payload: {
        sessionId: ReturnType<typeof SessionId>
        mode: 'queue'
        content: Array<{ type: 'text'; text: string }>
      } }): Promise<{
      result: { ok: true; value: { accepted: true } } | { ok: false; error: { code: string } }
    }>
  }
}

/** One pinned Bot API call. Telegram requires its token in the path; never log URLs. */
async function botApi(
  token: string, method: 'getFile' | 'getMe' | 'getUpdates' | 'sendMessage' | 'sendChatAction',
  params: Record<string, unknown>, signal?: AbortSignal,
  request: typeof fetch = fetch,
): Promise<TelegramApiResponse> {
  if (!BOT_TOKEN_PATTERN.test(token)) throw new Error('telegram-invalid-token')
  let response: Response
  try {
    response = await request(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: signal ?? AbortSignal.timeout(10_000),
    })
  } catch {
    if (signal?.aborted) throw new Error('telegram-aborted')
    throw new Error('telegram-unreachable')
  }
  if (response.status === 401 || response.status === 404) throw new Error('telegram-invalid-token')
  let payload: unknown
  try { payload = await response.json() } catch { throw new Error('telegram-unreachable') }
  if (typeof payload !== 'object' || payload === null || !('ok' in payload)) {
    throw new Error('telegram-invalid-response')
  }
  const parsed = payload as TelegramApiResponse
  if (parsed.ok !== true) {
    if (parsed.error_code === 409) {
      throw new Error(typeof parsed.description === 'string' && /webhook/i.test(parsed.description)
        ? 'telegram-webhook-active' : 'telegram-polling-conflict')
    }
    throw new Error(method === 'getUpdates' ? 'telegram-poll-failed' : 'telegram-unreachable')
  }
  if (!response.ok) throw new Error('telegram-unreachable')
  return parsed
}

/** Guard against invalid bot responses instead of mistaking HTTP success for identity proof. */
export async function verifyTelegramBotToken(
  token: string, request: typeof fetch = fetch,
): Promise<{ username?: string }> {
  const data = await botApi(token, 'getMe', {}, undefined, request)
  const result = data.result
  if (typeof result !== 'object' || result === null
    || !('is_bot' in result) || result.is_bot !== true) throw new Error('telegram-invalid-token')
  const username = 'username' in result ? result.username : undefined
  return typeof username === 'string' && USERNAME_PATTERN.test(username)
    ? { username } : {}
}
function phase(error: unknown): TelegramBotSnapshot['phase'] {
  if (error instanceof Error && error.message === 'telegram-invalid-token') return 'invalid-token'
  return 'unreachable'
}
function eligible(update: TelegramUpdate): { id: number; text: string } | undefined {
  const m = update.message
  const id = m?.chat?.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0
    || m?.chat?.type !== 'private' || m?.from?.is_bot === true || m?.from?.id !== id) return undefined
  if (m.voice && !m.forward_origin && !m.text) return { id, text: '' }
  const text = m.text?.trim()
  return text ? { id, text: text.slice(0, MAX_TEXT) } : undefined
}

/** Finite sender; no session audio is started by message receipt. */
export class TelegramInbox {
  private controller: AbortController | undefined
  private worker: Promise<void> | undefined
  private token: string | undefined
  private phase: 'idle' | 'polling' | 'failed' = 'idle'
  private failure: string | undefined
  private lastPoll = 0
  private pairFailures = 0
  private agentPromise: Promise<Agent> | undefined
  constructor(private readonly ctx: Context) {}

  /** Start once for this Host; it tolerates absent credentials until configured. */
  start(): void {
    if (this.worker !== undefined) return
    const controller = new AbortController()
    this.controller = controller
    const work = this.loop(controller.signal)
    this.worker = work
    void work.catch((error: unknown) => {
      // Credential storage and Agent services may be temporarily unavailable;
      // never let a background poller rejection crash the Phoenix Host.
      this.failure = error instanceof Error ? error.message.replace(/\d{6,}:[A-Za-z0-9_-]+/g, '[redacted]') : 'telegram-runtime-error'
      this.phase = 'failed'
    }).finally(() => {
      if (this.worker === work) this.worker = undefined
      if (this.controller === controller) this.controller = undefined
      if (controller.signal.aborted) this.phase = 'idle'
    })
  }
  stop(): void {
    this.controller?.abort()
    this.token = undefined
    this.phase = 'idle'
    this.lastPoll = 0
  }
  /** Called only when a changed bot token has already been verified and stored. */
  restart(): void {
    this.stop()
    const prior = this.worker
    if (prior === undefined) this.start()
    else void prior.finally(() => { if (this.worker === undefined) this.start() })
  }
  /** A code survives Host restarts but expires after fifteen minutes. */
  async pairing(): Promise<string> {
    const creds = vault(this.ctx)
    if (creds === undefined || await stored(creds, TELEGRAM_BOT_TOKEN_REF) === undefined) {
      throw new Error('telegram-not-configured')
    }
    const code = String(randomInt(100_000, 1_000_000))
    await persist(creds, PAIR_REF, JSON.stringify({ code, expiresAt: Date.now() + PAIR_TTL_MS }))
    this.pairFailures = 0
    return code
  }
  private async validPairing(creds: Credentials): Promise<string | undefined> {
    const saved = await stored(creds, PAIR_REF)
    if (saved === undefined) return undefined
    try {
      const result: unknown = JSON.parse(saved)
      if (result !== null && typeof result === 'object' && 'code' in result && 'expiresAt' in result
        && typeof result.code === 'string' && /^\d{6}$/.test(result.code)
        && typeof result.expiresAt === 'number' && Date.now() < result.expiresAt) return result.code
    } catch { /* discard broken pairing */ }
    await creds.unset(ref(PAIR_REF))
    return undefined
  }
  isPolling(): boolean {
    return this.phase === 'polling' && Date.now() - this.lastPoll < 50_000
  }
  error(): string | undefined { return this.failure }
  async isPaired(): Promise<boolean> {
    const creds = vault(this.ctx)
    if (creds === undefined) return false
    return /^\d+$/.test(await stored(creds, OWNER_REF) ?? '')
  }
  private async sleep(signal: AbortSignal, duration: number): Promise<void> {
    if (signal.aborted) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', done); resolve() }, duration)
      const done = (): void => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      signal.addEventListener('abort', done, { once: true })
    })
  }
  private async loop(signal: AbortSignal): Promise<void> {
    let offset: number | undefined
    while (!signal.aborted) {
      const creds = vault(this.ctx)
      if (creds === undefined) { await this.sleep(signal, 4_000); continue }
      const token = await stored(creds, TELEGRAM_BOT_TOKEN_REF)
      if (signal.aborted) return
      if (token === undefined) {
        this.phase = 'idle'
        await this.sleep(signal, 4_000)
        continue
      }
      if (token !== this.token) {
        this.token = token
        const saved = await stored(creds, OFFSET_REF)
        offset = saved !== undefined && /^\d+$/.test(saved) ? Number(saved) : undefined
      }
      try {
        const deadline = AbortSignal.timeout(28_000)
        const linked = AbortSignal.any([signal, deadline])
        const result = await botApi(token, 'getUpdates', {
          ...(offset === undefined ? {} : { offset }),
          timeout: POLL_WAIT_SECONDS, limit: 20, allowed_updates: ['message'],
        }, linked)
        if (!Array.isArray(result.result)) throw new Error('telegram-invalid-response')
        this.phase = 'polling'
        this.failure = undefined
        this.lastPoll = Date.now()
        for (const candidate of result.result as TelegramUpdate[]) {
          if (signal.aborted) return
          if (!Number.isSafeInteger(candidate.update_id) || candidate.update_id < 0) continue
          if (offset !== undefined && candidate.update_id < offset) continue
          await this.process(candidate, token, creds)
          offset = candidate.update_id + 1
          await persist(creds, OFFSET_REF, String(offset))
        }
      } catch (error) {
        if (signal.aborted) return
        this.phase = 'failed'
        this.failure = error instanceof Error ? error.message : 'telegram-poll-failed'
        await this.sleep(signal, this.failure === 'telegram-webhook-active' || this.failure === 'telegram-polling-conflict' ? 15_000 : 3_000)
      }
    }
  }
  private async send(token: string, chatId: number, text: string): Promise<void> {
    for (let i = 0; i < text.length; i += 3_800) {
      await botApi(token, 'sendMessage', { chat_id: chatId, text: text.slice(i, i + 3_800) })
    }
  }
  /** Telegram's transient typing status never becomes a chat message. */
  private async sendTyping(token: string, chatId: number, signal: AbortSignal): Promise<void> {
    await botApi(token, 'sendChatAction', { chat_id: chatId, action: 'typing' },
      AbortSignal.any([signal, AbortSignal.timeout(8_000)]))
  }
  private async keepTyping(token: string, chatId: number, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try { await this.sendTyping(token, chatId, signal) } catch { /* typing is optional; preserve the Agent result */ }
      await this.sleep(signal, 4_000)
    }
  }
  private async process(update: TelegramUpdate, token: string, creds: Credentials): Promise<void> {
    const incoming = eligible(update)
    if (incoming === undefined) return
    const owner = await stored(creds, OWNER_REF)
    if (owner === undefined) {
      if (this.pairFailures >= 5) return
      const match = /^\/(?:start|vincular)\s+(\d{6})(?:@\w+)?$/i.exec(incoming.text)
      if (match === null) return
      const expected = await this.validPairing(creds)
      if (expected === undefined) return
      if (match[1] !== expected) { this.pairFailures += 1; return }
      await persist(creds, OWNER_REF, String(incoming.id))
      await creds.unset(ref(PAIR_REF))
      await this.send(token, incoming.id, 'Vinculación confirmada. Soy Kira en Phoenix. Puedes enviarme texto o notas de voz de hasta tres minutos.')
      return
    }
    if (owner !== String(incoming.id)) return
    const voice = update.message?.voice
    if (voice) {
      if (update.message?.forward_origin || incoming.text) return
      const signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(this.controller ? [this.controller.signal] : [])])
      try {
        if (!Number.isFinite(voice.duration) || voice.duration <= 0 || voice.duration > 180
          || (voice.file_size ?? 0) > 8_388_608) throw Error('telegram-note-limit')
        const file = await botApi(token, 'getFile', { file_id: voice.file_id }, signal)
        const path = (file.result as { file_path?: string })?.file_path
        if (typeof path !== 'string' || !/^voice\/[a-zA-Z0-9_-]+\.(?:oga|ogg|opus)$/u.test(path)) throw Error('telegram-note-path')
        const response = await fetch('https://api.telegram.org/file/bot' + token + '/' + path, {
          redirect: 'error', cache: 'no-store', signal,
        })
        incoming.text = await transcribeNote(response, signal)
        signal.throwIfAborted()
        if (incoming.text.length > MAX_TEXT) throw Error('telegram-note-length')
      } catch {
        if (this.controller?.signal.aborted) return
        await this.send(token, incoming.id, 'No pude transcribir la nota localmente. Prueba una nota de hasta 3 minutos o escribe el mensaje.')
        return
      }
    }
    if (incoming.text === '/start') {
      await this.send(token, incoming.id, 'Soy Kira. Envíame lo que necesitas y lo ejecutaré en Phoenix cuando el harness esté disponible.')
      return
    }
    // Process one user turn fully before confirming its update offset.
    // Telegram retains later messages in its queue during longer Agent turns;
    // we never mark an instruction consumed before the harness has settled.
    await this.dispatch(incoming.id, incoming.text, token, creds)
  }
  private gateway(): TelegramGateway {
    const gateway = (this.ctx.get as (name: string) => unknown)('apiProxy') as TelegramGateway | undefined
    if (gateway === undefined) throw new Error('telegram-phoenix-gateway-unavailable')
    return gateway
  }
  private async liveAgent(creds: Credentials): Promise<Agent> {
    if (this.agentPromise !== undefined) return this.agentPromise
    const task = (async () => {
      const agents = (this.ctx.get as (name: string) => unknown)('agents') as
        | { get(id: ReturnType<typeof SessionId>): Agent | undefined }
        | undefined
      if (agents === undefined) throw new Error('telegram-phoenix-agents-unavailable')
      const gateway = this.gateway()
      const priorId = await stored(creds, SESSION_REF)
      const gatewayId = await stored(creds, SESSION_GATEWAY_REF)
      // The old Telegram implementation persisted its id without a workspace
      // cwd, model or preset. After a Host restart that Agent is no longer in
      // the live registry, so testing its options cannot detect the legacy
      // session. Only an id committed by this gateway is safe to resume.
      const reusableId = gatewayId === priorId ? priorId : undefined
      const existing = reusableId === undefined ? undefined : agents.get(SessionId(reusableId))
      if (existing !== undefined && existing.options.provider && existing.options.model) {
        return existing
      }
      let sessionId = SessionId(reusableId === undefined
        || (existing !== undefined && (!existing.options.provider || !existing.options.model))
        ? randomUUID() : reusableId)
      let created = await gateway.sessions.create({ rpcId: randomUUID(), payload: { sessionId } })
      if (!created.result.ok && created.result.error.code === 'session-conflict') {
        // A previously composed session may have moved to another workspace.
        // Do not overwrite it or remain permanently wedged: start a fresh
        // Telegram session, preserving the incompatible session's history.
        sessionId = SessionId(randomUUID())
        created = await gateway.sessions.create({ rpcId: randomUUID(), payload: { sessionId } })
      }
      if (!created.result.ok) throw new Error('telegram-session-' + created.result.error.code)
      const agent = agents.get(sessionId)
      if (agent === undefined) throw new Error('telegram-session-not-attached')
      if (!agent.options.provider || !agent.options.model) {
        throw new Error('telegram-session-model-unavailable')
      }
      // Mark provenance only AFTER gateway admission. A crash between writes
      // leaves a mismatched marker, which safely triggers fresh migration.
      await persist(creds, SESSION_REF, String(sessionId))
      await persist(creds, SESSION_GATEWAY_REF, String(sessionId))
      return agent
    })()
    this.agentPromise = task
    try { return await task } finally { this.agentPromise = undefined }
  }

  private async dispatch(chat: number, text: string, token: string, creds: Credentials): Promise<void> {
    const typingController = new AbortController()
    const signal = this.controller === undefined ? typingController.signal
      : AbortSignal.any([typingController.signal, this.controller.signal])
    const typing = this.keepTyping(token, chat, signal)
    let stage: 'session' | 'admission' | 'execution' = 'session'
    try {
      const agent = await this.liveAgent(creds)
      const before = agent.session.deriveMessages().length
      const eventStart = agent.session.events.length
      stage = 'admission'
      const accepted = await this.gateway().sessions.prompt({
        rpcId: randomUUID(),
        payload: { sessionId: agent.id, mode: 'queue', content: [{ type: 'text', text }] },
      })
      if (!accepted.result.ok) throw new Error('telegram-prompt-' + accepted.result.error.code)
      stage = 'execution'
      // One progress receipt for a slow owner request. Never forward tool content or model traces.
      const timer = setTimeout(() => {
        if (signal.aborted) return
        const recent = agent.session.events.slice(eventStart)
        if (recent.some(event => event.type === 'turn/end')) return
        const count = recent.filter(event => event.type === 'tool/result').length
        const status = count > 0 ? 'Operaciones con resultado: ' + count + '.'
          : recent.some(event => event.type === 'turn/start') ? 'La tarea sigue en curso.' : 'Tu solicitud sigue en la cola.'
        void botApi(token, 'sendMessage', { chat_id: chat, text: status + ' Te avisaré aquí cuando termine.' },
          AbortSignal.any([signal, AbortSignal.timeout(8_000)])).catch(() => {})
      }, 45_000)
      try { await agent.whenIdle() } finally { clearTimeout(timer) }
      const events = agent.session.events.slice(eventStart)
      const lastTurn = events.findLast(event => event.type === 'turn/end')
      if (lastTurn?.type === 'turn/end') {
        const reason = lastTurn.data.reason
        if (reason.kind === 'error') {
          const code = reason.error.code
          await this.send(token, chat, 'Kira no pudo completar la solicitud: falló el modelo o una herramienta'
            + (/^[A-Z][A-Z_]{1,39}$/.test(code) ? ' (' + code + ').' : '.')
            + ' Comprueba el proveedor seleccionado y los errores de Phoenix.')
          return
        }
        if (reason.kind === 'aborted' || reason.kind === 'blocked') {
          await this.send(token, chat, 'La solicitud quedó interrumpida o bloqueada en Phoenix. Revisa el estado de la sesión.')
          return
        }
      }
      const answers = agent.session.deriveMessages().slice(before)
        .filter(m => m.role === 'assistant' && m.source.kind === 'model')
        .map(m => m.content.filter(part => part.type === 'text').map(part => part.text).join('\n').trim())
        .filter(Boolean)
      const answer = answers.at(-1)
      await this.send(token, chat, answer
        ?? 'Phoenix procesó la solicitud, pero no generó una respuesta visible. Revisa la sesión y el proveedor del modelo.')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown'
      // No secrets, model traces or stack details should be sent to Telegram.
      this.ctx.logger.warn('Telegram dispatch failed during ' + stage + ': '
        + message.replace(/\d{6,}:[A-Za-z0-9_-]+/g, '[redacted]'))
      // Never send raw exception text, paths, OAuth data or model traces.
      const code = /^telegram-[a-z-]{3,80}$/.test(message) ? message : 'telegram-unexpected-error'
      const description = stage === 'session' ? 'abrir la sesión' : stage === 'admission'
        ? 'admitir el mensaje' : 'ejecutar la solicitud'
      try { await this.send(token, chat, 'Kira no pudo ' + description
        + ' en Phoenix (' + code + '). Revisa el estado del Host y el modelo configurado.') } catch { /* no recursive retry */ }
      this.agentPromise = undefined
    } finally {
      typingController.abort()
      await typing
    }
  }
}

/** Isolated Host lifecycle. Remote Settings and the worker share this instance. */
const inboxes = new WeakMap<Context, TelegramInbox>()
export function telegramInbox(ctx: Context): TelegramInbox {
  let inbox = inboxes.get(ctx)
  if (inbox === undefined) {
    inbox = new TelegramInbox(ctx)
    inboxes.set(ctx, inbox)
  }
  return inbox
}
export async function readTelegramBotState(ctx: Context, receiver?: TelegramInbox): Promise<TelegramBotSnapshot> {
  const creds = vault(ctx)
  if (creds === undefined) return { configured: false, verified: false, phase: 'credentials-unavailable', inboxActive: false, paired: false }
  const token = await stored(creds, TELEGRAM_BOT_TOKEN_REF)
  if (token === undefined) return { configured: false, verified: false, phase: 'unconfigured', inboxActive: false, paired: false }
  const worker = receiver ?? telegramInbox(ctx)
  const paired = await worker.isPaired()
  const reason = worker.error()
  try {
    const bot = await verifyTelegramBotToken(token)
    return { configured: true, verified: true, phase: 'verified', inboxActive: worker.isPolling(), paired, ...bot,
      ...(reason === undefined ? {} : { reason }) }
  } catch (error) {
    return { configured: true, verified: false, phase: phase(error), inboxActive: false, paired,
      ...(reason === undefined ? {} : { reason }) }
  }
}
export async function saveTelegramBot(ctx: Context, value: string, receiver?: TelegramInbox): Promise<TelegramBotSnapshot> {
  const creds = vault(ctx)
  if (creds === undefined) throw new Error('Telegram credential storage unavailable')
  const token = value.trim()
  const verified = await verifyTelegramBotToken(token)
  const previous = await stored(creds, TELEGRAM_BOT_TOKEN_REF)
  if (previous !== token) {
    for (const key of [OWNER_REF, OFFSET_REF, SESSION_REF, SESSION_GATEWAY_REF, PAIR_REF]) await creds.unset(ref(key))
  }
  await persist(creds, TELEGRAM_BOT_TOKEN_REF, token)
  const worker = receiver ?? telegramInbox(ctx)
  worker.restart()
  return { configured: true, verified: true, phase: 'verified', inboxActive: worker.isPolling(),
    paired: previous === token && await worker.isPaired(), ...verified }
}
export async function removeTelegramBot(ctx: Context, receiver?: TelegramInbox): Promise<TelegramBotSnapshot> {
  const creds = vault(ctx)
  if (creds === undefined) throw new Error('Telegram credential storage unavailable')
  ;(receiver ?? telegramInbox(ctx)).stop()
  for (const key of [TELEGRAM_BOT_TOKEN_REF, OWNER_REF, OFFSET_REF, SESSION_REF, SESSION_GATEWAY_REF, PAIR_REF]) await creds.unset(ref(key))
  return { configured: false, verified: false, phase: 'unconfigured', inboxActive: false, paired: false }
}
