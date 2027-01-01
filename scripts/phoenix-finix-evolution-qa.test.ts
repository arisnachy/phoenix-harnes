import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@phoenix-ai/cordis'
import SessionStore, { SessionId } from '@phoenix-ai/dsh-session'
import LearningMemoryService from '../packages/session/session-learning/src/index.ts'
import { saveTableRecipe, runStoredTableRecipe, listStoredRecipes } from '../packages/core/tool-living/src/amplifier-memory.ts'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localQaOrigin, verifyInventoryRecipe, createLocalQaClient } from './phoenix-finix-evolution-qa.ts'

const requestUrl = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}
const parsedObject = (source: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(source)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected JSON object')
  return value as Record<string, unknown>
}
const requestBody = (body: RequestInit['body']): Record<string, unknown> => {
  if (typeof body !== 'string') throw Error('Expected serialized request body')
  return parsedObject(body)
}

const recipe = {
  inputs: ['objetivo', 'stock'],
  output: 'reposicion',
  expression: { op: 'max', args: [{ op: 'sub', args: [{ var: 'objetivo' }, { var: 'stock' }] }, 0] },
  fixtures: [
    { inputs: { objetivo: 10, stock: 3 }, expected: 7 },
    { inputs: { objetivo: 10, stock: 15 }, expected: 0 },
    { inputs: { objetivo: 24, stock: 24 }, expected: 0 },
  ],
}

void test('the evaluation admits only literal loopback HTTP origins', () => {
  assert.equal(localQaOrigin('http://127.0.0.1:17842/'), 'http://127.0.0.1:17842')
  assert.equal(localQaOrigin('http://[::1]:17842'), 'http://[::1]:17842')
  for (const bad of ['http://localhost:17842', 'https://example.com', 'http://10.0.0.1:17842',
    'http://127.1:17842', 'http://2130706433:17842', 'http://127.0.0.1:17842/x',
    'http://user@127.0.0.1:17842', 'http://127.0.0.1:17842/?x=1']) {
    assert.throws(() => localQaOrigin(bad))
  }
})

void test('native numeric verifier evaluates declared and independent synthetic cases', () => {
  const result = verifyInventoryRecipe({ operation: 'recipe-test', payload: recipe })
  assert.equal(result.passed, 3)
  assert.equal(result.heldOutPassed, 3)
  assert.deepEqual(result.heldOutResults, [13, 0, 4])
  assert.throws(() => verifyInventoryRecipe({ operation: 'recipe-publish', payload: recipe }))
  assert.throws(() => verifyInventoryRecipe({ operation: 'recipe-test', payload: { ...recipe, fixtures: [recipe.fixtures[0], recipe.fixtures[0], recipe.fixtures[2]] } }))
  assert.throws(() => verifyInventoryRecipe({ operation: 'recipe-test', payload: { ...recipe, fixtures: [{ inputs: { objetivo: 10, stock: 3 }, expected: 8 }, ...recipe.fixtures.slice(1)] } }))
  // Fits the three public examples, but fails independent numbers.
  assert.throws(() => verifyInventoryRecipe({ operation: 'recipe-test', payload: {
    ...recipe,
    expression: { op: 'min', args: [7, recipe.expression] },
  } }))
})

void test('selected model is discovered live and used without redirect or reasoning retention', async () => {
  const paths: string[] = []
  const client = createLocalQaClient({
    proxyOrigin: 'http://127.0.0.1:17842',
    ensureIdle: () => { paths.push('idle'); return Promise.resolve() },
    fetcher: (url, init) => {
      paths.push(requestUrl(url))
      assert.ok(init)
      assert.equal(init.redirect, 'error')
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer phoenix-local')
      if (requestUrl(url).endsWith('/phoenix-local/metadata')) return Promise.resolve(Response.json({ selectedModelId: 'strata:another-local-model' }))
      const body = requestBody(init.body)
      assert.equal(new Headers(init.headers).get('x-phoenix-local-model-id'), 'strata:another-local-model')
      assert.equal(body.model, 'phoenix-local')
      assert.equal(body.stream, false)
      assert.equal(body.max_tokens, 1024)
      return Promise.resolve(Response.json({ choices: [{ message: {
        content: 'DO NOT RETAIN',
        reasoning_content: 'DO NOT RETAIN PRIVATE TEXT',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'phoenix_amplifier', arguments: '{}' } }],
      } }] }))
    },
  })
  assert.equal(await client.selectedModel(), 'strata:another-local-model')
  const calls = await client.complete([], [], new AbortController().signal)
  assert.deepEqual(calls, [{ id: 'call_1', type: 'function', function: { name: 'phoenix_amplifier', arguments: '{}' } }])
  assert.ok(paths.includes('idle'))
  assert.ok(paths.includes('http://127.0.0.1:17842/v1/chat/completions'))
})

