/** Model-independent execution of a standalone known public URL. @module */
import { randomUUID } from 'node:crypto'
import type { Context } from '@phoenix-ai/cordis'
import { CallId, createAssistantMessage, type ToolCallBlock } from '@phoenix-ai/dsh-llm'
import type { Session } from '@phoenix-ai/dsh-session'
import { PUBLIC_BROWSER_NAVIGATE, type PublicNavigationRequest } from '@phoenix-ai/dsh-tools'
import { executeToolCalls } from './tool-calls.ts'

/** Submit a single admitted public reading step through normal execution and authorization. */
export async function runLocalReadingStep(
  ctx: Context, session: Session, turn: number, step: number, name: string, url: string,
  signal: AbortSignal, accept: Parameters<typeof executeToolCalls>[5],
): Promise<boolean> {
  let args: Record<string, string> = { url }
  if (name === 'mcp__phoenix_browser__read_page') {
    const result = session.events.findLast(event => event.type === 'tool/result' && event.data.turn === turn)
    const block = result?.type === 'tool/result' ? result.data.message.content[0] : undefined
    const text = block?.type === 'tool-result' && !block.isError ? block.content[0] : undefined
    if (text?.type !== 'text' || !isVerifiedReceipt(text.text, url)) throw new Error('Missing verified browser receipt')
    const receipt = JSON.parse(text.text) as { tabId?: unknown; observedUrl: string }
    if (typeof receipt.tabId !== 'string' || !receipt.tabId || new URL(receipt.observedUrl).origin !== new URL(url).origin) {
      throw new Error('The browser did not confirm the requested tab and origin')
    }
    args = { tabId: receipt.tabId, expectedUrl: receipt.observedUrl }
  }
  const call: ToolCallBlock = {
    type: 'tool-call', id: CallId(randomUUID()), name, arguments: JSON.stringify(args),
  }
  session.append('assistant/message', {
    turn, step, message: createAssistantMessage({ content: [call], source: hostSource }),
  }, { surfaceOp: 'append', sourceEventSeqs: [] })
  const result = await executeToolCalls(ctx, turn, step, [call], signal, accept, new Set([name]))
  signal.throwIfAborted()
  return result.concluded
}

/** A request with a deterministic, user-grounded target. */
export type KnownPublicNavigation = PublicNavigationRequest & { readonly url: string }

const hostSource = { provider: 'phoenix-host', model: 'browser-navigation' }

function isVerifiedReceipt(raw: string, url: string): boolean {
  try {
    const receipt: unknown = JSON.parse(raw)
    if (typeof receipt !== 'object' || receipt === null
      || !('status' in receipt) || receipt.status !== 'verified'
      || !('requestedUrl' in receipt) || receipt.requestedUrl !== url
      || !('observedUrl' in receipt) || typeof receipt.observedUrl !== 'string') return false
    const observed = new URL(receipt.observedUrl)
    return observed.protocol === 'https:' || observed.protocol === 'http:'
  } catch {
    return false
  }
}

/**
 * Dispatch the scoped browser through the ordinary tool scheduler and report its receipt.
 * @param ctx - Agent loop context with the current initiator.
 * @param session - Session receiving the assistant, call, and result events.
 * @param turn - Active journal turn.
 * @param step - Active journal step.
 * @param navigation - Resolved HTTP(S) request.
 * @param browserOffered - Whether current tool presentation admits the browser.
 * @param signal - Active turn signal.
 */
export async function runLocalPublicNavigation(
  ctx: Context,
  session: Session,
  turn: number,
  step: number,
  navigation: KnownPublicNavigation,
  browserOffered: boolean,
  signal: AbortSignal,
): Promise<void> {
  const { url, language } = navigation
  const english = language === 'en'
  let text = english ? 'The browser is unavailable for this request.' : 'El navegador no está disponible para esta solicitud.'
  if (browserOffered) {
    const call: ToolCallBlock = {
      type: 'tool-call', id: CallId(randomUUID()), name: PUBLIC_BROWSER_NAVIGATE, arguments: JSON.stringify({ url }),
    }
    session.append('assistant/message', {
      turn, step, message: createAssistantMessage({ content: [call], source: hostSource }),
    }, { surfaceOp: 'append', sourceEventSeqs: [] })
    // This direct turn ends with a browser receipt. Retry advice for a model is unnecessary.
    await executeToolCalls(ctx, turn, step, [call], signal, () => {}, new Set([PUBLIC_BROWSER_NAVIGATE]))
    signal.throwIfAborted()
    const result = session.events.findLast(event => event.type === 'tool/result' && event.data.message.source.callId === call.id)
    const block = result?.type === 'tool/result' ? result.data.message.content[0] : undefined
    const verified = block?.type === 'tool-result' && !block.isError
      && block.content.some(content => content.type === 'text' && isVerifiedReceipt(content.text, url))
    text = verified
      ? english ? 'I opened and verified the page in the browser.' : 'Abrí la página en el navegador y confirmé que cargó.'
      : english ? 'The browser could not confirm that the page loaded.' : 'El navegador no pudo confirmar que la página cargara.'
  }
  session.append('assistant/message', {
    turn,
    step,
    message: createAssistantMessage({ content: [{ type: 'text', text: text + ' <' + url + '>' }], source: hostSource }),
  }, { surfaceOp: 'append', sourceEventSeqs: [] })
}
