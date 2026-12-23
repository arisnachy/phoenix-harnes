import { describe, expect, it } from 'vitest'
import { visibleLanguage, localToolFormatRepair, checkSpanishStream } from '../src/visible-language.ts'

describe('Finix visible language across tool continuation', () => {
  it('keeps the configured Spanish over stale English team narration', () => {
    expect(visibleLanguage('es-DO','Team conversational language: English (en).','crea una página web profesional con imágenes')).toBe('es')
    expect(visibleLanguage('es','Team conversational language: English (en).','')).toBe('es')
    expect(localToolFormatRepair('es')).toContain('No se ejecutó nada')
  })
  it('honors an explicit human request for a different response language', () => {
    expect(visibleLanguage('es','', 'Respóndeme en inglés.')).toBe('en')
    expect(visibleLanguage('en','', 'Answer in Spanish, please.')).toBe('es')
    expect(visibleLanguage('es','', 'Traduce el texto `answer in English`')).toBe('es')
  })
  it('uses a genuine Spanish request when no language preference or team hint is configured', () => {
    expect(visibleLanguage(undefined,undefined,'creara una pagina web profesional elegante con imagenes dale')).toBe('es')
    expect(visibleLanguage(undefined,undefined,'example.ts')).toBeUndefined()
  })
})

it.each(['renderiza el intro', 'sigue+', 'reanuda el episodio 1'])(
  'keeps Spanish for the short video follow-up %s despite old English team prose', (message) => {
    expect(visibleLanguage(undefined, 'Team conversational language: English (en).', message)).toBe('es')
  },
)

describe('non-destructive local language guard', () => {
  async function check(parts: string[]) {
    async function* source() {
      yield { type: 'block-start', index: 0, blockType: 'text' } as const
      for (const text of parts) yield { type: 'text-delta', index: 0, text } as const
    }
    const result = []
    for await (const item of checkSpanishStream(source(), 'Explica la situación en español.')) result.push(item)
    return result
  }

  it('retries an English opening before showing any answer', async () => {
    expect(await check(['I will ', 'explain the situation.'])).toEqual([null])
  })

  it('never erases already visible Spanish prose after a stray foreign word or paragraph', async () => {
    const parts = ['Podemos comenzar por identificar las necesidades. ', 'The situation is complicated. ', 'Después evaluamos alternativas.']
    const result = await check(parts)
    expect(result).not.toContain(null)
    expect(result.filter(item => item?.type === 'text-delta').map(item => item?.text)).toEqual(parts)
  })

  it('preserves specialized terminology and a late non-Latin character without restarting', async () => {
    const parts = ['Primero se establece un objetivo común. ', 'El término self-concept puede aparecer en una referencia. ', 'La cita contiene 漢.']
    const result = await check(parts)
    expect(result).not.toContain(null)
    expect(result.filter(item => item?.type === 'text-delta').map(item => item?.text)).toEqual(parts)
  })
})
