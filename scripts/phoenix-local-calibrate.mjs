import { mkdir, open, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { benchmarkLocal, localEndpoint } from './phoenix-local-benchmark.mjs'

/** Persist only numeric synthetic metrics, never request or response content. */
export async function calibrateLocal({baseURL,model,apiKey,root=join(homedir(),'.phoenix','local-calibration'),probe=benchmarkLocal}) {
  const endpoint=localEndpoint(baseURL)
  const result=await probe({baseURL:endpoint,model,apiKey})
  const record={schema:1,observedAt:new Date().toISOString(),model,endpoint,
    toolRoundTrip:result.toolRoundTrip===true,
    samples:result.samples.map(s=>({elapsedMs:s.elapsedMs,outputTokens:s.outputTokens,
      endToEndTokensPerSecond:s.endToEndTokensPerSecond,visibleText:s.visibleText===true}))}
  const key=createHash('sha256').update(JSON.stringify([endpoint,model])).digest('hex')
  await mkdir(root,{recursive:true,mode:0o700})
  const file=join(root,key+'.json')
  const temp=join(root,randomUUID()+'.tmp')
  try {
    const handle=await open(temp,'wx',0o600)
    try { await handle.writeFile(JSON.stringify(record,null,2)+'\n') } finally { await handle.close() }
    await rename(temp,file)
  } finally { await rm(temp,{force:true}) }
  return {file,record}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [baseURL,model]=process.argv.slice(2)
  try { console.log(JSON.stringify(await calibrateLocal({baseURL,model,apiKey:process.env.PHOENIX_LOCAL_BENCHMARK_KEY}),null,2)) }
  catch(error){console.error(error instanceof Error?error.message:'Calibration failed');process.exitCode=1}
}
