import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCommand } from '../src/protocol.ts'
import { MobileCallRegistry } from '../src/call-lease.ts'
import { MobileSpeech } from '../src/speech.ts'

const first = '10000000-0000-4000-8000-000000000001'
const second = '10000000-0000-4000-8000-000000000002'
const pcm = Buffer.from([0, 0]).toString('base64')

void test('signed call commands accept an exact lease but not arbitrary fields or a lease on unrelated operations', () => {
  for (const command of [
    { kind:'voice.start', call:first },
    { kind:'voice.end', call:first },
    { kind:'voice.cancel', call:first },
    { kind:'voice.next', expected:0, batch:true, call:first },
    { kind:'voice.next', call:first },
    { kind:'voice.speak', seq:2, call:first },
    { kind:'voice.frame', stream:'abcdefgh', sequence:0, pcm, end:false, call:first },
  ]) assert.deepEqual(parseCommand(command), command)
  for (const command of [
    { kind:'voice.start', call:'invalid' },
    { kind:'voice.start', call:first, extra:true },
    { kind:'session.read', call:first },
    { kind:'chat.send', text:'Hola', call:first },
    { kind:'voice.note', stream:'abcdefgh', sequence:0, pcm, end:false, call:first },
  ]) assert.throws(() => parseCommand(command))
})

void test('call lease is unique per device and session and cannot end a newer call', () => {
  const calls = new MobileCallRegistry()
  const old = calls.start('phone','chat-a', first, 1)
  assert.equal(calls.start('phone','chat-a',first,99),old)
  assert.equal(calls.require('phone','chat-a',first),old)
  assert.throws(() => calls.require('phone','chat-b',first))
  assert.throws(() => calls.require('other','chat-a',first))
  assert.throws(() => calls.start('phone','chat-a',undefined,1))
  const fresh = calls.start('phone','chat-a',second,2)
  assert.equal(calls.isCurrent('phone',old),false)
  assert.equal(calls.isCurrent('phone',fresh),true)
  assert.throws(() => calls.end('phone','chat-a',first))
  assert.throws(() => calls.end('phone','chat-a',undefined))
  assert.throws(() => calls.end('phone','chat-b',second))
  assert.equal(calls.require('phone','chat-a',second),fresh)
  calls.end('phone','chat-a',second)
  assert.equal(calls.size,0)
})

void test('legacy scope remains supported but cannot affect a newer leased call', () => {
  const calls = new MobileCallRegistry()
  const legacy = calls.start('phone','legacy',undefined,3)
  assert.equal(calls.require('phone','legacy',undefined),legacy)
  assert.throws(() => calls.require('phone','another',undefined))
  calls.end('phone','legacy',undefined)
  assert.equal(calls.size,0)
  const current = calls.start('phone','legacy',first,4)
  assert.throws(() => calls.require('phone','legacy',undefined))
  assert.equal(calls.isCurrent('phone',current),true)
})
void test('an in-flight recognition cannot enqueue audio after the call identity changes', async () => {
  const calls = new MobileCallRegistry()
  const old = calls.start('phone','chat-a',first,1)
  let finish: (text:string)=>void = () => {}
  const sent: string[] = []
  const voice = new MobileSpeech(async () => new Promise<string>((resolve)=>{finish=resolve}))
  const frame = { kind:'voice.frame' as const, stream:'voice001', sequence:0, pcm:Buffer.alloc(3200,1).toString('base64'), end:true }
  const submit = async (text:string)=>{sent.push(text);return { status:'queued' }}
  const pending = voice.accept('phone',frame,()=>calls.isCurrent('phone',old),submit)
  const next = calls.start('phone','chat-a',second,2)
  finish('old call transcript')
  await assert.rejects(pending)
  assert.deepEqual(sent,[])
  const work = voice.accept('phone',{ ...frame,stream:'voice002' },()=>calls.isCurrent('phone',next),submit)
  finish('new call transcript')
  assert.equal((await work).status,'queued')
  assert.deepEqual(sent,['new call transcript'])
  voice.close()
})
