import { randomBytes } from 'node:crypto'
import { readdir, realpath } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { windowsStrataListeners } from '../local-model/strata-duplicate-recovery.ts'
import { expertCatalog, verifyExpertAsset } from './registry.ts'
import { withOwnedExpertProcess } from './owned-process.ts'
import type { ExpertId } from './contracts.ts'

type MedGemmaId = Extract<ExpertId,'medgemma-fast'|'medgemma-image'>
type MedGemmaPaths = { executable: string; model: string; projector: string }
type ImageInput = { mime:'image/png'|'image/jpeg'; bytes:Buffer }
type MedGemmaInput = { question:string; images?:readonly ImageInput[] }
type MedGemmaResult = { text:string; medicalUse:'research-support-only' }

const runtimeRevision='ggml-org/llama.cpp@b13726'
const runtimeDir='llama-b13726-cuda12.4'
// Extracted file identities from the two publisher-SHA256-verified release archives.
const files = [
  ['ggml-cuda.dll',798257152,'7cb0b81054385d7c573cfb191342ac715483e3a775beb55fa988f33bd525e9f4'],
  ['ggml-cpu-cannonlake.dll',1784832,'2f3f31e5c48ea8af01be1cc5b228a7e439c3c88dd2ae12284b86bffb6992656b'],
  ['ggml-rpc-server.exe',121344,'6192336be1e08839478182ba82de45673b97bd1c3ccdd78e07cb93823de2f80b'],
  ['ggml-cpu-zen4.dll',1772032,'2334866ca0a3b52776e57acf768207ab19bc7163a8f46b2f1dc3f042cd12cf3c'],
  ['llama-qwen2vl-cli.exe',27648,'d1f62ec036cef0105bd9e4799502772da3f4d1c522cf1e89499613fe2a953bee'],
  ['ggml-cpu-ivybridge.dll',1421824,'c3461019238f84f8870288de7d8f3a0c782021999bd7db1fc973b3afbc143773'],
  ['ggml-base.dll',892416,'0f41f0900f4e533f5de46c40c223bb0548decdc7ada17988060c9b46e92ca09b'],
  ['mtmd.dll',3519488,'a313fc8c2eb849ab59643c4d4088b1f1c4177305462204c0c427935e058707fe'],
  ['ggml-cpu-icelake.dll',1762816,'836ac5fb85e2a25eb1c327a947a4339c7a570a84b095796e96efa03fde689cbe'],
  ['ggml-cpu-cooperlake.dll',1761280,'f690f82343d92b8d8eb8df1b97aa948d1a15113ddd043d59bd10cad469c7f510'],
  ['llama-server.exe',10240,'8d27c11baa9a019bfee5de6e4599e8844013e57167b939f8ed91934c7c146aef'],
  ['llama-completion-impl.dll',143360,'278f6f74d5906910821fb92005d9b7ba117a2140c07a0ed3f442ad7b81d042df'],
  ['llama-bench.exe',9728,'915b89f778ee12312f51e3aed8ecf9bbb2c39ec814b1df50963eb2758e4d9526'],
  ['ggml-cpu-haswell.dll',1555968,'faabc1b2b7a98e7f83a29b40ce07137fe7752a891779388f3bbdcfe4d7c53157'],
  ['llama-mtmd-debug.exe',57856,'7f771a85bcd8572a87e64f5a7d9b54832267a9f8d9b58dca33ee89cf74ee0bac'],
  ['llama-llava-cli.exe',27648,'d1f62ec036cef0105bd9e4799502772da3f4d1c522cf1e89499613fe2a953bee'],
  ['libomp.dll',856064,'1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40'],
  ['ggml.dll',78848,'b32afccb5d964c9f475324fa361619b35f48186cc7190bb961e8a9b632f533a9'],
  ['LICENSE-LLVM-OpenMP',19741,'fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4'],
  ['llama-fit-params.exe',10240,'0db2207dfa01d4f295d12cde8d9ba7d644c214e8c00260f6c8dc2ec3afa3fe3d'],
  ['llama-minicpmv-cli.exe',27648,'d1f62ec036cef0105bd9e4799502772da3f4d1c522cf1e89499613fe2a953bee'],
  ['llama-gguf-split.exe',61952,'502a6d834b2114db86f532612a80b79d4f29f40804a5808a356f6f4200601ef0'],
  ['ggml-cpu-piledriver.dll',1417216,'18b22dfe8255956f9cab9ebd5b4390b4e16903f4104995d93148dcd02a95a8c8'],
  ['llama-tts.exe',50176,'73e346c32330dcd8051e2a739d1024016fddb0185c83c12ec793c55e076f2830'],
  ['llama-batched-bench.exe',10240,'1ae264d8072871b8157e8518037e53798b2a4dc764bc4a5a2f1fdad4c8020984'],
  ['llama-perplexity-impl.dll',199168,'9a7ca7af52a878e4ef73ecc9dbc02b298540032ca65e240c0f3b6f6100b50841'],
  ['ggml-rpc.dll',253952,'f8b5aba2239be417f3504fd0c39c75400e405fc12a0365a088d625aa3ae9833f'],
  ['llama-quantize-impl.dll',175104,'4e0bba568195e3c3a0fdd45743cee5776c4eef150bf01f34086b10f7426a3ba8'],
  ['llama-tokenize.exe',60928,'412a463a20adb174519a52a42fcede5028e5c8afdb87ced5349d334f8e77100e'],
  ['llama-mtmd-cli.exe',99840,'defbaf2fb0dde3e87e2ea436a7308d590c3d27b01235b55e3cc3611e32d9b769'],
  ['llama-quantize.exe',10240,'eaf51dec059dba55a9f1f55b903e08bd797b376fd7655ed39d42a30d7f7ebae6'],
  ['llama-batched-bench-impl.dll',63488,'7063e85612dd0852b3399b0c11426f26c002149c4253dd42ff6bbb404539cc40'],
  ['llama-bench-impl.dll',409088,'926f74771b64a22c486cecf6e195416e6a03a7f9a09b9b96750d24f9aee34da4'],
  ['ggml-cpu-x64.dll',1003520,'4684afe03e61bd422490818399eb6c9a213b66dcfc74ea20ae30f39280d0e796'],
  ['llama.dll',4723200,'5effdf3a4640962c7bc43c80664a32aea8c86ff47213ee627b9f27cade2d2a56'],
  ['ggml-cpu-skylakex.dll',1776128,'d0db2d3f34e3510171722756bdc0c9257ef2b095bb21bc4e256245cb6fcebac5'],
  ['llama-server-impl.dll',10701312,'9f49bef74c1169f6b0ea32e10f8566521fbd23a2d52fec4d95427b645d09d334'],
  ['llama.exe',3539456,'381e37c79a5116bf46f0d7f46645a41d653007ea90f650a1b4b93c51c77e4f3b'],
  ['ggml-cpu-sse42.dll',1015808,'4b374660f6b2782e4266007760f0a86db3c732636a27ffba22c8a2527849a8f9'],
  ['llama-cli-impl.dll',3443712,'07b033e28aaaec50d837f570ba672aee91bcc5c7b442098647572c7a6e3584d5'],
  ['ggml-cpu-alderlake.dll',1547264,'33bdd926a3db6046880291378607ecf6fb936094ba9d84ff3bf245e0997426aa'],
  ['llama-common.dll',8960000,'1ad071a56b2c580f5fc5632d18f305df82c0b7d7b33bb714d4e5119bfb9fa089'],
  ['llama-cli.exe',9728,'050816f9ed3da05a39fc9b1010fb776187d7d087a5078b79f0fb7e93e98d6519'],
  ['ggml-cpu-sandybridge.dll',1393664,'979cc29b48451c3b2cb5b29868724a6aea8ccf917e3a2b6e166cf100b8f06a4e'],
  ['ggml-cpu-sapphirerapids.dll',2041344,'2189d34806cda75ec5529a10f19e24ff85bd2d5b5c2f969a4005800dfbda5f8d'],
  ['llama-results.exe',48640,'1fa9e082039991a4e814ea5da11f7343feb6032724afc7aea3d6048653f6c105'],
  ['llama-connect.exe',11804160,'b3d08d4e2fdc4e27722903bf7716c47b2caad6fa9790d211f172acaf0055a82b'],
  ['llama-perplexity.exe',10240,'05ebebf764a205b8c2317b2df152bcd80c9e9557f14e5d16bf8c7ec155453521'],
  ['llama-imatrix.exe',339456,'b46e21d09b0aa3600781cf90c33177a455107fca039b2ac85aa2b57c5ce4cbc8'],
  ['llama-fit-params-impl.dll',49152,'49a5b6d61587d9a661061de1abf7a2c9340e4f003a003f712fc7c19aea070925'],
  ['llama-completion.exe',10240,'28fcae2e035f647ee15b07b39343bdb67ebaaa1d82a2e64bdd5a3737e68cbf8b'],
  ['llama-gemma3-cli.exe',27648,'d1f62ec036cef0105bd9e4799502772da3f4d1c522cf1e89499613fe2a953bee'],
  ['ggml-cpu-cascadelake.dll',1752576,'6179671f70d6e57abdbabaa45f54a0086af48a8f86af5375ebd77497a043e4c2'],
  ['cublas64_12.dll',100033536,'e40202fe4223c1cd2d2dce7beec59e1ed61c7801bd827309183be9b50e358f4c'],
  ['cublasLt64_12.dll',473551360,'2a896460bef60ed57ef32b0875812f355a6984e671d638bb632f5e8c1d7a831f'],
  ['cudart64_12.dll',553984,'d28e42265da7462162a54da6b7a99ea4fa2caf8139d862bb500db875d0b32dfc'],
] as const

