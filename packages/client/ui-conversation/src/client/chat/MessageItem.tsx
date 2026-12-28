// MessageItem: simple chat nodes — user and consumed-steering bubbles
// (right-aligned, with clock + copy IconActions; branch lives only under
// assistant answers), pending steering (copy only), context injection,
// compaction marker, retry disclosure, and unknown-surface JSON rows.

import { memo, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  ModelRetryNode, TurnErrorNode, UserMessageNode,
} from '@phoenix-ai/dsh-client-runtime/client'
import type { FileAttachmentRef } from '@phoenix-ai/dsh-attachment'
import { JsonBlock, MarkdownText, MessageText, StateDot } from '@phoenix-ai/dsh-client-ui-primitives'
import type { ChatNodeOwnerProps, ChatNodeViewProps, ChatViewSlotProps } from '../contract/slots.ts'
import { ReferenceIcon } from '../ReferenceIcon.tsx'
import { CompactionItem } from './CompactionItem.tsx'
import { ContextInjectionRow } from './ContextInjectionRow.tsx'
import { splitSheetMessage } from './active-sheet-context.ts'
import { MessageIconActions } from './MessageIconActions.tsx'
import { formatStructuredError } from './structured-error.ts'
import { isTeamMention, parseDirectedTeamMessage, stripFinixTeamRoute } from './team-recipient.ts'
import css from './MessageItem.module.css'

type UserImage = Extract<UserMessageNode['content'][number], { type: 'image' }>
type UserFile = Extract<UserMessageNode['content'][number], { type: 'file' }>

