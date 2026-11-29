import { describe, expect, it } from 'vitest'
import { parseFinixChat } from '../src/proactivity-rpc-input.ts'
describe('Finix direct chat admission', () => {
  it('targets the actual conversation, using the host clock and local route', () => {
    expect(parseFinixChat({sessionId:'session-1',instruction:'Hola'},0)).toMatchObject({
      targetAgentId:'session-1', instruction:'Hola', runAt:'1970-01-01T00:00:00.000Z',
      createdBy:'user', executionPolicy:'companion-local', delivery:'work', attentionMode:'result',
    })
  })
  it('rejects attempts to supply a provider, external delivery, or an empty message', () => {
    expect(() => parseFinixChat({sessionId:'session-1',instruction:'Hola',provider:'remote'})).toThrow()
    expect(() => parseFinixChat({sessionId:'session-1',instruction:'Hola',delivery:'email'})).toThrow()
    expect(() => parseFinixChat({sessionId:'../x',instruction:'Hola'})).toThrow()
    expect(() => parseFinixChat({sessionId:'session-1',instruction:' '})).toThrow()
  })
})

it('creates an explicit persistent local mission without widening permissions', () => {
  expect(parseFinixChat({sessionId:'session-1',instruction:'misión: mejorar PHOENIX'},0)).toMatchObject({
    instruction:'mejorar PHOENIX', recurrence:{kind:'interval',everyMs:3600_000}, catchUp:'latest', executionPolicy:'companion-local', delivery:'work',
  })
  expect(parseFinixChat({sessionId:'session-1',instruction:'misión cada 6 horas: revisar CI'},0).recurrence).toEqual({kind:'interval',everyMs:21600_000})
  expect(parseFinixChat({sessionId:'session-1',instruction:'quiero una misión'},0).recurrence).toBeUndefined()
  expect(() => parseFinixChat({sessionId:'session-1',instruction:'misión cada 0 horas: revisar'})).toThrow()
  expect(() => parseFinixChat({sessionId:'session-1',instruction:'misión:'})).toThrow()
})
