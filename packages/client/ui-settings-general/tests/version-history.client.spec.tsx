// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { en } from '../src/client/locales.ts'
import { VersionHistorySection } from '../src/client/VersionHistorySection.tsx'
import { parsePhoenixPublicationHistory, parsePhoenixVersionHistory } from '../src/client/version-history.ts'

const installedSha = 'a'.repeat(40)
const publishedSha = 'b'.repeat(40)
const oldSha = 'c'.repeat(40)
const release = {
  sha: publishedSha,
  parents: [{ sha: oldSha }, { sha: 'd'.repeat(40) }],
  commit: {
    message: 'Merge PR #1271: avatar Kira, original photo and opt-in reference\n\nfeat(profile): coherencia del avatar y fotografía original',
    committer: { date: '2026-10-31T16:05:37Z' },
  },
}
const intermediate = {
  sha: oldSha,
  parents: [{ sha: 'e'.repeat(40) }],
  commit: { message: 'fix(profile): work in progress', committer: { date: '2026-10-31T15:59:00Z' } },
}
const t = ((key: string) => (en as Record<string, string>)[key] ?? key) as never
const kit = { useSessions: (() => { throw new Error('not needed') }) as never,
  useWorkspaces: (() => { throw new Error('not needed') }) as never }

// vi.fn also supports constructors; use the required callable contract instead of its broad return type.
function stubLegacyHistory(fetchMock: (url: string, options?: RequestInit) => unknown): void {
  vi.stubGlobal('fetch', (url: string, options?: RequestInit): unknown => url.startsWith('https://raw.githubusercontent.com/')
    ? Promise.resolve({ ok: false, status: 404 })
    : fetchMock(url, options))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('published PHOENIX versions', () => {
  it('preserves the typed fetch fixture call contract for legacy history', async () => {
    const fetchMock = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>()
    const response = new Response('[]')
    fetchMock.mockResolvedValue(response)
    stubLegacyHistory(fetchMock)
    const url = 'https://api.github.com/repos/arisnachy/phoenix-harnes/commits?sha=stable'
    const options: RequestInit = { cache: 'no-store' }
    expect(await fetch(url, options)).toBe(response)
    expect(fetchMock).toHaveBeenCalledWith(url, options)
    expect((await fetch('https://raw.githubusercontent.com/arisnachy/phoenix-harnes/test')).ok).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('uses real publication records, not merge commits, and rejects a mismatched channel head', () => {
    const manifest = {
      schema: 1, product: 'PHOENIX', channel: 'stable', sourceBranch: 'stable',
      sourceCommit: publishedSha,
      history: [{ sha: publishedSha, publishedAt: '2026-12-10T20:03:07Z', summary: 'release', changes: ['fix: confirmation dialog'] }],
    }
    expect(parsePhoenixPublicationHistory(manifest)).toEqual([
      { sha: publishedSha, publishedAt: '2026-12-10T20:03:07Z', summary: 'release', publication: true, changes: ['fix: confirmation dialog'] },
    ])
    expect(parsePhoenixPublicationHistory({ ...manifest, sourceCommit: oldSha })).toBeUndefined()
  })

  it('refreshes published history on focus and filters real release notes', async () => {
    const manifest = {
      schema: 1, product: 'PHOENIX', channel: 'stable', sourceBranch: 'stable',
      sourceCommit: publishedSha,
      history: [{ sha: publishedSha, publishedAt: '2026-12-10T20:03:07Z', summary: 'release', changes: ['fix: confirmation dialog'] }],
    }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => manifest })
    vi.stubGlobal('fetch', fetchMock)
    render(<VersionHistorySection {...kit} t={t} close={vi.fn()}
      readUpdateState={async () => ({ status: 'current', current: publishedSha })} />)
    expect(await screen.findByText('fix: confirmation dialog')).toBeTruthy()
    expect(screen.getByText(en['version.archive'])).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'not found' } })
    expect(screen.getByText(en['version.noResults'])).toBeTruthy()
    fireEvent(window, new Event('focus'))
    await waitFor(() => { expect(fetchMock).toHaveBeenCalledTimes(2) })
  })

  it('shows the publication change count and refreshes to a newer real publication', async () => {
    const changes = ['fix: one', 'fix: two', 'fix: three', 'fix: four', 'fix: five', 'fix: six']
    const first = { sha: publishedSha, publishedAt: '2026-12-10T20:03:07Z', summary: 'release', changes }
    const manifest = {
      schema: 1, product: 'PHOENIX', channel: 'stable', sourceBranch: 'stable',
      sourceCommit: publishedSha, history: [first],
    }
    const next = { ...manifest, sourceCommit: oldSha, history: [
      { sha: oldSha, publishedAt: '2026-12-10T21:03:07Z', summary: 'next', changes: ['fix: new publication'] }, first,
    ] }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => manifest })
      .mockResolvedValue({ ok: true, json: async () => next })
    vi.stubGlobal('fetch', fetchMock)
    render(<VersionHistorySection {...kit} t={t} close={vi.fn()}
      readUpdateState={async () => ({ status: 'current', current: publishedSha })} />)
    expect(await screen.findByText('fix: four')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'What changed (6)' })).toBeTruthy()
    expect(screen.queryByText('fix: six')).toBeNull()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'fix: six' } })
    expect(screen.getByText('fix: six')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
    fireEvent(window, new Event('focus'))
    expect(await screen.findByText('fix: new publication')).toBeTruthy()
    expect(screen.getByText('fix: four')).toBeTruthy()
  })

  it('lists verified stable commits even when squash or direct commits have one parent', () => {
    expect(parsePhoenixVersionHistory([release, intermediate])).toEqual([
      {
        sha: publishedSha,
        summary: 'feat(profile): coherencia del avatar y fotografía original',
        publishedAt: '2026-10-31T16:05:37Z',
        prNumber: 1271,
        notes: 'feat(profile): coherencia del avatar y fotografía original',
      },
      {
        sha: oldSha,
        summary: 'fix(profile): work in progress',
        publishedAt: '2026-10-31T15:59:00Z',
      },
    ])
    const githubMerge = {
      ...release,
      sha: 'f'.repeat(40),
      commit: {
        message: 'Merge pull request #1256 from arisnachy/feature/the-odds-api-key-connector-20261030\n\nfeat(connectors): Secure The Odds API v4 key setup',
        committer: { date: '2026-10-31T16:10:11Z' },
      },
    }
    expect(parsePhoenixVersionHistory([githubMerge])[0]).toMatchObject({
      sha: 'f'.repeat(40),
      prNumber: 1256,
      summary: 'feat(connectors): Secure The Odds API v4 key setup',
    })
  })

  it('recognizes stable cherry-picks, squash titles and release details without fabricated PRs', () => {
    const squash = {
      sha: 'e'.repeat(40), parents: [{ sha: 'a'.repeat(40) }],
      commit: {
        message: 'fix(connectors): curated remote type on stable (#1337)\n\nVerified setup and persistence.',
        committer: { date: '2026-11-03T02:16:00Z' },
      },
    }
    const direct = {
      sha: 'd'.repeat(40), parents: [{ sha: 'b'.repeat(40) }],
      commit: {
        message: 'feat(assurance): operational verification\n\nDocumented exact acceptance criteria.',
        committer: { date: '2026-11-03T02:46:00Z' },
      },
    }
    expect(parsePhoenixVersionHistory([direct, squash])).toEqual([
      { sha: direct.sha, summary: 'feat(assurance): operational verification',
        publishedAt: '2026-11-03T02:46:00Z', notes: 'Documented exact acceptance criteria.' },
      { sha: squash.sha, summary: 'fix(connectors): curated remote type on stable (#1337)',
        publishedAt: '2026-11-03T02:16:00Z', notes: 'Verified setup and persistence.', prNumber: 1337 },
    ])
    expect(parsePhoenixVersionHistory([direct, direct, squash])).toHaveLength(2)
    expect(parsePhoenixVersionHistory(Array.from({ length: 30 }, (_, i) => ({
      ...direct, sha: i.toString(16).padStart(40, '0'),
    })))).toHaveLength(12)
  })

  it('rejects forged or malformed records without discarding valid single-parent releases', () => {
    expect(parsePhoenixVersionHistory('not an API array')).toEqual([])
    expect(parsePhoenixVersionHistory([{ ...release, sha: '../malicious' }])).toEqual([])
    expect(parsePhoenixVersionHistory([{ ...release, parents: [] }])).toEqual([])
    expect(parsePhoenixVersionHistory([{ ...release,
      commit: { ...release.commit, committer: { date: 'invalid' } } }])).toEqual([])
    expect(parsePhoenixVersionHistory([{
      ...release, commit: { ...release.commit, message: 'Merge PR #0: invalid' },
    }])[0]).not.toHaveProperty('prNumber')
    expect(parsePhoenixVersionHistory([{
      ...release, commit: {
        message: 'fix(profile): native profile history',
        author: { date: '2026-10-31T16:05:37Z' },
      },
    }])).toHaveLength(1)
  })

  it('distinguishes the active local version, candidate, previous version and published stable', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [release, intermediate],
    })
    stubLegacyHistory(fetchMock)
    const readUpdateState = vi.fn().mockResolvedValue({
      status: 'preparing',
      phase: 'build',
      current: installedSha,
      target: publishedSha,
      previous: oldSha,
    })
    render(<VersionHistorySection {...kit} t={t} readUpdateState={readUpdateState} close={vi.fn()} />)
    const local = within(screen.getByRole('region', { name: en['version.installed'] }))
    const history = within(screen.getByRole('region', { name: en['version.history'] }))
    await waitFor(() => { expect(local.getByTestId('installed-sha').textContent).toBe('aaaaaaaaaaaa') })
    expect(local.getByText(en['version.target']).parentElement?.textContent).toBe(en['version.target'] + 'bbbbbbbbbbbb')
    expect(local.getByText(en['version.previous']).parentElement?.textContent).toBe(en['version.previous'] + 'cccccccccccc')
    expect(await history.findByText('feat(profile): coherencia del avatar y fotografía original')).toBeTruthy()
    const published = history.getByText('bbbbbbbbbbbb')
    expect(published.parentElement?.textContent).toContain(en['version.legacyHead'])
    expect(published.parentElement?.textContent).toContain(en['version.different'])
    expect(history.getByText('fix(profile): work in progress')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/arisnachy/phoenix-harnes/commits?sha=stable&per_page=100',
      expect.objectContaining({ headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' }),
    )
  })

  it('shows real PR change notes on demand without executing markup', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [release] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({
        body: 'Avatar proportions improved. <script>alert(1)</script>',
      }) })
    stubLegacyHistory(fetchMock)
    render(<VersionHistorySection
      {...kit}
      t={t}
      close={vi.fn()}
      readUpdateState={async () => ({ status: 'current', current: publishedSha })}
    />)
    expect(await screen.findByText('feat(profile): coherencia del avatar y fotografía original')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'What changed' }))
    expect(await screen.findByText(/Avatar proportions improved/)).toBeTruthy()
    expect(document.querySelector('script')).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/arisnachy/phoenix-harnes/pulls/1271',
      { headers: { Accept: 'application/vnd.github+json' } },
    )
  })

  it('shows stable direct commit details without pretending an origin PR exists', async () => {
    const direct = {
      sha: '9'.repeat(40),
      parents: [{ sha: '8'.repeat(40) }],
      commit: {
        message: 'feat(assurance): operational verification\n\nIncludes reproducible run instructions.',
        committer: { date: '2026-11-03T02:46:00Z' },
      },
    }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [direct] })
    stubLegacyHistory(fetchMock)
    render(<VersionHistorySection {...kit} t={t} close={vi.fn()}
      readUpdateState={async () => ({ status: 'current', current: installedSha })} />)
    expect(await screen.findByText('feat(assurance): operational verification')).toBeTruthy()
    expect(screen.queryByText('PR #1337')).toBeNull()
    expect(screen.getByRole('link', { name: 'View commit' }).getAttribute('href'))
      .toBe('https://github.com/arisnachy/phoenix-harnes/commit/' + direct.sha)
    fireEvent.click(screen.getByRole('button', { name: 'What changed' }))
    expect(await screen.findByText('Includes reproducible run instructions.')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to the stable commit body when GitHub PR details are unavailable', async () => {
    const source = {
      ...release,
      commit: { ...release.commit, message: 'fix(chat): safe format (#1333)\n\nCurrency delimiters cannot swallow prose.' },
    }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [source] })
      .mockResolvedValueOnce({ ok: false, status: 403 })
    stubLegacyHistory(fetchMock)
    render(<VersionHistorySection {...kit} t={t} close={vi.fn()}
      readUpdateState={async () => ({ status: 'current', current: installedSha })} />)
    expect(await screen.findByText('fix(chat): safe format (#1333)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'What changed' }))
    expect(await screen.findByText('Currency delimiters cannot swallow prose.')).toBeTruthy()
  })

  it('does not mistake a published GitHub SHA for a verified installation when Host is unavailable', async () => {
    stubLegacyHistory(vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [release],
    }))
    render(<VersionHistorySection
      {...kit}
      t={t}
      close={vi.fn()}
      readUpdateState={async () => { throw new Error('offline host') }}
    />)
    expect((await screen.findByRole('alert')).textContent).toContain('Cannot contact the Host')
    expect(screen.getByTestId('installed-sha').textContent).toContain('Not verified')
    expect(await screen.findByText('feat(profile): coherencia del avatar y fotografía original')).toBeTruthy()
  })
})
