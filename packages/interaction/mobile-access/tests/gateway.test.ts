import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bindAllowed, route, certificatePin } from '../src/gateway.ts'
import { Pairings } from '../src/protocol.ts'
import { generateKeyPairSync, sign } from 'node:crypto'
import { rootCertificates } from 'node:tls'

test('no wildcard, stale, public, loopback or host listener', () => {
  for (const ip of ['0.0.0.0','8.8.8.8','127.0.0.1','10.0.0.4']) assert.throws(() => bindAllowed(ip, 9443, ['10.0.0.3']))
  for (const port of [3080, 80, 0, 70000]) assert.throws(() => bindAllowed('10.0.0.3', port, ['10.0.0.3']))
  bindAllowed('10.0.0.3', 9443, ['10.0.0.3'])
  assert.match(certificatePin(rootCertificates[0]!), /^[a-f0-9]{64}$/u)
})

test('strict routes and signed dispatch only after local approval', async () => {
  const pairs = new Pairings()
  const token = pairs.invite('private','only',['session.read'])
  const keys = generateKeyPairSync('ec',{ namedCurve:'prime256v1' })
  const proof = (s:string) => sign('sha256',Buffer.from(s),keys.privateKey).toString('base64')
  const publicKey = keys.publicKey.export({ format:'der',type:'spki' }).toString('base64')
  const call = (path:string, body:string, signature = proof(body)) =>
    route(pairs,path,body,signature,async req => ({ session:req.session }))
  for (const path of ['/api','/confirm','/../command','/command?x=1']) await assert.rejects(call(path,'{}'))
  const claim = JSON.stringify({ token,publicKey })
  const pending = await call('/pair',claim,proof(token)) as { deviceId:string }
  await assert.rejects(call('/pair',claim,proof(token)))
  const body = JSON.stringify({ version:1,deviceId:pending.deviceId,workspace:'private',session:'only',counter:1,
    timestamp:Date.now(),requestId:'request-1',command:{ kind:'session.read' } })
  await assert.rejects(call('/command',body))
  pairs.confirm(pending.deviceId)
  assert.deepEqual(await call('/command',body),{ session:'only' })
  await assert.rejects(call('/command',body))
})
