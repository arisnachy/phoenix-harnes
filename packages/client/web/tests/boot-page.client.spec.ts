// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootPage } from '../src/boot-page.ts'

afterEach(() => { document.body.innerHTML = '' })

function mount() {
  const el = document.createElement('div')
  document.body.append(el)
  return { el, page: new BootPage(el) }
}

describe('BootPage', () => {
  it('draws the loading skeleton before any plugin state arrives', () => {
    const { el } = mount()
    expect(el.firstElementChild?.getAttribute('data-dsh-boot')).toBe('')
    expect(el.textContent).toContain('PHOENIX HARDNESS')
    expect(el.querySelector<HTMLImageElement>('img[alt="PHOENIX"]')?.src).toContain('/phoenix-emblem.png')
    expect(el.textContent).toContain('Loading plugins…')
  })

  it('keeps loading while entries are active or loading', () => {
    const { el, page } = mount()
    page.setTotal(2)
    const spinner = el.querySelector<HTMLElement>('[data-dsh-boot-spinner]')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('72deg')
    page.setState('a', 'active')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('180deg')
    page.setState('b', 'loading')
    expect(el.querySelector('[data-dsh-boot-spinner]')).toBe(spinner)
    page.setState('b', 'active')
    expect(spinner?.style.getPropertyValue('--dsh-boot-arc')).toBe('288deg')
    expect(el.textContent).toContain('Loading plugins…')
    expect(el.textContent).not.toContain('Failed to load plugins')
  })

  it('lists failed entries', () => {
    const { el, page } = mount()
    page.setState('@phoenix-ai/dsh-client-ui-layout', 'failed')
    page.setState('ok', 'active')
    page.setState('@phoenix-ai/dsh-client-ui-tool', 'failed')
    expect(el.textContent).toContain('@phoenix-ai/dsh-client-ui-layout')
    expect(el.textContent).toContain('@phoenix-ai/dsh-client-ui-tool')
    expect(el.textContent).not.toContain('ok')
    expect(el.textContent).not.toContain('Loading plugins…')
  })

  it('shows the complete sweep report', () => {
    const { el, page } = mount()
    const report = 'web boot: 1 entry did not activate\nx: pending (waiting for service: y)'
    page.fail(report)
    page.setState('a', 'active')
    expect(el.textContent).toContain(report)
    expect(el.textContent).not.toContain('Loading plugins…')
  })

  it('detaches on disposal', () => {
    const { el, page } = mount()
    page.dispose()
    expect(el.childNodes).toHaveLength(0)
  })
})

it('localizes boot progress and offers an explicit retry in the configured Spanish locale', () => {
  localStorage.setItem('dsh.locale','es')
  try {
    const { el,page }=mount()
    expect(el.textContent).toContain('Cargando componentes.')
    const retry=vi.fn()
    page.fail('obsolete revision',retry)
    expect(el.textContent).toContain('No se pudieron cargar los componentes')
    const button=el.querySelector('button')
    expect(button?.textContent).toBe('Reintentar inicio')
    button?.click()
    expect(retry).toHaveBeenCalledOnce()
  } finally { localStorage.removeItem('dsh.locale') }
})
