#!/usr/bin/env node
import {pathToFileURL} from 'node:url'
import {localEndpoint,benchmarkLocal} from './phoenix-local-benchmark.mjs'

const providers={
  strata:{id:'strata-local',name:'Strata Local',credential:'STRATA_LOCAL_API_KEY'},
  localai:{id:'localai-local',name:'LocalAI Local',credential:'LOCALAI_LOCAL_API_KEY'},
  argodrive:{id:'argodrive-local',name:'Argodrive Local',credential:'ARGODRIVE_LOCAL_API_KEY'},
  unified:{id:'unified-local',name:'PHOENIX External Local',credential:'PHOENIX_EXTERNAL_LOCAL_KEY'},
}

/** Discover installed models and build a validated existing pi-ai provider profile. */
export async function prepareLocalProfile({engine,baseURL,model,contextWindow,maxTokens,env=process.env,fetcher=fetch,probe=benchmarkLocal}) {
  if (!Object.hasOwn(providers,engine)) throw new Error('Engine must be strata, localai, argodrive or unified')
  const provider=providers[engine]
  const endpoint=localEndpoint(baseURL)
  const apiKey=env[provider.credential]
  const response=await fetcher(endpoint+'/models',{
    headers:apiKey?{authorization:'Bearer '+apiKey}:{},
    redirect:'error',signal:AbortSignal.timeout(15000),
  })
  if (!response.ok) throw new Error('Model discovery HTTP '+response.status)
  const raw=await response.json()
  const models=[...new Set((Array.isArray(raw.data)?raw.data:[]).map(item=>item?.id).filter(id=>typeof id==='string'&&id.length>0))]
  if (!model) return {engine,endpoint,models,profile:null}
  if (!models.includes(model)) throw new Error('Exact model ID is absent from local discovery')
  if (!Number.isSafeInteger(contextWindow)||contextWindow<1024||!Number.isSafeInteger(maxTokens)||maxTokens<1||maxTokens>=contextWindow)
    throw new Error('Specify verified effective context and output limits')
  const evidence=await probe({baseURL:endpoint,model,apiKey,fetcher})
  if (!evidence.toolRoundTrip||!evidence.samples?.length||!evidence.samples.every(sample=>sample.visibleText))
    throw new Error('Model failed text or tool round-trip; no agent profile generated')
  return {engine,endpoint,models,evidence,profile:{providers:{[provider.id]:{
    displayName:provider.name,api:'openai-completions',baseURL:endpoint,
    apiKeyEnv:provider.credential,streamIdleTimeoutMs:480000,
    models:[{id:model,contextWindow,maxTokens}],
  }}}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [engine,baseURL,model,context,max]=process.argv.slice(2)
  try {
    console.log(JSON.stringify(await prepareLocalProfile({engine,baseURL,model,contextWindow:Number(context),maxTokens:Number(max)}),null,2))
  } catch(error){console.error(error instanceof Error?error.message:'Local profile failed');process.exitCode=1}
}
