import { describe,expect,it,vi } from 'vitest'
import { createHash } from 'node:crypto'
import { currentExpertReferences, installLocalExpertTools } from '../src/local-expert-tools.ts'
import type { Context } from '@phoenix-ai/cordis'

const image={ type:'image',attachment:{ attachmentId:'fresh-image',mediaType:'image/png',bytes:8,width:1,height:1 } }
const file={ type:'file',attachment:{ attachmentId:'sha256:'+'a'.repeat(64),mediaType:'application/json',bytes:8,name:'ecg.json' } }
const events=(content:unknown[])=>[
  { type:'user/message',data:{ source:{ kind:'user' },content:[{ ...image,attachment:{ ...image.attachment,attachmentId:'historic' } }] } },
  { type:'turn/start',data:{} },
  { type:'user/message',data:{ source:{ kind:'user' },content } },
  { type:'tool/result',data:{ content:[file] } },
]
describe('expert current-turn authorization',()=>{
  it('never reuses historic or tool-created sources',()=>{
    expect(currentExpertReferences(events([image])).images.map(x=>x.attachmentId)).toEqual(['fresh-image'])
    expect(currentExpertReferences(events([image])).files).toEqual([])
    expect(currentExpertReferences(events([]))).toEqual({ images:[],files:[] })
  })
  it('cloud provider fails before reading any attachment or invoking expert',async()=>{
    const tools=new Map<string,{ execute:(raw:unknown,exec:unknown)=>Promise<unknown> }>()
    const readImage=vi.fn(),executeLocalExpert=vi.fn()
    const ctx={ get:()=>({ localExpertStatus:async()=>[],executeLocalExpert }),
      tools:{ register:(d:{ name:string;execute:(raw:unknown,exec:unknown)=>Promise<unknown> })=>{tools.set(d.name,d)} },
      attachments:{ readImage } } as unknown as Context
    installLocalExpertTools(ctx,'win32')
    const run=tools.get('local_ecg_expert')
    expect(run).toBeDefined()
    await expect(run?.execute({ question:'analiza' },{ signal:new AbortController().signal,agent:{ options:{ provider:'openai' },session:{ events:events([image]) } } })).rejects.toThrow(/local/i)
    expect(readImage).not.toHaveBeenCalled()
    expect(executeLocalExpert).not.toHaveBeenCalled()
  })
  it('registers only retained experts and rejects a photo as digital ECG',async()=>{
    const tools=new Map<string,{ execute:(raw:unknown,exec:unknown)=>Promise<unknown> }>()
    const readImage=vi.fn(),executeLocalExpert=vi.fn()
    const ctx={ get:()=>({ localExpertStatus:async()=>[],executeLocalExpert }),
      tools:{ register:(d:{ name:string;execute:(raw:unknown,exec:unknown)=>Promise<unknown> })=>{tools.set(d.name,d)} },
      attachments:{ readImage } } as unknown as Context
    installLocalExpertTools(ctx,'win32')
    expect([...tools.keys()]).toEqual(['local_expert_status','local_ecg_expert','local_ecg_image_expert','local_anatomy_segmentation','local_music_generation'])
    const e={ signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },session:{ events:events([image]) } } }
    await expect(tools.get('local_ecg_expert')?.execute({},e)).rejects.toThrow(/digital/i)
    expect(readImage).not.toHaveBeenCalled()
    expect(executeLocalExpert).not.toHaveBeenCalled()
  })
  it('routes a current single-series DICOM ZIP to the local anatomy worker',async()=>{
    const tools=new Map<string,{ execute:(raw:unknown,exec:unknown)=>Promise<unknown> }>()
    const data=Buffer.from([0x50,0x4b,3,4,0,0,0,0])
    const zip={ type:'file',attachment:{ attachmentId:'dicom',mediaType:'application/zip',bytes:data.length,name:'serie.zip' } }
    const readFile=vi.fn(async()=>({ ref:zip.attachment,data }))
    const executeLocalExpert=vi.fn(async()=>({ kind:'segment',mask:Buffer.from('mask'),receipt:{ sourceFormat:'dicom-zip' },outputHash:'a'.repeat(64) }))
    const ctx={ get:()=>({ localExpertStatus:async()=>[],executeLocalExpert }),
      tools:{ register:(d:{ name:string;execute:(raw:unknown,exec:unknown)=>Promise<unknown> })=>{tools.set(d.name,d)} },
      attachments:{ readFile,saveFile:async()=>({ attachmentId:'result',mediaType:'application/gzip',bytes:4 }) } } as unknown as Context
    installLocalExpertTools(ctx,'win32')
    const e={ signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },session:{ events:events([zip]) } } }
    await tools.get('local_anatomy_segmentation')?.execute({ modality:'ct-volume' },e)
    expect(executeLocalExpert).toHaveBeenCalledWith(expect.objectContaining({ request:expect.objectContaining({ expertId:'anatomy-segment',modality:'ct-volume',
      attachments:[{ ref:'dicom',kind:'ct-volume' }] }),payload:{ kind:'segment',volume:data } }),e.signal)
  })
  it('passes exact current digital ECG JSON to the retained expert without reading old attachments',async()=>{
    const tools=new Map<string,{ execute:(raw:unknown,exec:unknown)=>Promise<unknown> }>()
    const data=Buffer.from('{"a":10}')
    const readFile=vi.fn(async()=>({ ref:file.attachment,data }))
    const pdf=Buffer.from('%PDF-1.4 test'); const saveFile=vi.fn(async()=>({ attachmentId:'report',mediaType:'application/pdf',bytes:pdf.length,name:'informe-ecg.pdf' })); const executeLocalExpert=vi.fn(async()=>({ kind:'ecg',result:{ window:1 },report:pdf,outputHash:'a'.repeat(64) }))
    const ctx={ get:()=>({ localExpertStatus:async()=>[],executeLocalExpert }),
      tools:{ register:(d:{ name:string;execute:(raw:unknown,exec:unknown)=>Promise<unknown> })=>{tools.set(d.name,d)} },
      attachments:{ readFile,saveFile } } as unknown as Context
    installLocalExpertTools(ctx,'win32')
    const e={ signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },session:{ events:events([file]) } } }
    const result=await tools.get('local_ecg_expert')?.execute({},e); expect(saveFile).toHaveBeenCalledWith({ data:pdf,mediaType:'application/pdf',name:'informe-ecg.pdf' }); expect(result).toMatchObject({ attachment:{ attachmentId:'report' } })
    expect(executeLocalExpert).toHaveBeenCalledWith(expect.objectContaining({ request:expect.objectContaining({
      expertId:'ecg-image',modality:'ecg-signal',attachments:[{ ref:file.attachment.attachmentId,kind:'ecg-signal' }],
    }),payload:{ kind:'ecg',digital:{ a:10 } } }),e.signal)
    expect(readFile).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ text:expect.stringContaining(createHash('sha256').update(data).digest('hex')) })
    expect(tools.has('local_medical_expert')).toBe(false)
  })
  it('routes the exact current photo to the visual ECG expert and returns the native report',async()=>{
    const tools=new Map<string,{ execute:(raw:unknown,exec:unknown)=>Promise<unknown> }>()
    const data=Buffer.from('89504e470d0a1a0a','hex')
    const report=Buffer.from('%PDF-1.4 report')
    const readImage=vi.fn(async()=>({ ref:image.attachment,data }))
    const saveFile=vi.fn(async()=>({ attachmentId:'image-report',mediaType:'application/pdf',bytes:report.length,name:'informe-ecg-imagen.pdf' }))
    const executeLocalExpert=vi.fn(async()=>({ kind:'ecg-image',result:{ medicalUse:'research-support-only',specialistExecuted:true },report,outputHash:'a'.repeat(64) }))
    const ctx={
      get:()=>({ localExpertStatus:async()=>[],executeLocalExpert }),
      tools:{ register:(d:{ name:string;execute:(raw:unknown,exec:unknown)=>Promise<unknown> })=>tools.set(d.name,d) },
      attachments:{ readImage,saveFile },
    } as unknown as Context
    installLocalExpertTools(ctx,'win32')
    const e={ signal:new AbortController().signal,agent:{ options:{ provider:'phoenix-local' },session:{ events:events([image]) } } }
    const result=await tools.get('local_ecg_image_expert')?.execute({},e)
    expect(executeLocalExpert).toHaveBeenCalledWith(expect.objectContaining({
      request:expect.objectContaining({ expertId:'ecg-image',modality:'image',attachments:[{ ref:'fresh-image',kind:'image' }] }),
      payload:{ kind:'ecg-image',image:{ mime:'image/png',bytes:data } },
    }),e.signal)
    expect(saveFile).toHaveBeenCalledWith({ data:report,mediaType:'application/pdf',name:'informe-ecg-imagen.pdf' })
    expect(result).toMatchObject({ attachment:{ attachmentId:'image-report' } })
    expect(readImage).toHaveBeenCalledOnce()
    await expect(tools.get('local_ecg_image_expert')?.execute({}, { ...e,agent:{ ...e.agent,options:{ provider:'openai' } } })).rejects.toThrow(/local/i)
    expect(readImage).toHaveBeenCalledOnce()
  })
})
