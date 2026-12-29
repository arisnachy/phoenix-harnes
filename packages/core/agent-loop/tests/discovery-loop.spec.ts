import { expect, it } from 'vitest'
import { offeredRecovery, repeatedSelectedDiscovery, stalledDiscovery } from '../src/discovery-loop.js'

function detect(names: string[], turn = 1) {
  const events = names.flatMap((name, index) => {
    const callId = String(index)
    const data = { turn: 1, step: index + 1 }
    return [
      { type: 'tool/call', data: { ...data, name, callId } },
      { type: 'tool/result', data: { ...data, message: { source: { callId } },
        error: index === 0 ? { code: 'TOOL_NOT_OFFERED' } : undefined } },
    ]
  })
  return stalledDiscovery(events as unknown as Parameters<typeof stalledDiscovery>[0], turn)
}

it('breaks alternating discovery loops across domains, but resets on action or new turn', () => {
  for (const name of ['image_generation', 'gmail_search', 'browser_navigate']) {
    const history = [name, 'tool_search', 'system_runtime_inspect', 'skill_search']
    expect(detect(history)).toBe(name)
    expect(detect(history.slice(0, 3))).toBeUndefined()
    expect(detect(history, 2)).toBeUndefined()
    expect(detect([...history, 'read'])).toBeUndefined()
  }
})

it('uses only completed, stable discovery receipts across three distinct steps', () => {
  const step = (ordinal: number, names: string[], name = 'tool_search', completed = true) => {
    const callId = `${ordinal}:${name}:${names.join(',')}`
    const data = { turn: 1, step: ordinal }
    return [
      { type: 'tool/call', data: { ...data, callId, name } },
      ...(completed ? [{ type: 'tool/result', data: { ...data, message: { source: { callId }, content: [{
        isError: false, content: [{ type: 'text', text: JSON.stringify({ selected: names.length,
          tools: names.map(name => ({ name })) }) }],
      }] } } }] : []),
    ]
  }
  const check = (events: unknown[], turn = 1) => repeatedSelectedDiscovery(events as Parameters<typeof repeatedSelectedDiscovery>[0], turn)
  const exact = (ordinal: number, query = 'video') => step(ordinal, ['video']).map(event =>
    event.type === 'tool/call' ? { ...event, data: { ...event.data, arguments: JSON.stringify({ query }) } } : event)
  expect(check([...exact(1), ...exact(2)])).toEqual(['video'])
  expect(check([...exact(1), ...exact(1)])).toBeUndefined()
  expect(check([...exact(1), ...exact(2, 'other')])).toBeUndefined()
  expect(check([...exact(1), ...exact(2), ...step(3, [], 'video')])).toBeUndefined()
  const first = step(1, ['video', 'image'])
  const second = step(2, ['image', 'video'])
  const third = step(3, ['video', 'image'])
  expect(check([...first, ...second, ...third])).toEqual(['image', 'video'])
  expect(check([...step(0, []), ...first, ...second, ...third])).toEqual(['image', 'video'])
  expect(check([...first, ...second, ...step(3, ['video', 'inspect'])])).toBeUndefined()
  expect(check([...first, ...second, ...step(3, [])])).toBeUndefined()
  expect(check([...first, ...second, ...step(3, ['image', 'video'], 'tool_search', false)])).toBeUndefined()
  expect(check([...first, ...second, ...third, ...step(4, [], 'video')])).toBeUndefined()
  expect(check([...first, ...second, ...third], 2)).toBeUndefined()
  expect(check([...step(1, ['video']), ...step(1, ['image']), ...step(1, ['inspect'])])).toBeUndefined()
})

it('retains offered alternatives without adding missing tools or replaying a denial', () => {
  const tools = [{ name: 'tool_search' }, { name: 'inspect' }, { name: 'read' }]
  expect(offeredRecovery(tools, 'absent')).toEqual(tools.slice(1))
  expect(offeredRecovery(tools, 'read')).toEqual([tools[2]])
})

it('does not stop a recovered schema after a denied call and three discovery steps', () => {
  const events = [
    { type: 'tool/call', data: { turn: 1, step: 4, name: 'write', callId: 'denied' } },
    { type: 'tool/result', data: { turn: 1, step: 4, message: { source: { callId: 'denied' } }, error: { code: 'TOOL_NOT_OFFERED' } } },
    ...[5, 6, 7].flatMap(step => [
      { type: 'tool/call', data: { turn: 1, step, name: 'tool_search', callId: String(step) } },
      { type: 'tool/result', data: { turn: 1, step, message: { source: { callId: String(step) }, content: [{
        isError: false, content: [{ type: 'text', text: JSON.stringify(step === 7
          ? { selected: 1, tools: [{ name: 'write' }] }
          : { selected: 0, tools: [] }) }],
      }] } } },
    ]),
  ] as unknown as Parameters<typeof stalledDiscovery>[0]
  expect(stalledDiscovery(events, 1)).toBeUndefined()
  expect(stalledDiscovery(events.slice(0, -1), 1)).toBe('write')
})
