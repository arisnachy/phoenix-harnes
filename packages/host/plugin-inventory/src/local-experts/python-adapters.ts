import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { ecgLabelFileSha256,prepareDigitalEcg,validateEcgScores,type DigitalEcg } from './ecg-contract.ts'
import { runExpertTree,type ExpertTreeSpawner } from './python-worker.ts'

const ECG_MODEL_SHA='f3e07588ee808d7e1e9e5608a997c9132883239518349f0565fd890590617b3d'
const maximumVolumeBytes=512*1024**2
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>0
function contained(root:string,p:string):boolean{
  const r=relative(root,p)
  return r!==''&&r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r)
}
export function niftiInputName(bytes:Buffer):'input.nii'|'input.nii.gz' {
  if(bytes.length>=10&&bytes[0]===31&&bytes[1]===139&&bytes[2]===8) return 'input.nii.gz'
  if(bytes.length>=348&&(bytes.readInt32LE(0)===348||bytes.readInt32BE(0)===348)&&bytes.toString('latin1',344,348)==='n+1\0') return 'input.nii'
  if(bytes.length>=540&&(bytes.readInt32LE(0)===540||bytes.readInt32BE(0)===540)&&bytes.toString('latin1',4,8)==='n+2\0') return 'input.nii'
  throw Error('expert-nifti-volume-required')
}
export function volumeInputName(bytes:Buffer):ReturnType<typeof niftiInputName>|'input.zip' {
  if(bytes.length>=8&&bytes.readUInt32LE(0)===0x04034b50) return 'input.zip'
  return niftiInputName(bytes)
}
type VolumeModality='ct-volume'|'mr-volume'
export function verifySegmentationReceipt(value:unknown,modality:VolumeModality,inputHash:string,mask:Buffer,inputName:ReturnType<typeof volumeInputName>='input.nii.gz') {
  const task=modality==='ct-volume'?'total':'total_mr'
  const sourceFormat=inputName==='input.zip'?'dicom-zip':'nifti'
  if(!object(value)||value['status']!=='succeeded'||value['medicalUse']!=='research-support-only'||value['task']!==task
    ||value['internalResolutionMm']!==1.5||value['output']!=='mask.nii.gz'||value['inputSha256']!==inputHash
    ||value['inputFormat']!==sourceFormat||typeof value['convertedSha256']!=='string'||!/^[0-9a-f]{64}$/u.test(value['convertedSha256'])
    ||(sourceFormat==='nifti'&&value['convertedSha256']!==inputHash)||value['outputSha256']!==sha(mask)||!positive(value['elapsedMs'])||!positive(value['nonzeroVoxels'])
    ||!Number.isSafeInteger(value['nonzeroVoxels'])||!Array.isArray(value['shape'])||value['shape'].length!==3
    ||value['shape'].some(x=>!positive(x)||!Number.isSafeInteger(x))
    ||value['nonzeroVoxels']>value['shape'].reduce((a:number,b:number)=>a*b,1)) throw Error('expert-invalid-segmentation-receipt')
  return { medicalUse:'research-support-only' as const,task,internalResolutionMm:1.5,
    inputHash,sourceFormat,convertedHash:value['convertedSha256'],outputHash:sha(mask),shape:value['shape'] as number[],nonzeroVoxels:value['nonzeroVoxels'],elapsedMs:value['elapsedMs'] }
}
export function verifyEcgReceipt(value:unknown,inputHash:string,seconds:number) {
  if(!object(value)||value['medicalUse']!=='research-support-only'||value['windowSeconds']!==5
    ||value['durationSeconds']!==seconds||value['inputSha256']!==inputHash||value['modelSha256']!==ECG_MODEL_SHA
    ||value['labelSha256']!==ecgLabelFileSha256||!positive(value['elapsedMs'])||!Array.isArray(value['scores'])) throw Error('expert-invalid-ecg-receipt')
  return validateEcgScores(value['scores'] as number[][],seconds)
}

export function verifyCardioReportReceipt(value:unknown,inputHash:string,seconds:number,pdf:Buffer) {
  if(!object(value)||value['medicalUse']!=='research-support-only'||value['inputSha256']!==inputHash
    ||value['leadCount']!==12||value['durationSeconds']!==seconds||value['pages']!==1+seconds/5
    ||value['bytes']!==pdf.length||value['reportSha256']!==sha(pdf)
    ||pdf.length<20||pdf.length>32*1024**2||pdf.toString('ascii',0,5)!=='%PDF-'
    ||!pdf.subarray(-32).toString('ascii').includes('%%EOF'))throw Error('expert-invalid-cardio-report')
  return { medicalUse:'research-support-only' as const,inputHash,reportSha256:sha(pdf),pages:value['pages'] }
}

