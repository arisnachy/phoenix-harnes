import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Synthesize } from './speaker.ts'

function spokenParts(text:string) {
  const clean=text.replace(/```[\s\S]*?```/gu,'').replace(/[*#_<>{}\[\]]/gu,' ').replace(/\s+/gu,' ').trim()
  const parts:string[]=[]
  for(const sentence of clean.match(/[^.!?]+[.!?]?/gu)??[clean]){
    let rest=sentence.trim()
    while(rest.length>200){
      let cut=rest.lastIndexOf(' ',200)
      if(cut<1)cut=200
      parts.push(rest.slice(0,cut));rest=rest.slice(cut).trim()
    }
    if(rest)parts.push(rest)
  }
  if(!parts.length||parts.length>24)throw Error('Speech text unavailable')
  return parts.map(text=>({ kind:'speak',text }))
}

/** Explicit locally configured Fish daemon. Returns its audio instead of using Desktop speakers. */
export function localFish(executable:string,args:readonly string[],timeoutMs=90000):Synthesize{
  return async function*(text,signal){
    signal.throwIfAborted()
    const parts=spokenParts(text)
    const id=randomUUID()
    const child=spawn(executable,[...args],{ windowsHide:true,stdio:['pipe','pipe','ignore'],shell:false })
    let buffer='',ready=false,seq=0,ended=false,complete=false,aborted=false
    const close=()=>{
      if(!child.stdin.destroyed)child.stdin.end(JSON.stringify({ type:'cancel',id })+'\n'+JSON.stringify({ type:'shutdown' })+'\n')
      const kill=setTimeout(()=>{if(child.exitCode===null)child.kill()},1500);kill.unref()
    }
    const interrupt=()=>{aborted=true;close()}
    child.on('error',interrupt)
    child.stdin.on('error',()=>{})
    signal.addEventListener('abort',interrupt,{ once:true })
    const timer=setTimeout(interrupt,timeoutMs);timer.unref()
    try{
      child.stdout.setEncoding('utf8')
      for await(const chunk of child.stdout){
        if(aborted||signal.aborted)throw Error('Voice cancelled')
        buffer+=String(chunk)
        if(buffer.length>524288)throw Error('Voice frame overflow')
        for(;;){
          const end=buffer.indexOf('\n');if(end<0)break
          const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
          if(line.length>32768)throw Error('Voice frame overflow')
          const value=JSON.parse(line)
          if(value.type==='ready'&&!ready){
            ready=true;child.stdin.write(JSON.stringify({ type:'speak',id,language:'es',parts })+'\n');continue
          }
          if(!ready||value.id!==id)throw Error('Voice frame mismatch')
          if(value.type==='done'){if(!seq||!ended)throw Error('Voice incomplete');complete=true;return}
          if(value.type!=='audio'||value.sequence!==seq++||typeof value.wav!=='string'||typeof value.endPart!=='boolean')throw Error('Voice output rejected')
          const wav=Buffer.from(value.wav,'base64')
          if(wav.length<1||wav.length>12288||wav.toString('base64')!==value.wav)throw Error('Voice output rejected')
          ended=value.endPart
          yield { wav,endPart:ended }
        }
      }
      if(!complete)throw Error('Voice incomplete')
    }finally{clearTimeout(timer);signal.removeEventListener('abort',interrupt);close()}
  }
}
