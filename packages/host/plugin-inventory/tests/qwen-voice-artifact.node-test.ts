import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import * as voice from '../src/qwen-voice-artifact.js'

const input = { actorId: 'ana', gender: 'feminine', language: 'es-DO', voiceDesign: 'Adult warm contralto', text: 'Buenos días.' } as const
function wav(): Buffer {
  const b = Buffer.alloc(48)
  b.write('RIFF', 0); b.writeUInt32LE(40, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(24000,24)
  b.writeUInt32LE(48000,28); b.writeUInt16LE(2,32); b.writeUInt16LE(16,34)
  b.write('data',36); b.writeUInt32LE(4,40); b.writeInt16LE(200,44); b.writeInt16LE(-200,46)
  return b
}
void test('render-only artifact uses the owned memory lease and preserves unique originals before restoration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-voice-artifact-'))
  const order: string[] = []
  try {
    const deps = {
      artifactRoot: root,
      verify: async () => { order.push('verify'); return { exe: 'pinned.exe', weights: 'pinned.gguf', codec: 'codec.gguf' } },
      run: async (_exe: string, args: readonly string[], text: string) => {
        order.push('render'); assert.equal(text,input.text); assert.ok(args.includes('42')); assert.ok(args.includes('Spanish'))
        assert.ok(args.some(arg => arg.includes(input.voiceDesign))); assert.ok(!args.includes(input.text))
        await writeFile(args[args.indexOf('-o') + 1]!, wav(), { flag: 'wx' })
      },
    }
    const local = { withOwnedMemoryTurn: async <T>(
      job: () => Promise<T>, _signal: AbortSignal, budget: { minimumAvailableBytes: number },
    ) => {
      assert.equal(budget.minimumAvailableBytes,14*1024**3); order.push('release')
      const receipt = await job()
      assert.equal((await readdir(root)).length,1)
      order.push('restore')
      return receipt
    } }
    const first = await voice.renderQwenVoiceArtifact(local,input,new AbortController().signal,deps)
    assert.deepEqual(order,['verify','release','render','restore'])
    assert.deepEqual(await readFile(first.wavPath),wav())
    const metadata = JSON.parse(await readFile(first.receiptPath,'utf8')) as { actorId:string;language:string;sha256:string;voiceDesign:string }
    assert.equal(metadata.actorId,input.actorId); assert.equal(metadata.language,input.language)
    assert.equal(metadata.sha256,first.sha256); assert.equal(metadata.voiceDesign,input.voiceDesign)
    const second = await voice.renderQwenVoiceArtifact(
      { withOwnedMemoryTurn: async job => await job() }, input, new AbortController().signal, deps)

    assert.notEqual(first.wavPath,second.wavPath)
    assert.deepEqual(await readFile(first.wavPath),wav())
    await assert.rejects(voice.renderQwenVoiceArtifact({
      withOwnedMemoryTurn: async (job) => { await job(); throw Error('restore failed') },
    }, input, new AbortController().signal, deps), /restore failed/)
    // Verified outputs are retained even when the exact model fails to restart.
    assert.equal((await readdir(root)).length, 3)
  } finally { await rm(root,{ recursive:true,force:true }) }
})

void test('invalid or cancelled rendering leaves no misleading artifact, and absent lease never launches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-voice-artifact-'))
  let calls = 0
  try {
    const deps = { artifactRoot:root, verify:async()=>({ exe:'pinned',weights:'w',codec:'c' }),
      run:async(_exe:string,args:readonly string[])=>{calls++;await writeFile(args[args.indexOf('-o')+1]!,Buffer.from('not a wav'))} }
    const local = { withOwnedMemoryTurn: async <T>(job:()=>Promise<T>) => await job() }
    await assert.rejects(voice.renderQwenVoiceArtifact({},input,new AbortController().signal,deps))
    assert.equal(calls,0)
    await assert.rejects(voice.renderQwenVoiceArtifact(local,input,new AbortController().signal,deps),/WAV/)
    assert.deepEqual(await readdir(root),[])
    const c = new AbortController(); c.abort()
    await assert.rejects(voice.renderQwenVoiceArtifact(local,input,c.signal,deps), { name:'AbortError' })
    assert.equal(calls,1)
    assert.deepEqual(await readdir(root),[])
  } finally {await rm(root,{ recursive:true,force:true })}
})

void test('real owned child completion and cancellation wait for close before the lease can restore', async () => {
  const signal = new AbortController()
  await voice.runOwnedVoiceProcess(process.execPath,['-e','process.stdin.resume();process.stdin.on("end",()=>process.exit(0))'],'text',signal.signal,2000)
  const root = await mkdtemp(join(tmpdir(), 'phoenix-voice-child-'))
  try {
    const pidFile = join(root, 'pid')
    const pending = voice.runOwnedVoiceProcess(process.execPath,[
      '-e', 'require("node:fs").writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)', pidFile,
    ],'text',signal.signal,5000)
    let pid: number | undefined
    for (let attempt=0; attempt<100; attempt++) {
      try { pid = Number(await readFile(pidFile,'utf8')); break } catch { await sleep(20) }
    }
    assert.ok(pid !== undefined && pid > 0)
    signal.abort()
    await assert.rejects(pending,{ name:'AbortError' })
    // 0 is a liveness probe, never a termination signal.
    assert.throws(() => process.kill(pid,0), { code:'ESRCH' })
    await assert.rejects(voice.runOwnedVoiceProcess(process.execPath,['-e','setInterval(()=>{},1000)'],
      'text',new AbortController().signal,50),/tiempo/)
  } finally { await rm(root,{ recursive:true,force:true }) }
})

void test('director preserves approved nonhuman voice design verbatim and does not force an adult voice', async () => {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-voice-casting-'))
  const creature = { actorId:'tiny-clock', gender:'neutral', language:'es-419',
    voiceDesign:'Original whimsical tiny talking clock, childlike bright voice, Latin American Spanish.',
    text:'Es hora de la aventura.' } as const
  try {
    const deps = { artifactRoot:root, verify:async()=>({ exe:'pinned',weights:'w',codec:'c' }),
      run:async(_exe:string,args:readonly string[],text:string)=>{
        assert.equal(args[args.indexOf('--instruct')+1],creature.voiceDesign)
        assert.equal(text,creature.text)
        await writeFile(args[args.indexOf('-o')+1]!,wav(),{ flag:'wx' })
      } }
    const receipt=await voice.renderQwenVoiceArtifact({
      withOwnedMemoryTurn:async job=>await job(),
    },creature,new AbortController().signal,deps)
    const metadata=JSON.parse(await readFile(receipt.receiptPath,'utf8')) as { voiceDesign:string }
    assert.equal(metadata.voiceDesign,creature.voiceDesign)
  } finally { await rm(root,{ recursive:true,force:true }) }
})

void test('RAM pressure during synthesis stops only the owned child before settling', async () => {
  const root=await mkdtemp(join(tmpdir(),'phoenix-voice-pressure-'))
  try {
    const pidFile=join(root,'pid')
    const job=voice.runOwnedVoiceProcess(process.execPath,[
      '-e','require("node:fs").writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)',pidFile,
    ],'text',new AbortController().signal,5000,()=>7*1024**3)
    await assert.rejects(job,/RAM insuficiente/)
    const pid=Number(await readFile(pidFile,'utf8'))
    assert.ok(pid>0)
    assert.throws(()=>process.kill(pid,0),{ code:'ESRCH' })
  } finally { await rm(root,{ recursive:true,force:true }) }
})