async function createJob(root:string) {
  const base=await realpath(root)
  const jobs=join(base,'jobs')
  await mkdir(jobs,{ recursive:true })
  const realJobs=await realpath(jobs)
  if(!contained(base,realJobs)) throw Error('expert-invalid-job-root')
  const id=randomUUID()
  const job=join(realJobs,id)
  await mkdir(job)
  await mkdir(join(base,'temp','mpl'),{ recursive:true })
  return { base,id,job }
}
async function readOwnedFile(job:string,file:string,max:number,signal:AbortSignal):Promise<Buffer> {
  const path=join(job,file)
  const info=await lstat(path)
  if(!info.isFile()||info.isSymbolicLink()||info.size<=0||info.size>max||!contained(job,await realpath(path))) throw Error('expert-invalid-output-file')
  return await readFile(path,{ signal })
}
async function pythonExecutable(base:string,folder:string) {
  const path=await realpath(join(base,'runtime',folder,'venv','Scripts','python.exe'))
  if(!contained(base,path)) throw Error('expert-invalid-python-runtime')
  return path
}
type PythonAdapterContext={ root:string;scriptsRoot:string;spawner:ExpertTreeSpawner }

export function verifyPdfReceipt(value:unknown,inputHash:string,text:Buffer,images:readonly Buffer[]) {
  if(!object(value)||value['status']!=='succeeded'||value['sourceSha256']!==inputHash
    ||value['renderScale']!==2.5||value['pages']!==images.length||images.length<1||images.length>4
    ||value['textSha256']!==sha(text)||!Array.isArray(value['images'])||value['images'].length!==images.length
    ||images.reduce((total,b)=>total+b.length,0)>24*1024**2) throw Error('expert-invalid-pdf-receipt')
  const description=new TextDecoder('utf-8',{ fatal:true }).decode(text)
  if(!description.trim()||description.length>20_000) throw Error('expert-invalid-pdf-text')
  images.forEach((bytes,i)=>{
    const entry=value['images'] as unknown[]
    const row=entry[i]
    if(!object(row)||row['page']!==i+1||row['file']!=='page-'+(i+1)+'.png'||row['sha256']!==sha(bytes)
      ||row['bytes']!==bytes.length||bytes.length<24||bytes.length>6*1024**2
      ||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR'
      ||row['width']!==bytes.readUInt32BE(16)||row['height']!==bytes.readUInt32BE(20)
      ||!positive(row['width'])||!positive(row['height'])||row['width']>3200||row['height']>3200||row['width']*row['height']>8_000_000) throw Error('expert-invalid-pdf-receipt')
  })
  return { pages:images.length,text:description,images:images.map(bytes=>({ mime:'image/png' as const,bytes })) }
}

/** Parse PDF with an owned CPU process before borrowing GPU. All page images
 * and extracted text are checked against the exact source hash; no cloud OCR. */
export async function convertPdfLocal(ctx:PythonAdapterContext,pdf:Buffer,signal:AbortSignal) {
  signal.throwIfAborted()
  if(pdf.length<8||pdf.length>32*1024**2||pdf.toString('ascii',0,5)!=='%PDF-') throw Error('expert-pdf-required')
  const { base,id,job }=await createJob(ctx.root)
  try{
    await writeFile(join(job,'report.pdf'),pdf,{ flag:'wx',signal })
    await runExpertTree(ctx.spawner,{ python:await pythonExecutable(base,'pdf-local'),script:join(ctx.scriptsRoot,'phoenix-local-expert-pdf.py'),
      cwd:job,root:base,input:{ jobId:id },timeoutMs:60_000,cpuOnly:true },signal)
    const raw=await readOwnedFile(job,'pdf-receipt.json',8192,signal)
    const receipt:unknown=JSON.parse(raw.toString('utf8'))
    if(!object(receipt)||!Number.isSafeInteger(receipt['pages'])||!positive(receipt['pages'])||receipt['pages']>4) throw Error('expert-invalid-pdf-receipt')
    const text=await readOwnedFile(job,'text.txt',128*1024,signal)
    const images:Buffer[]=[]
    for(let i=1;i<=receipt['pages'];i++) images.push(await readOwnedFile(job,'page-'+i+'.png',6*1024**2,signal))
    return verifyPdfReceipt(receipt,sha(pdf),text,images)
  }finally{
    // The original attachment remains in its authorized store. Remove only
    // this job's known transient derivative names (no recursive deletion).
    for(const file of ['report.pdf','text.txt','pdf-receipt.json','page-1.png','page-2.png','page-3.png','page-4.png']) await unlink(join(job,file)).catch(()=>undefined)
    await rmdir(job).catch(()=>undefined)
  }
}

