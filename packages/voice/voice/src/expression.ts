/** Documented Fish S2 bracket cues selectable by the speech tool. */
export const fishVoiceCues = [
  'happy', 'sad', 'angry', 'excited', 'calm', 'nervous', 'confident', 'surprised', 'satisfied', 'delighted',
  'disdainful', 'unhappy', 'anxious', 'hysterical', 'indifferent', 'uncertain', 'doubtful', 'confused',
  'disappointed', 'regretful', 'guilty', 'ashamed', 'disgusted', 'concerned', 'hopeful', 'optimistic',
  'pessimistic', 'nostalgic', 'lonely', 'bored', 'contemptuous', 'sympathetic', 'compassionate',
  'determined', 'resigned', 'grateful', 'curious', 'sarcastic', 'scared', 'mysterious',
  'in a hurry tone', 'shouting', 'screaming', 'whispering', 'soft tone', 'emphasis', 'low volume',
  'low voice', 'volume up', 'volume down', 'laughing tone', 'excited tone', 'loud',
  'laughing', 'chuckling', 'sobbing', 'crying loudly', 'sighing', 'groaning', 'panting', 'gasping',
  'yawning', 'snoring', 'clear throat', 'inhale', 'exhale', 'tsk', 'singing', 'interrupting',
  'moaning', 'shocked', 'with strong accent', 'audience laughing', 'background laughter', 'crowd laughing',
  'echo', 'break', 'long-break',
] as const

/** One documented voice direction for one spoken phrase. */
export type VoiceExpression = typeof fishVoiceCues[number]

const cueSet: ReadonlySet<string> = new Set(fishVoiceCues)

/**
 * Check model or RPC input against the Fish S2 catalog.
 * @param value - The cue proposed by the caller.
 * @returns Whether it is a supported cue label.
 */
export function isFishVoiceCue(value: unknown): value is VoiceExpression {
  return typeof value === 'string' && cueSet.has(value)
}

/** Ordered instructions for the local Fish speech renderer. */
export type FishSpeechPart = { readonly kind: 'laugh' } | { readonly kind: 'speak'; readonly text: string }

/**
 * Create a renderer-only plan without letting spoken text inject Fish tags.
 * @param text - Plain spoken text, separate from chat rendering.
 * @param expression - The approved catalog cue, or no cue for ordinary speech.
 * @returns The ordered synthesis and voice-matched laughter parts.
 */
export function fishSpeechPlan(text: string, expression: VoiceExpression | undefined): FishSpeechPart[] {
  const plain = text.replace(/\[[^\]\r\n]*\]|<[^>\r\n]*>/gu, '').replace(/[\[\]<>]/gu, '').replace(/\s+/gu, ' ').trim()
  if (plain === '') return []
  if (expression === 'laughing') return [{ kind: 'laugh' }, { kind: 'speak', text: plain }]
  return [{ kind: 'speak', text: expression === undefined ? plain : `[${expression}] ${plain}` }]
}
