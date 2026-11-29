#!/usr/bin/env node
import {createServer} from 'node:http'
import {freemem,totalmem} from 'node:os'
import {readFile} from 'node:fs/promises'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {pathToFileURL} from 'node:url'
import {localEndpoint} from './phoenix-local-benchmark.mjs'

const GiB=1024**3
const keys={strata:'STRATA_LOCAL_API_KEY',localai:'LOCALAI_LOCAL_API_KEY',argodrive:'ARGODRIVE_LOCAL_API_KEY'}
const MAX_BODY=16*1024*1024
const error=(res,status,message)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify({error:{message,type:'phoenix_external_local'}}))}
export function createExternalLocalGateway(config,{env=process.env,fetcher=fetch,free=freemem,total=totalmem}={}){
  const gatewayKey=env.PHOENIX_EXTERNAL_LOCAL_KEY
  if(typeof gatewayKey!=='string'||gatewayKey.length<16)throw Error('Set PHOENIX_EXTERNAL_LOCAL_KEY (at least 16 characters)')
  if(!Array.isArray(config?.models)||!config.models.length)throw Error('Configure explicit model routes')
  const routes=new Map()
  const port=config.port??17843
  if(!Number.isSafeInteger(port)||port<1024||port>65535)throw Error('Invalid gateway port')
  for(const m of config.models){
    if(!m||!Object.hasOwn(keys,m.engine)||typeof m.model!=='string'||!m.model.trim()
      ||typeof m.id!=='string'||!m.id.startsWith(m.engine+'/')||routes.has(m.id)
      ||!Number.isSafeInteger(m.contextWindow)||m.contextWindow<1024
      ||!Number.isSafeInteger(m.maxTokens)||m.maxTokens<1||m.maxTokens>=m.contextWindow
      ||!Number.isFinite(m.minFreeRamGiB)||m.minFreeRamGiB<0)throw Error('Invalid model route or verified limits')
    const endpoint=localEndpoint(m.baseURL)
    if(Number(new URL(endpoint).port||80)===port)throw Error('Gateway cannot route to itself')
    routes.set(m.id,{...m,endpoint,key:env[keys[m.engine]]})
  }
  let active=false
  const server=createServer(async(req,res)=>{
    if(req.headers.authorization!=='Bearer '+gatewayKey)return error(res,401,'Local gateway authorization required')
    if(req.method==='GET'&&req.url==='/v1/models'){
      res.writeHead(200,{'content-type':'application/json'})
      return res.end(JSON.stringify({object:'list',data:[...routes.values()].map(m=>({id:m.id,object:'model',owned_by:m.engine}))}))
    }
    if(req.method!=='POST'||req.url!=='/v1/chat/completions')return error(res,404,'Unsupported local route')
    if(active)return error(res,429,'Another external local inference is active; retry explicitly later')
    active=true
    const controller=new AbortController()
    const onClose=()=>controller.abort()
    res.once('close',onClose)
    try{
      const chunks=[];let bytes=0
      for await(const chunk of req){
        bytes+=chunk.length
        if(bytes>MAX_BODY){error(res,413,'Request exceeds 16 MiB');return}
        chunks.push(chunk)
      }
      let body
      try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{return error(res,400,'Invalid JSON')}
      if(!body||typeof body!=='object'||Array.isArray(body)||!Array.isArray(body.messages))return error(res,400,'Expected chat messages')
      const route=routes.get(body.model)
      if(!route)return error(res,404,'Unknown local model alias')
      const available=free(),capacity=total()
      if(!Number.isFinite(available)||!Number.isFinite(capacity)||available<Math.max(2*GiB,capacity*.08,route.minFreeRamGiB*GiB))
        return error(res,503,'Insufficient free host RAM for configured model')
      const requested=body.max_tokens??body.max_completion_tokens??route.maxTokens
      if(!Number.isSafeInteger(requested)||requested<1)return error(res,400,'Invalid output budget')
      const payload={...body,model:route.model,max_tokens:Math.min(requested,route.maxTokens)}
      delete payload.max_completion_tokens
      const upstream=await fetcher(route.endpoint+'/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15*60_000)]),
        headers:{'content-type':'application/json',...(route.key?{authorization:'Bearer '+route.key}:{})},
        body:JSON.stringify(payload)
      })
      res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'application/json'})
      if(upstream.body)await pipeline(Readable.fromWeb(upstream.body),res,{signal:controller.signal})
      else res.end()
    }catch{
      if(!res.headersSent&&!res.destroyed)error(res,502,'External local inference failed; no automatic replay')
      else if(!res.destroyed)res.destroy()
    }finally{
      res.off('close',onClose)
      active=false
    }
  })
  server.requestTimeout=30_000
  return {server,port}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const config=JSON.parse(await readFile(process.argv[2],'utf8'))
    const {server,port}=createExternalLocalGateway(config)
    server.listen(port,'127.0.0.1',()=>console.log('PHOENIX external local gateway listening on 127.0.0.1:'+port))
  }catch(err){console.error(err instanceof Error?err.message:'Gateway failed');process.exitCode=1}
}
