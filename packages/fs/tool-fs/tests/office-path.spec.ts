import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Context } from '@phoenix-ai/cordis'
import { CallId } from '@phoenix-ai/dsh-llm'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import LocalFileSystem from '@phoenix-ai/dsh-fs-local'
import LocalAttachmentStore from '@phoenix-ai/dsh-attachment-local'
import { exportXlsx, exportDocx, exportPptx, exportTextPdf, projectFileContent } from '@phoenix-ai/dsh-attachment'
import * as ToolFs from '../src/index.ts'

let root:string,workspace:string,ctx:Context
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex')
let serial=0
function call(name:string,args:unknown,cwd:string|undefined=workspace) {
  return ctx.tools.execute({ name,arguments:args,callId:CallId(`office-path-${++serial}`),signal:new AbortController().signal,
    agent:{ session:{ header:cwd ? { cwd } : {} } } as never })
}
function content(result:{ content:{ type:string;text?:string }[] }) { return result.content.filter(x=>x.type==='text').map(x=>x.text).join('') }
const workbook=()=>exportXlsx(JSON.stringify({ sheetName:'Ventas',columns:['Cantidad','Total'],rows:[['9','=A2*125']] }),true)

describe('native Office files in the selected real workspace',()=>{
  beforeEach(async()=>{
    root=await mkdtemp(join(tmpdir(),'phoenix-office-path-'));workspace=join(root,'workspace');await mkdir(workspace)
    ctx=new Context();await ctx.plugin(SystemPrompt);await ctx.plugin(ToolRuntime,{ mode:'native' })
    await ctx.plugin(LocalFileSystem,{ cwd:workspace });await ctx.plugin(LocalAttachmentStore,{ dshHome:join(root,'store') });await ctx.plugin(ToolFs)
  })
  afterEach(async()=>{ await ctx.fiber.dispose();await rm(root,{ recursive:true,force:true }) })
  it('reads a real workbook, returns a verified edited copy and leaves original bytes intact',async()=>{
    expect(ctx.tools.schemas().map(x=>x.name),String(!!ctx.get('attachments'))).toContain('phoenix_office_read_path')
    const bytes=workbook();await writeFile(join(workspace,'ventas.xlsx'),bytes)
    const first=await call('phoenix_office_read_path',{ file_path:'ventas.xlsx' })
    expect(first.isError,JSON.stringify(first)).toBe(false);expect(content(first)).toContain('A2: 9');expect(content(first)).toContain(hash(bytes))
    const result=await call('phoenix_office_edit_path',{ file_path:'ventas.xlsx',source_sha256:hash(bytes),edits:[{ sheet:'Ventas',cell:'A2',kind:'number',value:10 }] })
    expect(result.isError,JSON.stringify(result)).toBe(false)
    const output=result.content.find(x=>x.type==='file');if(output?.type!=='file')throw Error('missing edited workbook')
    const stored=await ctx.attachments.readFile(output.attachment,new AbortController().signal)
    expect(projectFileContent(stored.ref,stored.data,10000)?.text).toContain('A2: 10')
    expect(projectFileContent(stored.ref,stored.data,10000)?.text).toContain('=A2*125 [no cached result]')
    expect(hash(await readFile(join(workspace,'ventas.xlsx')))).toBe(hash(bytes))
  })
  it('reads Word, PowerPoint, PDF and notes in the same authorized workspace',async()=>{
    const items=[
      ['informe.docx',exportDocx('# Informe\nResultado verificado'),'Resultado verificado'],
      ['presentacion.pptx',exportPptx(JSON.stringify({ slides:[{ title:'Estado',body:'En curso' }] })),'En curso'],
      ['informe.pdf',exportTextPdf('Resultado verificado'),'Resultado verificado'],
      ['nota.txt',Buffer.from('Nota de prueba'),'Nota de prueba'],
    ] as const
    for(const [name,bytes,expected] of items){
      await writeFile(join(workspace,name),bytes)
      const result=await call('phoenix_office_read_path',{ file_path:name })
      expect(result.isError,JSON.stringify(result)).toBe(false);expect(content(result)).toContain(expected)
      expect(content(result)).toContain(hash(bytes))
    }
  })
  it('rejects outside-workspace and absent workspace, stale hash, unsupported file and malicious formula',async()=>{
    const bytes=workbook();await writeFile(join(root,'outside.xlsx'),bytes);await writeFile(join(workspace,'ventas.xlsx'),bytes)
    expect((await call('phoenix_office_read_path',{ file_path:'../outside.xlsx' })).isError).toBe(true)
    const absolute=await call('phoenix_office_read_path',{ file_path:join(root,'outside.xlsx') })
    expect(absolute.isError).toBe(true);expect(content(absolute)).toContain('inside the selected workspace')
    const outsideDir=join(root,'external');await mkdir(outsideDir);await writeFile(join(outsideDir,'ventas.xlsx'),bytes)
    await symlink(outsideDir,join(workspace,'alias'),process.platform==='win32'?'junction':'dir')
    const aliased=await call('phoenix_office_read_path',{ file_path:'alias/ventas.xlsx' })
    expect(aliased.isError).toBe(true);expect(content(aliased)).toContain('inside the selected workspace')
    expect((await call('phoenix_office_read_path',{ file_path:'ventas.xlsx' },'')).isError).toBe(true)
    expect((await call('phoenix_office_edit_path',{ file_path:'ventas.xlsx',source_sha256:'0'.repeat(64),edits:[{ sheet:'Ventas',cell:'A2',kind:'number',value:100 }] })).isError).toBe(true)
    expect((await call('phoenix_office_edit_path',{ file_path:'ventas.xlsx',source_sha256:hash(bytes),edits:[{ sheet:'Ventas',cell:'A2',kind:'formula',value:'=RTD(A1)' }] })).isError).toBe(true)
    expect((await call('phoenix_office_read_path',{ file_path:'x.xlsm' })).isError).toBe(true)
    expect(hash(await readFile(join(workspace,'ventas.xlsx')))).toBe(hash(bytes))
  })
})
