#!/usr/bin/env node
/**
 * Native Godot Agent bridge. Run via PHOENIX's authorized shell, not an
 * unrestricted host subprocess. No auto-install, shell interpolation or
 * arbitrary CLI arguments. The workspace contains the user's authored game.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const exec = promisify(execFile)
const configPath = join(homedir(), '.dsh', 'game-studio-runtime.json')
const pause = ms => new Promise(done => setTimeout(done, ms))
const maxPngBytes = 8 * 1024 * 1024
export function resolveGameProject(workspace, project) {
  if (!workspace || !project) throw new Error('workspace and project required')
  const root = realpathSync(workspace)
  const target = realpathSync(resolve(root, project))
  const child = relative(root, target)
  if (child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) throw new Error('Godot project must remain inside workspace')
  const manifest = join(target, 'project.godot')
  if (!existsSync(manifest) || lstatSync(manifest).isSymbolicLink() || !statSync(manifest).isFile()) throw new Error('Missing project.godot')
  return target
}
/** Limit only a new QA runtime; never rewrite the authored project or an existing override.
 * Godot loads override.cfg before startup. Keep it until ready, then remove our exact temporary file.
 */
export function prepareNativeQaFrameBudget(project) {
  const root = realpathSync(project)
  const manifest = join(root, 'project.godot')
  if (lstatSync(manifest).isSymbolicLink() || !statSync(manifest).isFile()) throw Error('Invalid Godot project manifest')
  const override = join(root, 'override.cfg')
  const preserve = (mode, maxFps = null) => ({mode,maxFps,release:()=>{}})
  if (existsSync(override)) return preserve('existing-override')
  const application = readFileSync(manifest,'utf8').split(/^\s*\[application\]\s*$/mu)[1]?.split(/^\s*\[/mu)[0] ?? ''
  const configured = Number(/^\s*run\/max_fps\s*=\s*(\d+)\s*$/mu.exec(application)?.[1] ?? 0)
  if (Number.isSafeInteger(configured) && configured > 0) return preserve('authored',configured)
  const content = '; PHOENIX native QA only ' + randomBytes(16).toString('hex') + '\n[application]\nrun/max_fps=60\n'
  try { writeFileSync(override,content,{flag:'wx'}) }
  catch(error) {
    if (error?.code === 'EEXIST') return preserve('existing-override')
    throw error
  }
  return {mode:'temporary-qa',maxFps:60,release:()=>{
    // Do not remove an override replaced or edited while the process started.
    try {
      if (lstatSync(override).isFile() && !lstatSync(override).isSymbolicLink()
        && readFileSync(override,'utf8') === content) unlinkSync(override)
    } catch(error) { if (error?.code !== 'ENOENT') throw error }
  }}
}

function buildInputSequence(holds) {
  if (!Array.isArray(holds) || holds.length < 1 || holds.length > 24) throw new Error('Use 1-24 timed InputMap actions')
  const events = [], ranges = new Map()
  for (const hold of holds) {
    if (!hold || typeof hold !== 'object' || Array.isArray(hold)
      || Object.keys(hold).some(key => !['action','start','frames','route'].includes(key))
      || typeof hold.action !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(hold.action)
      || !Number.isInteger(hold.start) || hold.start < 0
      || !Number.isInteger(hold.frames) || hold.frames < 1 || hold.start + hold.frames > 599
      || (hold.route !== undefined && hold.route !== 'state' && hold.route !== 'event')) {
      throw new Error('Invalid timed InputMap action; use action, start, frames and optional route, within 0-599 physics frames')
    }
    const end = hold.start + hold.frames
    const prior = ranges.get(hold.action) ?? []
    if (prior.some(([start, finish]) => hold.start <= finish && end >= start)) throw new Error('Overlapping or adjacent holds of the same action')
    prior.push([hold.start, end])
    ranges.set(hold.action, prior)
    const event = {type:'action', action:hold.action}
    const route = hold.route === 'event' ? {as_event:true} : {}
    events.push({...event,physics_frame:hold.start,...route}, {...event,physics_frame:end,release:true,...route})
  }
  events.sort((a,b) => a.physics_frame - b.physics_frame || Number(b.release === true) - Number(a.release === true))
  return ['input','sequence','--events',JSON.stringify(events)]
}

export function buildGdaOperation(op, params = {}) {
  switch (op) {
    case 'validate': return ['script', 'validate', '--all']
    case 'scene': {
      const scene = params.scene
      if (typeof scene !== 'string' || !/^res:\/\/(?:[A-Za-z0-9_. -]+\/)*[A-Za-z0-9_. -]+\.tscn$/u.test(scene) || scene.includes('..')) {
        throw new Error('Use a local res:// scene file')
      }
      return ['scene', 'validate', scene]
    }
    case 'start': return ['daemon', 'start', '--windowed']
    case 'ready': return ['daemon', 'wait-ready', '--timeout', '40']
    case 'status': return ['daemon', 'status']
    case 'stop': return ['daemon', 'stop']
    case 'tree': return ['game', 'tree', '--max-depth', '4']
    case 'perf': return ['perf', 'monitors', '--frames', '60', '--monitor', 'fps', '--monitor', 'draw_calls', '--summary']
    case 'errors': return ['diag', 'errors', '--limit', '20']
    case 'input': {
      if (params.actions !== undefined) {
        if (params.action !== undefined || params.key !== undefined || params.frames !== undefined || params.route !== undefined) throw new Error('Choose timed actions or one action/key, not both')
        return buildInputSequence(params.actions)
      }
      if (!Number.isInteger(params.frames) || params.frames < 1 || params.frames > 120) throw new Error('hold frames must be 1-120')
      const action=typeof params.action==='string', key=typeof params.key==='string'
      if(action===key)throw Error('Specify exactly one InputMap action or physical key')
      if(params.route!==undefined&&params.route!=='state'&&params.route!=='event')throw Error('Input route must be state or event')
      if(key){
        if(!/^[A-Za-z0-9][A-Za-z0-9 ]{0,31}$/u.test(params.key)||params.route==='state')throw Error('Invalid Godot key or route')
        return ['input','tap','--key',params.key,'--hold-frames',String(params.frames)]
      }
      if(!/^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(params.action))throw Error('Invalid Godot InputMap action')
      return ['input','tap','--action',params.action,'--hold-frames',String(params.frames),...(params.route==='event'?['--as-event']:[])]
    }
    default: throw new Error('Unsupported GDA operation: ' + op)
  }
}
export function assertGdaResult(op, result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) throw new Error('GDA returned invalid JSON')
  if (result.error) throw new Error('GDA failure: ' + String(result.error.code ?? result.error.message ?? 'unknown'))
  if (['validate','scene'].includes(op) && result.valid !== true) throw new Error('GDA validation failed: ' + JSON.stringify(result).slice(0,4000))
  if (op === 'ready' && result.clean_start !== true) throw new Error('GDA startup did not pass: ' + JSON.stringify(result).slice(0,4000))
  return result
}
function configuredRuntime() {
  let file = {}
  if (existsSync(configPath)) file = JSON.parse(readFileSync(configPath,'utf8'))
  const gda = process.env.PHOENIX_GDA_BIN || file.gda || 'gda'
  const godot = process.env.PHOENIX_GODOT_BIN || file.godot
  if (typeof gda !== 'string' || !godot || typeof godot !== 'string' || !isAbsolute(godot) || !existsSync(godot)) {
    throw new Error('Configure PHOENIX_GDA_BIN and PHOENIX_GODOT_BIN or game-studio-runtime.json; no automatic installation')
  }
  if (gda !== 'gda' && (!isAbsolute(gda) || !existsSync(gda))) throw new Error('Configured GDA executable is missing')
  return {gda,godot}
}
/** Transfer typed timed inputs through stdin; the Windows GDA launcher may reparse quoted argv. */
export function prepareGdaInputTransport(args) {
  if (args[0] === 'input' && args[1] === 'sequence' && args[2] === '--events' && args.length === 4) {
    return {args:['input','sequence','--params-json','-'],stdin:JSON.stringify({events:JSON.parse(args[3])})}
  }
  return {args,stdin:null}
}
async function invoke(runtime, operation, args, project) {
  const transport = prepareGdaInputTransport(args)
  const command = [...transport.args, ...(project ? ['--project',project] : []), '--godot',runtime.godot,'--json']
  const request = exec(runtime.gda, command, {windowsHide:true,timeout:60_000,maxBuffer:16*1024*1024,encoding:'utf8', shell:false})
  if (transport.stdin !== null) {
    request.child.stdin.on('error',()=>{}) // The child exit/JSON verdict remains authoritative.
    request.child.stdin.end(transport.stdin)
  }
  const {stdout} = await request
  return assertGdaResult(operation,JSON.parse(stdout))
}
function safeRuntimeFolder(project) {
  const folder = join(project,'.phoenix-game-runtime')
  mkdirSync(folder,{recursive:true})
  if (realpathSync(folder)!==folder || lstatSync(folder).isSymbolicLink()) throw new Error('Runtime evidence directory cannot be a symlink')
  return folder
}
function atomicFile(path,bytes) {
  const tmp = path + '.' + randomBytes(6).toString('hex') + '.tmp'
  writeFileSync(tmp,bytes,{flag:'wx'})
  renameSync(tmp,path)
}
async function capture(runtime,project) {
  const folder=safeRuntimeFolder(project)
  const staging=join(folder,'capture-'+randomBytes(8).toString('hex')+'.png')
  const receipt=await invoke(runtime,'capture',['screen','capture','--output',staging,'--settle-frames','1'],project)
  const image=realpathSync(staging)
  if (dirname(image)!==folder || lstatSync(staging).isSymbolicLink()) throw new Error('Capture escaped runtime evidence directory')
  const size=statSync(image).size
  if (size<32 || size>maxPngBytes) throw new Error('Capture size invalid')
  const png=readFileSync(image)
  const hash=createHash('sha256').update(png).digest('hex')
  if (png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || receipt.receipt?.sha256!==hash) throw new Error('GDA capture hash or PNG invalid')
  // Replace the latest image only after the native capture receipt matches.
  renameSync(staging,join(folder,'latest.png'))
  const state={schemaVersion:1,engine:'godot',status:'running',capturedAt:Date.now(),
    width:receipt.width,height:receipt.height,bytes:png.length,sha256:hash,
    sessionId:receipt.receipt.session_id,renderFrame:receipt.receipt.render_frame,
    scene:receipt.receipt.scene_path}
  atomicFile(join(folder,'state.json'),JSON.stringify(state))
  return { ...state, frame:join(folder,'latest.png'), state:join(folder,'state.json') }
}
/** Preserve one bounded, independently inspectable native capture per tested milestone. */
export function archiveGameCheckpoint(project, label, state) {
  if (typeof label !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/u.test(label)) throw new Error('Invalid checkpoint label')
  const folder = safeRuntimeFolder(realpathSync(project))
  const frame = join(folder, 'latest.png')
  if (state?.frame !== frame || lstatSync(frame).isSymbolicLink() || realpathSync(frame) !== frame
    || !statSync(frame).isFile() || statSync(frame).size > maxPngBytes) throw new Error('Checkpoint frame does not match runtime')
  const png = readFileSync(frame)
  const hash = createHash('sha256').update(png).digest('hex')
  if (state.schemaVersion !== 1 || state.engine !== 'godot' || state.status !== 'running'
    || !Number.isSafeInteger(state.capturedAt) || !Number.isSafeInteger(state.renderFrame) || state.renderFrame < 0
    || typeof state.sessionId !== 'string' || state.sessionId.length < 1 || state.sessionId.length > 128
    || typeof state.scene !== 'string' || state.scene.length > 512 || !state.scene.startsWith('res://')
    || png.length < 33 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a'
    || state.width !== png.readUInt32BE(16) || state.height !== png.readUInt32BE(20)
    || state.width < 1 || state.height < 1 || state.width > 4096 || state.height > 4096
    || state.bytes !== png.length || state.sha256 !== hash) throw new Error('Checkpoint does not match native capture receipt')
  const archive = join(folder, 'checkpoints')
  mkdirSync(archive,{recursive:true})
  if (realpathSync(archive) !== archive || lstatSync(archive).isSymbolicLink()) throw new Error('Invalid checkpoint archive path')
  if (readdirSync(archive).length >= 120) throw new Error('Checkpoint archive is full; preserve previous evidence and use a new project QA run')
  const id = label + '-' + state.renderFrame + '-' + randomBytes(6).toString('hex')
  const archivedFrame = join(archive,id + '.png'), receipt = join(archive,id + '.json')
  const metadata = { schemaVersion:1,engine:'godot',label,sha256:hash,bytes:png.length,frame:id+'.png',
    capturedAt:state.capturedAt,width:state.width,height:state.height,sessionId:state.sessionId,renderFrame:state.renderFrame,scene:state.scene }
  writeFileSync(archivedFrame,png,{flag:'wx'})
  writeFileSync(receipt,JSON.stringify(metadata,null,2)+'\n',{flag:'wx'})
  return { ...metadata,frame:archivedFrame,receipt }
}

