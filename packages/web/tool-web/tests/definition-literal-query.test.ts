import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planResearch } from '../src/research.ts'

void test('Definition research plans preserve exclusions, alternatives and other clauses verbatim', () => {
  for (const query of ['significado de RD en geografia; no pais', 'significado de RD en geografia? no pais',
    'significado de RD en geografia sin paises', 'what does RD mean in geography except countries',
    'significado de RD en geografia, pero no en paises', 'significado de RD en geografia -pais',
    'significado de RD en geografia. medicina', 'significado de RD en geografia o medicina',
    'what does RD mean in geography unless country',
    'Busca vuelos a Madrid y dime qué significa RD en geografía', 'quién fue Juan y significado de RD en geografía',
    'significado de RD en geografía - pais', 'significado de RD en geografía menos paises',
    'significado de RD en geografía ni paises', 'significado de RD en geografía además busca vuelos',
    'what does RD mean in geography then find flights']) {
    const plan = planResearch(query)
    assert.deepEqual(plan.queries, [query])
    assert.equal(plan.totalBatches, 1)
    assert.throws(() => planResearch(query, undefined, 1), /batch 0/)
  }
})
