// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalLibraryExplorer } from '../src/client/LocalLibraryExplorer.tsx'
import type { LocalLibraryRequest } from '../src/client/LocalLibraryExplorer.tsx'

afterEach(cleanup)

it('searches the selected source and only installs after explicit confirmation', async () => {
  const search = vi.fn(async (_request: LocalLibraryRequest) => ({
    entries: [{ name: 'owner/example', url: 'https://huggingface.co/owner/example', installId: 'ollama:hf.co/owner/example' }],
    fetchedAt: '2026-01-02T00:00:00Z',
  }))
  const install = vi.fn()
  render(<LocalLibraryExplorer search={search} install={install} disabled={false} installedIds={[]} t={key => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'Hugging Face' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'example' } })
  fireEvent.click(screen.getByRole('button', { name: 'studioSearchAction' }))
  await screen.findByText('owner/example')
  expect(search).toHaveBeenCalledExactlyOnceWith({ source: 'huggingface', query: 'example', sort: 'popular' })
  expect(install).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'install' }))
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  expect(install).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: 'studioQuant' }), { target: { value: 'Q4_K_M' } })
  fireEvent.click(screen.getByRole('button', { name: 'studioConfirm' }))
  expect(install).toHaveBeenCalledExactlyOnceWith('ollama:hf.co/owner/example:Q4_K_M')
})

it('filters returned models by advisory architecture without installing or repeating the search', async () => {
  const search = vi.fn(async (_request: LocalLibraryRequest) => ({
    entries: [
      { name: 'moe-model', architecture: 'moe' as const, url: 'https://ollama.com/library/moe-model' },
      { name: 'dense-model', architecture: 'dense' as const, url: 'https://ollama.com/library/dense-model' },
      { name: 'unknown-model', url: 'https://ollama.com/library/unknown-model' },
    ],
    fetchedAt: '2026-01-02T00:00:00Z',
  }))
  const install = vi.fn()
  render(<LocalLibraryExplorer search={search} install={install} disabled={false} installedIds={[]} t={key => key} />)
  fireEvent.click(screen.getByRole('button', { name: 'studioSearchAction' }))
  await screen.findByText('moe-model')
  const filter = screen.getByRole('combobox', { name: 'studioArchitecture' })
  fireEvent.change(filter, { target: { value: 'moe' } })
  expect(screen.queryByText('dense-model')).toBeNull()
  expect(screen.queryByText('unknown-model')).toBeNull()
  fireEvent.change(filter, { target: { value: 'dense' } })
  expect(screen.queryByText('moe-model')).toBeNull()
  expect(screen.getByText('dense-model')).toBeTruthy()
  fireEvent.change(filter, { target: { value: 'unknown' } })
  expect(screen.getByText('unknown-model')).toBeTruthy()
  fireEvent.change(filter, { target: { value: 'all' } })
  expect(screen.getByText('moe-model')).toBeTruthy()
  expect(search).toHaveBeenCalledTimes(1)
  expect(install).not.toHaveBeenCalled()
})
