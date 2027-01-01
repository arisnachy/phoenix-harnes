import { useState } from 'react'
import css from './FinixSummaryDisclosure.module.css'

/** User-facing section from a dedicated summarizer, never a reasoning block. */
export interface FinixSummarySection {
  readonly title: string
  readonly paragraph: string
  readonly receivedAt?: number
}

/**
 * Render an already validated public section, never the model's private text.
 * @param props - Public section and whether historical detail starts expanded.
 * @returns The accessible disclosure of that public section.
 */
export function FinixSummaryDisclosure({ section, defaultOpen = false }: {
  readonly section: FinixSummarySection
  readonly defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <span className={css.section} data-public-summary={defaultOpen ? 'settled' : 'disclosure'}>
      <button type="button" className={css.title} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {section.title}
        <span className={css.chevron} aria-hidden="true">{open ? '\u2304' : '\u203a'}</span>
      </button>
      {open && <span className={css.paragraph}>{section.paragraph}</span>}
    </span>
  )
}
