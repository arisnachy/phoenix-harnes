/**
 * Process-local admission control for the existing Orion/Kira runtime adapter.
 * This is not a model router and must never dispatch unrestricted Host tools.
 * Resource estimates must be supplied by the trusted runtime, not browsers.
 */
const dimensions = ['cpu', 'ramMiB', 'vramMiB']
const valid = (x, min = 0) => Number.isSafeInteger(x) && x >= min
function resources(value) {
  if (!value || dimensions.some(key => !valid(value[key]))) throw new Error('invalid resource vector')
  return Object.fromEntries(dimensions.map(key => [key, value[key]]))
}

export function createServerAdmission({
  capacity, maxRunning = 2, maxPerUser = 1, maxPerProject = 1, maxPending = 64, maxPendingPerUser = 8,
} = {}) {
  let budget = resources(capacity)
  if ([maxRunning,maxPerUser,maxPerProject,maxPending,maxPendingPerUser].some(x => !valid(x,1))) throw new Error('invalid admission limits')
  const running = new Map(), queues = new Map(), order = []
  let closed = false, scheduled = false
  const pendingCount = () => [...queues.values()].reduce((sum,q) => sum + q.length,0)
  const count = (field,id) => [...running.values()].filter(job => job[field] === id).length
  const used = () => Object.fromEntries(dimensions.map(key => [key,[...running.values()].reduce((sum,job)=>sum+job.cost[key],0)]))
  const fits = cost => dimensions.every(key => cost[key] <= budget[key])
  const available = cost => { const current=used(); return dimensions.every(key => cost[key] <= budget[key]-current[key]) }
  function settle(job, error, value) {
    if(job.done) return
    job.done = true
    job.signal?.removeEventListener('abort',job.cancel)
    if(error) job.reject(error)
    else job.resolve(value)
  }
  function removeUser(userId) {
    queues.delete(userId)
    const i=order.indexOf(userId)
    if(i>=0) order.splice(i,1)
  }
  function cancel(job) {
    job.controller.abort()
    if (running.has(job.id)) return // do not release resources until actual execution settles
    const q=queues.get(job.userId)
    if(q) {
      const i=q.indexOf(job)
      if(i>=0) q.splice(i,1)
      if(!q.length) removeUser(job.userId)
    }
    settle(job,new Error('cancelled'))
    kick()
  }
  function kick() {
    if(scheduled || closed) return
    scheduled=true
    queueMicrotask(() => { scheduled=false; drain() })
  }
  function drain() {
    if(closed) return
    while(running.size<maxRunning && order.length) {
      let admitted=false
      const turns=order.length
      for(let i=0;i<turns;i++) {
        const userId=order.shift(), q=queues.get(userId)
        if(!q?.length) continue
        const job=q[0]
        if(!fits(job.cost)) {
          q.shift(); settle(job,new Error('resource capacity changed'))
          if(q.length) order.push(userId); else queues.delete(userId)
          admitted=true; break
        }
        if(count('userId',userId)>=maxPerUser || count('projectId',job.projectId)>=maxPerProject || !available(job.cost)) {
          order.push(userId); continue
        }
        q.shift()
        if(q.length) order.push(userId); else queues.delete(userId)
        running.set(job.id,job)
        // Recheck live authorization immediately before dispatch, and before accepting the result.
        Promise.resolve().then(async () => {
          if(job.controller.signal.aborted || !await job.authorize()) throw new Error('access revoked')
          if(job.controller.signal.aborted) throw new Error('cancelled')
          const result=await job.execute(job.controller.signal)
          if(job.controller.signal.aborted || !await job.authorize()) throw new Error('access revoked')
          return result
        }).then(value=>settle(job,null,value),error=>settle(job,error)).finally(()=>{
          running.delete(job.id); kick()
        })
        admitted=true; break
      }
      if(!admitted) break
    }
  }
  return Object.freeze({
    submit({id,userId,projectId,cost,authorize,execute,signal}) {
      if(closed) return Promise.reject(new Error('admission closed'))
      if(![id,userId,projectId].every(x=>typeof x==='string' && x.length>0 && x.length<=128) ||
         typeof authorize!=='function' || typeof execute!=='function') return Promise.reject(new Error('invalid job'))
      let requested
      try { requested=resources(cost) } catch(e) { return Promise.reject(e) }
      if(!fits(requested)) return Promise.reject(new Error('insufficient resource capacity'))
      if(signal?.aborted) return Promise.reject(new Error('cancelled'))
      if(running.has(id) || [...queues.values()].some(q=>q.some(j=>j.id===id))) return Promise.reject(new Error('duplicate job'))
      if(pendingCount()>=maxPending || (queues.get(userId)?.length??0)>=maxPendingPerUser) return Promise.reject(new Error('queue full'))
      return new Promise((resolve,reject)=>{
        const job={id,userId,projectId,cost:requested,authorize,execute,signal,resolve,reject,controller:new AbortController(),done:false}
        job.cancel=()=>cancel(job)
        if(!queues.has(userId)){queues.set(userId,[]);order.push(userId)}
        queues.get(userId).push(job)
        signal?.addEventListener('abort',job.cancel,{once:true})
        kick()
      })
    },
    setCapacity(value){budget=resources(value);kick()},
    cancelScope({userId,projectId}) {
      if(!userId && !projectId) throw new Error('scope required')
      for(const job of [...running.values(),...[...queues.values()].flat()]) {
        if((!userId||job.userId===userId)&&(!projectId||job.projectId===projectId)) cancel(job)
      }
    },
    snapshot(){return {capacity:{...budget},used:used(),running:running.size,pending:pendingCount()}},
    close(){closed=true;for(const job of [...running.values(),...[...queues.values()].flat()]) cancel(job)},
  })
}
