/** Narrow worker transport for HARDNESS operations on an already selected model. */
import type { Agent } from '@phoenix-ai/dsh-agent'
import type { SubagentRuntime } from '@phoenix-ai/dsh-subagent'
import type { ObjectJsonSchema } from '@phoenix-ai/dsh-tools'

/** Subagent operations used to create and settle an isolated cognitive run. */
export type CognitiveWorkerRuntime = Pick<SubagentRuntime, 'getProvider' | 'start'>
type Worker = (prompt: string, signal: AbortSignal) => Promise<string>

const LOCAL_PROVIDER = 'phoenix-local'
const LOCAL_PERSONA = 'Complete the supplied, bounded analysis. Use only its evidence. Write the requested final answer as plain text.'
const MAX_ANSWER_CHARACTERS = 1200

const ANSWER_SCHEMA: ObjectJsonSchema = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
}

function validAnswer(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_ANSWER_CHARACTERS) {
    throw new Error('COGNITIVE_INVALID_ANSWER')
  }
  return value
}

/**
 * Select a fresh, independent worker on the parent's admitted provider and model.
 * Native local models can return text without advertising a structured-output or tool-call protocol.
 * @param runtime - Mounted fresh subagent provider registry and runner.
 * @param parent - Calling agent whose request context supplies the active route.
 * @returns A bounded worker whose success comes only from a completed child answer.
 */
export function createCognitiveWorker(runtime: CognitiveWorkerRuntime, parent: Agent): Worker {
  return async (prompt, signal) => {
    signal.throwIfAborted()
    const current = parent.session.requestContext()
    const providerId = current?.provider ?? parent.options.provider
    const model = current?.model ?? parent.options.model
    if (!providerId || !model) throw new Error('COGNITIVE_MODEL_ROUTE_UNAVAILABLE')
    if (parent.options.provider === LOCAL_PROVIDER && providerId !== LOCAL_PROVIDER) {
      throw new Error('COGNITIVE_LOCAL_ROUTE_CHANGED')
    }

    const local = providerId === LOCAL_PROVIDER
    const contextWindow = current?.contextWindow
    if (local && contextWindow !== undefined && Buffer.byteLength(prompt) > Math.floor(contextWindow / 2)) {
      // Reserve the other half for the child framing/output using bytes as a conservative proxy.
      throw new Error('COGNITIVE_LOCAL_FRAGMENT_TOO_LARGE: use smaller source fragments')
    }

    const provider = runtime.getProvider('spawn')
    if (provider === undefined || provider.inheritsParentContext
      || !provider.capabilities.toolFilter || !provider.capabilities.depthLimit
      || (!local && !provider.capabilities.outputSchema)) {
      throw new Error('COGNITIVE_FRESH_WORKER_UNAVAILABLE')
    }

    const run = await runtime.start('spawn', {
      label: 'cognitive-worker',
      parent,
      signal,
      agentOptions: { provider: providerId, model },
      maxDepth: 1,
      toolFilter: { allow: [] },
      ...(local && provider.capabilities.persona ? { persona: LOCAL_PERSONA } : {}),
      ...(!local ? { outputSchema: ANSWER_SCHEMA } : {}),
      prompt: [{ type: 'text', text: prompt }],
    })
    try {
      const result = await run.result
      signal.throwIfAborted()
      if (result.stopReason !== 'completed') throw new Error('COGNITIVE_WORKER_INCOMPLETE')
      const observed = run.localAgent?.session.requestContext()
      if (local && observed === undefined) throw new Error('COGNITIVE_LOCAL_ROUTE_UNVERIFIED')
      if (observed !== undefined && (observed.provider !== providerId || observed.model !== model)) {
        throw new Error('COGNITIVE_WORKER_ROUTE_CHANGED')
      }
      if (local) {
        return validAnswer(result.output.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'))
      }
      const value = result.structured
      return validAnswer(typeof value === 'object' && value !== null && 'answer' in value ? value.answer : undefined)
    } finally {
      await run.dispose()
    }
  }
}
