import { useEffect, useState } from 'react'
import type { PhoenixLocalKey } from './phoenix-local-locales.ts'
import styles from './PhoenixLocalPanel.module.css'

export interface MediaSetupStatus { phase: 'unavailable' | 'missing' | 'running' | 'ready' | 'error'; downloadBytes: number }
export function LocalMediaSetup({
  status, install, t,
}: { status: () => Promise<MediaSetupStatus>; install: () => Promise<MediaSetupStatus>; t: (key: PhoenixLocalKey) => string }) {
  const [state, setState] = useState<MediaSetupStatus>()
  const [accept, setAccept] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let live = true
    const refresh = () => { void status().then((s) => { if (live) setState(s) }).catch(() => {}) }
    refresh()
    const timer = window.setInterval(refresh, 2500)
    return () => { live = false; window.clearInterval(timer) }
  }, [status])
  if (state === undefined || state.phase === 'unavailable') return null
  return <section className={styles['statusRow']} aria-label={t('localMediaTitle')}>
    <div>
      <strong>{t('localMediaTitle')}</strong>
      <p role="status">{t(state.phase === 'ready' ? 'localMediaReady' : state.phase === 'running'
        ? 'localMediaRunning' : state.phase === 'error' || error ? 'localMediaError' : 'localMediaMissing')}</p>
      {(state.phase === 'missing' || state.phase === 'error') && <>
        <p>{t('localMediaSize')} {(state.downloadBytes / 1e9).toFixed(1)} GB.</p>
        <p><a href="https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE" target="_blank" rel="noreferrer">MiniMax H3</a>
          {' · '}<a href="https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF" target="_blank" rel="noreferrer">Qwen-Image</a></p>
        <label><input type="checkbox" checked={accept} onChange={(event) => { setAccept(event.currentTarget.checked) }} />{t('localMediaAccept')}</label>
        <button type="button" className={styles['secondary']} disabled={!accept || pending} onClick={() => {
          setPending(true); setError(false)
          void install().then(setState).catch(() => { setError(true) }).finally(() => { setPending(false) })
        }}>{t('localMediaInstall')}</button>
      </>}
    </div>
  </section>
}
