import { describe, expect, it } from 'vitest'
import {
  assessResearchRelevance, conciseResearchQuery, hasResearchReadContext, isBlockedResearchBody, normalizeResearchText,
  readableResearchExcerpt, researchFocus,
} from '../src/research-relevance.ts'

describe('offline research relevance', () => {
  it('matches accented subjects in URL paths encoded as UTF-8', () => {
    expect(normalizeResearchText('/%41stronom%C3%ADa/%4D%C3%A9xico')).toBe('astronomia mexico')
    expect(assessResearchRelevance('astronomía en México', {
      url: 'https://example.test/%41stronom%C3%ADa/%4D%C3%A9xico', title: '',
    })).toMatchObject({ relevant: true, reason: 'matched' })
  })

  it('keeps malformed escapes bounded and preserves the rest of the text', () => {
    expect(normalizeResearchText('café %FF reporte %2f  energía')).toBe('cafe ff reporte energia')
    expect(researchFocus('La 2026 ?')).toEqual([])
    expect(researchFocus('?')).toEqual([])
    expect(conciseResearchQuery('  La ?  ')).toBe('La ?')
    expect(conciseResearchQuery('Artemis II 2026')).toContain('"Artemis II"')
  })

  it('rejects invalid URLs, non-web schemes, challenge pages and empty topics', () => {
    for (const url of ['not-a-url', 'file:///mirador']) {
      expect(assessResearchRelevance('mirador', { url, title: 'mirador' }).reason).toBe('off_topic')
    }
    expect(assessResearchRelevance('mirador', {
      url: 'https://example.test/mirador', title: 'Access denied',
    }).reason).toBe('blocked_page')
    expect(assessResearchRelevance('La 2026 ?', {
      url: 'https://example.test/mirador', title: 'mirador',
    }).reason).toBe('off_topic')
    expect(isBlockedResearchBody('<title>Just a moment</title>')).toBe(true)
    expect(isBlockedResearchBody('<title>Informe</title>')).toBe(false)
  })

  it('handles quoted subjects, non-Latin keywords and geography without fetching a page', () => {
    expect(assessResearchRelevance('“telescopio lunar nuevo”', {
      url: 'https://example.test/about', title: 'telescopio lunar nuevo',
    }).reason).toBe('matched')
    expect(assessResearchRelevance('“telescopio”', {
      url: 'https://example.test/about', title: 'Telescopio',
    }).reason).toBe('matched')
    expect(assessResearchRelevance('fútbol', {
      url: 'https://example.test/football', title: 'Football',
    })).toEqual({ relevant: true, reason: 'matched', score: 12 })
    expect(assessResearchRelevance('APS', {
      url: 'https://paho.org/primer-nivel', title: 'Atención primaria',
    }, 'public_health')).toEqual({ relevant: true, reason: 'matched', score: 22 })
    expect(assessResearchRelevance('Artemis 2', {
      url: 'https://example.test/article', title: 'Artemis 2',
    }).reason).toBe('matched')
    expect(assessResearchRelevance('中国经济增速走势', {
      url: 'https://example.test/article', title: '中国经济发展',
    }).reason).toBe('matched')
    expect(assessResearchRelevance('astronomía en México', {
      url: 'https://observatorio.gob.mx/astronomia', title: 'astronomia',
    }).reason).toBe('matched')
    expect(assessResearchRelevance('astronomía en México', {
      url: 'https://example.test/astronomia', title: 'astronomia',
    }).reason).toBe('wrong_geography')
  })

  it('limits excerpts and rejects out-of-range numeric entities', () => {
    expect(readableResearchExcerpt('<nav>hide</nav><!-- private --><p>&quot;a&quot;&nbsp;&amp; &#0; &#1114112; &#233;</p>', 'html'))
      .toBe('"a" & é')
    expect(readableResearchExcerpt('<literal> report ', 'text', 9)).toBe('<literal>')
    expect(readableResearchExcerpt('&unknown; &LT; &quot;', 'html')).toBe('&unknown; < "')
  })
})

describe('precise universal research identifiers', () => {
  it('keeps identifiers beyond the ordinary keyword cap and rejects wrong revision siblings', () => {
    const question = 'por favor necesito los detalles completos de especificaciones y compatibilidad técnica de ABC-123-X v2.1'
    expect(conciseResearchQuery(question)).toContain('"ABC-123-X"')
    expect(conciseResearchQuery(question)).toContain('"v2.1"')
    expect(assessResearchRelevance(question, { url: 'https://example.test/spec', title: 'ABC-123-Y v2.1 ficha técnica' }))
      .toMatchObject({ relevant: false, reason: 'wrong_entity' })
    expect(assessResearchRelevance(question, { url: 'https://example.test/spec', title: 'ABC-123-X v2.1 ficha técnica' }))
      .toMatchObject({ relevant: true })
  })
})
it('screens short-code definition metadata and rejects incidental code in URL path', () => {
  const query = 'significado de RD'
  expect(assessResearchRelevance(query, { url: 'https://social.test/rd/login', title: 'Social web login' }).relevant).toBe(false)
  expect(assessResearchRelevance(query, { url: 'https://dictionary.test/entry', title: 'RD: significado de una abreviatura' }).relevant).toBe(true)
})
it('requires technical topic qualifiers, not just a precise identity in downloaded text', () => {
  expect(hasResearchReadContext('find technical datasheet for ABC-123-X', 'ABC-123-X appears in technical stock photos')).toBe(false)
  expect(hasResearchReadContext('find technical datasheet for ABC-123-X', 'ABC-123-X operating voltage and technical specifications')).toBe(true)
  expect(hasResearchReadContext('compare Orion II and Atlas III mission specifications', 'Atlas III mission specifications were reported')).toBe(true)
})

it('rejects maintenance placeholders but accepts articles about downtime', () => {
  expect(isBlockedResearchBody('<title>Scheduled maintenance</title>')).toBe(true)
  expect(isBlockedResearchBody('<h1>Sitio en mantenimiento</h1>')).toBe(true)
  expect(isBlockedResearchBody('<title>Scheduled maintenance affects census portal</title>')).toBe(false)
})