/** Capture the same live session immediately around a single real input. No visual claim is inferred from a changed frame. */
export async function runNativeInputProbe(project, params, captureFrame, dispatchInput) {
  const label = params.label
  if (typeof label !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/u.test(label)) throw new Error('Invalid input probe label')
  const args = buildGdaOperation('input', params)
  const initial = await captureFrame()
  const before = archiveGameCheckpoint(project, label + '-before', initial)
  const input = assertGdaResult('input', await dispatchInput(args))
  const final = await captureFrame()
  if (initial.sessionId !== final.sessionId || final.renderFrame <= initial.renderFrame) {
    throw new Error('Input probe lost the original running scene or frame progression')
  }
  const after = archiveGameCheckpoint(project, label + '-after', final)
  return { input, before, after, changed: before.sha256 !== after.sha256, playabilityCertified: false }
}

function writeStopped(project,status) {
  const folder=safeRuntimeFolder(project), stateFile=join(folder,'state.json')
  if (!existsSync(stateFile)) return
  const state=JSON.parse(readFileSync(stateFile,'utf8'))
  atomicFile(stateFile,JSON.stringify({...state,status}))
}
function parseArgs(args) {
  const op=args.shift(), params={}
  const known=new Set(['workspace','project','scene','action','key','route','frames','seconds','label','actions'])
  while(args.length) {
    const option=args.shift()
    if(!option?.startsWith('--')||!known.has(option.slice(2))||!args.length) throw new Error('Unexpected option: '+option)
    const key=option.slice(2)
    if(Object.hasOwn(params,key)) throw new Error('Repeated option: '+key)
    params[key]=args.shift()
  }
  if(params.frames!==undefined) params.frames=Number(params.frames)
  if(params.seconds!==undefined) params.seconds=Number(params.seconds)
  if(params.actions!==undefined) {
    if(op!=='input'||params.actions.length>8192)throw new Error('Invalid timed action JSON')
    params.actions=JSON.parse(params.actions)
  }
  return {op,params}
}
async function main() {
  const {op,params}=parseArgs(process.argv.slice(2))
  const runtime=configuredRuntime()
  if(op==='doctor') {
    const engine=await invoke(runtime,'doctor',['info'])
    if(engine.major!==4||engine.minor<6) throw new Error('Godot 4.6+ required')
    const {stdout}=await exec(runtime.gda,['version','--json'],{windowsHide:true,timeout:15_000,maxBuffer:1024*1024})
    console.log(JSON.stringify({ready:true,gda:JSON.parse(stdout),godot:engine}))
    return
  }
  const project=resolveGameProject(params.workspace,params.project)
  if(op==='capture'){console.log(JSON.stringify(await capture(runtime,project)));return}
  if(op==='checkpoint'){
    if(typeof params.label!=='string'||!/^[a-z0-9][a-z0-9-]{0,47}$/u.test(params.label))throw Error('Invalid checkpoint label')
    const frame=await capture(runtime,project)
    console.log(JSON.stringify(archiveGameCheckpoint(project,params.label,frame)));return
  }
  if(op==='watch'){
    const seconds=params.seconds??60
    if(!Number.isInteger(seconds)||seconds<1||seconds>600)throw new Error('Watch duration 1-600 seconds')
    const until=Date.now()+seconds*1000
    try {
      do {
        const status=await invoke(runtime,'status',buildGdaOperation('status'),project)
        if(status.running!==true)throw new Error('GDA session no longer running')
        const frame=await capture(runtime,project)
        console.log(JSON.stringify(frame))
        await pause(1500)
      } while(Date.now()<until)
      writeStopped(project,'paused')
    } catch(error) {writeStopped(project,'stopped');throw error}
    return
  }
  if(op==='start'){
    const budget=prepareNativeQaFrameBudget(project)
    let result
    try {
      result=await invoke(runtime,op,buildGdaOperation(op,params),project)
      const ready=await invoke(runtime,'ready',buildGdaOperation('ready'),project)
      const frame=await capture(runtime,project)
      const frameBudget=result.already_running===true ? {mode:'existing-daemon',maxFps:null} : {mode:budget.mode,maxFps:budget.maxFps}
      console.log(JSON.stringify({result,ready,frame,frameBudget}))
    } catch(error) {
      if(result?.already_running===false) await invoke(runtime,'stop',buildGdaOperation('stop'),project).catch(()=>{})
      throw error
    } finally {budget.release()}
    return
  }
  if (op==='input' && params.label!==undefined) {
    const result=await runNativeInputProbe(project,params,()=>capture(runtime,project),
      args=>invoke(runtime,'input',args,project))
    console.log(JSON.stringify(result))
    return
  }
  const result=await invoke(runtime,op,buildGdaOperation(op,params),project)
  if(op==='stop')writeStopped(project,'stopped')
  console.log(JSON.stringify(result))
}
if(process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  main().catch(error=>{ console.error(JSON.stringify({error:String(error.message??error)}));process.exitCode=1 })
}