function within(root:string,path:string):boolean {
  const r=relative(root,path)
  return r!=='' && r!=='..' && !r.startsWith('..'+sep) && !isAbsolute(r)
}

export async function verifyLlamaExpertRuntime(root:string,signal:AbortSignal):Promise<string> {
  if (process.platform!=='win32') throw Error('medgemma-runtime-windows-only')
  const base=await realpath(root)
  const runtime=await realpath(join(base,'runtime',runtimeDir))
  const bin=await realpath(join(runtime,'bin'))
  if(!within(base,runtime)||!within(runtime,bin)) throw Error('medgemma-runtime-path-invalid')
  const present=await readdir(bin)
  const allowed=new Set<string>([...files.map(f=>f[0]),'installed-runtime.json'])
  if(present.some(f=>!allowed.has(f))) throw Error('medgemma-runtime-unexpected-file')
  for(const [file,bytes,sha256] of files) {
    const asset={ directory:'bin',file,bytes,sha256,revision:runtimeRevision,provenance:'local-sha256' as const }
    if((await verifyExpertAsset(runtime,asset,signal)).status!=='verified') throw Error('medgemma-runtime-integrity')
  }
  return join(bin,'llama-server.exe')
}
export async function verifyMedGemmaRuntime(root:string,id:MedGemmaId,signal:AbortSignal):Promise<MedGemmaPaths> {
  const base=await realpath(root)
  const executable=await verifyLlamaExpertRuntime(root,signal)
  const spec=expertCatalog.find(s=>s.id===id)
  if(!spec) throw Error('medgemma-invalid-profile')
  for(const asset of spec.assets) {
    if((await verifyExpertAsset(base,asset,signal)).status!=='verified') throw Error('medgemma-weight-integrity')
  }
  const weights=spec.assets.find(a=>a.file!=='mmproj-F16.gguf')
  const projector=spec.assets.find(a=>a.file==='mmproj-F16.gguf')
  if(!weights||!projector) throw Error('medgemma-weight-integrity')
  return { executable,model:join(base,weights.directory,weights.file),projector:join(base,projector.directory,projector.file) }
}

