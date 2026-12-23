import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

/** Official documentation is licensed separately. PHOENIX distributes only the pin,
 * not MiniMax's Documentation. The user installs the files locally in an authorized territory. */
export const H3_OFFICIAL_SKILL_COMMIT='199b7d0e1fd95e7b3eafa8c15eca692534142427'
export const H3_OFFICIAL_SKILL_FILES={
  'SKILL.md':{ size:2623,sha:'a7000443588ca3f145e3b3fd8900f14e0325dc460bd811268fac89a9dc8e56d0' },
  'references/base-en.txt':{ size:15773,sha:'2cfebc096a6e08370f288d468d90b60f7f9bcb938f94bf090816e910e48e75fc' },
  'references/ref-en.txt':{ size:23553,sha:'1e574f356716ad55612247ffb7bbccbcdb484ad96599d63c7dca1af186b1fab7' },
} as const

export type OfficialH3Mode='ref2va'|'base'
export type OfficialH3SkillResult=
  | { status:'verified';skill:string;guide:string }
  | { status:'not-configured'|'invalid' }

export function readOfficialH3PromptSkill(mode:OfficialH3Mode,
  env:Readonly<Record<string,string|undefined>>=process.env,home=homedir()):OfficialH3SkillResult{
  const explicit=env.PHOENIX_H3_OFFICIAL_SKILL_DIR?.trim()
  const root=explicit||join(env.PHOENIX_HOME?.trim()?resolve(env.PHOENIX_HOME.trim()):join(home,'.phoenix'),'skills','h3-prompt-writing')
  if(!isAbsolute(root))return { status:'invalid' }
  if(!existsSync(root))return { status:explicit?'invalid':'not-configured' }
  try{
    const contents=new Map<string,string>()
    for(const [name,proof] of Object.entries(H3_OFFICIAL_SKILL_FILES)){
      const path=join(root,name),info=lstatSync(path)
      if(!info.isFile()||info.isSymbolicLink()||info.size!==proof.size)return { status:'invalid' }
      const bytes=readFileSync(path)
      if(bytes.length!==proof.size||createHash('sha256').update(bytes).digest('hex')!==proof.sha)return { status:'invalid' }
      contents.set(name,bytes.toString('utf8'))
    }
    const skill=contents.get('SKILL.md'),guide=contents.get(mode==='ref2va'?'references/ref-en.txt':'references/base-en.txt')
    return skill&&guide?{ status:'verified',skill,guide }:{ status:'invalid' }
  }catch{return { status:'invalid' }}
}

/** Enforce the opted-in official guide at dispatch, never silently generate without it. */
export function assertOfficialH3PromptSkill(result:OfficialH3SkillResult,required:boolean):void{
  if(result.status==='invalid'||(required&&result.status!=='verified'))
    throw Error('La skill oficial h3-prompt-writing local completa no está verificada. Instálala desde la revisión fijada en PHOENIX; no se inició un render.')
}
