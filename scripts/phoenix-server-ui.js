const $ = id => document.getElementById(id)
let me = null, active = null, cursor = 0, epoch = 0, refreshing = false, pending = null, agentsAvailable = false, agentLabel = 'IA'
const status = message => { $('status').textContent = message }
async function api(path, body) {
  const res = await fetch('/server/' + path, body === undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  if (!res.ok) throw new Error('Solicitud rechazada (' + res.status + ')')
  return res.json()
}
function bind(id, fn) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.currentTarget
    const submit = form.querySelector('button')
    submit.disabled = true
    try { await fn(Object.fromEntries(new FormData(form))); status('') }
    catch (e) { status(e.message) }
    finally { submit.disabled = false; for(const input of form.querySelectorAll('input[type=password]')) input.value = '' }
  })
}
function resetProject() {
  active = null; cursor = 0; epoch++; pending = null
  $('content-panel').hidden=true; $('content-list').replaceChildren(); $('note-preview').textContent=''; $('new-note').reset(); $('new-file').reset(); $('member-list').replaceChildren(); $('messages').replaceChildren(); $('project-title').textContent = 'Selecciona un proyecto'
  $('compose').hidden = true; $('members').hidden = true; $('compose').reset()
}
function signedOut() {
  me = null; agentsAvailable = false; resetProject(); $('workspace').hidden = true; $('auth').hidden = false
  $('logout').hidden = true; $('identity').textContent = ''; $('invitation').textContent = ''
  $('accounts').replaceChildren(); $('projects').replaceChildren(); $('devices').replaceChildren()
  for (const form of document.querySelectorAll('form')) form.reset()
}
async function loadProjects() {
  const identity = me?.id
  const list = await api('projects')
  if (!identity || me?.id !== identity) return
  $('projects').replaceChildren()
  if(active && !list.some(p => p.id === active.id)) resetProject()
  for(const p of list) {
    const button = document.createElement('button'); button.textContent = p.title + ' · ' + p.role
    button.addEventListener('click', () => {
      resetProject(); active = p; $('project-title').textContent = p.title
      $('compose').hidden = p.role === 'viewer'; $('members').hidden = p.role !== 'owner'; $('content-panel').hidden=false; $('new-note').hidden=p.role==='viewer'; $('new-file').hidden=p.role==='viewer'
      refresh().catch(e => status(e.message)); loadMembers().catch(e => status(e.message)); loadContent().catch(e=>status(e.message))
    })
    $('projects').append(button)
    if (active?.id === p.id) {active = p; $('compose').hidden = p.role === 'viewer'; $('members').hidden = p.role !== 'owner'}
  }
}
async function loadIdentity() {
  try { me = await api('me') } catch { signedOut(); return }
  $('auth').hidden = true; $('workspace').hidden = false; $('logout').hidden = false
  $('identity').textContent = me.username + ' · ' + me.id; $('admin').hidden = me.role !== 'admin'
  const capability = await api('agents')
  agentsAvailable = capability.available === true
  agentLabel = capability.label || 'IA'
  await loadProjects()
  if (me?.role === 'admin') await loadAccounts()
}
async function refresh() {
  if (!active || refreshing) return
  refreshing = true
  const generation = epoch, projectId = active.id
  try {
    const rows = await api('messages?project=' + encodeURIComponent(projectId) + '&after=' + cursor)
    if (generation !== epoch) return
    for (const item of rows) {
      const article = document.createElement('section'), author = document.createElement('strong'), message = document.createElement('p')
      author.textContent = item.author_name; message.textContent = item.body
      article.append(author,message)
      if(item.author_kind==='agent') author.textContent=item.author_name+' · IA'
      if(agentsAvailable&&item.author_kind==='human'&&item.author_id===me?.id&&active.role!=='viewer'){
        const ask=document.createElement('button');ask.textContent='Consultar a '+agentLabel
        ask.onclick=async()=>{
          if(generation!==epoch)return
          ask.disabled=true
          try{
            await api('agent/submit',{projectId,sourceSequence:item.sequence})
            if(generation===epoch)ask.textContent='Solicitud admitida'
          }catch(e){if(generation===epoch){ask.disabled=false;status(e.message)}}
        }
        article.append(ask)
      }
      $('messages').append(article); cursor = item.sequence
    }
  } catch(e) {
    if (generation === epoch) { resetProject(); status(e.message) }
  } finally { refreshing = false }
}
bind('login', async data => {await api('login',data); await loadIdentity()})
bind('enroll', async data => {await api('enroll',data); $('enroll').reset(); await loadIdentity()})
$('logout').addEventListener('click', async () => {try { await api('logout',{}); signedOut() } catch(e){status(e.message)}})
bind('new-project',async data => {await api('projects',data); $('new-project').reset(); await loadProjects()})
bind('invite',async data => {const result = await api('invite',data); $('invitation').textContent = 'ID: ' + result.id + '\nCódigo de un solo uso: ' + result.enrollment; $('invite').reset()})
bind('suspend',async data => {await api('suspend',data); $('suspend').reset()})
bind('grant',async data => {if(!active) return; await api('grant',{...data,projectId:active.id}); $('grant').reset()})
bind('revoke',async data => {if(!active) return; await api('revoke',{...data,projectId:active.id}); $('revoke').reset()})
bind('compose',async data => {
  if(!active) return
  const id = active.id, generation = epoch
  if(!pending || pending.projectId !== id || pending.body !== data.body) pending = {projectId:id,requestId:crypto.randomUUID(),body:data.body}
  const submitted = pending
  await api('messages',submitted)
  if (generation !== epoch) return
  if (pending === submitted) pending = null
  if(active?.id === id) $('compose').reset()
  await refresh()
})
$('devices-refresh').addEventListener('click',async () => {
  try {
    const rows = await api('devices'); $('devices').replaceChildren()
    for (const d of rows) {
      const row = document.createElement('div'), button = document.createElement('button')
      row.textContent = d.device + ' '; button.textContent = 'Cerrar sesión'
      button.onclick = async () => {try{await api('revoke-device',{deviceId:d.id}); await loadIdentity(); if(me) $('devices-refresh').click()}catch(e){status(e.message)}}
      row.append(button); $('devices').append(row)
    }
  } catch(e){status(e.message)}
})
setInterval(async () => {if(me){try{await api('me'); await refresh()}catch{signedOut()}}},1500)
setInterval(async () => {if(me){try{await loadProjects(); await loadMembers(); await loadContent()}catch{signedOut()}}},10000)
loadIdentity().catch(e => status(e.message))