/** Qualification profiles: preserve the chosen weights; no silent downgrade. */
export function buildMedGemmaArgs(id:MedGemmaId,paths:MedGemmaPaths,port:number,key:string):string[] {
  if(!Number.isSafeInteger(port)||port<1024||port>65535||!key||!/^[A-Za-z0-9_-]+$/.test(key)) throw Error('medgemma-invalid-server-config')
  if(id!=='medgemma-fast'&&id!=='medgemma-image') throw Error('medgemma-invalid-profile')
  return [
    '--model',paths.model,'--mmproj',paths.projector,'--alias','phoenix-'+id,
    '--host','127.0.0.1','--port',String(port),'--api-key',key,
    '--offline','--no-webui','--no-ui-mcp-proxy','--no-slots','--log-disable',
    '--parallel','1','--ctx-size','8192','--threads','8','--no-context-shift',
    '--gpu-layers','999','--cache-type-k','q8_0','--cache-type-v','q8_0','--flash-attn','auto',
    ...(id==='medgemma-image'?['--cpu-moe']:[]),
  ]
}

type MessageContent=string|Array<{ type:'text';text:string }|{ type:'image_url';image_url:{ url:string } }>
function imageValid(image:ImageInput):boolean {
  if(!Buffer.isBuffer(image.bytes)||image.bytes.length<8||image.bytes.length>12*1024**2) return false
  if(image.mime==='image/png') return image.bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
  if(image.mime==='image/jpeg') return image.bytes[0]===255&&image.bytes[1]===216&&image.bytes[2]===255
  return false
}
export function buildMedGemmaRequest(id:MedGemmaId,locale:string,input:MedGemmaInput) {
  if(typeof input.question!=='string'||!input.question.trim()||input.question.length>24000) throw Error('medgemma-invalid-question')
  if(!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale)) throw Error('medgemma-invalid-locale')
  const images=input.images??[]
  if(images.length>4||images.some(i=>!imageValid(i))||images.reduce((n,i)=>n+i.bytes.length,0)>24*1024**2) throw Error('medgemma-invalid-image')
  const parts:MessageContent=images.length===0?input.question:[{ type:'text',text:input.question },...images.map(i=>({
    type:'image_url' as const,image_url:{ url:'data:'+i.mime+';base64,'+i.bytes.toString('base64') },
  }))]
  const system='Responde en '+locale+'. Apoyo preliminar de investigación, no diagnóstico definitivo ni decisión terapéutica; requiere revisión profesional. '
    +'No inventes hallazgos, mediciones o datos ausentes. Distingue observación, incertidumbre y limitaciones.'
  const messages:{ role:'system'|'user';content:MessageContent }[]=[{ role:'system',content:system },{ role:'user',content:parts }]
  return { model:'phoenix-'+id,messages,stream:false,max_tokens:2048,temperature:0.15 }
}
const record=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)
export function parseMedGemmaReply(body:unknown):MedGemmaResult {
  const choice=record(body)&&Array.isArray(body['choices'])?body['choices'][0] as unknown:undefined
  const content=record(choice)&&choice['finish_reason']==='stop'&&record(choice['message'])?choice['message']['content']:undefined
  if(typeof content!=='string'||!content.trim()||/<\/?(?:think|analysis)>/i.test(content)) throw Error('medgemma-invalid-response')
  return { text:content.trim(),medicalUse:'research-support-only' }
}

