import { describe, expect, it } from 'vitest'
import {
  parseStrictOutputConstraints,
  sanitizeStrictJsonOutput,
  verifyStrictOutputPayload,
} from '../src/strict-output-postcheck.ts'
import { renderAdaptiveCognitiveGuidance } from '../src/adaptive-cognitive-guidance.ts'

describe('strict-output-postcheck & deterministic solver guidance', () => {
  it('catches forbidden vowel in "Plan" and generates targeted single-field micro-retry', () => {
    const prompt = 'Responde solo JSON con "valor_maximo", "firma_numerica" y "dictamen". '
      + 'El campo "dictamen" debe tener exactamente 12 palabras sin a/á ni e/é.'
    const constraints = parseStrictOutputConstraints(prompt)
    expect(constraints).toBeDefined()
    expect(constraints?.exactWordCount).toBe(12)
    expect(constraints?.forbiddenLetters).toEqual(['a', 'e'])

    const badOutput = JSON.stringify({
      valor_maximo: 40,
      firma_numerica: 1184,
      dictamen: 'Plan muy sólido con flujo óptimo sin líos ni fallos hoy mismo.',
    })
    const check = verifyStrictOutputPayload(badOutput, constraints!)
    expect(check.ok).toBe(false)
    expect(check.violations.map(v => v.code)).toEqual(['FORBIDDEN_LETTER'])
    expect(check.microRetryPrompt).toContain("la palabra 'Plan' contiene 'a'")
    expect(check.microRetryPrompt).toContain("reescribe únicamente el campo 'dictamen'")
  })

  it('catches word count mismatch and scratchpad/agent metadata leaks', () => {
    const constraints = parseStrictOutputConstraints(
      'Devuelve solo JSON con "valor_maximo" y "dictamen" de exactamente 4 palabras sin a ni e.',
    )!
    const leaked = 'Kira dice: {"valor_maximo": 40, "dictamen": "Flujo muy óptimo hoy", "extra": 1}'
    const check = verifyStrictOutputPayload(leaked, constraints)
    expect(check.ok).toBe(false)
    expect(check.violations.map(v => v.code)).toContain('INTERNAL_SCRATCHPAD_LEAK')
    expect(check.violations.map(v => v.code)).toContain('EXTRA_TEXT_OUTSIDE_JSON')
  })

  it('passes valid output and sanitizes strictly to requested keys', () => {
    const constraints = parseStrictOutputConstraints(
      'Solo JSON con "valor_maximo" y "dictamen" de exactamente 4 palabras sin a ni e.',
    )!
    const valid = JSON.stringify({
      valor_maximo: 40,
      dictamen: 'Flujo muy sólido hoy',
    })
    const check = verifyStrictOutputPayload(valid, constraints)
    expect(check.ok).toBe(true)
    expect(check.sanitizedJson).toBe(valid)
    expect(sanitizeStrictJsonOutput('{"valor_maximo":40,"dictamen":"Ok","leak":"gpt-6-luna"}', ['valor_maximo', 'dictamen']))
      .toBe('{"valor_maximo":40,"dictamen":"Ok"}')
  })

  it('injects deterministic solver directive for optimization/CSP/checksum prompts', () => {
    const guide = renderAdaptiveCognitiveGuidance({
      incomingUserText: 'Resuelve este problema de optimización con restricciones y calcula firma_numerica y valor_maximo.',
    }, false)
    expect(guide).toContain('DETERMINISTIC_SOLVER')
  })
})

it('requires raw JSON for common Spanish object requests',()=>{
  const rules=parseStrictOutputConstraints('Devuelve solo un objeto JSON con las claves producto y prueba.')
  expect(rules?.jsonOnly).toBe(true)
  expect(verifyStrictOutputPayload('{"producto":391,"prueba":391}',rules!).ok).toBe(true)
  expect(verifyStrictOutputPayload('{"producto":391} Nota: listo',rules!).ok).toBe(false)
})

it('distinguishes file serialization from the requested chat format', () => {
  const task = 'Guarda solo un objeto JSON con la clave total en resultado.json.'
  expect(parseStrictOutputConstraints(task + ' Dime el total.')).toBeUndefined()
  expect(parseStrictOutputConstraints('Save only JSON to result.json. Report the total.')).toBeUndefined()
  expect(parseStrictOutputConstraints(task + ' Responde solo en JSON.')?.jsonOnly).toBe(true)
})
