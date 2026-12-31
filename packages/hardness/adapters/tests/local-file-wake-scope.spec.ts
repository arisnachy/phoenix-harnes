import { mkdtemp,mkdir,writeFile,unlink,rm,rmdir,symlink,realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname,join,resolve } from 'node:path'
import { afterEach,describe,expect,it } from 'vitest'
import { authorizeLocalFileScope,sampleLocalFile,localFileChange } from '../src/local-file-wake-scope.ts'

const roots:string[]=[]
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'phoenix-file-wake-qa-'));roots.push(root)
  await mkdir(join(root,'incoming'))
  return root
}
afterEach(async()=>{
  for(const root of roots.splice(0)){
    if(resolve(dirname(root))===resolve(tmpdir())&&root.includes('phoenix-file-wake-qa-'))await rm(root,{ recursive:true,force:true })
  }
})

describe('scoped native local file observation',()=>{
  it('detects actual creation, modification, deletion and duplicate sampling without file contents',async()=>{
    const root=await fixture(),path=join(root,'incoming','report.txt')
    const scope=await authorizeLocalFileScope(root,'incoming/report.txt')
    const missing=await sampleLocalFile(scope);expect(missing.state).toBe('absent')
    await writeFile(path,'fictional data A')
    const created=await sampleLocalFile(scope);expect(localFileChange(missing,created)).toBe('created')
    expect(JSON.stringify(created)).not.toContain('fictional data A')
    expect(localFileChange(created,await sampleLocalFile(scope))).toBeUndefined()
    await writeFile(path,'a longer synthetic value B')
    const changed=await sampleLocalFile(scope);expect(localFileChange(created,changed)).toBe('modified')
    await unlink(path);expect(localFileChange(changed,await sampleLocalFile(scope))).toBe('deleted')
  })
  it('rejects absolute, traversal, alternate-stream and ambiguous device paths',async()=>{
    const root=await fixture()
    for(const path of ['../secret.txt','incoming/../report.txt','C:/secret.txt','/etc/passwd','\\\\host\\share\\f','incoming/a.txt:secret','incoming/NUL.txt','incoming/file.','incoming/*.txt','incoming/a?.txt','incoming/CON .txt']){
      await expect(authorizeLocalFileScope(root,path)).rejects.toThrow()
    }
  })
  it('does not follow symlinked parents or a re-targeted authorized directory',async()=>{
    const root=await fixture(),outside=await fixture()
    await writeFile(join(outside,'outside.txt'),'never read')
    await symlink(await realpath(outside),join(root,'escape'),process.platform==='win32'?'junction':'dir')
    await expect(authorizeLocalFileScope(root,'escape/outside.txt')).rejects.toThrow()
    const scope=await authorizeLocalFileScope(root,'incoming/report.txt')
    await rmdir(join(root,'incoming'))
    await symlink(await realpath(outside),join(root,'incoming'),process.platform==='win32'?'junction':'dir')
    await expect(sampleLocalFile(scope)).rejects.toThrow()
  })
  it('rejects a directory and a missing parent instead of treating them as files',async()=>{
    const root=await fixture()
    await expect(authorizeLocalFileScope(root,'incoming')).rejects.toThrow()
    await expect(authorizeLocalFileScope(root,'missing/report.txt')).rejects.toThrow()
  })
})