export async function allocatePort():Promise<number> {
  return await new Promise((resolve,reject)=>{
    const server=createServer()
    server.once('error',reject)
    server.listen(0,'127.0.0.1',()=>{
      const a=server.address()
      if(!a||typeof a==='string') {server.close();reject(Error('medgemma-port-unavailable'));return}
      server.close((e)=>{if(e) reject(e);else resolve(a.port)})
    })
  })
}
type LocalReply={ status:number;body:string }
/** Only literal loopback; no HTTP proxy, redirects, request logging or external URL. */
export async function localJson(port:number,path:'/health'|'/v1/chat/completions'|'/props'|'/completion',signal:AbortSignal,key?:string,body?:unknown):Promise<LocalReply> {
  const data=body===undefined?undefined:JSON.stringify(body)
  return await new Promise((resolve,reject)=>{
    const req=request({ hostname:'127.0.0.1',port,path,method:data===undefined?'GET':'POST',agent:false,signal,
      headers:{ ...(key?{ authorization:'Bearer '+key }:{}), ...(data===undefined?{}:{ 'content-type':'application/json','content-length':Buffer.byteLength(data) }) },
    },(res)=>{
      let bytes=0
      const chunks:Buffer[]=[]
      res.on('data',(x:Buffer)=>{
        bytes+=x.length
        if(bytes>1024**2){res.destroy(Error('medgemma-response-too-large'));return}
        chunks.push(x)
      })
      res.on('error',reject)
      res.on('end',()=>{resolve({ status:res.statusCode??0,body:Buffer.concat(chunks).toString('utf8') })})
    })
    req.on('error',reject)
    req.end(data)
  })
}
export async function ownsListener(pid:number,port:number,exe:string):Promise<boolean> {
  const listeners=await windowsStrataListeners([pid])
  const expected=(await realpath(exe)).toLowerCase()
  return listeners.some(l=>l.pid===pid&&l.port===port&&l.executable.toLowerCase()===expected)
}