async function loadMembers() {
  if (!active) return
  const generation = epoch
  const rows = await api('members?project=' + encodeURIComponent(active.id))
  if (generation !== epoch) return
  $('member-list').textContent = rows.map(r => r.username + ' · ' + r.role).join(' | ')
}
async function loadAccounts() {
  if (me?.role !== 'admin') return
  const identity=me.id, rows=await api('accounts')
  if(me?.id!==identity) return
  $('accounts').replaceChildren()
  for(const account of rows) {
    const row=document.createElement('div')
    row.textContent=account.username+' · '+(account.active?(account.enrolled?'Activa':'Pendiente'):'Suspendida')+' · '+account.id
    if(account.active&&!account.enrolled){
      const button=document.createElement('button')
      button.textContent='Renovar invitación'
      button.onclick=async()=>{
        try{
          const result=await api('renew-invitation',{userId:account.id})
          if(me?.id===identity) $('invitation').textContent='ID: '+result.id+'\nCódigo de un solo uso: '+result.enrollment
        }catch(e){status(e.message)}
      }
      row.append(button)
    }
    $('accounts').append(row)
  }
}
$('accounts-refresh').addEventListener('click',()=>loadAccounts().catch(e=>status(e.message)))

bind('change-password',async data=>{await api('password',data);signedOut()})
async function loadContent(){
  if(!active)return
  const generation=epoch, projectId=active.id
  const rows=await api('content?project='+encodeURIComponent(projectId))
  if(generation!==epoch)return
  $('content-list').replaceChildren()
  for(const item of rows){
    const row=document.createElement('div'), open=document.createElement('button')
    open.textContent=(item.kind==='note'?'Nota: ':'Archivo: ')+item.name
    open.onclick=async()=>{
      try{
        const data=await api('content/item?project='+encodeURIComponent(projectId)+'&id='+encodeURIComponent(item.id))
        if(generation!==epoch)return
        if(data.kind==='note') $('note-preview').textContent=data.payload
        else {
          const a=document.createElement('a')
          const bytes=Uint8Array.from(atob(data.payload),c=>c.charCodeAt(0))
          const url=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
          a.href=url; a.download=data.name.replace(/[\\/]/g,'_'); a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000)
        }
      }catch(e){status(e.message)}
    }
    row.append(open)
    if(active.role==='owner'||(active.role==='editor'&&item.author_id===me?.id)){
      const remove=document.createElement('button');remove.textContent='Eliminar'
      remove.onclick=async()=>{if(generation!==epoch||!confirm('¿Eliminar este elemento?'))return;try{await api('content/delete',{projectId,id:item.id});if(generation===epoch){$('note-preview').textContent='';await loadContent()}}catch(e){status(e.message)}}
      row.append(remove)
    }
    $('content-list').append(row)
  }
}
bind('new-note',async data=>{
  if(!active)return
  const generation=epoch
  await api('content',{...data,projectId:active.id,kind:'note'})
  if(generation===epoch){$('new-note').reset();await loadContent()}
})
bind('new-file',async data=>{
  if(!active)return
  const projectId=active.id,generation=epoch,file=data.file
  if(!file||file.size<1||file.size>150000)throw Error('El archivo debe tener entre 1 y 150000 bytes')
  const bytes=new Uint8Array(await file.arrayBuffer())
  if(generation!==epoch)return
  let raw=''
  for(const byte of bytes)raw+=String.fromCharCode(byte)
  await api('content',{projectId,kind:'file',name:file.name,payload:btoa(raw)})
  if(generation===epoch){$('new-file').reset();await loadContent()}
})
