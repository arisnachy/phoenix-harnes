/** Shared agent-loop scheduler defaults.
 * @module dsh-agent-loop/constants
 */

/** Default maximum in-flight parallel-safe calls per agent step. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10

/** Default maximum model/tool iterations in one user turn. */
export const DEFAULT_MAX_STEPS_PER_TURN = 64

/** Unlimited progressing output-limit continuations; -1 means no segment cap. */
export const DEFAULT_AUTO_CONTINUE_MAX_SEGMENTS = -1

/** All model routes recover genuine output-limit finishes by default. */
export const DEFAULT_AUTO_CONTINUE_PROVIDERS = ['*'] as const
