// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalMediaSetup } from '../src/client/LocalMediaSetup.tsx'
import { localEn } from '../src/client/phoenix-local-locales.ts'

afterEach(cleanup)

it('does not install on mount and requires acceptance before an install', async () => {
  const downloadBytes = 57_050_722_150
  const status = vi.fn(async () => ({ phase: 'missing' as const, downloadBytes }))
  const install = vi.fn(async () => ({ phase: 'running' as const, downloadBytes }))
  render(<LocalMediaSetup status={status} install={install} t={key => localEn[key]} />)
  const action = await screen.findByRole('button', { name: localEn.localMediaInstall })
  expect(action).toHaveProperty('disabled', true)
  expect(install).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox', { name: localEn.localMediaAccept }))
  expect(action).toHaveProperty('disabled', false)
  fireEvent.click(action)
  expect(await screen.findByText(localEn.localMediaRunning)).toBeTruthy()
  expect(install).toHaveBeenCalledTimes(1)
})
