import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MarkdownText } from '@phoenix-ai/dsh-client-ui-primitives'
import type { ImageAttachmentRef } from '@phoenix-ai/dsh-attachment'
import type { UniversalArtifactEnvelope } from '../artifact.ts'
import { ArtifactActions, type ArtifactAction } from './ArtifactActions.tsx'
import { HardnessArtifactBody } from './HardnessArtifactBody.tsx'
import { PhoenixVisualizer } from './PhoenixVisualizer.tsx'
import { deliveryCaption, deliveryDisplayText, deliveryDocument } from './delivery-document.ts'
import { es } from '../locales.ts'
import type { ChatNodeViewProps, RenderMessageImages } from '../contract/slots.ts'
import css from './UniversalArtifactSurface.module.css'

/** Props for the renderer-neutral artifact surface. */
export interface UniversalArtifactSurfaceProps {
  readonly artifact: UniversalArtifactEnvelope
  readonly t?: ChatNodeViewProps<'hardness-artifact'>['t']
  readonly renderMessageImages?: RenderMessageImages
  readonly loadImage?: (attachment: ImageAttachmentRef) => Promise<string>
  readonly onRun?: (signal?: AbortSignal) => void | Promise<void>
  readonly onStop: () => void
}

function imageAttachment(value: unknown): ImageAttachmentRef | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const candidate = value as Record<string, unknown>
  if (typeof candidate.attachmentId !== 'string' || candidate.attachmentId.trim() === '') return undefined
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(candidate.mediaType as string)) return undefined
  if (typeof candidate.bytes !== 'number' || !Number.isInteger(candidate.bytes) || candidate.bytes <= 0) return undefined
  if (typeof candidate.width !== 'number' || !Number.isInteger(candidate.width) || candidate.width <= 0) return undefined
  if (typeof candidate.height !== 'number' || !Number.isInteger(candidate.height) || candidate.height <= 0) return undefined
  return candidate as unknown as ImageAttachmentRef
}

/**
 * Render an adaptive inline artifact. Expand opens a native modal dialog in
 * the browser top layer, escaping the chat card's width and overflow clipping.
 * The chart itself is also allowed to grow in the expanded surface.
 */
