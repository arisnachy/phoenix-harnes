import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,existsSync,readFileSync,rmSync,realpathSync} from 'node:fs'
import { tmpdir } from 'node:os'
import {join,relative,isAbsolute,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const script=fileURLToPath(new URL('./phoenix-request-restart.mjs',import.meta.url))
test('restart from a linked worktree writes to the supervisor common control directory',()=>{
 const temp=mkdtempSync(join(tmpdir(),'phoenix-restart-test-')),repo=join(temp,'repo'),wt=join(temp,'wt')
 const git=(args,cwd=temp)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 try{
  git(['init',repo])
  git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Fixture'],repo)
  git(['worktree','add','--detach',wt,'HEAD'],repo)
  execFileSync(process.execPath,[script,'test only'],{cwd:wt,stdio:'pipe'})
  const common=resolve(wt,git(['rev-parse','--git-common-dir'],wt)),specific=resolve(wt,git(['rev-parse','--git-dir'],wt))
  assert.notEqual(common,specific)
  const marker=join(common,'phoenix-host-restart-request.json')
  assert.ok(existsSync(marker))
  assert.equal(JSON.parse(readFileSync(marker,'utf8')).kind,'host-restart')
  assert.ok(!existsSync(join(specific,'phoenix-host-restart-request.json')))
 } finally {
  const real=realpathSync(temp),rel=relative(realpathSync(tmpdir()),real)
  if(!rel.startsWith('..')&&!isAbsolute(rel)&&rel.startsWith('phoenix-restart-test-'))rmSync(real,{recursive:true,force:true})
 }
})
