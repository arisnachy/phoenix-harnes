import { expect, it } from 'vitest'
import { taskSimilarity, TASK_RELEVANCE_THRESHOLD } from '../src/task-context.ts'

it('does not recall unrelated attempts based on generic Spanish question words', () => {
  expect(taskSimilarity('Hola, ¿cómo te llamas?', 'hola puedes navegar a listin diario')).toBe(0)
  expect(taskSimilarity('¿Cuánto es 37 por 6?', 'por favor navega a un diario')).toBe(0)
  expect(taskSimilarity('Hola, revisa Listin Diario', 'hola puedes navegar a listin diario')).toBeGreaterThan(TASK_RELEVANCE_THRESHOLD)
  expect(taskSimilarity('¿Cuánto es 23 más 12?', '¿Cuánto consume el ordenador?')).toBeLessThan(TASK_RELEVANCE_THRESHOLD)
  expect(taskSimilarity('¿Cuánto consume el ordenador?', 'medir consumo del ordenador')).toBeGreaterThan(TASK_RELEVANCE_THRESHOLD)
})

it('does not use an output format as evidence of a prior task', () => {
  expect(taskSimilarity('¿Cuánto es 17 × 6? Solo el número.', 'quiero que solo entres en una página')).toBe(0)
  expect(taskSimilarity('Reply with only the number.', 'Find only the matching PDF')).toBe(0)
  expect(taskSimilarity('Consulta el número de factura', 'revisa número de factura')).toBeGreaterThan(TASK_RELEVANCE_THRESHOLD)
})
