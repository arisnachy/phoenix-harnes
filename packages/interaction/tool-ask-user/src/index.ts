/**
 * Model-facing Consumer of the `ctx.userQuestions` capability seam.
 * The tool pauses until a UI provider returns a human answer, then feeds that
 * answer back into the agent loop as an ordinary tool result.
 *
 * @module @phoenix-ai/dsh-tool-ask-user
 */

import type { Context } from '@phoenix-ai/cordis'
import { defineTool, ToolArgsError, type ToolRunContext } from '@phoenix-ai/dsh-tools'
import '@phoenix-ai/dsh-user-questions'
import { isAskUserQuestionVisual } from '@phoenix-ai/dsh-user-questions/types'
import { registerClinicalLongitudinalTool } from './clinical-tools.ts'

export const name = 'tool-ask-user'
export const inject = ['tools', 'userQuestions']

const description = 'Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. '
  + 'Send one or more questions, each with a stable id that will be echoed in the answer. '
  + 'For a low-risk decision where the user permits autonomous continuation, Phoenix applies the safest recommended option after one minute. '
  + 'If the user wants to decide personally or says to wait for their choice, set require_human=true: do not use an automatic answer or proceed without them. '
  + 'An automatic answer is only a decision for this step: it never completes, cancels, or blocks an active mission. '
  + 'Use it, change strategy when needed, and continue until the requested deliverable is verified. '
  + 'For a visual comparison, use native option visuals: palette, comparison, or a bounded same-session raster attachmentId from read_image with for_question=true. Never pass URLs or paths to the question. '
  + 'For health symptoms, history, medication, consent, finances or other sensitive questions set sensitive=true: expiry then returns no answer, never an inferred fact or consent.'

