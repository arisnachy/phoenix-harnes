import { delimiter, dirname, isAbsolute, join } from 'node:path'

/** Narrow view of the existing SubprocessRuntime service; no second process-tree manager. */
export interface ExpertTreeSpawner {
  spawn(spec:{
    argv:readonly string[]
    cwd:string
    stdio:{ stdin:{ data:string };stdout:{ maxBytes:number };stderr:{ maxBytes:number } }
    graceMs:number
    signal:AbortSignal
    env:NodeJS.ProcessEnv
  }):{ done:Promise<{ exitCode:number|null }>;terminate():void;waitForExit(signal?:AbortSignal):Promise<boolean> }
}
type WorkerJob={ python:string;script:string;cwd:string;root:string;input:Record<string,unknown>;timeoutMs:number;cpuOnly?:boolean }

/** The local expert worker is never a raw shell command. None of the process'
 * diagnostic output is returned. A successful process is not a successful artifact.
 */
export async function runExpertTree(spawner:ExpertTreeSpawner,job:WorkerJob,signal:AbortSignal):Promise<void> {
  signal.throwIfAborted()
  if(![job.python,job.script,job.cwd,job.root].every(isAbsolute)
    ||!Number.isSafeInteger(job.timeoutMs)||job.timeoutMs<1||job.timeoutMs>3_600_000) throw Error('expert-invalid-worker-config')
  const data=JSON.stringify(job.input)
  if(data.length>8192) throw Error('expert-invalid-worker-request')
  const deadline=AbortSignal.timeout(job.timeoutMs)
  const scope=AbortSignal.any([signal,deadline])
  // The service merges onto its scrubbed parent; explicit tombstones also
  // remove inherited proxies, python paths and remote inference configuration.
  const env:NodeJS.ProcessEnv=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  const windows=process.env.SystemRoot??'C:\\Windows'
  const temp=join(job.root,'temp')
  Object.assign(env,{ SystemRoot:windows,WINDIR:windows,
    PATH:[dirname(job.python),join(windows,'System32')].join(delimiter),
    TEMP:temp,TMP:temp,HOME:temp,USERPROFILE:temp,MPLCONFIGDIR:join(temp,'mpl'),
    PHOENIX_EXPERT_ROOT:job.root,CUDA_VISIBLE_DEVICES:job.cpuOnly?'-1':'0',HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',
    TORCH_FORCE_WEIGHTS_ONLY_LOAD:'1',PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'2' })
  const handle=spawner.spawn({ argv:[job.python,job.script],cwd:job.cwd,
    stdio:{ stdin:{ data },stdout:{ maxBytes:1024 },stderr:{ maxBytes:1024 } },
    graceMs:1000,signal:scope,env })
  try{
    const outcome=await handle.done
    signal.throwIfAborted()
    if(deadline.aborted) throw Error('expert-worker-timeout')
    if(outcome.exitCode!==0) throw Error('expert-worker-failed')
  }catch(error){
    signal.throwIfAborted()
    if(deadline.aborted) throw Error('expert-worker-timeout')
    if(error instanceof Error&&error.message==='expert-worker-failed') throw error
    throw Error('expert-worker-failed')
  }finally{
    handle.terminate()
    if(!await handle.waitForExit()) throw Error('expert-worker-tree-not-settled')
  }
}
