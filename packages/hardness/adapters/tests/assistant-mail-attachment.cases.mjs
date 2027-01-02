import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { buildAgentMailSendBody, parseAgentMailAttachments, mintOwnerAttachmentGrant, consumeOwnerAttachmentGrant } from '../src/assistant-mail-attachment.ts'
export function registerTests(test){
const data='<!doctype html><h1>Bruma</h1>',sha256=createHash('sha256').update(data).digest('hex')
const file={id:'phoenix-canvas:c1',name:'Bruma.html',mime:'text/html',bytes:Buffer.byteLength(data),sha256,data}
test('AgentMail provider receives exact base64 attachment separately from text',()=>{
 const body=buildAgentMailSendBody('owner@example.invalid','subject','Te adjunto.',[file])
 assert.equal(body.text,'Te adjunto.')
 assert.deepEqual(body.attachments,[{filename:file.name,content_type:file.mime,content:Buffer.from(data).toString('base64')}])
 assert.equal(parseAgentMailAttachments([file])[0].sha256,sha256)
})
test('enforces exact serialized 6MB provider bound, rejects modified data and unsafe filename',()=>{
 for(const invalid of [{...file,data:'changed'},{...file,name:'evil\n.html'},{...file,mime:'application/pdf'},{...file,bytes:0}])assert.throws(()=>parseAgentMailAttachments([invalid]))
 assert.throws(()=>parseAgentMailAttachments([{...file,extra:true}]),/record/)
 const { name: _missing,...withoutName }=file;assert.throws(()=>parseAgentMailAttachments([{...withoutName,other:'name'}]),/record/)
 assert.throws(()=>parseAgentMailAttachments([file,file]),/identity/)
 assert.throws(()=>parseAgentMailAttachments([file,{...file,id:'different'}]),/identity/)
 assert.equal(parseAgentMailAttachments([file,{...file,id:'other',name:'Other.html'}]).length,2)
 const unicode='é'.repeat(2_250_001)
 assert.throws(()=>parseAgentMailAttachments([{...file,data:unicode,bytes:Buffer.byteLength(unicode),sha256:createHash('sha256').update(unicode).digest('hex')}]),/6 MB/)
 const huge='a'.repeat(4_500_000),large={...file,data:huge,bytes:huge.length,sha256:createHash('sha256').update(huge).digest('hex')}
 assert.throws(()=>buildAgentMailSendBody('owner@example.invalid','subject','body',[large]),/6 MB.*Gmail.*autorizacion/)
 const actualSize='a'.repeat(6_674_129),bruma={...file,data:actualSize,bytes:actualSize.length,sha256:createHash('sha256').update(actualSize).digest('hex')}
 assert.throws(()=>buildAgentMailSendBody('owner@example.invalid','subject','body',[bruma]),/Adjunto demasiado grande.*Gmail.*autorizacion/)
 assert.equal(buildAgentMailSendBody('owner@example.invalid','subject','ordinary').attachments,undefined)
})

test('opaque approval handle is exact, one-use and cancellation-aware',()=>{
  const controller=new AbortController(), payload={inboxId:'sender@example.invalid',to:'owner@example.invalid',subject:'s',text:'b',
    key:'phoenix-chat-mail-session-call',sessionId:'session',callId:'call',signal:controller.signal,token:Symbol('fixture'),attachments:[file]}
  assert.throws(()=>consumeOwnerAttachmentGrant({}),/absent/)
  const grant=mintOwnerAttachmentGrant(payload)
  assert.equal(consumeOwnerAttachmentGrant(grant).attachments[0].sha256,sha256)
  assert.throws(()=>consumeOwnerAttachmentGrant(grant),/consumed/)
  assert.throws(()=>mintOwnerAttachmentGrant({...payload,token:'fake'}),/invalid live/)
  const cancelled=mintOwnerAttachmentGrant(payload);controller.abort();assert.throws(()=>consumeOwnerAttachmentGrant(cancelled))
})

}
