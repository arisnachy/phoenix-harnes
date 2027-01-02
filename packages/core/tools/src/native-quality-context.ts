/** Closed native mutation-verification notice; not a generic trusted-message API. */
import { createUserMessage, deepFreeze } from '@phoenix-ai/dsh-llm'
import type { UserMessage } from '@phoenix-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from './index.ts'

/** Closed set of non-sensitive verification hint categories. */
export type NativeQualityDomain = 'code' | 'web' | 'docs' | 'data' | 'config' | 'generic'

const hints: Readonly<Record<NativeQualityDomain, string>> = Object.freeze({
  code: 'Prefer one focused automated check that exercises the changed behavior; include boundary/error cases when material.',
  web: 'Prefer a build plus one real rendered/entrypoint smoke for the changed surface; do not accept console/runtime errors or broken assets.',
  docs: 'Inspect the final rendered/read-back artifact for completeness, consistency, formatting, links, and requested language/structure.',
  data: 'Validate schema, nulls, ranges, units, row/record integrity, and one representative read-back.',
  config: 'Validate parsing/loading and the consuming command or startup path, not only the edited text.',
  generic: 'Use the cheapest check that proves the requested outcome at the real consumer boundary.',
})

type Tentative = { readonly exec: WeakRef<ToolExecution>; readonly token: symbol; readonly canonical: string }
const tentative = new WeakMap<UserMessage, Tentative>()

/** Render only the existing, closed quality verification hints.
 * @param domains - known verification categories in the policy's order.
 * @returns fixed hint text, never caller-supplied prose.
 */
export function nativeQualityHint(domains: readonly NativeQualityDomain[]): string {
  if (domains.length > 6 || domains.some(item => !Object.hasOwn(hints, item))) throw Error('INVALID_QUALITY_DOMAIN')
  const selected = domains.filter(domain => domain !== 'generic').map(domain => hints[domain])
  return selected.length === 0 ? hints.generic : selected.join(' ')
}

/** Build the fixed mutation reminder. An internal plugin cannot attach this
 * tentative identity to arbitrary text. Only the actual runtime can qualify it.
 * @param exec - actual current execution passed to the quality policy.
 * @param domains - closed verification categories.
 * @returns original immutable policy message, no authority.
 */
export function nativeQualityMutationReminder(exec: ToolExecution, domains: readonly NativeQualityDomain[]): UserMessage {
  const message = deepFreeze(createUserMessage({
    content: [{ type: 'text', text: 'Fresh verification evidence is now stale because the artifact changed. '
      + nativeQualityHint(domains)
      + ' Reuse still-fresh evidence for unchanged inputs, choose cheap deterministic checks before a model judge, '
      + 'and batch independent checks in one command or run them in parallel when possible.' }],
    source: { kind: 'plugin', plugin: 'quality-policy', form: 'notice', summary: 'verification invalidated by mutation' },
  }))
  if (exec.name === 'write' && exec.agent !== undefined && exec.parent === undefined && exec.rootCallId === exec.callId
    && typeof exec.token === 'symbol' && !exec.signal.aborted) {
    tentative.set(message, { exec: new WeakRef(exec), token: exec.token, canonical: JSON.stringify(message) })
  }
  return message
}

/** Carry identity across the runtime's own lossless JSON clone only. This is
 * internal to materialization; no source/ID/text match can mint a mark.
 * @param original - exact pre-materialization result.
 * @param detached - exact lossless materialized result.
 */
export function transferQualityReminders(original: ToolExecutionResult, detached: ToolExecutionResult): void {
  const source = original.additionalContexts, target = detached.additionalContexts
  if (source === undefined || target === undefined || source.length === 0 || source.length !== target.length) return
  for (const [index, item] of source.entries()) {
    const binding = tentative.get(item)
    if (binding === undefined) continue
    tentative.delete(item)
    const copy = target[index]
    if (copy !== undefined && !original.isError && !detached.isError && Object.isFrozen(item) && Object.isFrozen(copy)
      && source.indexOf(item) === source.lastIndexOf(item) && JSON.stringify(item) === binding.canonical
      && JSON.stringify(copy) === binding.canonical) {
      tentative.set(copy, binding)
    }
  }
}

/** Claim the exact final materialized tentative message once, for the actual runtime execution.
 * @param exec - runtime-owned native execution.
 * @param message - one exact materialized result context.
 * @returns true only for the original bound identity.
 */
export function claimQualityReminder(exec: ToolExecution, message: UserMessage): boolean {
  const mark = tentative.get(message)
  tentative.delete(message)
  return mark?.exec.deref() === exec && mark.token === exec.token && !exec.signal.aborted
    && Object.isFrozen(message) && JSON.stringify(message) === mark.canonical
}
