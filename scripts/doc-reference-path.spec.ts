import { describe, expect, it } from 'vitest'
import { DOC_REF } from './repo-files.ts'

describe('root-relative Markdown references', () => {
  function references(line: string): string[] {
    return Array.from(line.matchAll(DOC_REF), match => match[0])
  }

  it('recognizes actual repository documentation paths in prose and literals', () => {
    expect(references("See docs/guide.md, 'docs/i18n/README.md', [.agents/notes/example.md] and ./docs/another.md."))
      .toEqual(['docs/guide.md', 'docs/i18n/README.md', '.agents/notes/example.md', './docs/another.md'])
  })

  it('does not reinterpret nested external library IDs or URL paths as repository roots', () => {
    expect(references("'story/docs/README.md', 'terra/docs/concepts.md', 'https://example.org/docs/page.md'"))
      .toEqual([])
  })

  it('continues detecting a genuine reference on a line containing a nested external path', () => {
    expect(references("'story/docs/README.md'; see docs/missing.md"))
      .toEqual(['docs/missing.md'])
  })
})
