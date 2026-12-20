/**
 * Initial prompt optimizer & complexity classifier for PHOENIX Adaptive EGM Engine.
 * Preserves user intent while extracting objective, constraints, acceptance criteria,
 * and whether the Elephant-Goldfish panel must be activated automatically.
 */
export type EgmComplexity = 'simple' | 'moderate' | 'complex'

export interface OptimizedEgmPrompt {
  originalPrompt: string
  complexity: EgmComplexity
  requiresEgmPanel: boolean
  objective: string
  constraints: string[]
  acceptanceCriteria: string[]
  pipeline: readonly string[]
}

const COMPLEX_SIGNALS = new RegExp(
  '\\b(arquitectura|refactor|optimiza|strata|skydive|egm|hardness|producci[oó]n|seguridad|migraci[oó]n|main|stable|benchmark|rendimiento)\\b',
  'iu',
)

export function classifyPromptComplexity(prompt: string): EgmComplexity {
  const trimmed = prompt.trim()
  if (trimmed.length < 40 && !COMPLEX_SIGNALS.test(trimmed)) return 'simple'
  if (COMPLEX_SIGNALS.test(trimmed) || trimmed.length >= 160) return 'complex'
  return 'moderate'
}

export function optimizeUserPromptForEgm(prompt: string): OptimizedEgmPrompt {
  const complexity = classifyPromptComplexity(prompt)
  const requiresEgmPanel = complexity === 'complex'
  return {
    originalPrompt: prompt,
    complexity,
    requiresEgmPanel,
    objective: prompt.trim(),
    constraints: [
      'Preservar la intención original del usuario sin inventar requisitos.',
      'Evitar regresiones y mantener compatibilidad con local y cloud.',
      'Exigir evidencias reales antes de declarar completada la tarea.',
    ],
    acceptanceCriteria: requiresEgmPanel
      ? [
        'Plan revisado por los 3 expertos independientes Goldfish en contexto fresco.',
        'Ejecución verificada con pruebas y typecheck en verde.',
      ]
      : ['Respuesta verificada y directa acorde a la complejidad.'],
    pipeline: requiresEgmPanel
      ? ['inspect', 'resolve', 'plan', 'approve', 'execute', 'verify', 'present', 'audit']
      : ['inspect', 'execute', 'verify'],
  }
}