export function verifyWebpReceipt(value:unknown,inputHash:string,png:Buffer) {
  if(!object(value)||value['status']!=='succeeded'||value['format']!=='png'||value['sourceSha256']!==inputHash
    ||value['outputSha256']!==sha(png)||value['bytes']!==png.length||png.length<24||png.length>12*1024**2
    ||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||png.toString('ascii',12,16)!=='IHDR'
    ||value['width']!==png.readUInt32BE(16)||value['height']!==png.readUInt32BE(20)
    ||!positive(value['width'])||!positive(value['height'])||value['width']>8192||value['height']>8192
    ||value['width']*value['height']>8_000_000)throw Error('expert-invalid-webp-receipt')
  return { mime:'image/png' as const,bytes:png }
}

export async function convertWebpLocal(ctx:PythonAdapterContext,webp:Buffer,signal:AbortSignal) {
  signal.throwIfAborted()
  if(webp.length<12||webp.length>12*1024**2||webp.toString('ascii',0,4)!=='RIFF'||webp.toString('ascii',8,12)!=='WEBP'
    ||webp.readUInt32LE(4)+8!==webp.length)throw Error('expert-webp-required')
  const { base,id,job }=await createJob(ctx.root)
  try{
    await writeFile(join(job,'image.webp'),webp,{ flag:'wx',signal })
    await runExpertTree(ctx.spawner,{ python:await pythonExecutable(base,'pdf-local'),script:join(ctx.scriptsRoot,'phoenix-local-expert-pdf.py'),
      cwd:job,root:base,input:{ jobId:id,mode:'webp' },timeoutMs:60_000,cpuOnly:true },signal)
    const raw=await readOwnedFile(job,'image-receipt.json',8192,signal)
    const png=await readOwnedFile(job,'image.png',12*1024**2,signal)
    return verifyWebpReceipt(JSON.parse(raw.toString('utf8')) as unknown,sha(webp),png)
  }finally{
    for(const file of ['image.webp','image.png','image-receipt.json'])await unlink(join(job,file)).catch(()=>undefined)
    await rmdir(job).catch(()=>undefined)
  }
}

/** Input bytes are from the current session's authorized immutable attachment, not a path supplied by the model. */
export async function runSegmentationLocal(ctx:PythonAdapterContext,modality:VolumeModality,volume:Buffer,signal:AbortSignal) {
  signal.throwIfAborted()
  if(volume.length>maximumVolumeBytes) throw Error('expert-volume-too-large')
  const name=volumeInputName(volume)
  const { base,id,job }=await createJob(ctx.root)
  const inputHash=sha(volume)
  await writeFile(join(job,name),volume,{ flag:'wx',signal })
  await runExpertTree(ctx.spawner,{ python:await pythonExecutable(base,'totalseg-2.18.0'),script:join(ctx.scriptsRoot,'phoenix-local-expert-segment.py'),
    cwd:job,root:base,input:{ jobId:id,modality },timeoutMs:1_800_000 },signal)
  const mask=await readOwnedFile(job,'mask.nii.gz',maximumVolumeBytes,signal)
  if(niftiInputName(mask)!=='input.nii.gz') throw Error('expert-invalid-segmentation-mask')
  const raw=await readOwnedFile(job,'receipt.json',8192,signal)
  const receipt=verifySegmentationReceipt(JSON.parse(raw.toString('utf8')) as unknown,modality,inputHash,mask,name)
  if(name==='input.zip'){
    const converted=await readOwnedFile(job,'input.nii.gz',maximumVolumeBytes,signal)
    if(niftiInputName(converted)!=='input.nii.gz'||sha(converted)!==receipt.convertedHash) throw Error('expert-converted-volume-integrity')
  }
  return { mask,receipt }
}
export async function runEcgLocal(ctx:PythonAdapterContext,digital:DigitalEcg,signal:AbortSignal) {
  signal.throwIfAborted()
  const prepared=prepareDigitalEcg(digital)
  const { base,id,job }=await createJob(ctx.root)
  const input=Buffer.from(JSON.stringify(prepared))
  const inputHash=sha(input)
  await writeFile(join(job,'ecg-input.json'),input,{ flag:'wx',signal })
  await runExpertTree(ctx.spawner,{ python:await pythonExecutable(base,'ecg-fm'),script:join(ctx.scriptsRoot,'phoenix-local-expert-ecg.py'),
    cwd:job,root:base,input:{ jobId:id },timeoutMs:300_000 },signal)
  const out=await readOwnedFile(job,'ecg-scores.json',1024**2,signal)
  const receipt:unknown=JSON.parse(out.toString('utf8'))
  const scores=verifyEcgReceipt(receipt,inputHash,prepared.seconds)
  const report=await readOwnedFile(job,'ecg-report.pdf',32*1024**2,signal)
  const reportReceipt=verifyCardioReportReceipt(object(receipt)?receipt['report']:undefined,inputHash,prepared.seconds,report)
  return { result:{ ...scores,report:reportReceipt },report,outputHash:sha(out) }
}

