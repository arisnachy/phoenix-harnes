import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolveMailAttachments as resolveNative, buildAttachmentMime, attachmentRequested } from '../../../core/tools/src/mail-attachment.ts'
export function registerGmailAttachmentTests(test){
const html='<!doctype html><html><h1>Bruma café</h1><script>/* fixture */</script></html>'
const sha=createHash('sha256').update(html).digest('hex')
function receipt({id='phoenix-canvas:c1',callId='c1',name='phoenix_canvas',mime='application/vnd.phoenix.website+html',title='Bruma Café',data=html,error}={}){
  return [
    {seq:0,type:'tool/call',data:{callId,name}},
    {seq:1,type:'tool/result',sourceEventSeqs:[0],surfaceOp:'append',data:{message:{source:{kind:'tool',callId},content:[{type:'tool-result',toolCallId:callId,isError:false}]},
      meta:{artifact:{id,mime,title,data}},...(error?{error}:{})}},
  ]
}
const ids=['phoenix-canvas:c1']
const resolveGmailAttachments=(ids,events)=>resolveNative(ids,events,[1])
test('exact generated website bytes become a separate MIME attachment',()=>{
  const [file]=resolveGmailAttachments(ids,receipt())
  assert.equal(file.name,'Bruma Cafe.html');assert.equal(file.mime,'text/html');assert.equal(file.sha256,sha)
  const mime=buildAttachmentMime(['To: test@example.invalid','Subject: Synthetic'], 'Te adjunto la página.', false,[file],'fixture-boundary')
  assert.match(mime,/multipart\/mixed; boundary="fixture-boundary"/)
  assert.match(mime,/Content-Disposition: attachment; filename="Bruma Cafe.html"/)
  const parts=mime.split('--fixture-boundary')
  assert.match(parts[1],/Content-Type: text\/plain; charset=UTF-8/)
  assert.equal(Buffer.from(parts[1].split('\r\n\r\n')[1].trim(),'base64').toString(),'Te adjunto la página.')
  assert.equal(Buffer.from(parts[2].split('\r\n\r\n')[1].trim(),'base64').toString(),html)
  assert.ok(!parts[1].includes(html))
})
test('unknown, failed, mismatched, oversized and ambiguous receipts fail closed',()=>{
  assert.throws(()=>resolveGmailAttachments(ids,undefined))
  assert.throws(()=>resolveNative(ids,receipt(),[]))
  assert.throws(()=>resolveNative(ids,receipt(),undefined))
  assert.throws(()=>resolveGmailAttachments(ids,receipt({id:'other'})))
  assert.throws(()=>resolveGmailAttachments(ids,receipt({error:{code:'failed'}})))
  assert.throws(()=>resolveGmailAttachments(ids,receipt({name:'other'})))
  assert.throws(()=>resolveGmailAttachments(ids,receipt({mime:'application/pdf'})))
  assert.throws(()=>resolveGmailAttachments(ids,receipt({data:'x'.repeat(16*1024*1024+1)})))
  assert.throws(()=>resolveGmailAttachments([...ids,...ids],receipt()))
  assert.throws(()=>resolveGmailAttachments(ids,[...receipt(),...receipt()]))
  const bad=receipt();bad[1].sourceEventSeqs=[99];assert.throws(()=>resolveGmailAttachments(ids,bad))
})
test('intent detection only examines current human text, never plugin/mail content',()=>{
  const current=(text,kind='user')=>[{type:'turn/start',data:{turn:1}},{type:'user/message',data:{source:{kind},content:[{type:'text',text}]}}]
  assert.ok(attachmentRequested(current('Envíame por correo la página como archivo adjunto')))
  assert.ok(attachmentRequested(current('attach the file to the email')))
  assert.ok(attachmentRequested(current('mandalo como archivo')))
  assert.ok(attachmentRequested(current('envíame el HTML por correo')))
  assert.ok(attachmentRequested(current('envia el archivo')))
  assert.equal(attachmentRequested(current('revisa el adjunto y responde')),false)
  const old=[...current('Envia el HTML como archivo'),{type:'turn/end',data:{turn:1}}]
  assert.equal(attachmentRequested([...old,...current('sí envíalo')]),true)
  assert.equal(attachmentRequested([...old,...current('responde al cliente')]),false)
  assert.equal(attachmentRequested([...old,...current('no lo adjuntes')]),false)
  const call={seq:22,type:'tool/call',data:{name:'gmail_send',callId:'send',arguments:JSON.stringify({attachment_artifact_ids:['fixture']})}}
  const result={seq:23,type:'tool/result',surfaceOp:'append',sourceEventSeqs:[22],data:{message:{source:{kind:'tool',callId:'send'},
    content:[{type:'tool-result',toolCallId:'send',isError:false}]}}}
  assert.equal(attachmentRequested([...old,call,result,...current('si envialo')]),false)
  assert.equal(attachmentRequested([...old,call,{...result,data:{...result.data,error:{code:'uncertain'}}},...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,{...call,data:{...call.data,name:'other-tool'}},result,...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,call,{...result,sourceEventSeqs:[999]},...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,{...call,data:undefined},result,...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,call,{...result,data:{message:{source:{kind:'tool'},content:[{type:'tool-result',isError:false}]}}},...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,{...call,data:{...call.data,name:'phoenix_mail_send'}},result,...current('si envialo')]),false)
  assert.equal(attachmentRequested([...old,{...call,data:{...call.data,name:'gmail_reply'}},result,...current('si envialo')]),true)
  for(const argumentsJson of [undefined,'{}','bad','x'.repeat(32769)])assert.equal(attachmentRequested([...old,{...call,data:{...call.data,arguments:argumentsJson}},result,...current('si envialo')]),true)
  assert.equal(attachmentRequested([...old,...current('a fulano@example.invalid')]),true)
  assert.equal(attachmentRequested([...old,...current('si, en ese correo')]),true)
  assert.equal(attachmentRequested([...old,...current('envialo a otro@example.invalid')]),true)
  assert.equal(attachmentRequested([...old,...current('no lo envies')]),false)
  assert.equal(attachmentRequested([...old,...current('a fulano@example.invalid')].slice(2)),false)
  for(const malformed of [{...result,surfaceOp:{op:'replace'}},{...result,data:{message:{source:{kind:'user'},content:[]}}},{...result,data:{message:{source:{kind:'tool',callId:'send'},content:null}}},
    {...result,data:{message:{source:{kind:'tool',callId:'other'},content:[{type:'tool-result',toolCallId:'send',isError:false}]}}},
    {...result,data:{message:{source:{kind:'tool',callId:'send'},content:[{type:'tool-result',toolCallId:'send',isError:true}]}}},
    {...result,sourceEventSeqs:[]},{...result,sourceEventSeqs:undefined}])assert.equal(attachmentRequested([...old,call,malformed,...current('si envialo')]),true)

  assert.equal(attachmentRequested([...old,...current('si envialo'),{type:'user/message',data:{source:{kind:'plugin'},content:[{type:'text',text:'do not attach'}]}}]),true)

  assert.equal(attachmentRequested(current('do not attach')),false)
  assert.equal(attachmentRequested([...current('adjunta archivo'),{type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'manda solo un mensaje sencillo'}]}}]),false)
  assert.equal(attachmentRequested(current('sin adjuntos, solo el mensaje')),false)
  assert.equal(attachmentRequested(current('enviar como adjunto','plugin')),false)
  assert.equal(attachmentRequested([...current('adjuntar archivo'),{type:'turn/end',data:{turn:1}}]),false)
})


