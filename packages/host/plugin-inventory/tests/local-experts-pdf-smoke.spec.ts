import { expect,it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@phoenix-ai/cordis'
import LocalSubprocessRuntime from '../../../subprocess/subprocess-local/src/index.ts'
import { convertPdfLocal,convertWebpLocal } from '../src/local-experts/python-adapters.ts'

const root=process.env.PHOENIX_EXPERT_CPU_SMOKE_ROOT
it.skipIf(process.platform!=='win32'||!root)('real installed PDFium converts a synthetic report through the Host local subprocess service',async()=>{
  if(!root) throw Error('missing expert smoke root')
  const ctx=new Context()
  const fiber=await ctx.plugin(LocalSubprocessRuntime)
  try{
    const synthetic=await readFile(join(root,'fixtures','qualify-medical-report.pdf'))
    const spawner=ctx.get('subprocess')
    if(!spawner) throw Error('local subprocess service unavailable')
    const converted=await convertPdfLocal({ root,scriptsRoot:fileURLToPath(new URL('../workers/',import.meta.url)),
      spawner },synthetic,new AbortController().signal)
    expect(converted.pages).toBe(1)
    expect(converted.text).toContain('Synthetic sodium 140 mmol/L')
    expect(converted.images[0]?.bytes.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a')
  }finally{await fiber.dispose()}
},90_000)

it.skipIf(process.platform!=='win32'||!root)('real installed Pillow converts the public CT WebP through the Host local subprocess service',async()=>{
  if(!root)throw Error('missing expert smoke root')
  const ctx=new Context()
  const fiber=await ctx.plugin(LocalSubprocessRuntime)
  try{
    const spawner=ctx.get('subprocess')
    if(!spawner)throw Error('local subprocess service unavailable')
    const webp=await readFile(join(root,'fixtures','qualify-medgemma-ct.webp'))
    const image=await convertWebpLocal({ root,scriptsRoot:fileURLToPath(new URL('../workers/',import.meta.url)),spawner },webp,new AbortController().signal)
    expect(image.mime).toBe('image/png')
    expect(image.bytes.readUInt32BE(16)).toBe(512)
    expect(image.bytes.readUInt32BE(20)).toBe(512)
  }finally{await fiber.dispose()}
},90_000)
