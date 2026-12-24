/** Persistent approved musical identity inside the existing PHOENIX series library.
 * Host-owned inputs only; never generate, download, infer commercial rights or approve media. */
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, readdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const hex=/^[a-f0-9]{64}$/u,key=/^[a-z0-9][a-z0-9_-]{0,63}$/u
const licenses=['own-original','CC0-1.0','CC-BY-4.0','MIT-generated','Apache-2.0-generated','commercial-license-verified'] as const
type License=typeof licenses[number]
type Role='opening-theme'|'ending-theme'|'main-theme'|'character-leitmotif'|'antagonist-theme'|'score'|'variation'
const roles:readonly Role[]=['opening-theme','ending-theme','main-theme','character-leitmotif','antagonist-theme','score','variation']
const MAX_AUDIO=128*1024*1024,MAX_JSON=1024*1024
const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
const absent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT'
const same=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b
const text=(s:string)=>typeof s==='string'&&s.trim().length>0&&s.length<=1000&&!s.includes('\0')
const id=(s:string)=>typeof s==='string'&&key.test(s)
const digest=(s:string)=>typeof s==='string'&&hex.test(s)
function canonical(value:unknown):string {
  if(value===null||typeof value!=='object')return JSON.stringify(value)
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  const row=value as Record<string,unknown>
  return '{'+Object.keys(row).sort().filter(k=>row[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical(row[k])).join(',')+'}'
}
const json=(x:unknown)=>Buffer.from(canonical(x))
async function folder(base:string,parts:readonly string[],create:boolean):Promise<string>{
  let dir=await realpath(base)
  for(const part of parts){
    dir=join(dir,part)
    if(create)await mkdir(dir).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='EEXIST')throw e})
    const stat=await lstat(dir)
    if(!stat.isDirectory()||stat.isSymbolicLink()||!same(await realpath(dir),dir))throw Error('Ruta musical no autorizada.')
  }
  return dir
}
async function seriesFolder(workspace:string,seriesId:string,parts:readonly string[],create:boolean){
  if(!id(seriesId))throw Error('Serie inválida.')
  return folder(workspace,['.artifacts','series','show-'+seriesId,'audiovisual-identity','music-v1',...parts],create)
}
async function read(path:string,max:number):Promise<Buffer>{
  const initial=await lstat(path)
  if(!initial.isFile()||initial.isSymbolicLink()||initial.nlink!==1||initial.size>max)throw Error('Archivo musical inseguro.')
  const handle=await open(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0))
  try{
    const stat=await handle.stat()
    if(stat.ino!==initial.ino||stat.dev!==initial.dev||stat.size!==initial.size||!same(await realpath(path),path))
      throw Error('Archivo musical cambió.')
    const data=await handle.readFile()
    if(data.length!==stat.size)throw Error('Lectura musical incompleta.')
    return data
  }finally{await handle.close()}
}
/** Publish complete immutable bytes atomically. Existing identical bytes are idempotent. */
async function immutable(path:string,bytes:Buffer,max:number){
  const current=await read(path,max).catch((e)=>{if(absent(e))return undefined;throw e})
  if(current){if(!current.equals(bytes))throw Error('No se sobrescribe una versión musical.');return}
  const tmp=path+'.'+randomUUID()+'.tmp'
  try{
    await writeFile(tmp,bytes,{ flag:'wx',mode:0o600 })
    try{await link(tmp,path)}catch(e){
      if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e
      if(!(await read(path,max)).equals(bytes))throw Error('Versión musical duplicada con otros datos.')
    }
  }finally{await unlink(tmp).catch(()=>{})}
}
export interface MusicAssetRef {
  readonly id:string
  readonly version:string
  readonly sha256:string
}
export interface MusicRights {
  readonly license:License
  readonly commercialUse:'cleared'
  readonly source:string
  readonly sourceType:'owner-original'|'licensed-local'|'qualified-local-generator'
  readonly rightsEvidenceSha:string
  readonly attribution?:string
  readonly loopSafe:boolean
  readonly generator?:{
    readonly modelSha:string
    readonly runtimeSha:string
    readonly qualificationSha:string
    readonly outputReceiptSha:string
  }
}
interface Approval {
  readonly candidateSha:string
  readonly approvalEvidenceSha:string
  readonly decision:'approved'
}
interface AssetInput {
  readonly id:string
  readonly version:string
  readonly role:Role
  readonly motifFamily:string
  readonly title:string
  readonly variantOf?:MusicAssetRef
  readonly rights:MusicRights
  readonly approval:Approval
  readonly bytes:Buffer
}
interface AssetMetadata extends MusicAssetRef {
  readonly role:Role
  readonly motifFamily:string
  readonly title:string
  readonly variantOf?:MusicAssetRef
  readonly rights:MusicRights
  readonly approval:Approval
  readonly sampleRate:number
  readonly channels:number
  readonly samples:number
}
function checkRef(r:MusicAssetRef){
  if(!r||!id(r.id)||!id(r.version)||!digest(r.sha256))throw Error('Referencia musical no válida.')
}
function wav(bytes:Buffer){
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>MAX_AUDIO||bytes.toString('ascii',0,4)!=='RIFF'
    ||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)!==bytes.length-8)throw Error('Se requiere WAV local válido.')
  let fmt:{ sampleRate:number;channels:number;align:number }|undefined,data:number|undefined
  for(let pos=12;pos+8<=bytes.length;){
    const name=bytes.toString('ascii',pos,pos+4),len=bytes.readUInt32LE(pos+4),start=pos+8,end=start+len
    if(end>bytes.length||end+(len%2)>bytes.length)throw Error('WAV truncado.')
    if(name==='fmt '){
      if(fmt||len<16)throw Error('Formato WAV ambiguo.')
      const code=bytes.readUInt16LE(start),channels=bytes.readUInt16LE(start+2),sampleRate=bytes.readUInt32LE(start+4)
      const align=bytes.readUInt16LE(start+12),bits=bytes.readUInt16LE(start+14)
      if(![1,2].includes(channels)||![32000,44100,48000].includes(sampleRate)||!([16,24,32].includes(bits)&&code===1||code===3&&bits===32)
        ||align!==channels*bits/8||bytes.readUInt32LE(start+8)!==sampleRate*align)throw Error('Formato PCM WAV no cualificado.')
      fmt={ channels,sampleRate,align }
    }else if(name==='data'){
      if(data!==undefined||len===0)throw Error('Datos WAV ambiguos.')
      data=len
    }
    pos=end+len%2
  }
  if(!fmt||!data||data%fmt.align!==0||data/fmt.align>fmt.sampleRate*600)throw Error('Reloj WAV inválido.')
  return { channels:fmt.channels,sampleRate:fmt.sampleRate,samples:data/fmt.align }
}
function checkRights(r:MusicRights){
  if(!r||!licenses.includes(r.license)||r.commercialUse!=='cleared'||!text(r.source)||!digest(r.rightsEvidenceSha)
    ||typeof r.loopSafe!=='boolean'||!['owner-original','licensed-local','qualified-local-generator'].includes(r.sourceType)
    ||(r.license==='CC-BY-4.0'&&!text(r.attribution??'')))throw Error('Derechos musicales no acreditados.')
  if(r.sourceType==='qualified-local-generator'||r.license==='MIT-generated'||r.license==='Apache-2.0-generated'){
    if(r.sourceType!=='qualified-local-generator'||!r.generator||![r.generator.modelSha,r.generator.runtimeSha,r.generator.qualificationSha,r.generator.outputReceiptSha].every(digest)
      ||Object.keys(r.generator).length!==4)throw Error('Motor musical local no cualificado.')
  }else if(r.generator)throw Error('Procedencia musical incoherente.')
  if(r.sourceType==='owner-original'&&r.license!=='own-original')throw Error('Procedencia original incoherente.')
}
function checkMetadata(m:AssetMetadata,bytes:Buffer){
  checkRef(m);checkRights(m.rights)
  if(!roles.includes(m.role)||!id(m.motifFamily)||!text(m.title)||m.approval?.decision!=='approved'
    ||!digest(m.approval.approvalEvidenceSha)||m.approval.candidateSha!==m.sha256||hash(bytes)!==m.sha256)
    throw Error('Aprobación musical o contenido no coincide.')
  const audio=wav(bytes)
  if(audio.samples!==m.samples||audio.channels!==m.channels||audio.sampleRate!==m.sampleRate)throw Error('Reloj musical cambió.')
  if(m.role==='variation'){if(!m.variantOf)throw Error('Variación sin tema original.');checkRef(m.variantOf)}
  else if(m.variantOf)throw Error('Linaje musical inválido.')
}
export async function recallSeriesMusic(workspace:string,seriesId:string,ref:MusicAssetRef,signal:AbortSignal){
  signal.throwIfAborted();checkRef(ref)
  const dir=await seriesFolder(workspace,seriesId,['assets',ref.id,ref.version],false)
  const metadata=JSON.parse((await read(join(dir,'asset.json'),MAX_JSON)).toString('utf8')) as AssetMetadata
  const bytes=await read(join(dir,'asset.wav'),MAX_AUDIO)
  checkMetadata(metadata,bytes)
  if(metadata.id!==ref.id||metadata.version!==ref.version||metadata.sha256!==ref.sha256)throw Error('Versión musical no coincide.')
  signal.throwIfAborted()
  return { metadata,bytes }
}
export async function storeApprovedSeriesMusic(workspace:string,seriesId:string,input:AssetInput,signal:AbortSignal):Promise<MusicAssetRef>{
  signal.throwIfAborted()
  const { bytes,...data }=input,ref={ id:data.id,version:data.version,sha256:hash(bytes) }
  const m:AssetMetadata={ ...data,...ref,...wav(bytes) };checkMetadata(m,bytes)
  if(m.variantOf){
    if(m.variantOf.id===m.id&&m.variantOf.version===m.version)throw Error('Variación circular.')
    const original=await recallSeriesMusic(workspace,seriesId,m.variantOf,signal)
    if(original.metadata.role==='variation'||original.metadata.motifFamily!==m.motifFamily)throw Error('Variación no conserva el tema original.')
  }
  const dir=await seriesFolder(workspace,seriesId,['assets',ref.id,ref.version],true)
  signal.throwIfAborted()
  await immutable(join(dir,'asset.wav'),bytes,MAX_AUDIO)
  await immutable(join(dir,'asset.json'),json(m),MAX_JSON)
  return ref
}
interface Selection {
  readonly opening:MusicAssetRef
  readonly ending:MusicAssetRef
  readonly mainTheme:MusicAssetRef
  readonly motifs:Readonly<Record<string,MusicAssetRef>>
}
interface SeasonOverride {
  readonly season:number
  readonly opening?:MusicAssetRef
  readonly ending?:MusicAssetRef
  readonly mainTheme?:MusicAssetRef
  readonly motifs?:Readonly<Record<string,MusicAssetRef>>
}
interface Identity {
  readonly version:string
  readonly approvalEvidenceSha:string
  readonly defaults:Selection
  readonly seasons:readonly SeasonOverride[]
}
interface IdentityRef { readonly version:string;readonly sha256:string }
export interface EpisodeMusicPin {
  readonly seriesId:string
  readonly episode:number
  readonly season:number
  readonly identity:IdentityRef
  readonly selection:Selection
}
async function validateSelection(workspace:string,seriesId:string,s:Selection,signal:AbortSignal){
  const pairs=[['opening-theme',s.opening],['ending-theme',s.ending],['main-theme',s.mainTheme]] as const
  for(const [role,ref] of pairs){
    const a=await recallSeriesMusic(workspace,seriesId,ref,signal)
    if(a.metadata.role!==role){
      if(a.metadata.role!=='variation'||!a.metadata.variantOf)throw Error('Tema no corresponde a su función.')
      const original=await recallSeriesMusic(workspace,seriesId,a.metadata.variantOf,signal)
      if(original.metadata.role!==role)throw Error('Variación no corresponde a su función.')
    }
  }
  if(!s.motifs||Array.isArray(s.motifs)||Object.keys(s.motifs).length>64)throw Error('Leitmotivs inválidos.')
  for(const [family,ref] of Object.entries(s.motifs)){
    const { metadata:m }=await recallSeriesMusic(workspace,seriesId,ref,signal)
    if(!id(family)||m.motifFamily!==family||!['character-leitmotif','antagonist-theme','variation'].includes(m.role))
      throw Error('Leitmotiv no corresponde a su familia.')
    if(m.role==='variation'&&m.variantOf){
      const original=await recallSeriesMusic(workspace,seriesId,m.variantOf,signal)
      if(!['character-leitmotif','antagonist-theme'].includes(original.metadata.role))throw Error('Variación no es leitmotiv.')
    }
  }
}
function selection(identity:Identity,season:number):Selection{
  const overlay=identity.seasons.find(s=>s.season===season)
  return { opening:overlay?.opening??identity.defaults.opening,ending:overlay?.ending??identity.defaults.ending,
    mainTheme:overlay?.mainTheme??identity.defaults.mainTheme,motifs:{ ...identity.defaults.motifs,...overlay?.motifs } }
}
export async function saveSeriesMusicIdentity(workspace:string,seriesId:string,identity:Identity,signal:AbortSignal):Promise<IdentityRef>{
  if(!id(identity.version)||!digest(identity.approvalEvidenceSha)||!Array.isArray(identity.seasons)||identity.seasons.length>64
    ||new Set(identity.seasons.map(s=>s.season)).size!==identity.seasons.length
    ||identity.seasons.some(s=>!Number.isSafeInteger(s.season)||s.season<1||s.season>1000))throw Error('Identidad musical inválida.')
  await validateSelection(workspace,seriesId,identity.defaults,signal)
  for(const s of identity.seasons)await validateSelection(workspace,seriesId,selection(identity,s.season),signal)
  signal.throwIfAborted()
  const bytes=json(identity),dir=await seriesFolder(workspace,seriesId,['identities'],true)
  await immutable(join(dir,identity.version+'.json'),bytes,MAX_JSON)
  return { version:identity.version,sha256:hash(bytes) }
}
export async function pinEpisodeMusic(
  workspace:string,seriesId:string,episode:number,season:number,ref:IdentityRef,signal:AbortSignal,
):Promise<EpisodeMusicPin>{
  if(!Number.isSafeInteger(episode)||episode<1||episode>100000||!Number.isSafeInteger(season)||season<1||season>1000
    ||!id(ref.version)||!digest(ref.sha256))throw Error('Capítulo musical inválido.')
  const dir=await seriesFolder(workspace,seriesId,['identities'],false)
  const bytes=await read(join(dir,ref.version+'.json'),MAX_JSON)
  if(hash(bytes)!==ref.sha256)throw Error('Identidad musical alterada.')
  const identity=JSON.parse(bytes.toString('utf8')) as Identity
  if(identity.version!==ref.version)throw Error('Versión de identidad inválida.')
  const chosen=selection(identity,season)
  await validateSelection(workspace,seriesId,chosen,signal)
  const pin={ seriesId,episode,season,identity:ref,selection:chosen }
  const pins=await seriesFolder(workspace,seriesId,['episodes'],true)
  signal.throwIfAborted()
  await immutable(join(pins,episode+'.json'),json(pin),MAX_JSON)
  return pin
}
interface ScoreLine {
  readonly id:string
  readonly speaker:string
  readonly text:string
}
interface ScoreSpeechLine extends ScoreLine {
  readonly startFrame:number
  readonly endFrame:number
  readonly latestEndFrame:number
}
interface ScoreInput {
  readonly native:{ readonly path:string;readonly sha256:string }
  readonly totalFrames:number
  readonly shots:readonly {
    readonly id:string
    readonly firstFrame:number
    readonly lastExclusive:number
    readonly expectedLines:readonly ScoreLine[]
  }[]
  readonly cues:readonly {
    readonly id:string
    readonly slot:string
    readonly startFrame:number
    readonly endFrame:number
    readonly gainDb:number
    readonly sourceStartFrame?:number
    readonly loop?:boolean
  }[]
  readonly speech:{
    readonly version:1
    readonly nativeSha256:string
    readonly method:'dual-local-asr'
    readonly status:'corroborated'
    readonly evidenceSha256:string
    readonly lines:readonly ScoreSpeechLine[]
  }
  readonly nativeCommercialStatus:'cleared'|'unreviewed'
  /** Opening/ending are optional, explicitly reserved editorial regions. Never extend the story implicitly. */
  readonly editorialWindows?:{ readonly opening?:readonly [number,number];readonly ending?:readonly [number,number] }
}
/** Existing sound_director v1 payload. Only exact pinned assets, not LLM-generated paths.
 * Optional host stage; the caller must independently verify speech/provenance attestation. */
