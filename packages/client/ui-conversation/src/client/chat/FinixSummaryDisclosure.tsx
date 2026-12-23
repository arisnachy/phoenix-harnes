import { useState } from 'react'
import css from './FinixSummaryDisclosure.module.css'

/** User-facing section from a dedicated summarizer, never a reasoning block. */
export interface FinixSummarySection {
  readonly title: string
  readonly paragraph: string
  readonly receivedAt?: number
}

/** The localized title stays beside Finix; its matching paragraph is opt-in. */
export function FinixSummaryDisclosure({ section }: { readonly section: FinixSummarySection }) {
  const [open, setOpen] = useState(false)
  return (
    <span className={css.section}>
      <button type="button" className={css.title} aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
        {section.title}
        <span className={css.chevron} aria-hidden="true">{open ? '\u2304' : '\u203a'}</span>
      </button>
      {open && <span className={css.paragraph}>{section.paragraph}</span>}
    </span>
  )
}
