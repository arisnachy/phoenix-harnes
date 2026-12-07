// @vitest-environment jsdom
// Built-graph voice acceptance lane. This deliberately drives the shipped
// AppWebEntry/Loader bundles and only fakes browser WebRTC/media primitives;
// the Remote calls are captured by the opt-in in-memory fixture transport.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { installAssembledBootEnv, mountAssembledApp, waitForAssembledBoot } from './assembled-boot.ts'

installAssembledBootEnv()

interface FixtureTiming {
  startConversationalTail(id: string): number
  appendConversationalTailText(id: string, value: string): void
  finishConversationalTail(id: string): void
}

interface FixtureVoiceTrace {
  statusCalls: number
  realtimeStatusCalls: number
  starts: Array<{ key: string; offerSdp: string }>
  speaks: Array<{ key: string; text: string }>
  stops: string[]
}

interface VoiceFixtureWindow extends Window {
  __fxTiming?: FixtureTiming
  __fxVoiceTrace?: FixtureVoiceTrace
}

class FakeDataChannel {
  readonly readyState = 'open'
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: string[] = []

  send(value: string): void {
    this.sent.push(value)
  }

  close(): void {
    this.onclose?.()
  }
}

class FakePeerConnection {
  static latest: FakePeerConnection | undefined
  readonly channel = new FakeDataChannel()
  readonly connectionState = 'connected'
  readonly iceGatheringState = 'complete'
  localDescription: { type: 'offer'; sdp: string } | null = null
  ontrack: ((event: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null

  constructor() {
    FakePeerConnection.latest = this
  }

  createDataChannel(): FakeDataChannel {
    return this.channel
  }

  addTrack(): void {}

  async createOffer(): Promise<{ type: 'offer'; sdp: string }> {
    return { type: 'offer', sdp: 'v=0\\r\\n' }
  }

  async setLocalDescription(description: { type: 'offer'; sdp: string }): Promise<void> {
    this.localDescription = description
  }

  async setRemoteDescription(): Promise<void> {}

  close(): void {
    this.channel.close()
  }
}

function installFakeMedia(): void {
  const track = {
    stop: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaStreamTrack
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => stream) },
  })
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection)
}

async function openFixtureSession(): Promise<void> {
  const tree = await screen.findByRole('tree', { name: 'Sessions' }, { timeout: 10_000 })
  const session = await within(tree).findByText('Fixture 历史会话')
  fireEvent.click(session)
  await screen.findByRole('button', { name: 'Start voice assistant' })
}

it('speaks only the settled reply after an assembled turn closes', async () => {
  installFakeMedia()
  mountAssembledApp('?fixture&fixtureVoice=stream')
  await waitForAssembledBoot()
  await openFixtureSession()

  // The shipped composer publishes its first glyph before the header expands.
  const composer = document.querySelector<HTMLTextAreaElement>('[data-input-scroll] textarea')
  const conversation = composer?.closest('[data-phase="active"]')
  if (composer === null || conversation === null || conversation === undefined) throw new Error('assembled active conversation missing')
  expect(conversation.getAttribute('data-header-compact')).toBe('true')
  fireEvent.change(composer, { target: { value: 'p' } })
  expect(composer.value).toBe('p')
  expect(conversation.getAttribute('data-header-compact')).toBe('true')
  await waitFor(() => { expect(document.querySelector('[data-input-backdrop]')?.textContent).toContain('p') })
  fireEvent.change(composer, { target: { value: '' } })

  const fixtureWindow = window as VoiceFixtureWindow
  const trace = fixtureWindow.__fxVoiceTrace
  const timing = fixtureWindow.__fxTiming
  if (trace === undefined || timing === undefined) throw new Error('assembled voice fixture hooks missing')

  fireEvent.click(screen.getByRole('button', { name: 'Start voice assistant' }))
  await waitFor(() => { expect(trace.starts).toHaveLength(1) }, { timeout: 10_000 })
  expect(trace.statusCalls).toBeGreaterThan(0)
  expect(trace.realtimeStatusCalls).toBeGreaterThan(0)
  const channel = FakePeerConnection.latest?.channel
  if (channel === undefined) throw new Error('fake realtime data channel missing')
  channel.onopen?.()

  // Drive real conversational-tail events through the session fold and wait
  // for both pieces to render. The open turn has not authorized speech yet.
  const streamingTurn = timing.startConversationalTail('fx-alpha')
  await screen.findByText('Primera oración.', { exact: true })
  expect(trace.speaks).toEqual([])
  timing.appendConversationalTailText('fx-alpha', ' Segunda oración.')
  await screen.findByText('Primera oración. Segunda oración.', { exact: true })
  expect(trace.speaks).toEqual([])

  timing.finishConversationalTail('fx-alpha')
  await waitFor(() => {
    expect(document.querySelector(`[data-turn-tail="${streamingTurn}"]`)).not.toBeNull()
    expect(trace.speaks).toHaveLength(1)
  })
  await act(async () => {
    channel.onmessage?.({ data: JSON.stringify({ type: 'response.done' }) })
  })
  // Duplicate presentation owners or late completion events must not cause
  // a second utterance after the same reply was accepted.
  expect(trace.speaks).toHaveLength(1)
  expect({
    hasStatusProbes: trace.statusCalls > 0,
    hasRealtimeStatusProbes: trace.realtimeStatusCalls > 0,
    started: trace.starts.length,
    spokenAfterClose: trace.speaks.map(({ key, text }) => ({ key, text })),
    stopped: trace.stops.length,
  }).toMatchInlineSnapshot(`
    {
      "hasRealtimeStatusProbes": true,
      "hasStatusProbes": true,
      "spokenAfterClose": [
        {
          "key": "fx-alpha",
          "text": "Primera oración. Segunda oración.",
        },
      ],
      "started": 1,
      "stopped": 0,
    }
  `)
})