export async function stageSeriesScore(
  workspace:string,seriesId:string,pin:EpisodeMusicPin,jobRoot:string,input:ScoreInput,signal:AbortSignal,
){
  signal.throwIfAborted()
  if(pin.seriesId!==seriesId||!digest(input.native.sha256)||!Number.isSafeInteger(input.totalFrames)
    ||input.totalFrames<1||input.totalFrames>4320||input.cues.length>64||new Set(input.cues.map(c=>c.id)).size!==input.cues.length
    ||input.speech.nativeSha256!==input.native.sha256||input.speech.method!=='dual-local-asr'||input.speech.status!=='corroborated'
    ||input.speech.version!==1||!digest(input.speech.evidenceSha256))throw Error('Montaje musical sin evidencia completa.')
  if(!Number.isSafeInteger(pin.episode)||pin.episode<1||pin.episode>100000)throw Error('Capítulo musical inválido.')
  const pins=await seriesFolder(workspace,seriesId,['episodes'],false)
  const stored=await read(join(pins,pin.episode+'.json'),MAX_JSON)
  if(!stored.equals(json(pin)))throw Error('Selección musical de capítulo alterada.')
  const identities=await seriesFolder(workspace,seriesId,['identities'],false)
  if(!id(pin.identity.version)||hash(await read(join(identities,pin.identity.version+'.json'),MAX_JSON))!==pin.identity.sha256)
    throw Error('Identidad musical de capítulo alterada.')
  await validateSelection(workspace,seriesId,pin.selection,signal)
  const lines=new Map<string,{ speaker:string;text:string;first:number;end:number }>()
  let end=0
  for(const shot of input.shots){
    if(shot.firstFrame!==end||!Number.isSafeInteger(shot.lastExclusive)||shot.lastExclusive<=end||shot.lastExclusive>input.totalFrames)
      throw Error('Reloj de tomas no contiguo.')
    for(const line of shot.expectedLines){
      if(!text(line.id)||!text(line.speaker)||!text(line.text)||lines.has(line.id))throw Error('Diálogo previsto inválido.')
      lines.set(line.id,{ speaker:line.speaker,text:line.text,first:end,end:shot.lastExclusive })
    }
    end=shot.lastExclusive
  }
  if(end!==input.totalFrames||input.speech.lines.length!==lines.size)throw Error('Falta cobertura de voz.')
  const seen=new Set<string>()
  for(const w of input.speech.lines){
    const l=lines.get(w.id)
    if(!l||seen.has(w.id)||l.speaker!==w.speaker||l.text!==w.text
      ||![w.startFrame,w.endFrame,w.latestEndFrame].every(Number.isSafeInteger)
      ||w.startFrame<l.first||w.endFrame<=w.startFrame||w.latestEndFrame<w.endFrame||w.latestEndFrame>l.end)
      throw Error('Evidencia de voz no coincide con el capítulo.')
    seen.add(w.id)
  }
  const root=await realpath(jobRoot),parts=input.native.path.split(/[\\/]/u)
  if(isAbsolute(input.native.path)||parts.some(p=>!p||p==='.'||p==='..'||p.includes(':')))
    throw Error('Ruta musical nativa insegura.')
  const native=await read(join(root,input.native.path),MAX_AUDIO)
  if(hash(native)!==input.native.sha256)throw Error('Fuente nativa alterada.')
  const assetsDir=await folder(root,['series-music'],true)
  const assets:Record<string,{ path:string;sha256:string;license:License;commercialUse:'cleared';source:string;attribution?:string;loopSafe:boolean }>={}
  const layers:{ id:string;assetId:string;role:'music';startFrame:number;endFrame:number;gainDb:number;sourceStartFrame:number;loop:boolean }[]=[]
  for(const cue of input.cues){
    const src=cue.sourceStartFrame??0,loop=cue.loop??false
    if(!id(cue.id)||!Number.isSafeInteger(cue.startFrame)||!Number.isSafeInteger(cue.endFrame)
      ||!(0<=cue.startFrame&&cue.startFrame<cue.endFrame&&cue.endFrame<=input.totalFrames)
      ||!Number.isSafeInteger(src)||src<0||src+cue.endFrame-cue.startFrame>4320
      ||!Number.isFinite(cue.gainDb)||cue.gainDb < -48||cue.gainDb>0)
      throw Error('Tiempo musical inválido.')
    const slot=cue.slot
    const ref=slot==='opening'||slot==='ending'||slot==='mainTheme'?pin.selection[slot]:
      slot.startsWith('motif:')?pin.selection.motifs[slot.slice(6)]:undefined
    if(!ref)throw Error('Tema no aprobado para el capítulo.')
    if(slot==='opening'||slot==='ending'){
      const window=input.editorialWindows?.[slot]
      if(!window||cue.startFrame!==window[0]||cue.endFrame!==window[1])throw Error('Opening/ending requieren tiempo editorial explícito.')
    }
    const { metadata:m,bytes }=await recallSeriesMusic(workspace,seriesId,ref,signal)
    if((loop&&!m.rights.loopSafe)||src>=m.samples*24/m.sampleRate||(!loop&&src+cue.endFrame-cue.startFrame>m.samples*24/m.sampleRate))
      throw Error('El fragmento musical no cubre el tiempo solicitado.')
    const assetId=hash(json({ id:m.id,version:m.version,sha256:m.sha256 })),path='series-music/'+m.sha256+'.wav'
    await immutable(join(assetsDir,m.sha256+'.wav'),bytes,MAX_AUDIO)
    assets[assetId]={ path,sha256:m.sha256,license:m.rights.license,commercialUse:'cleared',source:m.rights.source,
      ...(m.rights.attribution?{ attribution:m.rights.attribution }:{}),loopSafe:m.rights.loopSafe }
    layers.push({ id:cue.id,assetId,role:'music',startFrame:cue.startFrame,endFrame:cue.endFrame,gainDb:cue.gainDb,sourceStartFrame:src,loop })
  }
  signal.throwIfAborted()
  const plan={ version:1,fps:24,totalFrames:input.totalFrames,native:input.native,shots:input.shots,layers }
  const rights={ version:1,nativeSha256:input.native.sha256,nativeCommercialStatus:input.nativeCommercialStatus,assets }
  // The worker retains exact native audio and ducks only added layers.
  // These are inputs to existing sound_director.py, not a new mixer or approval.
  const receipt={ version:1,pin,plan,rights,speech:input.speech,approved:false as const }
  const prefix='series-score-'+hash(json(receipt))
  const directorInputs={ plan:prefix+'-plan.json',rights:prefix+'-rights.json',speech:prefix+'-speech.json' }
  await immutable(join(root,directorInputs.plan),json(plan),MAX_JSON)
  await immutable(join(root,directorInputs.rights),json(rights),MAX_JSON)
  await immutable(join(root,directorInputs.speech),json(input.speech),MAX_JSON)
  const staged={ ...receipt,directorInputs }
  await immutable(join(root,prefix+'.json'),json(staged),MAX_JSON)
  return staged
}