export function verifyEcgImageReportReceipt(value:unknown,inputHash:string,pdf:Buffer){
  if(!object(value)||value['medicalUse']!=='research-support-only'||value['sourceSha256']!==inputHash
    ||value['reportSha256']!==sha(pdf)||value['bytes']!==pdf.length||value['specialistExecuted']!==true
    ||value['measurements']!==null||value['anatomicalLocalization']!==null
    ||!Number.isSafeInteger(value['pages'])||Number(value['pages'])<1||Number(value['pages'])>10
    ||pdf.length<20||pdf.length>32*1024**2||pdf.toString('ascii',0,5)!=='%PDF-'||!pdf.subarray(-32).toString('ascii').includes('%%EOF')
    ||!Array.isArray(value['resolution'])||value['resolution'].length!==2
    ||!value['resolution'].every(x=>Number.isSafeInteger(x)&&x>0)||value['resolution'][0]*value['resolution'][1]>20_000_000)throw Error('expert-invalid-ecg-image-report')
  const low=value['resolution'][0]<1000||value['resolution'][1]<500
  const range=value['contrastRange']
  if(!Number.isInteger(range)||Number(range)<0||Number(range)>255)throw Error('expert-invalid-ecg-image-contrast')
  const noContrast=Number(range)<16
  if(value['status']!==(low?'insufficient-image-resolution':noContrast?'insufficient-image-content':'research-only')||value['modelObservationsIncluded']!==(!low&&!noContrast))throw Error('expert-invalid-ecg-image-quality')
  return { medicalUse:'research-support-only' as const,sourceSha256:inputHash,reportSha256:sha(pdf),pages:value['pages'],
    resolution:value['resolution'],status:value['status'],specialistExecuted:true,contrastRange:range,modelObservationsIncluded:!low&&!noContrast,measurements:null,anatomicalLocalization:null }
}

export async function runPulseImageReportLocal(ctx:PythonAdapterContext,original:Buffer,qualitativeText:string,signal:AbortSignal){
  if(!Buffer.isBuffer(original)||original.length<8||original.length>20*1024**2||!qualitativeText.trim()||qualitativeText.length>4000)throw Error('expert-invalid-image-report-input')
  const { base,id,job }=await createJob(ctx.root)
  const inputHash=sha(original)
  try{
    await writeFile(join(job,'ecg-image.bin'),original,{ flag:'wx',signal })
    await writeFile(join(job,'image-inference.json'),JSON.stringify({ backend:'PULSE-7B',revision:'3b497b425ade2717f76ba0b14202823b83668011',
      status:'succeeded',inputSha256:inputHash,qualitativeText,outputSha256:sha(Buffer.from(qualitativeText)) }),{ flag:'wx',signal })
    await runExpertTree(ctx.spawner,{ python:await pythonExecutable(base,'ecg-fm'),script:join(ctx.scriptsRoot,'phoenix-local-expert-ecg-image-report.py'),
      cwd:job,root:base,input:{ jobId:id },timeoutMs:60_000,cpuOnly:true },signal)
    const pdf=await readOwnedFile(job,'ecg-image-report.pdf',32*1024**2,signal)
    const receipt=verifyEcgImageReportReceipt(JSON.parse((await readOwnedFile(job,'image-report-receipt.json',8192,signal)).toString('utf8')) as unknown,inputHash,pdf)
    return { report:pdf,result:{ ...receipt,backend:'PULSE-7B',revision:'3b497b425ade2717f76ba0b14202823b83668011',unverifiedModelObservations:receipt.modelObservationsIncluded?qualitativeText:null },outputHash:sha(pdf) }
  }finally{
    // Only this newly-created job's known files, not a user attachment or other job.
    for(const file of ['ecg-image.bin','image-inference.json','ecg-image-report.pdf','image-report-receipt.json'])await unlink(join(job,file)).catch(()=>undefined)
    await rmdir(job).catch(()=>undefined)
  }
}

