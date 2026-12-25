import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HarnessError } from '@phoenix-ai/dsh-llm'
import { prepareNikoAnchors, type AnchorDeps } from '../src/local-h3-niko-anchors.ts'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import type { Plan } from '../src/local-h3-production.ts'

const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
const group=Buffer.from('approved group with two actors')
const individual=Buffer.from('approved Abril solo portrait')
const other=Buffer.from('approved Manango solo portrait')
const plan:Plan={ workspace:'test',imagePrompt:'Abril and Manango by the window.',videoPrompt:'They hear thunder.',visualStyle:'anime',durationSeconds:12,
  universalCast:true,characterReferences:[{ name:'Abril',png:individual },{ name:'Manango',png:other }],
  scenes:['[cast: Abril, Manango] Abril looks at Manango.','[cut] [cast: Abril, Manango] [anchor: Abril stands beside Manango by the same window.] Manango looks at Abril.'],dialogue:['',''],nativeAudio:{ language:'Spanish',voice:'natural',soundscape:'rain',music:'N/A' } }
const signal=new AbortController().signal
const base:AnchorDeps & { verifyCanonicalPortrait:(input:{ source:Buffer;portrait:Buffer;subject:string;scene:string })=>Promise<{ status:'match'|'mismatch'|'unclear';sourceSha:string;portraitSha:string;subject:string;modelId:string;proof?:Record<string,unknown> }> }={
  drawGroup:async()=>group,drawScene:async input=>Buffer.from(group.toString()+' '+input.ordinal),lease:async fn=>fn(),verifyAnchor:async()=>({ status:'match' }),
  resolveSpeaker:async()=>{throw new HarnessError('No hay panel individual e identidad inequivoca.','PHOENIX_H3_REFERENCE_REVIEW')},
  verifyCanonicalPortrait:async input=>({ status:'match',sourceSha:hash(input.source),portraitSha:hash(input.portrait),subject:input.subject,modelId:'strata:qwen4-test',proof:{ decision:'match',headComplete:true,visiblePeopleB:1,aHair:'dark',bHair:'dark',aClothing:'pink',bClothing:'pink' } }),
}
test('first universal cast opening recovers verified individual catalog identities, not group crops',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-portrait-'))
  try{
    const anchors=await prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),base,signal)
    assert.equal(anchors.get(1)?.identities.get('abril')?.toString(),individual.toString())
    assert.equal(anchors.get(1)?.identities.get('manango')?.toString(),other.toString())
    const marker=(await readdir(folder)).find(f=>f.includes('catalog-portrait-v1')&&f.endsWith('.json'))
    assert.ok(marker,'catalog evidence must be distinct from an extracted crop')
    const r=JSON.parse(await readFile(join(folder,marker),'utf8'))
    assert.equal(r.status,'match')
    assert.ok([hash(individual),hash(other)].includes(r.portraitSha))
    const resumed=await prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),{ ...base,verifyCanonicalPortrait:async()=>{throw Error('must reuse sealed proof')} },signal)
    assert.equal(resumed.get(1)?.identities.get('abril')?.toString(),individual.toString())
    await writeFile(join(folder,marker),JSON.stringify({ ...r,portraitSha:'wrong' }))
    await assert.rejects(prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),base,signal),/catalogo alterado/i)
  }finally{await rm(folder,{ recursive:true,force:true })}
})
test('ambiguous catalog portrait cannot bypass speaker reference validation',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-portrait-negative-'))
  try{
    await assert.rejects(prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),{ ...base,
      verifyCanonicalPortrait:async input=>({ ...await base.verifyCanonicalPortrait(input),status:'unclear' }) },signal),/identidad|panel/i)
    assert.equal((await readdir(folder)).some(f=>f.includes('catalog-portrait-v1')&&f.endsWith('.json')),false)
  }finally{await rm(folder,{ recursive:true,force:true })}
})

test('claimed match with two actors in the canonical portrait is rejected',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-portrait-group-'))
  try{
    await assert.rejects(prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),{ ...base,
      verifyCanonicalPortrait:async(input)=>{
        const r=await base.verifyCanonicalPortrait(input)
        return { ...r,proof:{ ...r.proof,visiblePeopleB:2 } }
      } },signal),/identidad|panel/i)
  }finally{await rm(folder,{ recursive:true,force:true })}
})

test('same-scene universal cast defers a failed speculative opening to the actual retained predecessor',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-deferred-'))
  try{
    let draws=0,verifyCount=0
    const deps:AnchorDeps={ ...base,
      drawScene:async (input)=>{draws++;return Buffer.from(group.toString()+' '+input.ordinal)},
      verifyAnchor:async (input)=>{verifyCount++;return input.ordinal===1?{ status:'match' }:{ status:'mismatch',reason:'composition: wrong pose' }},
    }
    const timeline=compileNikoTimeline(plan)
    await assert.rejects(prepareNikoAnchors(folder,plan,timeline,deps,signal),/Referencia inicial incorrecta/)
    assert.equal(draws,3)
    const old=await readdir(folder),oldReceipt=old.find(n=>n.startsWith('anchor-2')&&n.endsWith('-retry.verdict.json'))!
    const saved=await readFile(join(folder,oldReceipt)),first=await readFile(join(folder,'anchor-1-identity-v2.png'))
    const deferred={ ...deps,allowDeferredPairedOpening:true as const }
    for(let retry=0;retry<2;retry++){
      const result=await prepareNikoAnchors(folder,plan,timeline,deferred,signal)
      const second=result.get(2)!
      assert.equal(second.deferredOpening,true)
      assert.equal(second.png.toString(),first.toString())
      assert.deepEqual(second.returning.map(r=>r.png),[individual,other])
      assert.deepEqual([...second.identities.values()],[individual,other])
    }
    assert.equal(draws,3);assert.equal(verifyCount,3)
    assert.deepEqual(await readFile(join(folder,oldReceipt)),saved)
    assert.deepEqual(await readFile(join(folder,'anchor-1-identity-v2.png')),first)
  }finally{await rm(folder,{ recursive:true,force:true })}
})

test('universal deferral does not replace an already verified second opening or cross a scene change',async()=>{
  for(const sceneChange of [false,true]){
    const folder=await mkdtemp(join(tmpdir(),'phoenix-universal-deferred-guard-'))
    try{
      const p=sceneChange?{ ...plan,scenes:[plan.scenes[0]!,'[scene change] [transition: Several hours later after traveling to the park.] [cast: Abril, Manango] [anchor: Several hours later at a park.] They walk outdoors.'] }:plan
      let draws=0
      const deps:AnchorDeps={ ...base,drawScene:async (input)=>{draws++;return Buffer.from(group.toString()+' '+input.ordinal)} }
      const timeline=compileNikoTimeline(p)
      if(!sceneChange)await prepareNikoAnchors(folder,p,timeline,deps,signal)
      const result=await prepareNikoAnchors(folder,p,timeline,{ ...deps,allowDeferredPairedOpening:true },signal)
      assert.equal(result.get(2)?.deferredOpening,undefined)
      assert.equal(result.get(2)?.png.toString(),group.toString()+' 2')
      assert.equal(draws,2)
    }finally{await rm(folder,{ recursive:true,force:true })}
  }
})
