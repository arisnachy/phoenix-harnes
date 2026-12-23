import { createHash } from 'node:crypto'
import { mkdtemp,mkdir,readFile,rm,realpath,writeFile,truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe,expect,it,vi } from 'vitest'
import {
  assessNativeNgAudioContinuity,buildNgAudioContinuityReceipt,provisionedNgAudioAssessor,type NgAudioContinuityInput,
} from '../src/local-h3-ng-audio-continuity.ts'

const rate=32000,frames=192,samples=rate*8,full=[0,samples] as const
const H='a'.repeat(64),J='b'.repeat(64),K='c'.repeat(64),L='d'.repeat(64)
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex')
const input=():NgAudioContinuityInput=>({
  candidateSha:H,planSha:J,sourceRelativePath:'output/exact.mp4',frames,sampleRate:rate,
  physicalSeamFrames:[107],speechVerified:true,
  recognizers:[
    { engine:'whisper',candidateSha:H,receiptSha:K,fullTrack:true,checkedSamples:full,timingComplete:true,wordSeconds:[[4.7,5.1]] },
    { engine:'parakeet',candidateSha:H,receiptSha:L,fullTrack:true,checkedSamples:full,timingComplete:true,wordSeconds:[[4.65,5.2]] },
  ],
  vad:{ candidateSha:H,receiptSha:K,checkedSamples:full,voiceSamples:[[150000,160000]] },
  acoustic:{ planSha:J,seams:[{ physicalFrame:107,acousticIntent:'same-environment',beforeEnvironmentId:'rain',afterEnvironmentId:'rain' }] },
})
type Request=NonNullable<ReturnType<typeof buildNgAudioContinuityReceipt>>
function report(req:Request,status='no-large-immediate-acoustic-shift'){
  return { sourceSha256:req.source.sha256,approved:false,audioModified:false,nativeSamples:samples,sampleRate:rate,
    pcmFloat32Sha256:K,seams:req.seams.map(s=>({ ...s,status })) }
}
const signal=new AbortController().signal
describe('native acoustic continuity evidence',()=>{
  it('unions exact ASR timing with actual VAD at physical rather than nominal boundaries',()=>{
    const r=buildNgAudioContinuityReceipt(input())
    expect(r?.seams[0]?.physicalFrame).toBe(107)
    expect(r?.speech.asrSpeechSamples).toEqual([[150400,163200],[148800,166400]])
    expect(r?.speech.vad.voiceSamples).toEqual([[150000,160000]])
  })
  it('rejects unsafe source paths, impossible clocks, incomplete evidence and conflicting seam descriptions',()=>{
    const base=input(),a=base.acoustic!,s=a.seams[0]!
    const bad:unknown[]=[
      { ...base,candidateSha:'bad' },{ ...base,planSha:'bad' },{ ...base,frames:0 },{ ...base,frames:4321 },
      { ...base,frames:1.2 },{ ...base,sampleRate:123 },{ ...base,speechVerified:false },{ ...base,recognizers:undefined },
      { ...base,recognizers:[base.recognizers![0]] },{ ...base,vad:undefined },{ ...base,acoustic:undefined },
      { ...base,physicalSeamFrames:Array(240).fill(1) },{ ...base,physicalSeamFrames:[1.1] },
      { ...base,physicalSeamFrames:[0] },{ ...base,physicalSeamFrames:[frames] },{ ...base,physicalSeamFrames:[107,100] },
      { ...base,acoustic:{ ...a,planSha:K } },{ ...base,acoustic:{ ...a,seams:[] } },
      ...[{ physicalFrame:108 },{ acousticIntent:'bad' },{ beforeEnvironmentId:undefined },{ afterEnvironmentId:'indoors' }]
        .map(p=>({ ...base,acoustic:{ ...a,seams:[{ ...s,...p }] } })),
    ]
    for(const path of ['', 'x'.repeat(241),'/absolute','C:\\other.mp4','../other','output//exact.mp4','./exact.mp4','a\n.mp4'])
      bad.push({ ...base,sourceRelativePath:path })
    for(const invalid of bad)expect(buildNgAudioContinuityReceipt(invalid as NgAudioContinuityInput)).toBeUndefined()
  })
  it('requires each independent recognizer and VAD to cover the exact whole track with valid intervals',()=>{
    const base=input(),[first,second]=base.recognizers!,vad=base.vad!
    expect(first).toBeDefined();expect(second).toBeDefined()
    if(!first||!second)throw Error('Invalid fixture')
    const bad:unknown[]=[{ ...base,recognizers:[first,first] },
      ...[{ engine:'' },{ engine:'x'.repeat(129) },{ candidateSha:J },{ receiptSha:'bad' },{ fullTrack:false },{ timingComplete:false },
        { checkedSamples:[1,samples] },{ checkedSamples:[0,samples-1] },{ wordSeconds:Array(513).fill([1,2]) },
      ].map(p=>({ ...base,recognizers:[first,{ ...second,...p }] })),
      ...[{ candidateSha:J },{ receiptSha:'bad' },{ checkedSamples:[0,samples-1] },{ voiceSamples:Array(513).fill([1,2]) },
        { voiceSamples:[[1.1,2]] },{ voiceSamples:[[-1,2]] },{ voiceSamples:[[2,2]] },{ voiceSamples:[[1,samples+1]] },
        { voiceSamples:[[1]] },{ voiceSamples:[null] },
      ].map(p=>({ ...base,vad:{ ...vad,...p } })),
      ...[null,[1],[NaN,2],[-1,2],[2,2],[1,9]].map(w=>({ ...base,recognizers:[first,{ ...second,wordSeconds:[w] }] })),
      { ...base,recognizers:[{ ...first,wordSeconds:Array(300).fill([1,2]) },{ ...second,wordSeconds:Array(300).fill([1,2]) }] },
    ]
    for(const invalid of bad)expect(buildNgAudioContinuityReceipt(invalid as NgAudioContinuityInput)).toBeUndefined()
    // Real floating endpoint: (257333/32000)*32000 rounds just above the
    // integer sample count; never retain a sample outside the physical clock.
    const boundarySamples=257333,boundary=[0,boundarySamples] as const
    expect(buildNgAudioContinuityReceipt({ ...base,frames:193,
      recognizers:[{ ...first,checkedSamples:boundary,wordSeconds:[[1,boundarySamples/rate]] },{ ...second,checkedSamples:boundary }],
      vad:{ ...vad,checkedSamples:boundary },
    })).toBeUndefined()
  })
  it('rejects malformed/mismatched acoustic reports and never approves a modified output',async()=>{
    const base=input(),r=buildNgAudioContinuityReceipt(base)!
    expect(r).toBeDefined()
    const valid=report(r)
    const bad:unknown[]=[null,[],{ ...valid,sourceSha256:J },{ ...valid,approved:true },{ ...valid,audioModified:true },
      { ...valid,nativeSamples:1 },{ ...valid,sampleRate:48000 },{ ...valid,pcmFloat32Sha256:42 },{ ...valid,pcmFloat32Sha256:'bad' },
      { ...valid,seams:undefined },{ ...valid,seams:[] },{ ...valid,seams:[null] },
      ...[{ physicalFrame:106 },{ acousticIntent:'unknown' },{ status:42 },{ status:'invented' }]
        .map(p=>({ ...valid,seams:[{ ...valid.seams[0],...p }] })),
    ]
    for(const invalid of bad)expect(await assessNativeNgAudioContinuity(base,async()=>invalid,signal)).toMatchObject({
      status:'not-observed',approved:false,
    })
    expect(await assessNativeNgAudioContinuity({ ...base,speechVerified:false },async()=>{throw Error('must not run')},signal))
      .toMatchObject({ status:'not-observed',approved:false })
  })
  it('preserves the original and expresses observed shifts, uncertainty, or no measured jump honestly',async()=>{
    for(const [status,notice] of [
      ['review-persistent-acoustic-shift-seam-obscured',/área de mejora acústica.*4.46 s/iu],
      ['uncertain-insufficient-speech-free-evidence',/No hay evidencia/],
      ['no-large-immediate-acoustic-shift',/no encontro grandes cambios/],
    ] as const){
      const value=await assessNativeNgAudioContinuity(input(),async req=>report(req,status),signal)
      expect(value).toMatchObject({ status:'measured-review',approved:false,notice })
    }
    expect(await assessNativeNgAudioContinuity(input(),async()=>{throw Error('assessor failed')},signal))
      .toMatchObject({ status:'not-observed',approved:false })
    await expect(assessNativeNgAudioContinuity(input(),async()=>{throw Error('must not run')},AbortSignal.abort())).rejects.toThrow()
    const abort=new AbortController()
    await expect(assessNativeNgAudioContinuity(input(),async (req)=>{abort.abort();return report(req)},abort.signal)).rejects.toThrow()
  })
})

