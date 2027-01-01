/**
 * Model-facing Consumer of the `ctx.userQuestions` capability seam.
 * The tool pauses until a UI provider returns a human answer, then feeds that
 * answer back into the agent loop as an ordinary tool result.
 *
 * @module @phoenix-ai/dsh-tool-ask-user
 */

import type { Context } from '@phoenix-ai/cordis'
import { defineTool, ToolArgsError } from '@phoenix-ai/dsh-tools'
import '@phoenix-ai/dsh-user-questions'
import { isAskUserQuestionVisual } from '@phoenix-ai/dsh-user-questions/types'
import { registerClinicalLongitudinalTool } from './clinical-tools.ts'

export const name = 'tool-ask-user'
export const inject = ['tools', 'userQuestions']

const description = 'Ask the user a concise question when you need confirmation, a choice, or missing information before proceeding. '
  + 'Send one or more questions, each with a stable id that will be echoed in the answer. '
  + 'If the user does not answer within one minute, Phoenix applies the safest recommended option; mark that option with recommended=true. '
  + 'An automatic answer is only a decision for this step: it never completes, cancels, or blocks an active mission. '
  + 'Use it, change strategy when needed, and continue until the requested deliverable is verified. '
  + 'For health symptoms, history, medication, consent, finances or other sensitive questions set sensitive=true: expiry then returns no answer, never an inferred fact or consent.'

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
                    description: 'Optional native palette (2-5 HEX colors) or comparison (1-4 literal label/value metrics). No URLs, CSS or executable content.',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, enum: ['palette', 'comparison'] },
                      caption: { type: 'string', description: 'Optional short caption.' },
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
        throw new ToolArgsError(['Unsupported option visual. Use bounded HEX colors or literal comparison label/value pairs.'])
      }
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