export function UniversalArtifactSurface({ artifact, t, renderMessageImages, loadImage, onRun, onStop }: UniversalArtifactSurfaceProps) {
  const delivery = deliveryDocument(artifact.id, artifact.mime, artifact.data, artifact.executable)
  const invalidDelivery = artifact.mime === 'application/vnd.phoenix.delivery+json' && !delivery
  const codeLabels = useMemo(() => ({
    copyLabel: t?.('artifact.copy') ?? es['artifact.copy'],
    copiedLabel: t?.('artifact.copied') ?? es['artifact.copied'],
  }), [t])
  const isHtml = artifact.kind === 'html'
  const isComic = artifact.mime === 'application/vnd.phoenix.comic+html'
  const hasViewerControls = !isHtml || isComic
  const isGame = artifact.mime === 'application/vnd.phoenix.game+html'
  const isFormHtml = isHtml && !isGame && !isComic && typeof artifact.data === 'string'
    && /<(?:form|input|select|textarea|fieldset)\b/i.test(artifact.data)
  const [expanded, setExpanded] = useState(false)
  const [expandedFigures, setExpandedFigures] = useState<ReadonlySet<string>>(() => new Set())
  const [running, setRunning] = useState(false)
  const [copyStatus, setCopyStatus] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const controllerRef = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    if (!hasViewerControls) return
    const dialog = dialogRef.current
    if (dialog === null) return
    if (expanded && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '') // Non-browser DOMs, e.g. jsdom.
      dialog.querySelector<HTMLButtonElement>('[data-artifact-close]')?.focus()
    } else if (!expanded && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close()
      else dialog.removeAttribute('open')
    }
    if (!expanded && previousFocus.current !== null) {
      previousFocus.current.focus({ preventScroll: true })
      previousFocus.current = null
    }
  }, [expanded, hasViewerControls])

  const execute = (): void => {
    if (onRun === undefined || running) return
    const controller = new AbortController()
    controllerRef.current = controller
    setRunning(true)
    void Promise.resolve(onRun(controller.signal)).finally(() => {
      if (controllerRef.current === controller) controllerRef.current = undefined
      setRunning(false)
    })
  }
  const stop = (): void => {
    controllerRef.current?.abort()
    onStop()
  }
  const serialized = typeof artifact.data === 'string' ? artifact.data : JSON.stringify(artifact.data, null, 2)
  // Only explicitly typed, nonclinical generative content is indexed
  // automatically. A generic document/image may contain health records or
  // credentials, so it requires intentional import instead of auto-mirroring.
  useEffect(() => {
    const kind = ['application/vnd.phoenix.game+html','application/vnd.phoenix.game+godot-web'].includes(artifact.mime) ? 'game'
      : artifact.mime === 'application/vnd.phoenix.scene3d+json' ? 'app'
        : artifact.mime === 'application/vnd.phoenix.comic+html' ? 'document'
          : artifact.mime === 'application/vnd.phoenix.canvas+html' ? 'app'
            : null
    if (!kind || serialized.length > 650_000) return
    void fetch('/space-api/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-phoenix-space': '1' },
      body: JSON.stringify({
        kind, space: kind === 'game' ? 'juegos' : 'personal',
        title: artifact.title, mime: artifact.mime, content: serialized,
        sourceKey: 'artifact:' + artifact.id,
      }),
    }).catch(() => { /* Rendering must not depend on optional library intake. */ })
  }, [artifact.id, artifact.mime, artifact.title, serialized])

  const label = (key: Extract<keyof typeof es, `artifact.${string}`>) => t?.(key) ?? es[key]
  const clipboard = typeof navigator === 'undefined' ? undefined
    : Reflect.get(navigator, 'clipboard') as { writeText?: (value: string) => Promise<void> } | undefined
  const canCopy = typeof clipboard?.writeText === 'function'
  const copy = (): void => {
    if (!canCopy || typeof clipboard?.writeText !== 'function') return
    setCopyStatus('')
    void clipboard.writeText(serialized).then(
      () => { setCopyStatus(label('artifact.copied')) },
      () => { setCopyStatus(label('artifact.copyError')) },
    )
  }
  const attachment = imageAttachment(typeof artifact.data === 'string' ? undefined : artifact.data.attachment)
  const download = async (): Promise<void> => {
    const resolvedUrl = attachment === undefined || loadImage === undefined
      ? undefined : await loadImage(attachment)
    if (attachment !== undefined && resolvedUrl === undefined) return
    let downloaded = serialized
    if (isComic) {
      // A saved edition must retain the reader's static policy outside its iframe.
      const document = new DOMParser().parseFromString(serialized, 'text/html')
      const policy = document.createElement('meta')
      policy.httpEquiv = 'Content-Security-Policy'
      policy.content = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
      document.head.prepend(policy)
      downloaded = '<!doctype html>\n' + document.documentElement.outerHTML
    }
    const url = resolvedUrl ?? URL.createObjectURL(new Blob([downloaded], { type: isComic ? 'text/html' : artifact.mime }))
    const anchor = document.createElement('a')
    anchor.href = url
    const basename = artifact.title.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'phoenix-artifact'
    anchor.download = isComic ? `${basename}.html` : artifact.mime === 'application/vnd.phoenix.scene3d+json'
      ? `${basename}.scene3d.json` : basename
    anchor.click()
    if (resolvedUrl === undefined) URL.revokeObjectURL(url)
  }
  const close = (): void => { setExpanded(false) }
  const actions: ArtifactAction[] = [
    ...(artifact.executable && onRun !== undefined ? [
      running
        ? { id: 'stop', label: label('artifact.stop'), onSelect: stop }
        : { id: 'run', label: label('artifact.run'), onSelect: execute },
    ] : []),
    ...(canCopy ? [{ id: 'copy', label: label('artifact.copy'), onSelect: copy }] : []),
    { id: 'download', label: label('artifact.download'), onSelect: () => { void download() } },
  ]
  const expand = (): void => {
    const focused = document.activeElement
    previousFocus.current = focused instanceof HTMLElement ? focused : null
    setExpanded(true)
  }
  const content = (large: boolean) => (
    <>
      {invalidDelivery ? <p role='alert'>{t?.('delivery.invalid') ?? es['delivery.invalid']}</p> : delivery ? (
        <article key={artifact.id} className={css.deliveryDocument}>
          <MarkdownText text={deliveryDisplayText(delivery.document, delivery.visuals.length > 0)} codeLabels={codeLabels} suppressImages />
          {(() => {
            const renderFigure = (visual: typeof delivery.visuals[number], index: number, panel?: string) => {
              const isTable = visual.data.visualType === 'table'
              const isChart = visual.data.visualType === 'chart'
              const figureNumber = delivery.visuals.slice(0, index + 1)
                .filter(item => (item.data.visualType === 'table') === isTable).length
              const key = isTable ? 'delivery.table' : 'delivery.figure'
              const heading = (t?.(key) ?? es[key]) + ' ' + String(figureNumber) + '. ' + deliveryCaption(visual.caption ?? visual.title)
              const image = visual.data.visualType === 'image' ? imageAttachment(visual.data.attachment) : undefined
              const figureKey = artifact.id + ':' + visual.id
              const figureExpanded = isChart && (large || expandedFigures.has(figureKey))
              const actionKey = figureExpanded ? 'delivery.figureReduce' : 'delivery.figureExpand'
              const actionLabel = t?.(actionKey) ?? es[actionKey]
              return <figure className={css.deliveryFigure} key={visual.id}
                data-delivery-figure-kind={isChart ? 'chart' : isTable ? 'table' : 'image'}
                data-delivery-figure-size={isChart ? figureExpanded ? 'expanded' : 'compact' : undefined}>
                {isChart && <div className={css.figureControls}>
                  {panel && <span className={css.panelLetter} aria-label={'Panel ' + panel}>{panel}</span>}
                  {!large && <button type="button" className={css.figureScale} aria-expanded={figureExpanded}
                    aria-label={actionLabel + ': ' + visual.title}
                    onClick={() => setExpandedFigures((previous) => {
                      const next = new Set(previous)
                      if (next.has(figureKey)) next.delete(figureKey)
                      else next.add(figureKey)
                      return next
                    })}>{actionLabel}</button>}
                </div>}
                {isTable && <figcaption>{heading}</figcaption>}
                {image ? renderMessageImages?.({ images: [{ attachment: image }], align: 'start' })
                  ?? <p role="status">{t?.('delivery.imageUnavailable') ?? es['delivery.imageUnavailable']}</p>
                  : <PhoenixVisualizer spec={visual.data} />}
                {!isTable && <figcaption>{heading}</figcaption>}
                {visual.source && <p className={css.figureNote}>
                  <strong>{t?.('delivery.source') ?? es['delivery.source']}:</strong> {visual.source}
                </p>}
                {visual.note && <p className={css.figureNote}>
                  <strong>{t?.('delivery.note') ?? es['delivery.note']}:</strong> {visual.note}
                </p>}
              </figure>
            }
            const figures: ReactNode[] = []
            for (let index = 0; index < delivery.visuals.length;) {
              const visual = delivery.visuals[index]
              if (visual === undefined) break
              let end = index + 1
              if (visual.data.visualType === 'chart') {
                while (delivery.visuals[end]?.data.visualType === 'chart') end++
              }
              if (end - index > 1) {
                figures.push(<div className={css.figureGrid} key={'panels:' + visual.id} data-delivery-figure-grid>
                  {delivery.visuals.slice(index, end).map((item, offset) => renderFigure(item, index + offset,
                    offset < 26 ? String.fromCharCode(97 + offset) : String(offset + 1)))}
                </div>)
              } else figures.push(renderFigure(visual, index))
              index = end
            }
            return figures
          })()}
        </article>
      ) : <HardnessArtifactBody mime={artifact.mime} data={artifact.data}
        expanded={large} title={artifact.title} executable={artifact.executable}
        {...renderMessageImages === undefined ? {} : { renderMessageImages }} />}
      {artifact.result !== undefined && (
        <pre className={css.result}>{JSON.stringify(artifact.result, null, 2)}</pre>
      )}
    </>
  )

  return (
    <section className={`${css.root} ${hasViewerControls ? css.framed : css.htmlRoot}`}
      data-universal-artifact={artifact.id} data-artifact-kind={artifact.kind}
      data-artifact-height={isHtml ? 'auto' : expanded ? 'expanded' : 'auto'}
      {...isFormHtml ? { 'aria-label': artifact.title } : {}}
      style={isHtml ? undefined : { minHeight: artifact.size.minHeight }}>
      {!isGame && !isFormHtml && <div className={css.header}>
        <div className={css.heading}>
          <strong>{artifact.title}</strong>
          {artifact.language && <span>{artifact.language}</span>}
        </div>
        {hasViewerControls && <div hidden={expanded}>
          <ArtifactActions label={label('artifact.actions')} items={[
            { id: 'expand', label: label('artifact.expand'), onSelect: expand },
            ...actions,
          ]} />
        </div>}
      </div>}
      {!expanded && <span className={css.visuallyHidden} role="status">{copyStatus}</span>}
      <div className={css.content}>
        {!expanded && content(false)}
      </div>
      {hasViewerControls && (
        <dialog ref={dialogRef} className={css.modal}
          data-phoenix-artifact-expanded="true"
          aria-label={t?.('artifact.expanded', { title: artifact.title }) ?? es['artifact.expanded'].replace('{title}', artifact.title)} aria-modal="true"
          onClose={close} onCancel={close}
          onClick={(event) => { if (event.target === event.currentTarget) close() }}>
          {expanded && (
            <>
              <div className={css.modalHeader}>
                <div className={css.heading}>
                  <strong>{artifact.title}</strong>
                  {artifact.language && <span>{artifact.language}</span>}
                </div>
                <div className={css.modalActions}>
                  <ArtifactActions label={label('artifact.actions')} items={actions} portal={false} />
                  <button className={css.closeButton} type="button" data-artifact-close
                    aria-label={label('artifact.close')} onClick={close}>
                    <span aria-hidden="true">×</span>
                  </button>
                  <span className={css.visuallyHidden} role="status">{copyStatus}</span>
                </div>
              </div>
              <div className={css.modalBody}>{content(true)}</div>
            </>
          )}
        </dialog>
      )}
    </section>
  )
}