export interface EpisodeMusicPlan {
  readonly season:number
  readonly identity:IdentityRef
  readonly cues:ScoreInput['cues']
  readonly editorialWindows?:NonNullable<ScoreInput['editorialWindows']>
}
const record=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x)
const only=(x:Record<string,unknown>,keys:readonly string[])=>Object.keys(x).every(k=>keys.includes(k))
export function parseEpisodeMusicPlan(raw:unknown,totalFrames:number):EpisodeMusicPlan|undefined{
  if(raw===undefined)return undefined
  if(!record(raw)||!only(raw,['season','identity','cues','editorialWindows'])||!record(raw.identity)
    ||!only(raw.identity,['version','sha256'])||typeof raw.identity.version!=='string'||!id(raw.identity.version)
    ||typeof raw.identity.sha256!=='string'||!digest(raw.identity.sha256)||typeof raw.season!=='number'
    ||!Number.isSafeInteger(raw.season)||raw.season<1||raw.season>1000||!Number.isSafeInteger(totalFrames)
    ||totalFrames<1||totalFrames>4320||!Array.isArray(raw.cues)||raw.cues.length<1||raw.cues.length>64)
    throw Error('Plan musical de capítulo inválido; requiere versión aprobada y reloj hasta 180 s.')
  const windows:NonNullable<EpisodeMusicPlan['editorialWindows']>={ ...raw.editorialWindows as object }
  if(raw.editorialWindows!==undefined){
    if(!record(raw.editorialWindows)||!only(raw.editorialWindows,['opening','ending']))throw Error('Ventanas editoriales inválidas.')
    for(const value of Object.values(raw.editorialWindows)){
      if(!Array.isArray(value)||value.length!==2||!value.every(Number.isSafeInteger)
        ||value[0]<0||value[1]<=value[0]||value[1]>totalFrames)throw Error('Ventana editorial inválida.')
    }
  }
  const cues:EpisodeMusicPlan['cues'][number][]=[]
  for(const v of raw.cues as unknown[]){
    if(!record(v)||!only(v,['id','slot','startFrame','endFrame','gainDb','sourceStartFrame','loop'])
      ||typeof v.id!=='string'||!id(v.id)||typeof v.slot!=='string'
      ||!(/^(?:opening|ending|mainTheme|motif:[a-z0-9][a-z0-9_-]{0,63})$/u.test(v.slot))
      ||typeof v.startFrame!=='number'||typeof v.endFrame!=='number'||!Number.isSafeInteger(v.startFrame)||!Number.isSafeInteger(v.endFrame)
      ||v.startFrame<0||v.endFrame<=v.startFrame||v.endFrame>totalFrames||typeof v.gainDb!=='number'||!Number.isFinite(v.gainDb)
      ||v.gainDb < -48||v.gainDb>0||v.sourceStartFrame!==undefined&&
        (typeof v.sourceStartFrame!=='number'||!Number.isSafeInteger(v.sourceStartFrame)||v.sourceStartFrame<0)
      ||v.loop!==undefined&&typeof v.loop!=='boolean'||cues.some(c=>c.id===v.id))throw Error('Cue musical inválido.')
    if(v.slot==='opening'||v.slot==='ending'){
      const w=windows[v.slot]
      if(!w||w[0]!==v.startFrame||w[1]!==v.endFrame)throw Error('Opening/ending necesitan reserva editorial explícita.')
    }
    cues.push({ id:v.id,slot:v.slot,startFrame:v.startFrame,endFrame:v.endFrame,gainDb:v.gainDb,
      ...(typeof v.sourceStartFrame==='number'?{ sourceStartFrame:v.sourceStartFrame }:{}),
      ...(typeof v.loop==='boolean'?{ loop:v.loop }:{}) })
  }
  return { season:raw.season,identity:{ version:raw.identity.version,sha256:raw.identity.sha256 },cues,
    ...(raw.editorialWindows===undefined?{}:{ editorialWindows:windows }) }
}
/** Read approved identity manifests, not media or generation. Pinning validates exact asset bytes later. */
export async function listSeriesMusicCatalogue(workspace:string,seriesId:string,signal:AbortSignal){
  signal.throwIfAborted()
  const dir=await seriesFolder(workspace,seriesId,['identities'],false).catch((e)=>{if(absent(e))return undefined;throw e})
  if(!dir)return { identities:[],assets:[],status:'no-approved-identity' as const }
  const files=(await readdir(dir)).filter(f=>/^[a-z0-9][a-z0-9_-]{0,63}\.json$/u.test(f)).sort()
  if(files.length>32)throw Error('Catálogo musical amplio; solicita una versión concreta.')
  const identities:({ version:string;sha256:string;defaults:Selection;seasons:readonly SeasonOverride[] })[]=[]
  const refs=new Map<string,MusicAssetRef>()
  for(const file of files){
    signal.throwIfAborted()
    const bytes=await read(join(dir,file),MAX_JSON),i=JSON.parse(bytes.toString('utf8')) as Identity
    if(i.version+'.json'!==file||!digest(i.approvalEvidenceSha)||!Array.isArray(i.seasons))throw Error('Identidad musical inválida.')
    identities.push({ version:i.version,sha256:hash(bytes),defaults:i.defaults,seasons:i.seasons })
    for(const s of [i.defaults,...i.seasons.map(v=>selection(i,v.season))])
      for(const ref of [s.opening,s.ending,s.mainTheme,...Object.values(s.motifs)]){
        checkRef(ref);refs.set(ref.id+'/'+ref.version+'/'+ref.sha256,ref)
      }
  }
  if(refs.size>128)throw Error('Catálogo musical amplio; solicita una versión concreta.')
  const assets=[]
  for(const ref of refs.values()){
    const assetDir=await seriesFolder(workspace,seriesId,['assets',ref.id,ref.version],false)
    const m=JSON.parse((await read(join(assetDir,'asset.json'),MAX_JSON)).toString('utf8')) as AssetMetadata
    checkRights(m.rights)
    if(m.id!==ref.id||m.version!==ref.version||m.sha256!==ref.sha256||m.approval?.decision!=='approved'
      ||m.approval.candidateSha!==ref.sha256||!digest(m.approval.approvalEvidenceSha)||!roles.includes(m.role))
      throw Error('Referencia musical no coincide.')
    assets.push({ ...ref,title:m.title,role:m.role,motifFamily:m.motifFamily,loopSafe:m.rights.loopSafe })
  }
  return { identities,assets,status:'approved-manifests-byte-check-at-selection' as const }
}

