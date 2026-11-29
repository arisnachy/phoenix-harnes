/**
 * Boundary for the existing Kira/Agent Teams runtime. No model or tool runner
 * is created here. Only a trusted, explicitly scoped runtime may be injected.
 * This adapter is disabled unless a deployment supplies that implementation.
 */
import { createHash } from 'node:crypto'

export function createServerAgentBridge({domain,admission,runtime}) {
  if(!domain||!admission||runtime?.scopeMode!=='project-only'||
    typeof runtime.estimate!=='function'||typeof runtime.runTurn!=='function') throw new Error('scoped runtime required')
  const jobs=new Map()
  function authorize(session,projectId){
    try{domain.authorizeProject(session,projectId,true);return true}catch{return false}
  }
  function jobId(projectId,source){return createHash('sha256').update(JSON.stringify([projectId,source])).digest('hex')}
  return Object.freeze({
    submit(session,projectId,sourceSequence){
      const initial=domain.agentContext(session,projectId,sourceSequence)
      const id=jobId(projectId,sourceSequence)
      if(jobs.has(id))return {id,status:'accepted'}
      if(jobs.size>=64)throw new Error('agent queue full')
      const cost=runtime.estimate({projectId,contextBytes:Buffer.byteLength(JSON.stringify(initial))})
      const controller=new AbortController()
      const promise=admission.submit({
        id,userId:initial.requester.id,projectId,cost,signal:controller.signal,
        authorize:()=>authorize(session,projectId),
        execute:async signal=>{
          const scope=domain.agentContext(session,projectId,sourceSequence)
          // Runtime receives only scoped data, not the bearer session or domain object.
          const result=await runtime.runTurn(scope,{signal,requestId:id})
          if(signal.aborted||!authorize(session,projectId))throw new Error('access revoked')
          if(!Array.isArray(result)||result.length<1||result.length>16)throw new Error('invalid runtime result')
          const ids=new Set()
          for(const row of result){
            if(typeof row?.eventId!=='string'||!row.eventId||row.eventId.length>100||ids.has(row.eventId)||
              typeof row.agentId!=='string'||!row.agentId.trim()||row.agentId.length>128||
              typeof row.agentName!=='string'||!row.agentName.trim()||row.agentName.length>80||
              typeof row.body!=='string'||!row.body.trim()||row.body.length>64000)throw new Error('invalid runtime event')
            ids.add(row.eventId)
          }
          for(const row of result){
            if(signal.aborted||!authorize(session,projectId))throw new Error('access revoked')
            domain.appendAgentReply(session,projectId,sourceSequence,row.eventId,row.agentId,row.agentName,row.body)
          }
        },
      })
      const job={id,projectId,userId:initial.requester.id,controller,status:'accepted'}
      jobs.set(id,job)
      // Completed status is bounded, process-local; durable replies are in the domain.
      promise.then(()=>{job.status='completed'},()=>{job.status='failed'}).finally(()=>{
        // No error payload, prompts or credentials are exposed.
        const timer=setTimeout(()=>{if(jobs.get(id)===job)jobs.delete(id)},60000)
        timer.unref?.()
      })
      return {id,status:job.status}
    },
    status(session,projectId,id){
      domain.authorizeProject(session,projectId)
      const job=jobs.get(id)
      if(!job||job.projectId!==projectId)return {status:'unknown'}
      return {id,status:job.status}
    },
    cancel(session,projectId,id){
      const actor=domain.authorizeProject(session,projectId,true)
      const job=jobs.get(id)
      if(!job||job.projectId!==projectId||job.userId!==actor.id)throw new Error('access denied')
      job.controller.abort()
      return {ok:true}
    },
    revoke({userId,projectId}){
      if(!userId&&!projectId)throw new Error('scope required')
      for(const job of jobs.values())if((!userId||job.userId===userId)&&(!projectId||job.projectId===projectId))job.controller.abort()
    },
  })
}
