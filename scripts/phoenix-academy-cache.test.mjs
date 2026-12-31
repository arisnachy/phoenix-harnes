import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { academyCachePlan, installAcademyCache } from './phoenix-academy-cache.mjs'

const args = '--pack p --native n --native-dense-gguf d --ple-gguf l --expert-profile e --expert-cache auto --prefill 4096 --vram-reserve-mib 1536 --kv int8 --vision --spec 2 --max-context 262144 --kv-resident 4096'.split(' ')
const profile = { model_name:'phoenix-qwen4-35b-a3b-swift-academy-185', arch:'qwen4exp_q4_lite',
  exe:'component:strata-q4-lite', quantization:'IQ3_XXS', host:'127.0.0.1', gpu:0, qwen4_mtp_mode:'on',
  qwen4_mtp_spec:3, effort:'high', args, args_written:[...args] }

test('keeps every original setting and applies the entire measured policy once', () => {
  const next = academyCachePlan(profile)
  const flags = [...args,'--prompt-cache-spread','--prompt-cache-tail','--conversation-cache-min-tokens','1024','--prompt-cache-every','8192']
  assert.deepEqual(next,{...profile,args:flags,args_written:flags,env:{STRATA_PREFILL_LAYER_MAJOR:'0'}})
  assert.equal(academyCachePlan(next),undefined)
})

test('customizations and unrelated models remain untouched', () => {
  for (const override of [{model_name:'other'},{arch:'other'},{gpu:1},{args_written:[]},
    {user_args:['--prompt-cache','0']},{env:{STRATA_PREFILL_LAYER_MAJOR:'1'}},{qwen4_mtp_spec:4},
    {args:[...args,'--prompt-cache-tail'],args_written:[...args,'--prompt-cache-tail']}]) {
    assert.equal(academyCachePlan({...profile,...override}),undefined)
  }
})

test('unqualified installations require opt-in, a compatible runtime and a reversible write', t => {
  const root=mkdtempSync(join(tmpdir(),'academy-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const control=join(root,'components','control')
  const engine=join(root,'components','shapes','q4_lite','engine','0.1.94-windows-x86_64-cuda-cuda13')
  for (const dir of [control,engine,join(root,'install')]) mkdirSync(dir,{recursive:true})
  const file=join(root,'install','strata-'+profile.model_name+'.json')
  const original=JSON.stringify(profile)
  writeFileSync(file,original)
  writeFileSync(join(control,'active.json'),JSON.stringify({folder:'0.1.94',version:'0.1.94'}))
  assert.equal(installAcademyCache(root,true),false)
  writeFileSync(join(engine,'strata.exe'),'')
  assert.equal(installAcademyCache(root),false)
  assert.equal(installAcademyCache(root,true),true)
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),academyCachePlan(profile))
  assert.equal(readFileSync(file+'.before-prefix-cache.bak','utf8'),original)
  writeFileSync(file,original)
  assert.equal(installAcademyCache(root,true),false)
  assert.equal(readFileSync(file,'utf8'),original)
})