function explicitlyWaitsForHuman(exec: ToolRunContext): boolean {
  const events = exec.agent?.session.events ?? []
  const start = events.findLastIndex(event => event.type === 'turn/start')
  if (start < 0) return false
  const human = events.slice(start + 1).findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
  if (human?.type !== 'user/message') return false
  const text = human.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  return text.split(/[.!?;\n]+/u).some((clause) => {
    if (/\b(?:no|not|don't|do not)\s+(?:esperes|esperar|wait)\b/u.test(clause)) return false
    return /\b(?:espera|aguarda)\s+mi\s+(?:decision|eleccion|respuesta|confirmacion)\b/u.test(clause)
      || /\b(?:espera|aguarda)\s+(?:a|hasta)\s+que\s+(?:yo\s+|te\s+)?(?:decida|elija|responda|confirme|diga)\b/u.test(clause)
      || /\bno\s+(?:elijas|decidas|selecciones)\s+(?:por mi|automaticamente)\b/u.test(clause)
      || /\bwait\s+for\s+my\s+(?:decision|choice|answer|response|confirmation)\b/u.test(clause)
      || /\bwait\s+until\s+i\s+(?:decide|choose|respond|confirm|answer)\b/u.test(clause)
      || /\b(?:do not|don't)\s+(?:choose|select|decide)\s+(?:for me|automatically)\b/u.test(clause)
  })
}

export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'ask_user_question',
    description,
    parameters: {
      questions: {
        type: 'array',
        required: true,
        description: 'Questions to ask the user before continuing. The answer resolves this decision only; it is never a mission-completion signal.',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            id: { type: 'string', required: true, description: 'Stable id for this question; echoed in the answer.' },
            question: { type: 'string', required: true, description: 'The specific question to ask the user.' },
            header: {
              type: 'string',
              description: 'Optional short heading for the question, such as "Confirm" or "Choose Mode".',
            },
            detail: {
              type: 'string',
              description: 'Brief contextual Markdown (up to 2000 characters): what you found, the tradeoff, and why a real user decision matters. No secrets, remote images, or executable content.',
            },
            options: {
              type: 'array',
              description: 'Optional choices to show the user. If you recommend one, put it first and set recommended=true. Keep labels in the conversation language.',
              items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  label: { type: 'string', required: true, description: 'Short user-facing option label.' },
                  description: { type: 'string', description: 'One sentence explaining the tradeoff or impact.' },
                  visual: {
                    type: 'object',
                    description: 'Optional native palette, literal comparison metrics, or same-session raster image with an opaque attachmentId. No URLs, paths, CSS or executable content.',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, enum: ['palette', 'comparison', 'image'] },
                      caption: { type: 'string', description: 'Optional short caption.' },
                      attachmentId: { type: 'string', description: 'Image only: sha256 attachment ID from a visible same-session image. Use read_image with for_question=true to get it.' },
                      colors: { type: 'array', items: { type: 'string' }, description: 'Palette only: 2-5 #RRGGBB colors.' },
                      metrics: { type: 'array', description: 'Comparison only: 1-4 factual label/value pairs.',
                        items: { type: 'object', additionalProperties: false, properties: {
                          label: { type: 'string', required: true }, value: { type: 'string', required: true },
                        } } },
                    },
                  },
                  recommended: {
                    type: 'boolean',
                    description: 'Whether Phoenix should choose this option automatically after the one-minute deadline. Mark at most one for single-select questions.',
                  },
                },
              },
            },
            require_human: {
              type: 'boolean',
              description: 'When true, leave the decision open until the user explicitly answers or cancels. Use whenever they ask you to wait for their choice; never infer consent.',
            },
            sensitive: {
              type: 'boolean',
              description: 'Mark sensitive clinical, identity, consent, or other personal questions. On expiration, no option is selected; do not treat an automatic answer as a patient statement.',
            },
            multi_select: {
              type: 'boolean',
              description: 'Whether the user may select more than one option. Defaults to false.',
            },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          answers: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                selected: { type: 'array', required: true, items: { type: 'string' } },
                custom: { type: 'string' },
              },
            },
          },
          automatic: {
            type: 'boolean',
            description: 'True when Phoenix selected the recommendation after the deadline; this resolves the decision only and never completes the mission.',
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      if (args.questions.some(question => question.detail !== undefined && question.detail.length > 2000)) {
        throw new ToolArgsError(['Question detail exceeds 2000 characters. Explain only the decision-relevant context.'])
      }
      if (args.questions.some(question => question.options?.some(
        option => option.visual !== undefined && !isAskUserQuestionVisual(option.visual),
      ))) {
        throw new ToolArgsError(['Unsupported option visual. Use bounded HEX colors, literal comparison label/value pairs, or a same-session image attachment ID.'])
      }
      const humanWait = explicitlyWaitsForHuman(exec)
      const result = await ctx.userQuestions.ask({
        questions: args.questions.map(question => ({
          id: question.id,
          question: question.question,
          ...question.header !== undefined ? { header: question.header } : {},
          ...question.detail !== undefined ? { detail: question.detail } : {},
          ...question.options !== undefined ? { options: question.options.map(option => ({
            label: option.label,
            ...option.description !== undefined ? { description: option.description } : {},
            ...option.recommended !== undefined ? { recommended: option.recommended } : {},
            ...isAskUserQuestionVisual(option.visual) ? { visual: option.visual } : {},
          })) } : {},
          ...question.multi_select !== undefined ? { multiSelect: question.multi_select } : {},
          ...question.sensitive !== undefined ? { sensitive: question.sensitive } : {},
          ...humanWait || question.require_human === true ? { requireHuman: true } : {},
        })),
        ...exec.agent !== undefined ? { agent: exec.agent } : {},
        signal: exec.signal,
      })
      const output = {
        answers: result.answers.map(answer => ({
          id: answer.id,
          selected: [...answer.selected],
          ...answer.custom !== undefined ? { custom: answer.custom } : {},
        })),
      }
      return result.automatic === true ? { ...output, automatic: true } : output
    },
  }))
  if (process.env.PHOENIX_CLINICAL_VAULT_KEY !== undefined) registerClinicalLongitudinalTool(ctx)
}
