import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import type { HardnessArtifactChatData } from '../conversation-nodes/hardness-artifact.ts'
import { normalizeHardnessArtifact } from '../artifact.ts'
import { UniversalArtifactSurface } from './UniversalArtifactSurface.tsx'
import css from './LiveDeliveryViewer.module.css'

/** Immutable native delivery IDs; no arbitrary HTML or external endpoint. */
function parseVersion(artifact: HardnessArtifactChatData) {
  const match = /^delivery-([0-9a-f-]{36})-([1-9][0-9]*)$/u.exec(artifact.artifactId)
  if (!match || !match[1] || !match[2] || artifact.mime !== 'text/plain' || artifact.executable || typeof artifact.data !== 'string') return []
  return [{ artifact, deliveryId: match[1], version: Number(match[2]) }]
}

interface LiveDeliveryViewerProps {
  readonly versions: readonly HardnessArtifactChatData[]
  readonly sessionId: string
  readonly running: boolean
  readonly t: ChatViewSlotProps['t']
}

/** Reuse the same structural dock as Live Studio; the chat composer remains mounted. */
export function LiveDeliveryViewer({ versions, sessionId, running, t }: LiveDeliveryViewerProps) {
  const entries = versions.flatMap(parseVersion)
  const deliveryId = entries.at(-1)?.deliveryId
  const available = [...new Map(entries.filter(item => item.deliveryId === deliveryId)
    .map(item => [item.version, item])).values()].sort((a, b) => a.version - b.version)
  const [selected, setSelected] = useState<number | null>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [share, setShare] = useState(2.35)
  const anchor = useRef<HTMLDivElement>(null)
  const owner = 'delivery:' + sessionId
  const latest = available.at(-1)
  const chosen = available.find(item => item.version === selected) ?? latest
  useEffect(() => { setSelected(null) }, [deliveryId])

  function open(): void {
    const area = anchor.current?.closest('[data-conversation-scroll]')
    const target = area?.querySelector<HTMLElement>(':scope > [data-live-studio-host]')
    if (!target || area?.querySelector(':scope > [data-adaptive-inline-host] > *')) return
    if (target.dataset.studioOwner && target.dataset.studioOwner !== owner) return
    if (target.querySelector(':scope > [data-live-studio], :scope > [data-phoenix-space]')
      && target.dataset.studioOwner !== owner) return
    target.dataset.studioOwner = owner
    window.dispatchEvent(new CustomEvent('phoenix:studio-owner', { detail: owner }))
    setDismissed(false)
    setHost(target)
  }

  function release(): void {
    if (host?.dataset.studioOwner === owner) {
      delete host.dataset.studioOwner
      host.parentElement?.style.removeProperty('--delivery-share')
    }
  }
  function close(): void {
    release()
    setHost(null)
    setDismissed(true)
  }
  useEffect(() => {
    if (running && latest && !host && !dismissed) open()
  }, [running, latest?.artifact.artifactId, host, dismissed, owner])
  useEffect(() => {
    if (!host) return
    host.parentElement?.style.setProperty('--delivery-share', String(share) + 'fr')
  }, [host, share])
  useEffect(() => {
    if (!host) return
    const onOwner = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== owner) {
        release()
        setHost(null)
        setDismissed(true)
      }
    }
    window.addEventListener('phoenix:studio-owner', onOwner)
    return () => {
      window.removeEventListener('phoenix:studio-owner', onOwner)
      release()
    }
  }, [host, owner])

  if (!chosen) return null
  const display = normalizeHardnessArtifact({
    id: chosen.artifact.artifactId, title: chosen.artifact.title, mime: 'text/plain',
    data: chosen.artifact.data, executable: false,
  })
  return <div ref={anchor} className={css.anchor}>
    {!host && <button type="button" className={css.open} onClick={open}>{t('delivery.open')}</button>}
    {host && createPortal(
      <section className={css.viewer} data-live-studio="delivery" aria-label={t('delivery.viewer')}>
        <header className={css.header}>
          <strong>{t('delivery.viewer')}</strong>
          <label>{t('delivery.version')}
            <select aria-label={t('delivery.version')} value={String(chosen.version)}
              onChange={(event) => { setSelected(Number(event.currentTarget.value)) }}>
              {available.map(item => <option key={item.version} value={String(item.version)}>{item.artifact.title}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => { setSelected(null) }}>{t('delivery.latest')}</button>
          <label className={css.width}>{t('delivery.width')}
            <input type="range" min="1.3" max="3.2" step=".1" value={share}
              aria-label={t('delivery.width')} onChange={(e) => { setShare(Number(e.currentTarget.value)) }}/>
          </label>
          <button type="button" onClick={close}>{t('artifact.close')}</button>
        </header>
        <div className={css.content} data-delivery-viewport="">
          <div data-delivery-version={chosen.version}>
            <UniversalArtifactSurface artifact={display} onStop={() => {}} t={t}/>
          </div>
        </div>
      </section>, host)}
  </div>
}
