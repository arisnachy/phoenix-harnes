import { describe, expect, it, vi } from 'vitest'
import {
  createSpeechOutput, hasSpeechOutput, type SpeechSynthesisUtteranceLike,
} from '../src/client/speech-output.ts'

class FakeUtterance implements SpeechSynthesisUtteranceLike {
  readonly text: string
  lang = ''
  onend: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(text: string) {
    this.text = text
  }
}

function scope() {
  const speak = vi.fn<(utterance: SpeechSynthesisUtteranceLike) => void>()
  const cancel = vi.fn()
  const value = {
    speechSynthesis: {
      speak,
      cancel,
      getVoices: () => [{ name: 'Natural Spanish', lang: 'es-ES', localService: true }],
    },
    SpeechSynthesisUtterance: FakeUtterance,
  }
  return { value, speak, cancel }
}

describe('speech output adapter', () => {
  it('detects a complete browser speech output surface', () => {
    expect(hasSpeechOutput(scope().value)).toBe(true)
    expect(hasSpeechOutput({ SpeechSynthesisUtterance: FakeUtterance })).toBe(false)
  })

  it('never speaks trademark symbols that TTS may expand into extra words', () => {
    const { value, speak } = scope()
    const output = createSpeechOutput(() => {}, 'es-DO', value)
    output.speak('Phoenix®™℠© está lista.')
    expect(speak.mock.calls[0]?.[0].text).toBe('Phoenix está lista.')
  })

  it('speaks trimmed text, configures language, and returns to idle on completion', () => {
    const { value, speak, cancel } = scope()
    const states: string[] = []
    const output = createSpeechOutput((state) => { states.push(state) }, 'es-DO', value)

    output.speak('  Hola Phoenix  ')

    expect(cancel).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledTimes(1)
    const utterance = speak.mock.calls[0]?.[0]
    expect(utterance?.text).toBe('Hola Phoenix')
    expect(utterance?.lang).toBe('es-DO')
    expect(states).toEqual(['speaking'])
    utterance?.onend?.()
    expect(states).toEqual(['speaking', 'idle'])
  })

  it('speaks both cleaned conversational segments with natural voice and cadence', () => {
    const { value, speak } = scope()
    const onState = vi.fn()
    const output = createSpeechOutput(onState, 'es-DO', value)

    output.speak('# Hola **Phoenix**. [Abre el panel](https://example.com)')

    const utterances = speak.mock.calls.map(([utterance]) => utterance)
    expect(utterances.map(utterance => utterance.text)).toEqual(['Hola Phoenix.', 'Abre el panel'])
    for (const utterance of utterances) {
      expect(utterance.voice?.name).toBe('Natural Spanish')
      expect(utterance.rate).toBe(0.97)
      expect(utterance.pitch).toBe(1)
      expect(utterance.volume).toBe(0.98)
    }
    utterances[0]?.onend?.()
    expect(onState.mock.calls).toEqual([['speaking']])
    utterances[1]?.onend?.()
    expect(onState.mock.calls).toEqual([['speaking'], ['idle']])
  })

  it('starts a growing response at the first stable sentence and flushes the final tail', () => {
    const { value, speak, cancel } = scope()
    const states: string[] = []
    const output = createSpeechOutput((state) => { states.push(state) }, 'es-DO', value)

    output.update('Encontré el problema')
    expect(speak).not.toHaveBeenCalled()

    output.update('Encontré el problema. Ahora voy a corregirlo')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0]?.[0].text).toBe('Encontré el problema.')

    output.update('Encontré el problema. Ahora voy a corregirlo.', true)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(speak.mock.calls[1]?.[0].text).toBe('Ahora voy a corregirlo.')
    expect(states).toEqual(['speaking'])

    speak.mock.calls[0]?.[0].onend?.()
    expect(states).toEqual(['speaking'])
    speak.mock.calls[1]?.[0].onend?.()
    expect(states).toEqual(['speaking', 'idle'])
  })

  it('redacts bearer credentials before sending text to speech', () => {
    const { value, speak } = scope()
    const output = createSpeechOutput(() => {}, 'es-DO', value)

    output.speak('Authorization: Bearer sk-secret-123')

    expect(speak.mock.calls[0]?.[0].text).toBe('redacted')
  })

  it('redacts credential values in JSON-shaped text', () => {
    const { value, speak } = scope()
    const output = createSpeechOutput(() => {}, 'es-DO', value)
    const escapedJson = '{"api_key":"escaped' + String.fromCharCode(92) + '"key"}'
    const credentialKeys = [
      'api_secret', 'access_token', 'auth', 'auth_token', 'private_key',
      'refresh_token', 'secret', 'session_token', 'token',
    ]

    output.speak('{"api_key":"hidden-key","password":"hidden-password","client_secret":"hidden-client","auth_token":"hidden-auth"}')
    output.speak(escapedJson)
    credentialKeys.forEach((key, index) => {
      output.speak(`{"${key}":"hidden-${index}"}`)
    })

    const spokenTexts = speak.mock.calls.map(([utterance]) => utterance.text)
    expect(spokenTexts[0]).not.toContain('hidden-key')
    expect(spokenTexts[0]).not.toContain('hidden-password')
    expect(spokenTexts[0]).not.toContain('hidden-client')
    expect(spokenTexts[0]).not.toContain('hidden-auth')
    expect(spokenTexts[1]).not.toContain('escaped')
    expect(spokenTexts[1]).not.toContain('key')
    credentialKeys.forEach((_, index) => {
      expect(spokenTexts[index + 2]).not.toContain(`hidden-${index}`)
    })
  })

  it('prefers a known feminine voice over a masculine exact-language voice', () => {
    const { value, speak } = scope()
    value.speechSynthesis = {
      ...value.speechSynthesis,
      getVoices: () => [
        { name: 'Microsoft Raul', lang: 'es-DO', localService: true },
        { name: 'Microsoft Sabina Online (Natural)', lang: 'es-MX', localService: true },
      ],
    }
    const output = createSpeechOutput(() => {}, 'es-DO', value)

    output.speak('Hola arisnachy')

    expect(speak.mock.calls[0]?.[0].voice?.name).toBe('Microsoft Sabina Online (Natural)')
  })

  it('prefers an available feminine voice for Spanish speech', () => {
    const { value, speak } = scope()
    value.speechSynthesis = {
      ...value.speechSynthesis,
      getVoices: () => [
        { name: 'Natural Spanish', lang: 'es-ES', localService: true },
        { name: 'Microsoft Sabina Online (Natural)', lang: 'es-MX', localService: true },
      ],
    }
    const output = createSpeechOutput(() => {}, 'es-DO', value)

    output.speak('Hola arisnachy')

    expect(speak.mock.calls[0]?.[0].voice?.name).toBe('Microsoft Sabina Online (Natural)')
  })

  it('ignores synchronous completion from cancelled speech when replacing it', () => {
    const { value, speak } = scope()
    const states: string[] = []
    value.speechSynthesis.cancel.mockImplementation(() => {
      speak.mock.calls[0]?.[0].onend?.()
    })
    const output = createSpeechOutput((state) => { states.push(state) }, 'es-DO', value)

    output.speak('first')
    output.speak('second')

    expect(states).toEqual(['speaking', 'speaking'])
    expect(speak.mock.calls.at(-1)?.[0].text).toBe('second')
  })

  it('stops active speech, ignores blank text, and is safe without browser support', () => {
    const { value, speak, cancel } = scope()
    const states: string[] = []
    const output = createSpeechOutput((state) => { states.push(state) }, undefined, value)

    output.speak('   ')
    expect(speak).not.toHaveBeenCalled()
    output.speak('read this')
    output.stop()
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(states).toEqual(['speaking', 'idle'])
    output.dispose()
    expect(cancel).toHaveBeenCalledTimes(3)
    expect(states).toEqual(['speaking', 'idle'])

    const unsupported = createSpeechOutput((state) => { states.push(state) }, undefined, {})
    unsupported.speak('ignored')
    unsupported.stop()
    expect(states.at(-1)).toBe('unsupported')
  })

  it('maps synthesis errors back to idle so the user can retry', () => {
    const { value, speak } = scope()
    const states: string[] = []
    const output = createSpeechOutput((state) => { states.push(state) }, undefined, value)
    output.speak('retry me')
    speak.mock.calls[0]?.[0].onerror?.()
    expect(states).toEqual(['speaking', 'idle'])
  })
})