/** Do not send the second (authorized user) request until the fixed fixture
 * returns a complete, independently validated result in the same server. */
export async function runMedGemmaSequence(
  bodies:readonly ReturnType<typeof buildMedGemmaRequest>[],
  send:(body:ReturnType<typeof buildMedGemmaRequest>)=>Promise<unknown>,
  checkFirst:(result:MedGemmaResult)=>void,
  signal:AbortSignal,
):Promise<MedGemmaResult[]> {
  if(bodies.length<1||bodies.length>2)throw Error('medgemma-invalid-sequence')
  const results:MedGemmaResult[]=[]
  for(const body of bodies){
    signal.throwIfAborted()
    const result=parseMedGemmaReply(await send(body))
    if(results.length===0&&bodies.length===2)checkFirst(result)
    signal.throwIfAborted()
    results.push(result)
  }
  return results
}

/** One authenticated, owned native server, with independent messages for each
 * request. Call only within the Host-owned verified GPU lease. */
export async function runMedGemmaLocalBatch(
  id:MedGemmaId,paths:MedGemmaPaths,inputs:readonly { locale:string;input:MedGemmaInput }[],
  checkFirst:(result:MedGemmaResult)=>void,signal:AbortSignal,
):Promise<MedGemmaResult[]> {
  if(process.platform!=='win32') throw Error('medgemma-runtime-windows-only')
  if(inputs.length<1||inputs.length>2)throw Error('medgemma-invalid-sequence')
  const bodies=inputs.map(({ locale,input })=>buildMedGemmaRequest(id,locale,input))
  const port=await allocatePort()
  const key=randomBytes(32).toString('hex')
  const args=buildMedGemmaArgs(id,paths,port,key)
  const env:NodeJS.ProcessEnv={ SystemRoot:process.env.SystemRoot,PATH:dirname(paths.executable),LLAMA_ARG_OFFLINE:'1',HF_HUB_OFFLINE:'1' }
  return await withOwnedExpertProcess(paths.executable,args,{ cwd:dirname(paths.executable),env },signal,600_000,async(child,jobSignal)=>{
    const deadline=Date.now()+240_000
    while(Date.now()<deadline) {
      jobSignal.throwIfAborted()
      if(await ownsListener(child.pid,port,paths.executable)) {
        const health=await localJson(port,'/health',jobSignal,key).catch(()=>undefined)
        if(health?.status===200) break
      }
      await sleep(1000,undefined,{ signal:jobSignal })
    }
    if(Date.now()>=deadline||!await ownsListener(child.pid,port,paths.executable)) throw Error('medgemma-owned-server-not-ready')
    // Confirm server authentication before transmitting any input.
    if((await localJson(port,'/v1/chat/completions',jobSignal,undefined,{})).status!==401) throw Error('medgemma-auth-not-enforced')
    return await runMedGemmaSequence(bodies,async (body)=>{
      if(!await ownsListener(child.pid,port,paths.executable)) throw Error('medgemma-listener-changed')
      const reply=await localJson(port,'/v1/chat/completions',jobSignal,key,body)
      if(reply.status!==200) throw Error('medgemma-inference-failed')
      return JSON.parse(reply.body) as unknown
    },checkFirst,jobSignal)
  })
}

export async function runMedGemmaLocal(
  id:MedGemmaId,paths:MedGemmaPaths,locale:string,input:MedGemmaInput,signal:AbortSignal,
):Promise<MedGemmaResult> {
  const [result]=await runMedGemmaLocalBatch(id,paths,[{ locale,input }],()=>{},signal)
  if(!result)throw Error('medgemma-invalid-response')
  return result
}