void test('when foreground work appears or selected model changes, no inference is sent', async () => {
  let busy = false
  let model = 'strata:first'
  let inferenceCalls = 0
  const client = createLocalQaClient({
    proxyOrigin: 'http://127.0.0.1:17842',
    ensureIdle: () => busy ? Promise.reject(Error('Foreground busy')) : Promise.resolve(),
    fetcher: (url) => {
      if (requestUrl(url).endsWith('/phoenix-local/metadata')) return Promise.resolve(Response.json({ selectedModelId: model }))
      inferenceCalls++
      return Promise.resolve(Response.json({ choices: [] }))
    },
  })
  await client.selectedModel()
  busy = true
  await assert.rejects(client.complete([], [], new AbortController().signal), /Foreground busy/)
  busy = false
  model = 'strata:second'
  await assert.rejects(client.complete([], [], new AbortController().signal), /model changed/i)
  assert.equal(inferenceCalls, 0)
})

void test('native experiment engine qualifies only an exact current receipt after cold load', async () => {
  const { runEvolutionQualification } = await import('./phoenix-finix-evolution-qa.ts')
  const base = await mkdtemp(join(tmpdir(), 'finix-evolution-test-'))
  const outcome = (includeCurrentReceipt: boolean) => {
    const seen = new Set<string>()
    return {
      selectedModel: () => Promise.resolve('test:synthetic-driver'),
      complete: (messages: readonly unknown[]) => {
        const text = JSON.stringify(messages)
        const id = text.match(/exp-[a-f0-9]{24}/)?.[0]
        const cycle = id === undefined ? 'proposal' : 'review'
        const amp = { id: 'recipe_' + cycle, type: 'function' as const, function: { name: 'phoenix_amplifier', arguments: JSON.stringify({ operation: 'recipe-test', payload: recipe }) } }
        if (!seen.has(cycle) && (cycle === 'proposal' || includeCurrentReceipt)) {
          seen.add(cycle)
          return Promise.resolve([amp])
        }
        const value = id === undefined
          ? { kind: 'proposal', title: 'Regla de reposicion', problem: 'Se necesita una comprobacion numerica reproducible.', idea: 'Verificar la formula con ejemplos sinteticos, sin acciones externas.', next: 'Ejecutar los tres ejemplos y casos independientes usando la herramienta pura.', basis: 'observed', evidenceTool: 'phoenix_amplifier' }
          : { kind: 'review', id, outcome: 'observed', observation: 'Se verificaron tres casos publicos y tres casos independientes, sin efectos externos.', evidenceTool: 'phoenix_amplifier' }
        return Promise.resolve([{ id: 'result_' + cycle, type: 'function' as const, function: { name: 'structured_output', arguments: JSON.stringify(value) } }])
      },
    }
  }
  const positive = await runEvolutionQualification({ outputParent: base, client: outcome(true) })
  assert.equal(positive.verdict, 'observed-with-real-pure-receipt')
  assert.equal(positive.sameExperiment, true)
  assert.equal(positive.cycles.length, 2)
  const reviewedCycle = positive.cycles[1]
  assert.ok(reviewedCycle)
  assert.equal(reviewedCycle.publicPassed, 3)
  assert.equal(reviewedCycle.heldOutPassed, 3)
  assert.equal(positive.ledgerCancelled, true)
  assert.equal(positive.transport, 'isolated-qa-adapter')
  const saved = parsedObject(await readFile(join(positive.outputDirectory, 'public-receipt.json'), 'utf8'))
  assert.equal(saved.verdict, positive.verdict)
  assert.ok(!JSON.stringify(saved).includes('reasoning_content'))
  const negative = await runEvolutionQualification({ outputParent: base, client: outcome(false) })
  assert.equal(negative.verdict, 'not-qualified')
  assert.equal(negative.ledgerCancelled, true)
  assert.notEqual(negative.outputDirectory, positive.outputDirectory)
})


