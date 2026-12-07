import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fetchEspnScoreboardWithFallback} from '../src/espn-nfl-weekly.ts'
test('recovers exact NFL event using ESPN weekly fallback',async()=>{
  const calls=[]
  const result=await fetchEspnScoreboardWithFallback('football','nfl','20261110',
    async uri=>{calls.push(uri);return{events:uri.includes('&week=')?
      [{id:'401999001',date:'2026-11-11T01:00:00Z'}]:[]}},'401999001')
  assert.equal(result.events.length,1)
  assert.ok(calls.some(uri=>uri.includes('seasontype=2&week=')))
  assert.ok(calls.some(uri=>uri.includes('&season=2026&limit=100')))
})
test('rejects wrong NFL day and wrong ID',async()=>{
  const result=await fetchEspnScoreboardWithFallback('football','nfl','20261110',
    async uri=>({events:uri.includes('&week=')?
      [{id:'999',date:'2026-11-15T18:00:00Z'}]:[]}), '401999001')
  assert.deepEqual(result.events,[])
})
test('does not query NBA weeks',async()=>{
  const calls=[]
  await fetchEspnScoreboardWithFallback('basketball','nba','20261110',
    async uri=>{calls.push(uri);return{events:[]}})
  assert.equal(calls.length,1)
})

test('wraps a non-Error daily rejection without attempting NBA weekly fallback', async () => {
  const cause = { status: 503 }
  let calls = 0
  await assert.rejects(fetchEspnScoreboardWithFallback('basketball', 'nba', '20261110', async () => {
    calls++
    return Promise.reject(cause)
  }), error => error instanceof Error && error.cause === cause)
  assert.equal(calls, 1)
})

test('preserves the daily Error if all bounded NFL weeks fail to recover', async () => {
  const cause = new Error('daily fixture unavailable')
  let calls = 0
  await assert.rejects(fetchEspnScoreboardWithFallback('football', 'nfl', '20261110', async (uri) => {
    calls++
    if (uri.includes('dates=')) throw cause
    return { events: [] }
  }), error => error === cause)
  assert.ok(calls > 1)
  assert.ok(calls <= 6)
})
