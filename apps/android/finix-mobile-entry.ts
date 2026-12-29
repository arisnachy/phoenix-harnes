import { mountFinix } from '../../packages/client/ui-conversation/src/client/chat/finix-stage.ts'

const poses = {
  idle:'welcome', preparing:'ready', thinking:'thinking', searching:'search', browsing:'browse', reading:'read',
  writing:'code', executing:'code', 'generating-image':'paint', verifying:'verify','running-tools':'tools',
} as const
type Activity = keyof typeof poses
let activity:Activity='idle'

const canvas=document.querySelector('canvas')
if (canvas instanceof HTMLCanvasElement) {
  try {
    mountFinix(canvas,'none',()=>({
      pose:poses[activity],
      motion:activity==='idle'?'rest':activity==='searching'||activity==='reading'||activity==='browsing'?'scan':
        activity==='writing'||activity==='executing'||activity==='generating-image'?'craft':'ponder',
    }),(visible)=>{document.body.classList.toggle('rendered',visible)})
  } catch { /* Native image remains as the fallback. */ }
}
Object.defineProperty(window,'phoenixActivity',{ value:(value:unknown)=>{
  if(typeof value==='string'&&Object.hasOwn(poses,value))activity=value as Activity
},writable:false })