// Only the child process is simulated: real SHA pins, exact paths, size limits,
// request and result files, abort propagation and receipt binding are exercised.
const runner=vi.hoisted(()=>({ mode:'valid',calls:0,streamMode:'normal',pathMode:'normal' }))
vi.mock('node:fs',async (importOriginal)=>{
  const real=await importOriginal<typeof import('node:fs')>()
  return { ...real,createReadStream:(...args:Parameters<typeof real.createReadStream>)=>{
    if(runner.streamMode==='invalid')return (async function*(){yield 'non-buffer'})()
    if(runner.streamMode==='grow')return (async function*(){yield Buffer.alloc(32*1024*1024+1)})()
    if(runner.streamMode==='shrink')return (async function*(){yield Buffer.from('x')})()
    return real.createReadStream(...args)
  } }
})
vi.mock('node:path',async (importOriginal)=>{
  const real=await importOriginal<typeof import('node:path')>()
  return { ...real,relative:(from:string,to:string)=>runner.pathMode==='escape'?'../outside.mp4':real.relative(from,to) }
})
vi.mock('node:child_process',()=>({ execFile:(
  _python:string,args:string[],_options:unknown,callback:(error:Error|null,result?:string)=>void,
)=>{
  runner.calls++
  void (async()=>{
    const fs=await import('node:fs/promises'),path=await import('node:path'),crypto=await import('node:crypto')
    const root=args[args.indexOf('--root')+1]!,request=args[args.indexOf('--receipt')+1]!,output=args[args.indexOf('--output')+1]!
    const bytes=await fs.readFile(path.join(root,request))
    const result=path.join(root,output)
    const sha=crypto.createHash('sha256').update(bytes).digest('hex')
    if(runner.mode==='large'){await fs.writeFile(result,'');await fs.truncate(result,2*1024*1024+1)}
    else if(runner.mode==='directory')await fs.mkdir(result)
    else if(runner.mode==='bad-sha')await fs.writeFile(result,JSON.stringify({ inputReceiptSha256:'wrong' }))
    else if(runner.mode==='bad-json')await fs.writeFile(result,'null')
    else if(runner.mode==='missing'){}
    else {
      await fs.writeFile(result,JSON.stringify({ inputReceiptSha256:sha }))
      if(runner.mode==='tamper')await fs.writeFile(path.join(root,'output/exact.mp4'),'tampered')
    }
  })().then(()=>{callback(null,'')},(error:unknown)=>{callback(error instanceof Error?error:Error(String(error)))})
} }))
describe('host-owned acoustic assessor provisioning',()=>{
  it('validates exact file pins and result binding before returning read-only evidence',async()=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'ng-audio-coverage-')))
    try{
      const python=join(root,'python.exe'),script=join(root,'assessor.py'),source=join(root,'output','exact.mp4')
      await mkdir(join(root,'output'))
      for(const file of [python,script,source])await writeFile(file,'native')
      const hash=digest('native')
      const req=buildNgAudioContinuityReceipt({ ...input(),candidateSha:H })!
      const adjusted={ ...req,source:{ ...req.source,sha256:hash } }
      const provision={ python,pythonSha:hash,script,scriptSha:hash,jobRoot:root }
      runner.calls=0
      const run=provisionedNgAudioAssessor(provision)
      await expect(run(adjusted,AbortSignal.abort())).rejects.toThrow()
      expect(runner.calls).toBe(0)
      for(const bad of [{ ...provision,python:'relative.exe' },{ ...provision,pythonSha:'bad' },
        { ...provision,pythonSha:H },{ ...provision,python:root },{ ...provision,jobRoot:root+'/.' },
      ])await expect(provisionedNgAudioAssessor(bad)(adjusted,signal)).rejects.toThrow()
      await expect(run({ ...adjusted,source:{ ...adjusted.source,path:'../outside.mp4' } },signal)).rejects.toThrow()
      try{
        runner.pathMode='escape'
        await expect(run(adjusted,signal)).rejects.toThrow(/fuera del trabajo/)
        runner.pathMode='normal'
        for(const [mode,expected] of [['invalid',/Lectura/],['grow',/excede el límite/],['shrink',/Identidad/]] as const){
          runner.streamMode=mode
          await expect(run(adjusted,signal)).rejects.toThrow(expected)
        }
      }finally{runner.pathMode='normal';runner.streamMode='normal'}
      await truncate(script,1024*1024+1)
      await expect(run(adjusted,signal)).rejects.toThrow()
      await writeFile(script,'native')
      expect(runner.calls).toBe(0)
      for(const mode of ['large','directory','bad-sha','bad-json','missing','tamper']){
        runner.mode=mode
        await expect(run(adjusted,signal)).rejects.toThrow()
        await writeFile(source,'native')
      }
      runner.mode='valid'
      const result=await run(adjusted,signal)
      if(!result||typeof result!=='object'||!('inputReceiptSha256' in result))throw Error('Missing bound receipt')
      expect(result.inputReceiptSha256).toMatch(/^[a-f0-9]{64}$/)
      expect((await readFile(source)).toString()).toBe('native')
    }finally{await rm(root,{ recursive:true,force:true })}
  })
})
