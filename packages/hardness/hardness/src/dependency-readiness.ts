/** Structural verification of a declared dependency graph. No tool execution,
 * permission grants or mutation of the atlas. Shared by resolver and resident. */
import type { CapabilityDescriptor, CapabilityId } from './types.ts'

/** One deterministic dependency-readiness finding, distinguishing structural defects from permission restrictions.
 */
export type DependencyIssue = {
  readonly kind: 'missing' | 'unverified' | 'cycle' | 'permission' | 'limit'
  readonly dependency: CapabilityId
}

/** Walk verified dependency chains with bounded cost and deterministic results.
 * With no permission set supplied, inspect only structural readiness; with one,
 * include missing grants as a separate runtime restriction, never a defect.
 * @param root - Capability whose dependency closure is inspected.
 * @param index - Read-only index of registered capability descriptors.
 * @param permissions - Optional granted permission set for runtime readiness checks.
 * @returns Bounded deterministic dependency findings without executing tools.
 */
export function inspectCapabilityDependencies(
  root: CapabilityDescriptor, index: ReadonlyMap<CapabilityId, CapabilityDescriptor>, permissions?: ReadonlySet<string>,
): readonly DependencyIssue[] {
  if (!root.dependencies.length) return []
  const issues = new Map<string, DependencyIssue>()
  const completed = new Set<CapabilityId>()
  const active = new Set<CapabilityId>([root.id])
  const stack = [{ descriptor: root, next: 0 }]
  let edges = 0
  const add = (kind: DependencyIssue['kind'], dependency: CapabilityId): void => {
    issues.set(kind + ':' + dependency, { kind, dependency })
  }
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (!frame) break
    const dep = frame.descriptor.dependencies[frame.next++]
    if (dep === undefined) {
      completed.add(frame.descriptor.id)
      active.delete(frame.descriptor.id)
      stack.pop()
      continue
    }
    if (++edges > 4096 || stack.length > 64 || completed.size + active.size > 512) {
      add('limit', root.id)
      break
    }
    if (active.has(dep)) { add('cycle', dep); continue }
    if (completed.has(dep)) continue
    const descriptor = index.get(dep)
    if (!descriptor || descriptor.status === 'deprecated') {
      add('missing', dep)
      completed.add(dep)
      continue
    }
    if (descriptor.status !== 'verified') {
      add('unverified', dep)
      completed.add(dep)
      continue
    }
    if (permissions !== undefined && descriptor.requiredPermissions.some(item => !permissions.has(item.kind))) {
      add('permission', dep)
      completed.add(dep)
      continue
    }
    active.add(dep)
    stack.push({ descriptor, next: 0 })
  }
  return [...issues.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.dependency.localeCompare(b.dependency))
}
