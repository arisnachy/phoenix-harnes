import { useEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@phoenix-ai/dsh-client-ui-slots'
import css from './PersonalMemorySection.module.css'

interface Item {
  id: string
  text: string
  at: number
  kind: 'preference' | 'decision' | 'pending' | 'fact'
  editable: boolean
  source: string
}
interface Page { projects: (string | null)[]; items: Item[]; total: number }
type Editor = { id: string; action: 'edit' | 'copy' | 'forget'; text: string; target: string | null }
type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings'>

/** Review owner-provided facts through the local Host without sending a model turn.
 * @param props - Localized settings context.
 * @returns Owner memory controls.
 */
export function PersonalMemorySection({ t }: Props) {
  const [page, setPage] = useState<Page>()
  const [project, setProject] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const [term, setTerm] = useState('')
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState<Editor>()
  const [status, setStatus] = useState<'busy' | 'ok' | 'error' | 'ready'>('ready')
  const version = useRef(0)
  const busy = status === 'busy'
  async function run(scope: string | null, start: number, query: string, change?: Editor) {
    const n = ++version.current
    setStatus('busy')
    if (!change) { setEditor(undefined); setPage(undefined) }
    try {
      const response = await fetch('/phoenix-owner-memory', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-phoenix-owner-memory': '1' },
        body: JSON.stringify({ project: scope, offset: start, search: query, ...(change ?? { action: 'list' }) }),
      })
      if (!response.ok) throw Error('unavailable')
      const result = await response.json() as Page
      if (n !== version.current) return
      setPage(result)
      setStatus(change ? 'ok' : 'ready')
      setEditor(undefined)
    } catch {
      if (n === version.current) setStatus('error')
    }
  }
  useEffect(() => {
    void run(null, 0, '')
    return () => { version.current++ }
  }, [])
  const label = (p: string | null) => p ?? t('personal.general')
  const choices = page?.projects ?? [project]
  const targets = choices.filter(p => p !== project)
  const category = { fact: 'personal.fact', decision: 'personal.decision', pending: 'personal.pending',
    preference: 'personal.preference' } as const
  const buttons = { edit: 'personal.edit', copy: 'personal.copy', forget: 'personal.forget' } as const
  const navigate = (scope: string | null, start: number, query: string) => {
    setProject(scope)
    setSearch(query)
    setTerm(query)
    setOffset(start)
    void run(scope, start, query)
  }
  return <section className={css.root} aria-busy={busy}>
    <h2>{t('personal.nav')}</h2>
    <p>{t('personal.note')}</p>
    <form onSubmit={e => { e.preventDefault(); navigate(project, 0, term) }}>
      <select aria-label={t('personal.project')} disabled={busy} value={project ?? ''}
        onChange={e => navigate(e.target.value || null, 0, '')}>
        {choices.map(p => <option key={p ?? ''} value={p ?? ''}>{label(p)}</option>)}
      </select>
      <input type="search" value={term} maxLength={120} placeholder={t('personal.search')}
        aria-label={t('personal.search')} onChange={e => setTerm(e.target.value)} />
      <button disabled={busy} type="submit">{term === search ? t('personal.refresh') : t('personal.search')}</button>
    </form>
    {status === 'error' && <p role="alert">{t('personal.error')}</p>}
    {status === 'ok' && <p role="status">{t('personal.ok')}</p>}
    {page?.items.length === 0 && <p>{t('personal.empty')}</p>}
    {page?.items.map(item => <article key={item.id}>
      <header><strong>{t(category[item.kind])}</strong>
        <span>{t(item.source === 'owner/revision' ? 'personal.revised' : item.source === 'owner/copy' ? 'personal.copied' : 'personal.user')}</span>
        <time>{new Date(item.at).toLocaleDateString()}</time></header>
      <div>{item.text}</div>
      {editor?.id === item.id ? <fieldset disabled={busy}>
        {editor.action === 'edit' && <label>{t('personal.hint')}
          <textarea maxLength={420} value={editor.text} onChange={e => setEditor({ ...editor, text: e.target.value })} />
        </label>}
        {editor.action === 'forget' && <p>{t('personal.warn')}</p>}
        {editor.action === 'copy' && <><p>{t('personal.share')}</p>
          <select aria-label={t('personal.target')} value={editor.target ?? ''}
            onChange={e => setEditor({ ...editor, target: e.target.value || null })}>
            {targets.map(p => <option key={p ?? ''} value={p ?? ''}>{label(p)}</option>)}
          </select></>}
        <footer><button className={css.save}
          disabled={editor.action === 'edit' && (!editor.text.trim() || editor.text === item.text)}
          onClick={() => { void run(project, offset, search, editor) }}>{t('personal.save')}</button>
          <button onClick={() => setEditor(undefined)}>{t('personal.back')}</button></footer>
      </fieldset> : <footer>
        {(['edit', 'copy', 'forget'] as const).map(action => (action === 'edit' && !item.editable || action === 'copy' && !targets.length)
          ? null : <button key={action} disabled={busy} onClick={() => {
            setStatus('ready')
            setEditor({ action, id: item.id, text: item.text, target: targets[0] ?? null })
          }}>{t(buttons[action])}</button>)}
      </footer>}
    </article>)}
    {page && (offset > 0 || page.total > page.items.length) && <footer>
      <button disabled={busy || !offset} onClick={() => navigate(project, offset - 25, search)}>{t('personal.prev')}</button>
      <span>{offset + page.items.length} / {page.total}</span>
      <button disabled={busy || offset + 25 >= page.total} onClick={() => navigate(project, offset + 25, search)}>{t('personal.next')}</button>
    </footer>}
  </section>
}