/** Render actual digital samples, run every window with one PULSE process, and
 * produce a source-bound research PDF. Never infer samples from a photo. */
export async function runPulseDigitalLocal(ctx:PythonAdapterContext,digital:DigitalEcg,run:(images:readonly { mime:'image/png';bytes:Buffer }[],signal:AbortSignal)=>Promise<string[]>,signal:AbortSignal){
  const prepared=prepareDigitalEcg(digital)
  const input=Buffer.from(JSON.stringify(prepared)),inputHash=sha(input),count=prepared.seconds/5
  const { base,id,job }=await createJob(ctx.root)
  const script=join(ctx.scriptsRoot,'phoenix-local-expert-pulse-digital.py')
  const files=['digital.json','charts.json','pulse-results.json','pulse-digital-report.pdf','pulse-digital-receipt.json',...Array.from({ length:count },(_,i)=>'window-'+(i+1)+'.png')]
  try{
    await writeFile(join(job,'digital.json'),input,{ flag:'wx',signal })
    const python=await pythonExecutable(base,'ecg-fm')
    const step=(mode:string)=>runExpertTree(ctx.spawner,{ python,script,cwd:job,root:base,
      input:{ jobId:id,mode },timeoutMs:120_000,cpuOnly:true },signal)
    await step('chart')
    const charts:unknown=JSON.parse((await readOwnedFile(job,'charts.json',16384,signal)).toString('utf8'))
    if(!object(charts)||charts['sourceSha256']!==inputHash||!Array.isArray(charts['windows'])||charts['windows'].length!==count)throw Error('pulse-digital-invalid-charts')
    const images:{ mime:'image/png';bytes:Buffer }[]=[]
    for(let i=0;i<count;i++){
      const chart=charts['windows'][i] as unknown
      const bytes=await readOwnedFile(job,'window-'+(i+1)+'.png',12*1024**2,signal)
      if(!object(chart)||chart['index']!==i+1||chart['startSeconds']!==i*5||chart['endSeconds']!==(i+1)*5||chart['sha256']!==sha(bytes)||chart['bytes']!==bytes.length||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('pulse-digital-invalid-window')
      images.push({ mime:'image/png',bytes })
    }
    const outputs=await run(images,signal)
    if(outputs.length!==count||outputs.some(t=>typeof t!=='string'||!t.trim()||t.length>4000))throw Error('pulse-digital-invalid-inference')
    const windows=outputs.map((qualitativeText,i)=>{
      const image=images[i]
      if(!image)throw Error('pulse-digital-missing-window')
      return { inputSha256:sha(image.bytes),outputSha256:sha(Buffer.from(qualitativeText)),qualitativeText }
    })
    await writeFile(join(job,'pulse-results.json'),JSON.stringify({
      sourceSha256:inputHash,backend:'PULSE-7B',revision:'3b497b425ade2717f76ba0b14202823b83668011',windows,
    }),{ flag:'wx',signal })
    await step('report')
    const report=await readOwnedFile(job,'pulse-digital-report.pdf',32*1024**2,signal)
    const r:unknown=JSON.parse((await readOwnedFile(job,'pulse-digital-receipt.json',8192,signal)).toString('utf8'))
    if(!object(r)||r['sourceSha256']!==inputHash||r['reportSha256']!==sha(report)||r['bytes']!==report.length||r['windows']!==count||r['medicalUse']!=='research-support-only'||r['specialistExecuted']!==true||r['measurements']!==null||r['anatomicalLocalization']!==null||!Number.isSafeInteger(r['pages'])||Number(r['pages'])<count*2||Number(r['pages'])>count*10||report.toString('ascii',0,5)!=='%PDF-'||!report.subarray(-32).toString('ascii').includes('%%EOF'))throw Error('pulse-digital-invalid-report')
    return { report,result:{ ...r,backend:'PULSE-7B',revision:'3b497b425ade2717f76ba0b14202823b83668011',durationSeconds:prepared.seconds,windowSeconds:5,leadCount:12,unverifiedModelObservations:outputs.map((text,i)=>({ startSeconds:i*5,endSeconds:(i+1)*5,text })) },outputHash:sha(report) }
  }finally{
    for(const file of files)await unlink(join(job,file)).catch(()=>undefined)
    await rmdir(job).catch(()=>undefined)
  }
}
