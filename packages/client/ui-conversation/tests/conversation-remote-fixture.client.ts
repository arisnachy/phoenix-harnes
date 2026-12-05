import type { SlotTestRuntime } from '@phoenix-ai/dsh-client-test-runtime'

/** Mount the Host remotes used during conversation assembly, with voice unavailable. */
export function provideConversationRemote(runtime: SlotTestRuntime): void {
  const unavailable = () => Promise.resolve({
    ok: false as const,
    error: { code: 'unavailable', message: 'Voice is unavailable in this fixture', details: {} },
  })
  const voice = {
    conversationStatus: unavailable,
    conversationSpeak: unavailable,
    conversationCancel: unavailable,
    conversationRealtimeStatus: unavailable,
    conversationRealtimeStart: unavailable,
    conversationRealtimeSpeak: unavailable,
    conversationRealtimeStop: unavailable,
    conversationAgentRealtimePoll: unavailable,
    conversationAgentRealtimeComplete: unavailable,
  }
  runtime.provide('remote', { $on: () => () => {}, voice })
  runtime.provide('remote.voice', voice)
}
