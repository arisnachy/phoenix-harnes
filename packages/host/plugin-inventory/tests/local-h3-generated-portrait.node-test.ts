import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HarnessError } from '@phoenix-ai/dsh-llm'
import { buildH3PortraitEditPrompt, prepareNikoAnchors, type AnchorDeps } from '../src/local-h3-niko-anchors.ts'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import type { Plan } from '../src/local-h3-production.ts'
const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex')
const plan:Plan={ workspace:'test',imagePrompt:'Elena and Tomas at the window.',videoPrompt:'Look at a key.',visualStyle:'anime',durationSeconds:12,
  scenes:['[cast: Elena, Tomas] Elena lifts the key.','[cut] [cast: Elena, Tomas] [anchor: Elena holds the key, Tomas faces her.] Tomas looks at the key.'],dialogue:['',''],nativeAudio:{ language:'Spanish',voice:'natural',soundscape:'rain',music:'N/A' } }
const group=Buffer.from('group'),individual=Buffer.from('Elena portrait'),other=Buffer.from('Tomas portrait')
const base:AnchorDeps={ drawGroup:async()=>group,drawScene:async()=>group,lease:async fn=>fn(),verifyAnchor:async()=>({ status:'match' }),
  resolveSpeaker:async (name)=>{if(name==='Elena')throw new HarnessError('Crowded frame','PHOENIX_H3_REFERENCE_REVIEW');return other} }
const signal=new AbortController().signal
const make=(input:{ subject:string;source:Buffer;scene:string;prompt:string },png=individual)=>({ png,model:'flux2-klein-4b-fp8' as const,prompt:buildH3PortraitEditPrompt(input.subject,'young woman with dark hair and cream sweater on the left'),seed:42 as const,
  descriptionEvidence:{ description:'young woman with dark hair and cream sweater on the left',subject:input.subject,modelId:'strata:qwen4-test',sourceSha:hash(input.source),sceneSha:hash(input.scene) },
  evidence:{ status:'match' as const,modelId:'strata:qwen4-test',subject:input.subject,sourceSha:hash(input.source),portraitSha:hash(png),
    proof:{ decision:'match',aHair:'dark',bHair:'dark',aClothing:'cream',bClothing:'cream',headComplete:true,visiblePeopleB:1 } } })
test('generated portrait is separately sealed and reused without pretending it was a crop',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'h3-generated-portrait-'));try{
    let generates=0
    const deps:AnchorDeps={ ...base,resolveGeneratedPortrait:async (input)=>{generates++;return make(input)} }
    const anchors=await prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),deps,signal)
    assert.equal(anchors.get(1)?.identities.get('elena')?.toString(),individual.toString());assert.equal(generates,1)
    const files=await readdir(folder),marker=files.find(f=>f.startsWith('anchor-1-generated-portrait-v1-'))!
    assert.ok(marker);const saved=JSON.parse(await readFile(join(folder,marker),'utf8'));assert.equal(saved.kind,'generated-portrait');assert.equal(saved.sourceSha,hash(group));assert.equal(saved.portraitSha,hash(individual))
    assert.equal(files.some(f=>f.includes('-actor-v2-'+hash('elena').slice(0,16))),false)
    const resumed=await prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),{ ...deps,resolveGeneratedPortrait:async()=>{throw Error('Must reuse exact receipt')} },signal)
    assert.equal(resumed.get(1)?.identities.get('elena')?.toString(),individual.toString())
    await writeFile(join(folder,marker),JSON.stringify({ ...saved,portraitSha:hash(other) }))
    await assert.rejects(prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),deps,signal),/retrato generado/i)
  }finally{await rm(folder,{ recursive:true,force:true })}
})
test('missing opt-in, unrelated errors, negative identity and duplicated candidate fail closed',async()=>{
  for(const mode of ['disabled','transport','negative','duplicate','wrong-description'] as const){
    const folder=await mkdtemp(join(tmpdir(),'h3-generated-portrait-'));try{
      let calls=0
      const deps:AnchorDeps={ ...base,...(mode==='transport'?{ resolveSpeaker:async()=>{throw Error('transport')} }:{}),
        ...(mode==='disabled'?{}:{ resolveGeneratedPortrait:async (input)=>{calls++;const r=make(input,mode==='duplicate'?other:individual);return mode==='negative'?{ ...r,evidence:{ ...r.evidence,status:'mismatch' as const } }:mode==='wrong-description'?{ ...r,descriptionEvidence:{ ...r.descriptionEvidence,subject:'Tomas' } }:r} }) }
      await assert.rejects(prepareNikoAnchors(folder,plan,compileNikoTimeline(plan),deps,signal))
      assert.equal(calls,mode==='disabled'||mode==='transport'?0:1)
    }finally{await rm(folder,{ recursive:true,force:true })}
  }
})