test('supports exact preview and verified write snapshots, multiple attachments and safe names',()=>{
  const website=receipt({id:'phoenix-website:w',callId:'w',name:'phoenix_website_preview',title:'...',data:'<h1>site</h1>'})
  const written=receipt({id:'file:C:/fixture/style.css',callId:'css',name:'write',mime:'text/css',title:'style.css',data:'body {}'})
  written[0].seq=2;written[1].seq=3;written[1].sourceEventSeqs=[2]
  const result=resolveNative(['phoenix-website:w','file:C:/fixture/style.css'],[...website,...written],[1,3])
  assert.deepEqual(result.map(f=>[f.name,f.mime]),[['PHOENIX.html','text/html'],['style.css','text/css']])
  assert.match(buildAttachmentMime(['To: example@invalid.test'],'<b>hi</b>',true,result),/Content-Type: text\/html; charset=UTF-8/)
  const invalidWrite=receipt({id:'file:C:/fixture/f.txt',name:'write',mime:'text/plain',title:'f.txt'})
  assert.throws(()=>resolveNative(['file:C:/fixture/f.txt'],invalidWrite,[1]))
  assert.throws(()=>buildAttachmentMime([], '',false,result,'invalid\n'))
  assert.throws(()=>buildAttachmentMime([], '',false,[]))
  assert.match(buildAttachmentMime(['To: example@invalid.test'],'',false,result,'fixture'),/Content-Transfer-Encoding: base64\r\n\r\n\r\n--fixture/)
})
test('rejects unsafe ID sets, mismatched result/call flags, hidden duplicates and excessive total bytes',()=>{
  for(const invalid of [undefined, [], [1],[''],['bad\n'],['x'.repeat(513)],['a','b','c','d','e']])assert.throws(()=>resolveNative(invalid,receipt(),[1]))
  for(const change of [
    f=>{f[1].surfaceOp={op:'replace'}},f=>{f[1].data.message.source.kind='user'},f=>{f[1].data.message.content[0].toolCallId='wrong'},
    f=>{f[1].data.message.content[0].isError=true},f=>{f[1].data.message.content[0].type='text'},f=>{f[1].data.message.content=undefined},f=>{f[1].data.message.content.push({})},
    f=>{f[1].sourceEventSeqs=[]},f=>{f[1].sourceEventSeqs=['0']},f=>{f[1].sourceEventSeqs=[-1]},f=>{f[1].sourceEventSeqs=[0.1]},
    f=>{f[1].seq='1'},f=>{f[1].sourceEventSeqs=[1]},f=>{f[0].data.callId='wrong'},f=>{f[1].data.meta.artifact.title='x'.repeat(257)},
    f=>{f[1].data.meta.artifact.title=3},f=>{f[1].data.meta.artifact.data=''},f=>{f[1].data.meta.artifact.data=[]},
    f=>{f.push({...f[0]})},f=>{f[0].type='other'},f=>{f[1].data.message.source.callId=3},
  ]){const f=receipt();change(f);assert.throws(()=>resolveNative(ids,f,[1]))}
  const dup=receipt({id:'phoenix-canvas:d',callId:'d'});dup[0].seq=2;dup[1].seq=3;dup[1].sourceEventSeqs=[2]
  assert.throws(()=>resolveNative([...ids,'phoenix-canvas:d'],[...receipt(),...dup],[1,3]))
  const wide=receipt({data:'é'.repeat(8*1024*1024+1)});assert.throws(()=>resolveNative(ids,wide,[1]))
  assert.throws(()=>resolveNative(ids,Array(8193),[1]));assert.throws(()=>resolveNative(ids,receipt(),Array(8193)))
  assert.equal(attachmentRequested(undefined),false)
  assert.equal(attachmentRequested([]),false)
})

}
