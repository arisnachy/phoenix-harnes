import { describe, expect, it } from 'vitest'
import { visibleLanguage, localToolFormatRepair } from '../src/visible-language.ts'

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
