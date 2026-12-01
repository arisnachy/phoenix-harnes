import { useRef, useState, type KeyboardEvent } from 'react'
import css from './PhoenixSpace.module.css'

/** Local source editor for Space artifacts. The parent owns persistence and revisions. */
export function SpaceCodeEditor({ value, label, onChange }: {
  value: string
  label: string
  onChange: (value: string) => void
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const gutter = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState({ line: 1, column: 1 })
  const [notFound, setNotFound] = useState(false)
  const lines = value.split('\n').length

  const syncPosition = (field: HTMLTextAreaElement): void => {
    const before = field.value.slice(0, field.selectionStart)
    setPosition({ line: before.split('\n').length, column: before.length - before.lastIndexOf('\n') })
    if (gutter.current) gutter.current.scrollTop = field.scrollTop
  }

  const findNext = (): void => {
    const field = input.current
    if (!field || !query) return
    let start = value.indexOf(query, field.selectionEnd)
    if (start === -1) start = value.indexOf(query)
    setNotFound(start === -1)
    if (start === -1) return
    field.focus()
    field.setSelectionRange(start, start + query.length)
    const line = value.slice(0, start).split('\n').length
    field.scrollTop = Math.max(0, (line - 3) * 22)
    syncPosition(field)
  }

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Preserve Tab navigation for accessibility. Ctrl+] adds an explicit indent.
    if (!(event.ctrlKey || event.metaKey) || event.key !== ']' || event.altKey) return
    event.preventDefault()
    const field = event.currentTarget
    field.setRangeText('  ', field.selectionStart, field.selectionEnd, 'end')
    onChange(field.value)
    syncPosition(field)
  }

  return <div className={css.sourceStudio}>
    <div className={css.sourceToolbar}>
      <input aria-label="Buscar en código" value={query} placeholder="Buscar en código…"
        onChange={event=>{setQuery(event.currentTarget.value);setNotFound(false)}}
        onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();findNext()}}}/>
      <button type="button" onClick={findNext} disabled={!query}>Siguiente</button>
      <span role="status">{notFound?'Sin coincidencias':`${lines} líneas · Ln ${position.line}, Col ${position.column}`}</span>
    </div>
    <div className={css.sourcePane}>
      <div className={css.sourceGutter} ref={gutter} aria-hidden="true">
        <pre>{Array.from({length:Math.min(lines, 20000)},(_,i)=>i+1).join('\n')}</pre>
      </div>
      <textarea ref={input} aria-label={label} value={value} spellCheck={false}
        autoCapitalize="off" autoCorrect="off" wrap="off"
        onChange={event=>{onChange(event.currentTarget.value);syncPosition(event.currentTarget)}}
        onSelect={event=>syncPosition(event.currentTarget)}
        onScroll={event=>syncPosition(event.currentTarget)}
        onKeyDown={onKey}/>
    </div>
    <small>Ctrl+] / Cmd+] para insertar sangría · Guardado y versiones de Espacio</small>
  </div>
}
