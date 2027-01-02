// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { PersonalMemorySection } from '../src/client/PersonalMemorySection.tsx'
import { es } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('shows local facts and asks before copying or forgetting them', async () => {
  const actions: unknown[] = []
  const item = { id: 'a', text: 'Me llamo Sara.', at: 1, kind: 'preference', source: 'user/message', editable: true }
  const request = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('/phoenix-owner-memory')
    const action = JSON.parse(String(init.body))
    actions.push(action)
    const items = action.action === 'forget' ? [] : [item]
    return { ok: true, json: async () => ({ projects: [null, 'atlas'], items, total: items.length }) }
  })
  vi.stubGlobal('fetch', request)
  const props = { t: (k: keyof typeof es) => es[k] } as unknown as ComponentProps<typeof PersonalMemorySection>
  render(<PersonalMemorySection {...props} />)
  expect(await screen.findByText(item.text)).toBeDefined()
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Copiar a otro proyecto')
  expect(actions).toHaveLength(1)
  click('Confirmar')
  await waitFor(() => expect(actions[1]).toMatchObject({ action: 'copy', target: 'atlas', project: null }))
  await screen.findByText('Cambio guardado')
  click('Olvidar')
  click('Cancelar')
  expect(actions).toHaveLength(2)
  click('Olvidar')
  click('Confirmar')
  expect(await screen.findByText('Sin recuerdos coincidentes')).toBeDefined()
  expect(actions[2]).toMatchObject({ action: 'forget', id: 'a' })
})