void test('Desktop guard requires exact healthy installed revision, idle updater and no active conversation', async () => {
  const { createDesktopIdleGuard } = await import('./phoenix-finix-evolution-qa.ts')
  const dir = await mkdtemp(join(tmpdir(), 'finix-idle-guard-'))
  const runtime = 'a'.repeat(40)
  const changeUpdate = (current: string, phase: string) => writeFile(join(dir, 'phoenix-update-state.json'), JSON.stringify({ current, status: 'current', phase }))
  await writeFile(join(dir, 'phoenix-active-runtime.json'), JSON.stringify({ target: runtime, healthyAt: new Date().toISOString(), hostPid: 123 }))
  await changeUpdate(runtime, 'idle')
  let calls = 0
  let running = false
  let invalid = false
  const guard = createDesktopIdleGuard({
    stateDirectory: dir, runtime, desktopOrigin: 'http://127.0.0.1:3080',
    fetcher: (url, init) => {
      calls++
      assert.equal(requestUrl(url), 'http://127.0.0.1:3080/api/session.list')
      assert.ok(init)
      assert.equal(init.redirect, 'error')
      assert.equal(requestBody(init.body).method, 'session.list')
      return Promise.resolve(Response.json(invalid ? {} : { result: { ok: true, value: { items: [{ running }] } } }))
    },
  })
  await guard()
  assert.equal(calls, 1)
  running = true
  await assert.rejects(guard(), /Foreground/)
  running = false
  invalid = true
  await assert.rejects(guard(), /Foreground/)
  invalid = false
  await changeUpdate(runtime, 'building')
  await assert.rejects(guard(), /runtime|updater/i)
  await changeUpdate('b'.repeat(40), 'idle')
  await assert.rejects(guard(), /runtime|updater/i)
  assert.equal(calls, 3)
})


void test('a long inference yields when foreground starts after admission', async () => {
  let busy = false
  const client = createLocalQaClient({
    proxyOrigin: 'http://127.0.0.1:17842',
    ensureIdle: () => busy ? Promise.reject(Error('Foreground busy')) : Promise.resolve(),
    fetcher: (url, init) => {
      if (requestUrl(url).endsWith('/phoenix-local/metadata')) return Promise.resolve(Response.json({ selectedModelId: 'strata:mock' }))
      busy = true
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => { resolve(Response.json({ choices: [] })) }, 2200)
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(new Error('request aborted'))
        }, { once: true })
      })
    },
  })
  const at = Date.now()
  await assert.rejects(client.complete([], [], new AbortController().signal), /Foreground/)
  assert.ok(Date.now() - at < 2000)
})

void test('approved table recipes survive a real LearningMemoryService cold reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phoenix-qa-reviewed-recipe-'))
  const path = join(dir, 'memory.jsonl')
  const make = async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(LearningMemoryService, { path })
    ctx.sessions.create(SessionId('qa-recipe-synthetic'))
    await ctx.learningMemory.ready()
    return ctx
  }
  const definition = { id: 'clean-items', title: 'Synthetic clean items', kind: 'table', columns: ['item'],
    steps: [{ op: 'trim', column: 'item' }, { op: 'upper', column: 'item' }],
    fixtures: ['A','B','C'].map(item => ({ inputs: { rows: [{ item: ' ' + item }] }, expected: { rows: [{ item }] } })),
  }
  const first = await make()
  let id: string
  try {
    const result = await saveTableRecipe(JSON.stringify(definition), { memory: first.learningMemory,
      sessionId: 'qa-recipe-synthetic', eventSeq: 1, ask: { ask(input) {
        const q = input.questions[0]
        assert.ok(q)
        assert.equal(q.sensitive, true)
        assert.deepEqual(JSON.parse(q.detail), definition)
        const option = q.options[1]
        assert.ok(option)
        return Promise.resolve({ answers: [{ id: q.id, selected: [option.label] }] })
      } } })
    id = result.id
    assert.equal(result.reused, false)
    assert.equal(first.learningMemory.allCognitiveRecords().filter(row => row.subject === 'phoenix.amplifier.table-recipe.v1.' + id).length, 1)
  } finally { await first.fiber.dispose() }
  const second = await make()
  try {
    const scope = { memory: second.learningMemory, sessionId: 'qa-recipe-synthetic', eventSeq: 2 }
    assert.deepEqual(listStoredRecipes(scope).recipes, [{ id, kind: 'table', name: 'clean-items', inputs: ['item'], outputs: ['item'], fixtures: 3 }])
    assert.deepEqual(runStoredTableRecipe(id, { rows: [{ item: ' d ' }] },scope).results.rows, [{ item: 'D' }])
    assert.throws(() => runStoredTableRecipe(id, { rows: [] }, { ...scope, sessionId: 'outside-qa' }), /NOT_FOUND/)
    const record = second.learningMemory.allCognitiveRecords().find(row => row.subject === 'phoenix.amplifier.table-recipe.v1.' + id)
    assert.ok(record)
    await second.learningMemory.forgetCognitive(record.id)
    assert.deepEqual(listStoredRecipes(scope).recipes, [])
    assert.throws(() => runStoredTableRecipe(id, { rows: [] }, scope), /NOT_FOUND/)
  } finally { await second.fiber.dispose() }
})
