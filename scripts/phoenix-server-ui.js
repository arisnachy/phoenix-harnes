const $ = id => document.getElementById(id)
let me = null, active = null, cursor = 0, epoch = 0, refreshing = false, pending = null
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
  $('member-list').replaceChildren(); $('messages').replaceChildren(); $('project-title').textContent = 'Selecciona un proyecto'
  $('compose').hidden = true; $('members').hidden = true; $('compose').reset()
}
function signedOut() {
  me = null; resetProject(); $('workspace').hidden = true; $('auth').hidden = false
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
      $('compose').hidden = p.role === 'viewer'; $('members').hidden = p.role !== 'owner'
      refresh().catch(e => status(e.message)); loadMembers().catch(e => status(e.message))
    })
    $('projects').append(button)
    if (active?.id === p.id) {active = p; $('compose').hidden = p.role === 'viewer'; $('members').hidden = p.role !== 'owner'}
  }
}
async function loadIdentity() {
  try { me = await api('me') } catch { signedOut(); return }
  $('auth').hidden = true; $('workspace').hidden = false; $('logout').hidden = false
  $('identity').textContent = me.username + ' · ' + me.id; $('admin').hidden = me.role !== 'admin'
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
      article.append(author,message); $('messages').append(article); cursor = item.sequence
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
setInterval(async () => {if(me){try{await loadProjects(); await loadMembers()}catch{signedOut()}}},10000)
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
