import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { IconEllipsisOutline16, Menu } from '@phoenix-ai/dsh-client-ui-primitives'
import css from './ArtifactActions.module.css'

/** One available action in an inline or expanded result. */
export interface ArtifactAction {
  readonly id: string
  readonly label: string
  readonly onSelect: () => void
  readonly disabled?: boolean
}

/** Keep optional result commands in one keyboard-accessible menu. */
export function ArtifactActions({
  items, label = 'Acciones del resultado', portal = true, selectedId,
}: {
  readonly items: readonly ArtifactAction[]
  readonly label?: string
  readonly portal?: boolean
  readonly selectedId?: string | undefined
}) {
  const listId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const startAtEnd = useRef(false)
  const [open, setOpen] = useState(false)

  const menuItems = () => Array.from(document.getElementById(listId)
    ?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])

  useLayoutEffect(() => {
    if (!open) return
    const focus = () => {
      const targets = Array.from(document.getElementById(listId)
        ?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])
      targets.at(startAtEnd.current ? -1 : 0)?.focus({ preventScroll: true })
    }
    // A portaled menu measures itself in its layout effect before becoming visible.
    const frame = requestAnimationFrame(focus)
    return () => { cancelAnimationFrame(frame) }
  }, [listId, open])

  const close = () => {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (open && (event.key === 'Escape' || event.key === 'Tab')) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
      close()
      return
    }

    const { key } = event
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
    if (!open && (key === 'Home' || key === 'End')) return
    event.preventDefault()
    if (!open) {
      startAtEnd.current = key === 'ArrowUp'
      setOpen(true)
      return
    }

    const targets = menuItems()
    const current = targets.findIndex(target => target === event.target)
    const next = key === 'Home' ? 0 : key === 'End' ? targets.length - 1
      : key === 'ArrowDown' ? (current + 1) % targets.length
        : (current <= 0 ? targets.length : current) - 1
    targets[next]?.focus()
  }

  return <span className={css.root} onKeyDown={onKeyDown}>
    <Menu open={open} listId={listId} align="end" portal={portal} compact selectedId={selectedId}
      items={items.map(({ id, label: itemLabel, disabled }) => ({
        id, label: itemLabel, ...(disabled ? { disabled } : {}),
      }))}
      onClose={() => { setOpen(false) }}
      onSelect={(id) => {
        close()
        items.find(item => item.id === id)?.onSelect()
      }}
      anchor={<button ref={trigger} type="button" className={css.trigger}
        aria-label={label} aria-expanded={open} aria-haspopup="menu"
        aria-controls={open ? listId : undefined}
        onClick={() => {
          startAtEnd.current = false
          setOpen(previous => !previous)
        }}>
        <IconEllipsisOutline16 />
      </button>}
    />
  </span>
}