/** Host-only native master witness; actual spoken timing plus consistent visual sample review required. */
export interface NativeSeriesMusicWitness {
  readonly candidateSha:string
  readonly frames:number
  readonly speechReceiptSha:string
  readonly visualReceiptSha:string
  readonly dialogueStatus:'corroborated'
  readonly visualStatus:'consistent-samples'
  readonly shots:readonly {
    readonly firstFrame:number
    readonly lastExclusive:number
    readonly line:string
    readonly speaker:string
    readonly startFrame:number
    readonly endFrame:number
    readonly latestEndFrame:number
  }[]
}
export async function stageNativeEpisodeMusic(
  workspace:string,seriesId:string,episode:number,plan:EpisodeMusicPlan,native:Buffer,
  dialogue:readonly string[],witness:NativeSeriesMusicWitness,signal:AbortSignal,
){
  signal.throwIfAborted()
  if(!witness||witness.candidateSha!==hash(native)||!digest(witness.speechReceiptSha)||!digest(witness.visualReceiptSha)
    ||witness.dialogueStatus!=='corroborated'||witness.visualStatus!=='consistent-samples'||witness.shots.length!==dialogue.length
    ||witness.shots.some((s,i)=>s.line!==dialogue[i]||!s.line.trim()))throw Error('Evidencia del montaje no coincide.')
  const checked=parseEpisodeMusicPlan(plan,witness.frames)
  if(!checked)throw Error('Falta identidad musical.')
  const pins=await seriesFolder(workspace,seriesId,['episodes'],false)
  const pin=JSON.parse((await read(join(pins,episode+'.json'),MAX_JSON)).toString('utf8')) as EpisodeMusicPin
  if(pin.season!==plan.season||canonical(pin.identity)!==canonical(plan.identity))throw Error('El capítulo tiene otra identidad musical.')
  const jobRoot=await seriesFolder(workspace,seriesId,['score-jobs',episode+'-'+witness.candidateSha],true)
  await immutable(join(jobRoot,'native.mp4'),native,MAX_AUDIO)
  const shots=witness.shots.map((s,i)=>({ id:'shot-'+(i+1),firstFrame:s.firstFrame,lastExclusive:s.lastExclusive,
    expectedLines:[{ id:'line-'+(i+1),speaker:s.speaker,text:s.line }] }))
  const lines=witness.shots.map((s,i)=>({ id:'line-'+(i+1),speaker:s.speaker,text:s.line,
    startFrame:s.startFrame,endFrame:s.endFrame,latestEndFrame:s.latestEndFrame }))
  const staged=await stageSeriesScore(workspace,seriesId,pin,jobRoot,{
    native:{ path:'native.mp4',sha256:witness.candidateSha },totalFrames:witness.frames,shots,cues:checked.cues,
    ...(checked.editorialWindows?{ editorialWindows:checked.editorialWindows }:{}),
    speech:{ version:1,nativeSha256:witness.candidateSha,method:'dual-local-asr',status:'corroborated',
      evidenceSha256:witness.speechReceiptSha,lines },nativeCommercialStatus:'unreviewed',
  },signal)
  return { jobRoot,directorInputs:staged.directorInputs,nativeSha:witness.candidateSha,
    output:'candidate-'+hash(json(staged)).slice(0,32) }
}
export type StagedEpisodeMusic=Awaited<ReturnType<typeof stageNativeEpisodeMusic>>
