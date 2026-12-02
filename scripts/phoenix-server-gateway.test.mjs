import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { createServerFoundation } from './phoenix-server-foundation.mjs'
import { createGateway } from './phoenix-server-gateway.mjs'

const origin = 'https://phoenix.example.test'
const pw = 'example-only-long-password'
function request(gateway, path, { body, cookie, overrides = {}, encrypted = true } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, {url:path,method:body === undefined ? 'GET':'POST',
    socket:{encrypted,remoteAddress:'127.0.0.1'},
    headers:{host:'phoenix.example.test',...(body === undefined ? {} : {origin,'content-type':'application/json'}),...(cookie ? {cookie}:{}),...overrides}})
  const result = {}
  const res = { writeHead(code, headers) {result.code=code;result.headers=headers;this.headersSent=true},end(data){result.body=JSON.parse(data)} }
  return gateway(req,res).then(()=>result)
}
test('HTTPS gateway denies legacy RPC, cross-origin requests and cross-user project access', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const domain = createServerFoundation(db)
  await domain.bootstrapOwner('owner',pw)
  const gateway = createGateway(domain,{origin,html:'',javascript:'',css:''})
  const call = (path,opts) => request(gateway,path,opts)
  assert.equal((await call('/server/me')).code,403)
  assert.equal((await call('/server/me',{encrypted:false})).code,403)
  assert.equal((await call('/server/me',{overrides:{host:'attacker.test'}})).code,403)
  assert.equal((await call('/api/session.list')).code,404)
  const login = await call('/server/login',{body:{username:'owner',password:pw,device:'desktop'}})
  assert.equal(login.code,200)
  assert.deepEqual(login.body,{ok:true})
  assert.match(login.headers['set-cookie'], /; Path=\/; Secure; HttpOnly; SameSite=Strict;/)
  const a = login.headers['set-cookie'].split(';')[0]
  assert.equal((await call('/server/me',{cookie:a})).body.username,'owner')
  assert.equal((await call('/server/projects',{cookie:a,body:{title:'blocked'},overrides:{origin:'https://evil.test'}})).code,403)
  assert.equal((await call('/server/projects',{cookie:a,body:{title:'blocked'},overrides:{origin:undefined}})).code,403)
  const invite = (await call('/server/invite',{cookie:a,body:{username:'guest'}})).body
  const renewal = (await call('/server/renew-invitation',{cookie:a,body:{userId:invite.id}})).body
  assert.equal((await call('/server/enroll',{body:{enrollment:invite.enrollment,password:pw,device:'other laptop'}})).code,403)
  const enrollment = await call('/server/enroll',{body:{enrollment:renewal.enrollment,password:pw,device:'other laptop'}})
  assert.equal(enrollment.code,200)
  const b = enrollment.headers['set-cookie'].split(';')[0]
  const project = (await call('/server/projects',{cookie:a,body:{title:'Private'}})).body
  assert.equal((await call('/server/messages?project='+project.id,{cookie:b})).code,403)
  assert.deepEqual((await call('/server/projects',{cookie:b})).body,[])
  assert.equal((await call('/server/accounts',{cookie:b})).code,403)
  assert.equal((await call('/server/accounts',{cookie:a})).body.length,2)
  assert.equal((await call('/server/members?project='+project.id,{cookie:b})).code,403)
  assert.equal((await call('/server/grant',{cookie:b,body:{projectId:project.id,userId:invite.id,role:'editor'}})).code,403)
  assert.equal((await call('/server/grant',{cookie:a,body:{projectId:project.id,userId:invite.id,role:'editor'}})).code,200)
  assert.equal((await call('/server/members?project='+project.id,{cookie:b})).body.length,2)
  assert.equal((await call('/server/messages',{cookie:b,body:{projectId:project.id,requestId:'one',body:'hello',author_id:'forged'}})).body.author_id,invite.id)
  assert.equal((await call('/server/messages?project='+project.id,{cookie:a})).body[0].author_name,'guest')
  assert.equal((await call('/server/revoke',{cookie:a,body:{projectId:project.id,userId:invite.id}})).code,200)
  assert.equal((await call('/server/messages?project='+project.id,{cookie:b})).code,403)
  assert.equal((await call('/server/logout',{cookie:b,body:{}})).code,200)
  assert.equal((await call('/server/me',{cookie:b})).code,403)
})
