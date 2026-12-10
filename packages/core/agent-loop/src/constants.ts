/** Shared agent-loop scheduler defaults.
 * @module dsh-agent-loop/constants
 */

/** Default maximum in-flight parallel-safe calls per agent step. */
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10

/** Default maximum model/tool iterations in one user turn. */
export const DEFAULT_MAX_STEPS_PER_TURN = 64

/** Use progress-based output continuation by default; -1 has no separate segment cap. */
export const DEFAULT_AUTO_CONTINUE_MAX_SEGMENTS = -1

/** All provider routes may recover a genuine output-limit finish. */
export const DEFAULT_AUTO_CONTINUE_PROVIDERS = ['*'] as const
