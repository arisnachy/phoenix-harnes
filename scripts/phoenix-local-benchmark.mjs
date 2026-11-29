#!/usr/bin/env node
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'

/** Only literal loopback addresses are accepted; redirects are forbidden. */
export function localEndpoint(input) {
  const url = new URL(input)
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw new Error('Use a literal loopback HTTP /v1 endpoint')
  if (!/^\/v1\/?$/.test(url.pathname)) throw new Error('Endpoint must end in /v1')
  return url.href.replace(/\/$/, '')
}

export async function benchmarkLocal({baseURL, model, apiKey, fetcher = fetch}) {
  const base = localEndpoint(baseURL)
  if (typeof model !== 'string' || !model.trim()) throw new Error('An exact installed model ID is required')
  const headers = {'content-type':'application/json', ...(apiKey ? {authorization:'Bearer '+apiKey} : {})}
  const request = async body => {
    const started = performance.now()
    const response = await fetcher(base+'/chat/completions', {
      method:'POST', headers, redirect:'error', signal:AbortSignal.timeout(180000),
      body:JSON.stringify({model, temperature:0, max_tokens:128, ...body}),
    })
    if (!response.ok) throw new Error('Local inference HTTP '+response.status)
    const data = await response.json()
    const elapsedMs = performance.now()-started
    return {data, elapsedMs:Math.round(elapsedMs)}
  }
  const messages = [{role:'user',content:'Write a concise paragraph explaining why the sky appears blue.'}]
  const results = []
  for (let i=0;i<2;i++) {
    const {data, elapsedMs} = await request({messages})
    const count = data.usage?.completion_tokens
    results.push({elapsedMs, outputTokens:Number.isFinite(count)?count:null,
      endToEndTokensPerSecond:Number.isFinite(count)&&elapsedMs>0?Math.round(count*10000/elapsedMs)/10:null,
      visibleText:typeof data.choices?.[0]?.message?.content==='string'&&data.choices[0].message.content.trim().length>0})
  }
  const tool = {type:'function',function:{name:'phoenix_probe',description:'Return a synthetic test result',parameters:{type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}}}
  let toolRoundTrip = false
  try {
    const first = await request({messages:[{role:'user',content:'Call phoenix_probe with value 7. Do not answer until its result arrives.'}],tools:[tool]})
    const message = first.data.choices?.[0]?.message
    const call = message?.tool_calls?.[0]
    if (call?.id && call.function?.name==='phoenix_probe' && JSON.parse(call.function.arguments).value===7) {
      // No actual host tool or side effect is executed.
      const follow = await request({messages:[{role:'user',content:'Call phoenix_probe with value 7. Do not answer until its result arrives.'},
        {role:'assistant',content:message.content??null,tool_calls:[call]},
        {role:'tool',tool_call_id:call.id,content:'PHOENIX_PROBE_731'}],tools:[tool]})
      toolRoundTrip = String(follow.data.choices?.[0]?.message?.content??'').includes('PHOENIX_PROBE_731')
    }
  } catch { /* incompatible tool transport is a failed probe */ }
  return {model, endpoint:base, synthetic:true, samples:results, toolRoundTrip,
    metricNote:'End-to-end tokens/s includes prefill and transport; not a GPU generation-only measurement.'}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [baseURL,model]=process.argv.slice(2)
  try {
    console.log(JSON.stringify(await benchmarkLocal({baseURL,model,apiKey:process.env.PHOENIX_LOCAL_BENCHMARK_KEY}),null,2))
  } catch (error) { console.error(error instanceof Error?error.message:'Local benchmark failed'); process.exitCode=1 }
}
