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
    const leaked = '<phoenix_cognitive_execution> {"valor_maximo": 40, "dictamen": "Flujo muy óptimo hoy", "extra": 1}'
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

describe('strict contract requires explicit output constraints', () => {
  it.each(['sin número', 'sin más', 'sin año', 'sin narración', 'sin mencionar', 'without a number'])(
    'does not infer a forbidden letter from %s',
    clause => expect(parseStrictOutputConstraints('Responde en texto ' + clause + '.')).toBeUndefined(),
  )

  it.each([
    'No devuelve un JSON.',
    'No devuelvas un JSON, responde en texto.',
    'Explica la frase "devuelve un JSON".',
    'Analiza la expresión “responde en JSON” sin más.',
    'La cita «exactamente 12 palabras» es un ejemplo.',
    'Describe el ejemplo "sin a ni e".',
  ])('does not turn negated or quoted requirements into contracts: %s', (request) => {
    expect(parseStrictOutputConstraints(request)).toBeUndefined()
  })

  it('enforces a maximum as a ceiling, not an exact count', () => {
    const rules = parseStrictOutputConstraints('Explica en un máximo de 200 palabras.')!
    expect(rules.exactWordCount).toBeUndefined()
    expect(verifyStrictOutputPayload('Kira responde.', rules).ok).toBe(true)
    const tooLong = verifyStrictOutputPayload(Array(201).fill('texto').join(' '), rules)
    expect(tooLong.violations.map(v => v.code)).toContain('WORD_COUNT_MISMATCH')
    expect(tooLong.microRetryPrompt).not.toMatch(/JSON/i)
  })

  it('allows ordinary name and technical references but catches genuine private control markup', () => {
    const rules = parseStrictOutputConstraints('Responde exactamente 4 palabras.')!
    expect(verifyStrictOutputPayload('Kira revisa el scratchpad', rules).ok).toBe(true)
    expect(verifyStrictOutputPayload('<phoenix_cognitive_execution> privado </phoenix_cognitive_execution>', rules)
      .violations.map(v => v.code)).toContain('INTERNAL_SCRATCHPAD_LEAK')
  })

  it('preserves genuine positive constraints and their lexical boundaries', () => {
    const rules = parseStrictOutputConstraints('Devuelve un JSON con "dictamen". El campo "dictamen" de exactamente 2 palabras sin las letras a ni e.')!
    expect(rules.jsonOnly).toBe(true)
    expect(rules.exactWordCount).toBe(2)
    expect(rules.forbiddenLetters).toEqual(['a', 'e'])
    expect(verifyStrictOutputPayload('{"dictamen":"Flujo óptimo"}', rules).ok).toBe(true)
    expect(verifyStrictOutputPayload('{"dictamen":"Plan óptimo"}', rules).ok).toBe(false)
  })
})

it('does not treat code examples or quoted values as response instructions or schema keys', () => {
  const tick = String.fromCharCode(96)
  expect(parseStrictOutputConstraints('Explica ' + tick + 'devuelve un JSON' + tick)).toBeUndefined()
  const rules = parseStrictOutputConstraints('Devuelve solo JSON con "nombre" y "mensaje". Usa "Kira" como nombre.')!
  expect(rules.expectedKeys).toEqual(['nombre', 'mensaje'])
  expect(verifyStrictOutputPayload('{"nombre":"Kira","mensaje":"Hola"}', rules).ok).toBe(true)
})

it('respects lower bounds and quoted literal letters', () => {
  const rules = parseStrictOutputConstraints('Escribe al menos 2 palabras sin la letra "a".')!
  expect(rules.exactWordCount).toBeUndefined()
  expect(rules.forbiddenLetters).toEqual(['a'])
  expect(verifyStrictOutputPayload('Flujo óptimo', rules).ok).toBe(true)
  expect(verifyStrictOutputPayload('Flujo', rules).ok).toBe(false)
  expect(verifyStrictOutputPayload('Flujo claro', rules).ok).toBe(false)
})
