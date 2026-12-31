/**
 * Framework-free boot page and failure report. It remains available when a
 * client plugin fails because React arrives only with the UI renderer.
 * @module @phoenix-ai/dsh-client-web/src/boot-page
 */
import type { LoaderEntryState } from './loader-status.ts'
import css from './boot-page.module.css'

/** Create a div with one module class and optional text. */
function div(className: string | undefined, text?: string): HTMLDivElement {
  const el = document.createElement('div')
  el.className = className ?? ''
  if (text !== undefined) el.textContent = text
  return el
}

/** Create the dependency-free PHOENIX boot emblem. */
function phoenixEmblem(className: string | undefined): HTMLImageElement {
  const image = document.createElement('img')
  image.className = className ?? ''
  image.src = '/phoenix-emblem.png'
  image.alt = 'PHOENIX'
  return image
}

/** Before plugin activation, use the persisted UI locale or browser language. */
function bootUsesSpanish(): boolean {
  let locale = navigator.language
  try { locale = localStorage.getItem('dsh.locale') ?? locale } catch { /* storage may be unavailable */ }
  return /^es(?:-|$)/iu.test(locale)
}

/** Kernel-owned page mounted below the application's root element. */
export class BootPage {
  private readonly root: HTMLDivElement
  private readonly card: HTMLDivElement
  private readonly emblem: HTMLImageElement
  private readonly wordmark: HTMLDivElement
  private readonly spinner: HTMLDivElement
  private readonly hint: HTMLDivElement
  private readonly states = new Map<string, LoaderEntryState>()
  private readonly active = new Set<string>()
  private total = 0
  private failure: string | undefined
  private retry?: () => void
  private readonly spanish = bootUsesSpanish()

  /**
   * Build and attach the boot page.
   * @param container - Application mount point.
   */
  constructor(container: HTMLElement) {
    this.root = div(css.boot)
    this.root.dataset.dshBoot = ''
    this.card = div(css.card)
    this.emblem = phoenixEmblem(css.emblem)
    this.wordmark = div(css.wordmark, 'PHOENIX HARDNESS')
    this.spinner = div(css.spinner)
    this.spinner.dataset.dshBootSpinner = ''
    this.hint = div(css.hint, this.spanish ? 'Cargando componentes.' : 'Loading plugins…')
    this.card.append(this.emblem, this.wordmark, this.spinner, this.hint)
    this.root.append(this.card)
    container.append(this.root)
    this.updateProgress()
  }

  /**
   * Set the number of loader entries represented by the progress arc.
   * @param total - Complete boot roster size.
   */
  setTotal(total: number): void {
    this.total = total
    this.updateProgress()
  }

  /**
   * Project one loader entry's fiber state.
   * @param id - Loader entry name.
   * @param state - Projected fiber state.
   */
  setState(id: string, state: LoaderEntryState): void {
    this.states.set(id, state)
    if (state === 'active') this.active.add(id)
    this.updateProgress()
    this.render()
  }

  /**
   * Display the boot failure report.
   * @param message - Failure report text.
   * @param retry - Optional safe manual retry.
   */
  fail(message: string, retry?: () => void): void {
    if (retry !== undefined) this.retry = retry
    this.failure = message
    this.render()
  }

  /** Detach the page before or after the UI renderer takes the mount point. */
  dispose(): void {
    this.root.remove()
  }

  /** Redraw the state-dependent content below the wordmark. */
  private render(): void {
    const failed = [...this.states].filter(([, state]) => state === 'failed').map(([id]) => id)
    if (this.failure === undefined && failed.length === 0) {
      if (this.spinner.parentElement !== this.card) {
        this.card.replaceChildren(this.emblem, this.wordmark, this.spinner, this.hint)
      }
      return
    }
    const report = div(css.failed)
    report.append(div(css.failedTitle, this.spanish ? 'No se pudieron cargar los componentes' : 'Failed to load plugins'))
    for (const id of failed) report.append(div(css.failedItem, id))
    if (this.failure !== undefined) report.append(div(css.failedItem, this.failure))
    if (this.retry !== undefined) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = css.retry ?? ''
      button.textContent = this.spanish ? 'Reintentar inicio' : 'Retry startup'
      button.addEventListener('click', this.retry)
      report.append(button)
    }
    this.card.replaceChildren(this.emblem, this.wordmark, report)
  }

  /** Grow the rotating arc monotonically as loader entries activate. */
  private updateProgress(): void {
    const ratio = this.total === 0 ? 0 : Math.min(this.active.size / this.total, 1)
    this.spinner.style.setProperty('--dsh-boot-arc', `${String(Math.round(72 + ratio * 216))}deg`)
  }
}
