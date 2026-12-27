import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile,stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

test('native Windows deploy carries the actual expert workers alongside the Host package',async()=>{
  const root=new URL('../',import.meta.url)
  const pkg=JSON.parse(await readFile(new URL('package.json',root),'utf8')) as { files:string[] }
  const entry=await readFile(new URL('src/index.ts',root),'utf8')
  assert.ok(entry.includes("new URL('../workers/', import.meta.url)"),'worker root must work from src/index.ts and packaged lib/index.js')
  for(const file of ['phoenix-local-expert-ecg-image-report.py','phoenix-local-expert-pulse-digital.py','phoenix-local-expert-segment.py','phoenix-local-expert-pdf.py']){
    assert.ok(pkg.files.includes('workers/'+file),'worker is omitted from production package files: '+file)
    const path=fileURLToPath(new URL('workers/'+file,root))
    assert.ok((await stat(path)).isFile())
  }
})
