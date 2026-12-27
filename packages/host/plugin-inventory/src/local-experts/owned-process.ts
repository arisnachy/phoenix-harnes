import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'

interface OwnedExpertProcess { pid: number }
interface ExpertProcessOptions { cwd?: string; env?: NodeJS.ProcessEnv }

/**
 * For a single owned worker with no spawned child processes. The operation runs
 * only after spawn. Shutdown and close are awaited before its result can escape
 * the existing GPU lease. No output, arguments or model data are logged here.
 */
export async function withOwnedExpertProcess<T>(
  executable: string, args: readonly string[], options: ExpertProcessOptions,
  signal: AbortSignal, timeoutMs: number,
  operation: (child: OwnedExpertProcess, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted()
  if (!isAbsolute(executable) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 3_600_000) {
    throw Error('expert-invalid-process-config')
  }
  const controller = new AbortController()
  const child = spawn(executable, [...args], {
    ...options, shell: false, windowsHide: true, stdio: 'ignore',
  })
  const closed = new Promise<void>((resolve) => { child.once('close', () => { resolve() }) })
  const started = new Promise<number>((resolve,reject) => {
    child.once('spawn', () => {
      if (child.pid === undefined) reject(Error('expert-process-no-pid'))
      else resolve(child.pid)
    })
    child.once('error', () => { reject(Error('expert-process-start-failed')) })
  })
  const abort = (): void => { controller.abort(signal.reason) }
  const timer = setTimeout(() => { controller.abort(Error('expert-process-timeout')) }, timeoutMs)
  signal.addEventListener('abort',abort,{ once:true })
  if (signal.aborted) abort()
  let rejectAbort: ((reason: unknown) => void) | undefined
  const aborted = new Promise<never>((_resolve,reject) => { rejectAbort=reject })
  const rejectOnAbort = (): void => { rejectAbort?.(controller.signal.reason) }
  controller.signal.addEventListener('abort',rejectOnAbort,{ once:true })
  if (controller.signal.aborted) rejectOnAbort()
  void closed.then(() => { controller.abort(Error('expert-process-exited')) })
  try {
    const pid = await Promise.race([started,aborted])
    controller.signal.throwIfAborted()
    const value = await Promise.race([operation({ pid },controller.signal),aborted])
    controller.signal.throwIfAborted()
    if (child.exitCode !== null || child.signalCode !== null) throw Error('expert-process-exited')
    return value
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort',abort)
    controller.signal.removeEventListener('abort',rejectOnAbort)
    controller.abort(Error('expert-process-settled'))
    if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) child.kill('SIGKILL')
    // On spawn errors Node still emits the close event. Never release the lease before it.
    await closed
  }
}

/** A single native CLI worker, awaited through close for success, cancellation or failure. */
export async function runOwnedExpertCommand(
  executable:string,args:readonly string[],options:ExpertProcessOptions,signal:AbortSignal,timeoutMs:number,
):Promise<void> {
  signal.throwIfAborted()
  if(!isAbsolute(executable)||!Number.isSafeInteger(timeoutMs)||timeoutMs<=0||timeoutMs>3_600_000) throw Error('expert-invalid-process-config')
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(executable,[...args],{ ...options,shell:false,windowsHide:true,stdio:'ignore' })
    let failure:unknown
    const stop=(error:unknown):void=>{
      failure??=error
      if(child.pid!==undefined&&child.exitCode===null&&child.signalCode===null) child.kill('SIGKILL')
    }
    const abort=():void=>{stop(signal.reason)}
    const timer=setTimeout(()=>{stop(Error('expert-process-timeout'))},timeoutMs)
    signal.addEventListener('abort',abort,{ once:true })
    child.once('error',()=>{failure??=Error('expert-process-start-failed')})
    child.once('close',(code)=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      if(failure!==undefined) reject(failure)
      else if(code!==0) reject(Error('expert-process-failed'))
      else resolve()
    })
    if(signal.aborted) abort()
  })
}
