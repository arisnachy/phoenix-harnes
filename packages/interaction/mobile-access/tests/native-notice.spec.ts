import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createMessage, createUserMessage } from '@phoenix-ai/dsh-llm'
import { Session, SessionId } from '@phoenix-ai/dsh-session'
import { Pairings, parseCommand } from '../src/protocol.ts'
import { route } from '../src/gateway.ts'
import { sessionDispatch } from '../src/session-dispatch.ts'

describe('native notice contract in the instrumented Host suite', () => {
  it('rejects any unsigned expansion of the existing read command', () => {
    expect(parseCommand({ kind: 'session.read', noticesOnly: true })).toEqual({ kind: 'session.read', noticesOnly: true })
    for (const value of [false, null, 1, 'true']) {
      expect(() => parseCommand({ kind: 'session.read', noticesOnly: value })).toThrow()
    }
    expect(() => parseCommand({ kind: 'session.read', noticesOnly: true, workspace: 'foreign' })).toThrow()
    expect(() => parseCommand({ kind: 'session.stop', noticesOnly: true })).toThrow()
  })

  it('serves only the verified cursor through actual Session replay and a signed read grant', async () => {
    const id = 'native-notice-ci'
    const session = Session.create(SessionId(id))
    session.append('turn/start', { turn: 1 })
    const verified = session.append('assistant/message', {
      turn: 1, step: 1,
      verifiedNativeNotice: 'native-reminder',
      message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'phoenix-host', model: 'native-reminder' },
        content: [{ type: 'text', text: 'Aviso ficticio' }] }),
    }, { surfaceOp: 'append', sourceEventSeqs: [] })
    session.append('assistant/message', {
      turn: 1, step: 1,
      message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'phoenix-host', model: 'native-reminder' },
        content: [{ type: 'text', text: 'Aviso legado, sin marcador' }] }),
    }, { surfaceOp: 'append', sourceEventSeqs: [] })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const replay = Session.create(SessionId(id), structuredClone(session.events))
    const owner = { id, status: 'idle', session: replay }
    const dispatch = sessionDispatch('synthetic', () => owner as never, createUserMessage)
    const pairs = new Pairings()
    const token = pairs.invite('synthetic', id, ['session.read'])
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const proof = (body: string) => sign('sha256', Buffer.from(body), keys.privateKey).toString('base64')
    const key = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const deviceId = pairs.claim(token, key, proof(token))
    const body = (counter: number, sessionId = id, noticesOnly = true) => JSON.stringify({
      version: 1, deviceId, workspace: 'synthetic', session: sessionId, counter, timestamp: Date.now(),
      requestId: `native-qa-${counter}`, command: { kind: 'session.read', ...(noticesOnly ? { noticesOnly: true } : {}) },
    })
    const read = (request: string) => route(pairs, '/command', request, proof(request), dispatch)
    await expect(read(body(1))).rejects.toThrow()
    pairs.confirm(deviceId)
    const first = body(1)
    await expect(read(first)).resolves.toEqual({ status: 'idle', latestNativeNoticeSeq: verified.seq })
    await expect(read(first)).rejects.toThrow()
    await expect(read(body(2, 'foreign'))).rejects.toThrow()
    await expect(read(body(2, id, false))).resolves.toMatchObject({
      status: 'idle', latestNativeNoticeSeq: verified.seq,
      messages: [{ text: 'Aviso ficticio' }, { text: 'Aviso legado, sin marcador' }],
    })
    pairs.revoke(deviceId)
    await expect(read(body(3))).rejects.toThrow()
  })
})
