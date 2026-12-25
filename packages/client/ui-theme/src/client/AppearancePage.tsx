import { useState, useSyncExternalStore } from 'react'
import type { PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import type {} from '@phoenix-ai/dsh-client-ui-settings/client'
import { FONTS, PALETTES, resolvePalette, type AppearanceConfig } from '../appearance.ts'
import type { ThemeRuntime } from './index.ts'
import css from './AppearancePage.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings.theme'> & { theme: ThemeRuntime }
const modes = ['system', 'light', 'dark'] as const
const fallback = PALETTES.minimal

/** Full settings page using the same runtime as the legacy General row. */
export function AppearancePage({ theme, t }: Props) {
  const snapshot = useSyncExternalStore(
    listener => theme.subscribe(listener),
    () => theme.getTheme(),
    () => theme.getTheme(),
  )
  const config = theme.getAppearance()
  const [draft, setDraft] = useState<AppearanceConfig | null>(null)
  const [transfer, setTransfer] = useState('')
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState<'light' | 'dark'>('light')
  const edit = draft ?? {
    preset: 'custom' as const, font: config.font,
    light: resolvePalette(config, 'light') ?? fallback.light,
    dark: resolvePalette(config, 'dark') ?? fallback.dark,
  }
  const colors = edit[editing] ?? fallback[editing]
  function apply(next: AppearanceConfig) {
    const ok = theme.setAppearance(JSON.stringify(next))
    setError(!ok)
    if (ok) setDraft(null)
  }
  return (
    <div className={css.page}>
      <h2>{t('appearance.title')}</h2>
      <p className={css.muted}>{t('appearance.description')}</p>
      <div className={css.row}>
        <div>{t('appearance.mode')}</div>
        <div className={css.modes}>
          {modes.map(mode => (
            <button type="button" key={mode} aria-pressed={snapshot.preference === mode} onClick={() => { theme.setTheme(mode) }}>
              <span className={css.mini} data-mode={mode}><i /><i /></span>
              {t(mode === 'system' ? 'appearance.system' : mode === 'light' ? 'appearance.light' : 'appearance.dark')}
            </button>
          ))}
        </div>
      </div>
      <label className={css.row}>
        {t('appearance.preset')}
        <select value={config.preset} onChange={e => { apply({ preset: e.target.value as AppearanceConfig['preset'], font: config.font }) }}>
          <option value="original">PHOENIX</option>
          {Object.keys(PALETTES).map(preset => <option value={preset} key={preset}>{preset}</option>)}
          {config.preset === 'custom' && <option value="custom">{t('appearance.custom')}</option>}
        </select>
      </label>
      <label className={css.row}>
        {t('appearance.font')}
        <select value={config.font} onChange={e => { apply({ ...config, font: e.target.value as AppearanceConfig['font'] }) }}>
          {Object.keys(FONTS).map(font => <option key={font} value={font}>{font}</option>)}
        </select>
      </label>
      <div className={css.row}>
        <div>{t('appearance.custom')}</div>
        <select aria-label={t('appearance.mode')} value={editing} onChange={e => { setEditing(e.target.value === 'dark' ? 'dark' : 'light') }}>
          <option value="light">{t('appearance.light')}</option>
          <option value="dark">{t('appearance.dark')}</option>
        </select>
      </div>
      {(['appearance.accent', 'appearance.background', 'appearance.foreground'] as const).map((key, index) => (
        <label className={css.row} key={key}>
          {t(key)}
          <span className={css.swatch}>
            <input type="color" value={colors[index]} onChange={e => {
              const next: [string, string, string] = [...colors]
              next[index] = e.target.value
              setDraft({ ...edit, preset: 'custom', [editing]: next })
              setError(false)
            }} />
            <code>{colors[index]}</code>
          </span>
        </label>
      ))}
      <div className={css.preview} style={{ background: colors[1], color: colors[2] }}>
        <strong>PHOENIX</strong><span>{t('appearance.preview')}</span>
        <span className={css.previewAccent} style={{ background: colors[0] }} />
      </div>
      <div className={css.actions}>
        <button type="button" disabled={draft === null} onClick={() => { apply(edit) }}>{t('appearance.apply')}</button>
        <button type="button" onClick={() => { theme.setAppearance(''); setDraft(null); setError(false) }}>{t('appearance.reset')}</button>
      </div>
      <details>
        <summary>{t('appearance.advanced')}</summary>
        <label className={css.transfer}>
          {t('appearance.json')}
          <textarea rows={4} value={transfer} onChange={e => { setTransfer(e.target.value) }} />
        </label>
        <div className={css.actions}>
          <button type="button" onClick={() => { setTransfer(JSON.stringify(config, null, 2)); setError(false) }}>{t('appearance.export')}</button>
          <button type="button" onClick={() => { const ok = theme.setAppearance(transfer); setError(!ok); if (ok) setDraft(null) }}>{t('appearance.import')}</button>
        </div>
      </details>
      {error && <p role="alert">{t('appearance.invalid')}</p>}
    </div>
  )
}
