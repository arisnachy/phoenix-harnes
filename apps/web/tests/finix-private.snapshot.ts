// @vitest-environment jsdom
/** Keyless transcript of the dedicated pane through the built web plugin graph. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { installAssembledBootEnv, mountAssembledApp, waitForAssembledBoot } from './assembled-boot.ts'

installAssembledBootEnv()

it('uses the opted-in Finix route without submitting or replacing the regular composer', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No network in the Finix browser fixture') }))
  mountAssembledApp('?fixture&fixtureFinix=private')
  await waitForAssembledBoot()
  const tree = await screen.findByRole('tree', { name: 'Sessions' })
  const start = tree.querySelector<HTMLButtonElement>('button[aria-label="New session in fixture"]')
  if (start === null) throw new Error('Fixture workspace has no new-session action')
  fireEvent.click(start)
  await waitFor(() => {
    expect(tree.querySelector('[role="treeitem"][aria-selected="true"]')?.textContent).toContain('New Session')
  }, { timeout: 10_000 })
  const composer = () => document.querySelector<HTMLTextAreaElement>('[data-composer-seat] textarea')
  const regular = await waitFor(() => {
    const ready = composer()
    if (ready === null) throw new Error('Main composer not mounted')
    expect(ready.getAttribute('data-phase')).toBe('plain')
    expect(ready.disabled).toBe(false)
    expect(ready.readOnly).toBe(false)
    return ready
  }, { timeout: 10_000 })
  fireEvent.change(regular, { target: { value: 'Borrador principal intacto' } })
  await waitFor(() => expect(regular.closest('[data-composer-card]')?.querySelector('[data-input-backdrop]')?.textContent)
    .toContain('Borrador principal intacto'))
  expect(composer()?.value).toBe('Borrador principal intacto')

  fireEvent.click(await screen.findByRole('button', { name: 'Abrir Finix' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Abrir chat privado de Finix' }))
  const panel = within(screen.getByRole('region', { name: 'Chat privado de Finix' }))
  await panel.findByText('Aún no hay mensajes privados.')
  const summary = await panel.findByText('Encargos de Kira (1)')
  const fallback = 'Entrega sintética anterior de Kira.'
  expect(panel.queryByText(fallback)).toBeNull()
  fireEvent.click(summary)
  expect(await panel.findByText('Revisión sintética de Kira: No se completó')).toBeTruthy()
  expect(panel.queryByText(fallback)).toBeNull()
  fireEvent.click(panel.getByRole('button', { name: 'Ver último resultado verificado' }))
  expect(await panel.findByText(fallback)).toBeTruthy()
  fireEvent.click(summary)
  await waitFor(() => { expect(panel.queryByText(fallback)).toBeNull() })
  expect(composer()?.value).toBe('Borrador principal intacto')
  fireEvent.change(panel.getByRole('textbox'), { target: { value: 'Una consulta privada' } })
  fireEvent.click(panel.getByRole('button', { name: 'Enviar al chat privado' }))
  await panel.findByText('Resultado local de prueba.')
  const transcript = Array.from(panel.getByRole('log').querySelectorAll('article'), row =>
    Array.from(row.querySelectorAll('p, small'), item => item.textContent))
  expect({
    recipient: 'Finix',
    transcript,
    regularDraft: composer()?.value,
    regularMounted: composer() === regular,
  }).toMatchInlineSnapshot(`
    {
      "recipient": "Finix",
      "regularDraft": "Borrador principal intacto",
      "regularMounted": true,
      "transcript": [
        [
          "Una consulta privada",
          "Resultado local de prueba.",
          "Completado",
        ],
      ],
    }
  `)
})