function contentParts(content: readonly unknown[]): {
  text: string
  images: { attachment: UserImage['attachment'] }[]
  files: { attachment: UserFile['attachment'] }[]
  rest: unknown[]
} {
  const texts: string[] = []
  const images: { attachment: UserImage['attachment'] }[] = []
  const files: { attachment: FileAttachmentRef }[] = []
  const rest: unknown[] = []
  for (const block of content) {
    const b = block as { type?: string; text?: string; attachment?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
    else if (b.type === 'image' && b.attachment !== undefined) {
      images.push({ attachment: (b as UserImage).attachment })
    }
    else if (b.type === 'file' && b.attachment !== undefined) {
      files.push({ attachment: (b as UserFile).attachment })
    }
    else rest.push(block)
  }
  return { text: texts.join(''), images, files, rest }
}

function retrySeconds(milliseconds: number): number {
  return Math.max(1, Math.ceil(milliseconds / 1_000))
}

interface RetryCountdown {
  deadline: number
  seconds: number
}

/** Render a parsed JSON error without exposing the provider payload as raw JSON. */
function StructuredErrorView({ message, code, compact = false }: {
  message: string
  code?: string | number
  compact?: boolean
}): ReactNode {
  const structured = formatStructuredError(message, code)
  if (structured === undefined) return <span className={css.turnErrorMessage}>{message}</span>

  return (
    <div className={compact ? css.structuredErrorCompact : css.structuredError} data-structured-error>
      <span className={css.structuredErrorHeading}>{structured.title}</span>
      {structured.message !== undefined && (
        <span className={css.structuredErrorMessage}>{structured.message}</span>
      )}
      {structured.fields.length > 0 && (
        <dl className={css.structuredErrorFields}>
          {structured.fields.map((field, index) => (
            <div className={css.structuredErrorField} key={`${field.label}-${index}`}>
              <dt>{field.label}</dt>
              <dd className={field.technical ? css.structuredErrorTechnical : undefined}>{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {structured.action !== undefined && (
        <div className={css.structuredErrorAction}>
          <span>Qué puedes hacer</span>
          <span>{structured.action}</span>
        </div>
      )}
    </div>
  )
}

/* jscpd:ignore-start */
function ModelRetryItem({ node, active, t }: {
  node: ModelRetryNode
  active: boolean
  t: ChatViewSlotProps['t']
}) {
  // Anchor the host-scheduled delay to this browser's first render of the
  // retry node. Host event time and Date.now() may belong to different clocks.
  const deadline = useMemo(() => Date.now() + node.delayMs, [node.delayMs, node.seq])
  const scheduledSeconds = retrySeconds(node.delayMs)
  const maximum = node.mode === 'normal' ? node.maxRetries : '∞'
  const [countdown, setCountdown] = useState<RetryCountdown>(() => ({
    deadline,
    seconds: retrySeconds(deadline - Date.now()),
  }))
  const remainingSeconds = countdown.deadline === deadline
    ? countdown.seconds
    : retrySeconds(deadline - Date.now())

  useEffect(() => {
    if (!active) return
    const updateCountdown = (): number => {
      const next = retrySeconds(deadline - Date.now())
      setCountdown(current => (
        current.deadline === deadline && current.seconds === next
          ? current
          : { deadline, seconds: next }
      ))
      return next
    }
    if (updateCountdown() === 1) return
    const timer = window.setInterval(() => {
      if (updateCountdown() === 1) window.clearInterval(timer)
    }, 250)
    return () => { window.clearInterval(timer) }
  }, [active, deadline])

  const label = active
    ? t('message.retry.active')
    : node.retryState === 'cancelled'
      ? t('message.retry.cancelled')
      : node.retryState === 'started'
        ? t('message.retry.started')
        : t('message.retry.scheduled')
  const seconds = active ? remainingSeconds : scheduledSeconds

  return (
    <details className={css.retryRow} data-active={active || undefined}>
      <summary className={css.retrySummary}>
        <span className={css.retryText} role="status">
          {t('message.retry.status', { label, retry: node.retry, maximum, seconds })}
        </span>
      </summary>
      <div className={css.retryDetails}>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.delay')}</span>
          {Math.round(node.delayMs)}ms
        </div>
        <div>
          <span className={css.retryDetailLabel}>{t('message.retry.failure')}</span>
          <StructuredErrorView message={node.failure.message} compact />
        </div>
      </div>
    </details>
  )
}
/* jscpd:ignore-end */

/** Persistent, turn-positioned feedback for a terminal failure. */
function TurnErrorItem({ node, t }: {
  node: TurnErrorNode
  t: ChatViewSlotProps['t']
}) {
  const structured = formatStructuredError(node.message, node.code)
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="error" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        {structured === undefined && <span className={css.turnErrorTitle}>{t('message.turnError')}</span>}
        <StructuredErrorView message={node.message} {...node.code === undefined ? {} : { code: node.code }} />
      </div>
      {(structured?.code ?? node.code) !== undefined && (
        <code className={css.turnErrorCode}>{structured?.code ?? node.code}</code>
      )}
    </div>
  )
}

/** Persistent, turn-positioned notice for a turn ended at the output-token cap. */
function TurnMaxTokensItem({ t }: {
  t: ChatViewSlotProps['t']
}) {
  return (
    <div className={css.turnErrorRow} role="status">
      <StateDot state="warning" className={css.turnErrorDot} />
      <div className={css.turnErrorCopy}>
        <span className={css.maxTokensTitle}>{t('message.maxTokens')}</span>
        <span className={css.turnErrorMessage}>{t('message.maxTokens.hint')}</span>
      </div>
    </div>
  )
}

/**
 * Display projection of reference forms in a user bubble (free geometry — no
 * textarea alignment constraint here); everything else stays plain text. The
 * logged model text remains the single truth; this is presentation only.
 * Plain-text `/name` / `@name` word-boundary tokens decorate (the sent text
 * IS the reference — the bubble uses the same plainest token
 * scan as the composer, minus the lexicon: sent tokens were validated at
 * compose time, so shape alone decorates).
 */
function projectUserText(text: string, sessionLabels: readonly string[], t: ChatViewSlotProps['t']): ReactNode {
  const ranges: { start: number; end: number; label: string; kind: 'session' | 'plain' }[] = []
  for (const rawLabel of [...new Set(sessionLabels)].sort((a, b) => b.length - a.length)) {
    const label = `@${rawLabel}`
    let start = text.indexOf(label)
    while (start >= 0) {
      ranges.push({ start, end: start + label.length, label, kind: 'session' })
      start = text.indexOf(label, start + label.length)
    }
  }
  const re = /(^|\s)(\/[\w-]+|@"[^"\n]+"|@[^\s]+)/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const tokenStart = m.index + (m[1]?.length ?? 0)
    const rawLabel = m[2] ?? ''
    const label = rawLabel.startsWith('@"')
      ? rawLabel
      : rawLabel.replace(/[.,;:!?，。；：！？]+$/gu, '')
    if (label.length <= 1) continue
    ranges.push({ start: tokenStart, end: tokenStart + label.length, label, kind: 'plain' })
  }
  // Reference-free messages render as formatted Markdown (same renderer as
  // assistant text; raw HTML and unsafe protocols stay disabled), so the user
  // sees their **bold**, lists, and code blocks instead of the raw source.
  // Bubbles that DO carry reference chips keep the exact plain-segment flow:
  // per-segment block rendering would break chip inline geometry.
  if (ranges.length === 0) return <MarkdownText text={text} codeLabels={{ copyLabel: t('copy'), copiedLabel: t('copied') }} />
  ranges.sort((a, b) => a.start - b.start
    || (a.kind === b.kind ? b.end - a.end : a.kind === 'session' ? -1 : 1))
  const parts: ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start < cursor) continue
    const { start: tokenStart, end, label, kind } = range
    if (tokenStart > cursor) parts.push(<MessageText key={cursor} text={text.slice(cursor, tokenStart)} />)
    const referenceKind = kind === 'session'
      ? 'session'
      : isTeamMention(label)
        ? 'agent'
        : label.startsWith('@')
          ? label.endsWith('/') ? 'folder' : 'file'
          : undefined
    const displayLabel = referenceKind === undefined || referenceKind === 'agent'
      ? label
      : referenceKind === 'session'
        ? label.slice(1)
        : label.slice(1).replace(/^"|"$/gu, '').split(/[\\/]/u).filter(Boolean).at(-1) ?? label.slice(1)
    parts.push(
      <span
        key={tokenStart}
        className={css.refChip}
        data-ref-chip={referenceKind ?? 'skill'}
        title={label}
      >
        {referenceKind !== undefined && referenceKind !== 'agent' && (
          <ReferenceIcon kind={referenceKind} size={16} className={css.refIcon} />
        )}
        {displayLabel}
      </span>,
    )
    cursor = end
  }
  if (parts.length === 0) return <MessageText text={text} />
  if (cursor < text.length) parts.push(<MessageText key={cursor} text={text.slice(cursor)} />)
  return <>{parts}</>
}

/** Private local portrait, projected into the user's messages without exposing it to models. */
function UserPhotoAvatar(): ReactNode {
  const [source, setSource] = useState<string>()
  useEffect(() => {
    if (typeof indexedDB === 'undefined') return
    let active = true
    let current: string | undefined
    const refresh = () => {
      const open = indexedDB.open('phoenix-user-portrait-v1', 1)
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains('portrait')) open.result.createObjectStore('portrait')
      }
      open.onsuccess = () => {
        const database = open.result
        const tx = database.transaction('portrait', 'readonly')
        const store = tx.objectStore('portrait')
        const photo = store.get('original')
        const styled = store.get('styled')
        const mode = store.get('mode')
        tx.oncomplete = () => {
          database.close()
          if (!active) return
          const candidate = mode.result === 'styled' && styled.result instanceof Blob
            ? styled.result as Blob
            : photo.result instanceof Blob ? photo.result as Blob : undefined
          const next = candidate === undefined ? undefined : URL.createObjectURL(candidate)
          setSource(next)
          if (current !== undefined) URL.revokeObjectURL(current)
          current = next
        }
        tx.onerror = () => { database.close() }
      }
    }
    refresh()
    window.addEventListener('phoenix-user-portrait-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('phoenix-user-portrait-changed', refresh)
      window.removeEventListener('focus', refresh)
      if (current !== undefined) URL.revokeObjectURL(current)
    }
  }, [])
  return <span className={css.userAvatar} data-user-avatar aria-label="Tu avatar">
    {source === undefined ? <span aria-hidden="true">●</span> : <img src={source} alt="" />}
  </span>
}

/** Right-aligned bubble shared by user and steering rows. */
function UserStyleBubble({
  content, renderMessageImages, actions, pending = false, referenceLabels = [], t,
}: {
  content: readonly unknown[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  /** Optional IconActions (or similar) below the bubble; receives the joined text. */
  actions?: (text: string) => ReactNode
  /** Whether this is the Host-authoritative pre-admission steering projection. */
  pending?: boolean
  /** Exact session mention labels associated by the adjacent recall node. */
  referenceLabels?: readonly string[]
  t: ChatViewSlotProps['t']
}): ReactNode {
  const { text, images, files, rest } = contentParts(content)
  const sheetMessage=splitSheetMessage(stripFinixTeamRoute(text))
  const addressed = parseDirectedTeamMessage(sheetMessage.text)
  const visibleText = addressed?.body ?? sheetMessage.text
  const truncated = (total: number): string => t('json.truncated', { total })
  const showBubble = visibleText !== '' || rest.length > 0
  return (
    <div className={css.userRow} data-pending-steering={pending || undefined} data-time-hover-root>
      <UserPhotoAvatar />
      <div className={css.userStack}>
        {renderMessageImages({ images, align: 'end' })}
        {files.map(({ attachment }) => (
          <div className={css.fileAttachment} key={String(attachment.attachmentId)}>
            <span className={css.fileAttachmentIcon} aria-hidden="true">↗</span>
            <span className={css.fileAttachmentCopy}>
              <strong>{attachment.name ?? t('file.attachmentFallback')}</strong>
              <span>{t('file.attachmentMeta', { mediaType: attachment.mediaType, bytes: attachment.bytes })}</span>
            </span>
          </div>
        ))}
        {addressed !== undefined && (
          <div className={css.recipientHeader} data-team-recipient={addressed.recipient}>
            <span aria-hidden="true">↗</span>
            <span>Para <strong>{addressed.recipient}</strong></span>
          </div>
        )}
        {showBubble && <div className={css.bubble}>
          {projectUserText(visibleText, referenceLabels, t)}
          {rest.map((block, i) => <JsonBlock key={i} label={t('message.extraBlock')} payload={block} truncatedLabel={truncated} />)}
        </div>}
        {sheetMessage.attachment && (
          <div className={css.referenceSummary}>
            ▤ {sheetMessage.attachment.title} · revisión {sheetMessage.attachment.revision} adjunta
          </div>
        )}
        {referenceLabels.length > 0 && (
          <div className={css.referenceSummary}>
            {t('message.referenceSummary', { labels: referenceLabels.join(t('message.referenceSeparator')) })}
          </div>
        )}
      </div>
      {actions?.(sheetMessage.text)}
    </div>
  )
}

/**
 * Render one Host-authoritative pending steering item with the same visual
 * language as its eventual durable transcript node.
 * @param props - Pending message content and conversation translator.
 * @returns the pending steering bubble.
 */
export function PendingSteeringBubble({ content, renderMessageImages, t }: {
  content: readonly unknown[]
  renderMessageImages: ChatNodeOwnerProps['renderMessageImages']
  t: ChatViewSlotProps['t']
}): ReactNode {
  return (
    <UserStyleBubble
      content={content}
      renderMessageImages={renderMessageImages}
      pending
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          clock="start"
          className={css.actions}
          t={t}
        />
      )}
    />
  )
}

