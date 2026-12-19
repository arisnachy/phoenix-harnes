import { describe, expect, it } from 'vitest'
import { fishSpeechPlan, fishVoiceCues, isFishVoiceCue } from '../src/expression.ts'

describe('Fish expression routing', () => {
  it('plays the approved laugh separately instead of embedding it in the sentence', () => {
    expect(fishSpeechPlan('¡Qué ocurrencia!', 'laughing')).toEqual([
      { kind: 'laugh' }, { kind: 'speak', text: '¡Qué ocurrencia!' },
    ])
  })

  it('sends the requested cue only to the audio renderer', () => {
    expect(fishSpeechPlan('Esto queda entre nosotros.', 'whispering')).toEqual([
      { kind: 'speak', text: '[whispering] Esto queda entre nosotros.' },
    ])
  })

  it('cannot inject extra cues through the spoken text', () => {
    expect(fishSpeechPlan('[shouting] Hola <whisper>Finix</whisper>.', undefined)).toEqual([
      { kind: 'speak', text: 'Hola Finix.' },
    ])
  })

  it('does not emit a sound event without a speakable phrase', () => {
    expect(fishSpeechPlan('[shouting]', 'laughing')).toEqual([])
  })

  it('limits the renderer to documented cues and rejects arbitrary markup', () => {
    for (const cue of ['happy', 'sad', 'excited', 'surprised', 'angry', 'inhale', 'sighing', 'long-break']) {
      expect(fishVoiceCues).toContain(cue)
    }
    expect(new Set(fishVoiceCues).size).toBe(fishVoiceCues.length)
    expect(isFishVoiceCue('laughing')).toBe(true)
    expect(isFishVoiceCue('laughing][shouting')).toBe(false)
  })
})
