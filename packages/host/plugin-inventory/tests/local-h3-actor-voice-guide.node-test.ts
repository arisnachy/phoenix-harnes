import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtemp,writeFile,rm,readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareNikoActorVoiceGuide } from '../src/local-h3-actor-voice-guide.js'
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
function wav(){const b=Buffer.alloc(44+48000);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(48000,40);b.writeInt16LE(1000,44);return b}
const signal=new AbortController().signal
const base={ revision:'a'.repeat(64),ordinal:1,speaker:'Manango',style:'Original witty speaking cat, round slightly nasal Latin American Spanish',language:'Spanish',line:'Caso cerrado.',maxSeconds:3,recovered:false }
test('durable exact guide is reused without re-synthesis and mismatched bytes fail closed',async()=>{const folder=await mkdtemp(join(tmpdir(),'niko-voice-'));try{const b=wav(),wavPath=join(folder,'source.wav');await writeFile(wavPath,b);let calls=0;const render=async(input: { actorId:string;voiceDesign:string;text:string })=>{calls++;assert.equal(input.voiceDesign,base.style);assert.equal(input.text,base.line);assert.match(input.actorId,/^actor-/);return{ wavPath,receiptPath:'unused',sha256:hash(b),seconds:1 }};const first=await prepareNikoActorVoiceGuide({ ...base,folder },signal,render);const second=await prepareNikoActorVoiceGuide({ ...base,folder,recovered:true },signal,render);assert.equal(calls,1);assert.equal(first.sha,second.sha);assert.deepEqual(first.wav,second.wav);const path=(await readdir(folder)).find(x=>x.endsWith('.wav')&&x!=='source.wav')!;await writeFile(join(folder,path),Buffer.alloc(44));await assert.rejects(prepareNikoActorVoiceGuide({ ...base,folder,recovered:true },signal,render),/alterad|válid|incomplet/i);assert.equal(calls,1)}finally{await rm(folder,{ recursive:true,force:true })}})
test('missing recovered guide refuses regeneration; overlong voice refuses video admission',async()=>{const folder=await mkdtemp(join(tmpdir(),'niko-voice-'));try{const b=wav(),wavPath=join(folder,'source.wav');await writeFile(wavPath,b);let calls=0;const render=async()=>{calls++;return{ wavPath,receiptPath:'unused',sha256:hash(b),seconds:1 }};await assert.rejects(prepareNikoActorVoiceGuide({ ...base,folder,recovered:true },signal,render),/recuperación|conservad/i);assert.equal(calls,0);await assert.rejects(prepareNikoActorVoiceGuide({ ...base,folder,maxSeconds:.5 },signal,render),/duración|tiempo/i)}finally{await rm(folder,{ recursive:true,force:true })}})
import { produceNikoDirector,type NikoProductionDeps } from '../src/local-h3-niko-production.ts'
test('a failed voice preparation never creates an ambiguous render pointer',async()=>{const root=await mkdtemp(join(tmpdir(),'niko-guide-pointer-'));try{let prepared=0;const pin={ gpu:'RTX 3060 12GB',core:'0.47.0',checkpointSha:hash(Buffer.from('model')),graphSha:hash(Buffer.from('graph')),workerSha:hash(Buffer.from('worker')) };const plan={ workspace:root,imagePrompt:'Cat alone on sofa',videoPrompt:'Cat speaks to camera',scenes:['[speaker: Cat] Cat smiles and speaks to camera.','Cat rests quietly.'],dialogue:['Hola.',''],nativeAudio:{ language:'Spanish',voice:'cartoon cat',soundscape:'quiet',music:'N/A' },speakerVoices:[{ speaker:'Cat',voice:'original warm cartoon cat' }],durationSeconds:12,actorVoiceGuide:true as const };const deps:NikoProductionDeps={ pin,drawGroup:async()=>Buffer.from('group'),resolveSpeaker:async()=>Buffer.from('speaker'),lease:async fn=>fn(),prepareActorVoice:async()=>{prepared++;throw Error('VOICE_TOO_LONG')},render:async()=>{throw Error('GPU must not start')},verify:async()=>{throw Error('Unexpected verdict')},assemble:async()=>{throw Error('Unexpected assembly')} };await assert.rejects(produceNikoDirector(root,plan,signal,deps),/VOICE_TOO_LONG/);assert.equal(prepared,1);for(const dir of await readdir(root,{ withFileTypes:true })){if(dir.isDirectory())assert.ok(!(await readdir(join(root,dir.name))).includes('shot-1.json'),'voice failure must not leave a render pointer')}}finally{await rm(root,{ recursive:true,force:true })}})