/** User and admitted-steering keyed Chat renderer. */
export const UserMessageNodeView = memo(function UserMessageNodeView({
  node, renderMessageImages, messageActions, t,
}: ChatNodeViewProps<'user' | 'steering'>) {
  const data = node.data
  return (
    <UserStyleBubble
      content={data.content}
      renderMessageImages={renderMessageImages}
      {...data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }}
      t={t}
      actions={text => (
        <MessageIconActions
          text={text}
          time={data.time}
          clock="start"
          className={css.actions}
          extraActions={messageActions}
          t={t}
        />
      )}
    />
  )
})

/** Injected-context keyed Chat renderer. */
export const ContextMessageNodeView = memo(function ContextMessageNodeView({ node, t }: ChatNodeViewProps<'context'>) {
  const data = node.data
  return (
    <ContextInjectionRow
      content={data.content}
      source={data.source}
      provenance={data.provenance}
      form={data.form}
      t={t}
    />
  )
})

/** Automatic compaction keyed Chat renderer. */
export const CompactionNodeView = memo(function CompactionNodeView({ node, t }: ChatNodeViewProps<'compaction'>) {
  return <CompactionItem node={node.data} t={t} />
})

/** Correlated retry-chain keyed Chat renderer. */
export const RetryNodeView = memo(function RetryNodeView({ node, t }: ChatNodeViewProps<'model-retry'>) {
  const data = node.data
  return <ModelRetryItem node={data.current} active={data.current.retryState === 'scheduled'} t={t} />
})

/** Terminal turn-error keyed Chat renderer. */
export const TurnErrorNodeView = memo(function TurnErrorNodeView({ node, t }: ChatNodeViewProps<'turn-error'>) {
  return <TurnErrorItem node={node.data} t={t} />
})

/** Max-tokens turn-end notice keyed Chat renderer. */
export const TurnMaxTokensNodeView = memo(function TurnMaxTokensNodeView({ t }: ChatNodeViewProps<'turn-max-tokens'>) {
  return <TurnMaxTokensItem t={t} />
})

/** Explicit unknown-surface keyed Chat renderer. */
export const UnknownNodeView = memo(function UnknownNodeView({ node, t }: ChatNodeViewProps<'unknown'>) {
  const data = node.data
  return (
    <div className={css.contextRow}>
      <JsonBlock
        label={t('message.unknownSurface', { type: data.type })}
        payload={data.data}
        truncatedLabel={total => t('json.truncated', { total })}
      />
    </div>
  )
})
