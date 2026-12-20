/**
 * Independent Goldfish Review Panel for PHOENIX Adaptive EGM Engine.
 * Each Goldfish reviewer receives a fresh, isolated context (no Elephant reasoning history)
 * to prevent confirmation bias before HARDNESS executes the plan.
 */
export type GoldfishRole = 'logic-comprehension' | 'technical-architecture' | 'risk-quality'

export interface GoldfishReviewBrief {
  role: GoldfishRole
  title: string
  freshContext: true
  objective: string
  planSummary: string
  checklist: string[]
}

export function buildGoldfishReviewPanel(objective: string, planSummary: string): GoldfishReviewBrief[] {
  return [
    {
      role: 'logic-comprehension',
      title: 'Goldfish 1 — Comprensión y lógica',
      freshContext: true,
      objective,
      planSummary,
      checklist: [
        '¿El plan resuelve exactamente lo solicitado por el usuario?',
        '¿Existen contradicciones u omisiones lógicas?',
      ],
    },
    {
      role: 'technical-architecture',
      title: 'Goldfish 2 — Experto técnico',
      freshContext: true,
      objective,
      planSummary,
      checklist: [
        '¿La arquitectura, dependencias y recursos son viables?',
        '¿Existen alternativas más simples o rápidas?',
      ],
    },
    {
      role: 'risk-quality',
      title: 'Goldfish 3 — Riesgos y calidad',
      freshContext: true,
      objective,
      planSummary,
      checklist: [
        '¿Qué fallos, regresiones o casos extremos pueden ocurrir?',
        '¿Los criterios de aceptación y pruebas son suficientes?',
      ],
    },
  ]
}
