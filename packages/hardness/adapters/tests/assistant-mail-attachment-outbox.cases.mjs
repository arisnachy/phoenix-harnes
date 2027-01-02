import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, relative } from 'node:path'
import { createHash } from 'node:crypto'
import { MailOutbox } from '../src/assistant-mail-outbox.ts'
import { MailFile } from '../src/assistant-mail-store.ts'
import { buildAgentMailSendBody } from '../src/assistant-mail-attachment.ts'
export function registerTests(test){
const data='<html><h1>Bruma</h1></html>', sha256=createHash('sha256').update(data).digest('hex')
const attachment={id:'phoenix-canvas:fixture',name:'Bruma.html',mime:'text/html',bytes:Buffer.byteLength(data),sha256,data}
const message={inboxId:'sender@example.invalid',to:'owner@example.invalid',subject:'Fixture',text:'Adjunto.',idempotencyKey:'fixture',
  taskId:'fixture',scheduledFor:'2027-01-01T00:00:00.000Z',attachments:[attachment]}
const noReply=async()=>{throw Error('not reply')}
test('versioned attachment outbox preserves exact bytes/key across loss, reopen, revocation and retry', async()=>{
 const dir=await mkdtemp(join(tmpdir(),'phoenix-attachments-fixture-'))
 const path=join(dir,'owner-attachment-outbox-v1.json')
 try{
   let now=0,authorize=true, calls=[]
   const send=async row=>{calls.push({key:row.idempotencyKey,body:buildAgentMailSendBody(row.to,row.subject,row.text,row.attachments)});if(calls.length===1)throw Error('lost');return {messageId:'sent',threadId:'thread'}}
   const first=new MailOutbox(path,noReply,()=>now,send,async()=>authorize,'attachments')
   await first.enqueueMessage(message);await first.flush();assert.equal((await first.list())[0].state,'pending')
   const stored=await readFile(path,'utf8');assert.ok(stored.includes(sha256));assert.ok(stored.includes(data))
   const reopened=new MailOutbox(path,noReply,()=>now,send,async()=>authorize,'attachments')
   await assert.rejects(reopened.enqueueMessage({...message,attachments:undefined}),/attachments/)
   await assert.rejects(reopened.enqueueMessage({...message,text:'different'}),/different content/)
   const oldText=new MailOutbox(join(dir,'owner-outbox.json'),noReply,()=>now,send)
   await oldText.flush();assert.equal(calls.length,1)
   authorize=false;await reopened.flush();assert.equal(calls.length,1)
   authorize=true;now=1;await reopened.flush();assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal((await reopened.list())[0].state,'sent')
   await reopened.flush();assert.equal(calls.length,2)
 }finally{
   const checked=resolve(dir),parent=resolve(tmpdir()),rel=relative(parent,checked)
   if(!rel.startsWith('phoenix-attachments-fixture-')||rel.includes('..')||rel.includes('/')||rel.includes('\\'))throw Error('unexpected fixture cleanup path')
   await rm(checked,{recursive:true,force:true})
 }
})

test('bounded private mail file rejects oversized read and prewrite without editing existing bytes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'phoenix-attachments-fixture-'))
 try{
  const path=join(dir,'bounded.json'),file=new MailFile(path,()=>[],v=>v,32)
  await file.change(()=>['ok']);const initial=await readFile(path,'utf8')
  await assert.rejects(file.change(()=>['x'.repeat(40)]),/budget/);assert.equal(await readFile(path,'utf8'),initial)
  const big=' '.repeat(64);await writeFile(path,big);await assert.rejects(file.read(),/budget/);assert.equal(await readFile(path,'utf8'),big)
 }finally{
  const checked=resolve(dir),parent=resolve(tmpdir()),rel=relative(parent,checked)
  if(!rel.startsWith('phoenix-attachments-fixture-')||rel.includes('..')||rel.includes('/')||rel.includes('\\'))throw Error('unexpected fixture cleanup path')
  await rm(checked,{recursive:true,force:true})
 }
})

test('legacy non-send reservation prevents same-key body-only downgrade and permits exact partial recovery',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'phoenix-attachments-fixture-'))
 try{
  const path=join(dir,'owner-outbox.json'),attachPath=join(dir,'owner-attachment-outbox-v1.json')
  let legacySends=0,attachmentSends=0
  const textSender=async()=>{legacySends++;return {messageId:'text',threadId:'thread'}}
  const fileSender=async row=>{attachmentSends++;assert.equal(row.attachments[0].sha256,sha256);return {messageId:'attachment',threadId:'thread'}}
  const legacy=new MailOutbox(path,noReply,Date.now,textSender)
  const reserved=await legacy.reserveAttachment(message)
  const [marker]=await legacy.list();assert.equal(marker.state,'ambiguous');assert.equal(marker.delivery,undefined)
  assert.match(marker.reply.subject,/DO_NOT_SEND/);assert.notEqual(marker.reply.text,message.text)
  // Simulate interruption after the first file commit. Older text-only runtime parses this row and never sends it.
  const old=new MailOutbox(path,noReply,Date.now,textSender)
  await old.flush();assert.equal(legacySends,0)
  await assert.rejects(old.enqueueMessage({...message,attachments:undefined}),/different content/)
  await old.enqueueMessage(marker.reply);await old.flush();assert.equal(legacySends,0)
  const exact=await legacy.reserveAttachment({...message,scheduledFor:new Date().toISOString()});assert.equal(exact,reserved)
  await assert.rejects(legacy.reserveAttachment({...message,text:'changed'}),/different approved content/)
  const attached=new MailOutbox(attachPath,noReply,Date.now,async row=>{assert.equal(await legacy.assertAttachmentReservation(row),row.scheduledFor);return fileSender(row)},async()=>true,'attachments')
  await attached.enqueueMessage({...message,scheduledFor:exact});await attached.flush();assert.equal(attachmentSends,1)
  await old.enqueueMessage({...message,taskId:'fresh',idempotencyKey:'fresh',attachments:undefined});await old.flush();assert.equal(legacySends,1)
 }finally{
  const checked=resolve(dir),parent=resolve(tmpdir()),rel=relative(parent,checked)
  if(!rel.startsWith('phoenix-attachments-fixture-')||rel.includes('..')||rel.includes('/')||rel.includes('\\'))throw Error('unexpected fixture cleanup path')
  await rm(checked,{recursive:true,force:true})
 }
})

}
