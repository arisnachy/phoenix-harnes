/**
 * Optional, machine-checkable contract for a human-readable plan.
 * No model scores or assumptions are treated as verified evidence.
 */
interface PlanTask {
  id: string
  requirementIds: string[]
  dependsOn: string[]
  action: string
  acceptance: string
  verification: string
}

interface PlanAudit {
  errors: string[]
  waves: string[][]
  coverage: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonblank)
}

/**
 * Validate requirement coverage, task identity, dependencies and acceptance.
 * @param value - Parsed, untrusted plan contract.
 * @returns Errors and deterministic parallel waves; not a semantic verdict.
 */
export function auditPlan(value: unknown): PlanAudit {
  const errors: string[] = []
  const waves: string[][] = []
  const root = record(value)
  if (root === undefined || !nonblank(root.goal) || !strings(root.requirements)
    || root.requirements.length === 0 || root.requirements.length > 100
    || !Array.isArray(root.tasks) || root.tasks.length === 0 || root.tasks.length > 100) {
    return { errors: ['Expected goal, 1–100 requirement IDs and 1–100 tasks.'], waves, coverage: 0 }
  }
  const requirements = new Set(root.requirements)
  if (requirements.size !== root.requirements.length) errors.push('Duplicate requirement IDs.')
  const tasks = new Map<string, PlanTask>()
  const covered = new Set<string>()
  for (const raw of root.tasks) {
    const task = record(raw)
    if (task === undefined || !nonblank(task.id) || !strings(task.requirementIds)
      || task.requirementIds.length === 0 || !strings(task.dependsOn)
      || !nonblank(task.action) || !nonblank(task.acceptance) || !nonblank(task.verification)) {
      errors.push('Each task needs id, requirementIds, dependsOn, action, acceptance and verification.')
      continue
    }
    if (tasks.has(task.id)) {
      errors.push('Duplicate task: ' + task.id)
      continue
    }
    tasks.set(task.id, {
      id: task.id, requirementIds: task.requirementIds, dependsOn: task.dependsOn,
      action: task.action, acceptance: task.acceptance, verification: task.verification,
    })
    for (const id of task.requirementIds) {
      if (requirements.has(id)) covered.add(id)
      else errors.push('Unknown requirement: ' + id)
    }
  }
  for (const id of requirements) {
    if (!covered.has(id)) errors.push('Uncovered requirement: ' + id)
  }
  for (const task of tasks.values()) {
    for (const id of task.dependsOn) {
      if (!tasks.has(id)) errors.push('Unknown dependency: ' + task.id + ' -> ' + id)
    }
  }
  const coverage = covered.size / requirements.size
  if (errors.length > 0) return { errors, waves, coverage }
  const remaining = new Set(tasks.keys())
  const completed = new Set<string>()
  while (remaining.size > 0) {
    const wave = [...remaining].filter(id => tasks.get(id)?.dependsOn.every(dep => completed.has(dep)))
    if (wave.length === 0) {
      errors.push('Dependency cycle: ' + [...remaining].join(', '))
      return { errors, waves: [], coverage }
    }
    waves.push(wave)
    for (const id of wave) {
      remaining.delete(id)
      completed.add(id)
    }
  }
  return { errors, waves, coverage }
}

/**
 * Audit a structured appendix when supplied; preserve legacy plain Markdown.
 * @param markdown - Plan presented for approval.
 * @returns Audit, or undefined for a plan with no structured appendix.
 */
export function auditPlanMarkdown(markdown: string): PlanAudit | undefined {
  const marker = /^\x60{3}phoenix-plan[ \t]*\r?$/gmu
  const starts = [...markdown.matchAll(marker)]
  if (starts.length === 0) return undefined
  const invalid = (message: string): PlanAudit => ({ errors: [message], waves: [], coverage: 0 })
  if (starts.length !== 1) return invalid('Use one phoenix-plan appendix.')
  const start = starts[0]
  if (start === undefined || start.index === undefined) return invalid('Invalid appendix.')
  const body = markdown.slice(start.index + start[0].length)
  const end = /^\x60{3}[ \t]*\r?$/mu.exec(body)
  if (end === null || end.index === undefined || end.index > 64000)
    return invalid('Missing closing fence or appendix exceeds 64k characters.')
  try {
    const value: unknown = JSON.parse(body.slice(0, end.index))
    return auditPlan(value)
  } catch {
    return invalid('Invalid JSON in phoenix-plan appendix.')
  }
}
