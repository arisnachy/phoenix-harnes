import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

type RenderClass = 'base-silent' | 'base-speaker' | 'continuation-silent' | 'continuation-speaker'

export function nikoRenderClass(continuation: boolean, speaking: boolean): RenderClass {
  return continuation ? (speaking ? 'continuation-speaker' : 'continuation-silent') : (speaking ? 'base-speaker' : 'base-silent')
}

function valid(seconds: unknown): seconds is number {
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds <= 7200
}

/** Keep wall times from comparable worker completions, never guessed timings. */
export function createNikoTiming(root: string, profile: string) {
  if (!/^[a-f0-9]{64}$/u.test(profile)) throw Error('Perfil de tiempos inválido.')
  const directory = join(root, 'niko-timing-v1')
  const slots = 8
  const file=(kind:RenderClass,slot:number)=>join(directory,profile+'-'+kind+'-'+slot+'.json')
  return {
    async record(kind:RenderClass,attempt:string,seconds:unknown) {
      if (!valid(seconds) || !/^[a-f0-9-]{36}$/u.test(attempt)) return
      const slot=Number.parseInt(attempt.slice(-8),16)%slots
      if (!Number.isInteger(slot)) return
      const dest=file(kind,slot), temp=dest+'.'+randomUUID()+'.tmp'
      try {
        await mkdir(directory,{ recursive:true })
        await writeFile(temp,JSON.stringify(seconds),{ flag:'wx' })
        await rename(temp,dest)
      } catch { /* Timing failure must not disrupt production. */ }
      finally { await rm(temp,{ force:true }).catch(()=>{}) }
    },
    async estimate(remaining:readonly RenderClass[]) {
      const means=new Map<RenderClass,number>()
      let samples=0
      for(const kind of new Set(remaining)){
        const values:number[]=[]
        for(let slot=0;slot<slots;slot++){
          try {
            const value:unknown=JSON.parse(await readFile(file(kind,slot),'utf8'))
            if(valid(value)) values.push(value)
          } catch { /* A missing measurement does not imply a duration. */ }
        }
        if(!values.length)return undefined
        means.set(kind,values.reduce((sum,value)=>sum+value,0)/values.length)
        samples+=values.length
      }
      const activeSeconds=remaining[0] && means.get(remaining[0])
      return activeSeconds?{ activeSeconds,samples,
        renderSeconds:remaining.reduce((sum,kind)=>sum+(means.get(kind)??0),0) }:undefined
    },
  }
}