test('performance directs synthesis without changing the casting key or spoken words',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'niko-delivery-'))
  try{
    const b=wav(),wavPath=join(folder,'source.wav'),ids=new Set<string>()
    await writeFile(wavPath,b)
    for(const delivery of ['gentle onset','joyful finish']){
      await prepareNikoActorVoiceGuide({ ...base,folder,delivery },new AbortController().signal,async (input)=>{
        ids.add(input.actorId)
        assert.equal(input.voiceDesign,base.style+'. Delivery: '+delivery)
        assert.equal(input.text,base.line)
        return { wavPath,receiptPath:'unused',sha256:hash(b),seconds:1 }
      })
    }
    assert.equal(ids.size,1)
    assert.equal((await readdir(folder)).filter(name=>name.endsWith('.json')).length,2)
  }finally{await rm(folder,{ recursive:true,force:true })}
})

test('guide pronunciation is checked before sealing, with one preserved same-casting retry',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'niko-voice-qa-'))
  try{
    const a=wav(),b=wav();b.writeInt16LE(2000,44)
    const paths=[join(folder,'source-a.wav'),join(folder,'source-b.wav')]
    await writeFile(paths[0]!,a);await writeFile(paths[1]!,b)
    const ids=new Set<string>();let renders=0,reviews=0
    const render=async(input: { actorId:string;voiceDesign:string;text:string })=>{
      ids.add(input.actorId);assert.equal(input.text,base.line)
      assert.ok(input.voiceDesign.startsWith(base.style))
      const n=renders++;const bytes=[a,b][n]!
      return { wavPath:paths[n]!,receiptPath:'unused',sha256:hash(bytes),seconds:1 }
    }
    const verify=async(guide:{ wav:Buffer })=>{reviews++;return guide.wav.equals(a)?'review' as const:true as const}
    const result=await prepareNikoActorVoiceGuide({ ...base,folder },signal,render,verify)
    assert.equal(result.sha,hash(b));assert.equal(renders,2);assert.equal(reviews,2);assert.equal(ids.size,1)
    const restored=await prepareNikoActorVoiceGuide({ ...base,folder,recovered:true },signal,render,verify)
    assert.equal(restored.sha,hash(b));assert.equal(renders,2);assert.equal(reviews,2)
    assert.equal((await readdir(folder)).filter(n=>n.includes('-preflight-')&&n.endsWith('.wav')).length,2)
  }finally{await rm(folder,{ recursive:true,force:true })}
})

test('two inconclusive pronunciation trials block GPU admission durably without repeating synthesis',async()=>{
  const folder=await mkdtemp(join(tmpdir(),'niko-voice-unclear-'))
  try{
    const b=wav(),path=join(folder,'source.wav');await writeFile(path,b);let renders=0,reviews=0
    const render=async()=>{renders++;return { wavPath:path,receiptPath:'unused',sha256:hash(b),seconds:1 }}
    const verify=async()=>{reviews++;return 'review' as const}
    for(let i=0;i<2;i++)await assert.rejects(prepareNikoActorVoiceGuide({ ...base,folder },signal,render,verify),/pronunciaci/i)
    assert.equal(renders,2);assert.equal(reviews,2)
    assert.ok(!(await readdir(folder)).some(n=>n.includes('-actor-guide-')&&n.endsWith('.wav')&&!n.includes('-preflight-')))
  }finally{await rm(folder,{ recursive:true,force:true })}
})


void test('a measured guide mismatch is actionable, while missing or invalid evidence stays inconclusive',async()=>{
  const { assessNikoGuidedVoiceAlignment }=await import('../src/local-h3-actor-voice-guide.js')
  assert.equal(assessNikoGuidedVoiceAlignment({ correlation:.2,lagMs:0 }),'mismatch')
  assert.equal(assessNikoGuidedVoiceAlignment({ correlation:.9,lagMs:101 }),'mismatch')
  assert.equal(assessNikoGuidedVoiceAlignment({ correlation:NaN,lagMs:0 }),'unclear')
  assert.equal(assessNikoGuidedVoiceAlignment({ correlation:.8,lagMs:40 }),'match')
})


void test('short candidate authorization never accepts other runtimes, protected lab proofs, or the old 30s marker',async()=>{
  const { validGuidedShortCandidateAuthorization }=await import('../src/local-h3-actor-voice-guide.js')
  const expected={ profile:'original-anyflow4',runtimeSha:'a'.repeat(64),graphSha:'b'.repeat(64) }
  const permit={ version:1,mode:'owner-authorized-guided-short-candidate',scope:'native-short-6',...expected }
  assert.equal(validGuidedShortCandidateAuthorization(permit,expected),true)
  for(const invalid of [{ ...permit,runtimeSha:'c'.repeat(64) },{ ...permit,graphSha:'d'.repeat(64) },
    { ...permit,scope:'protected-native15-qualification-only',productionApproved:false },{ ...permit,mode:'owner-authorized-candidate' },
    { ...permit,productionApproved:true }])assert.equal(validGuidedShortCandidateAuthorization(invalid,expected),false)
})
