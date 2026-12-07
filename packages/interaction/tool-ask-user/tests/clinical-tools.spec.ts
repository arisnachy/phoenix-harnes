import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, type Fiber } from '@phoenix-ai/cordis'
import AgentRegistry, { type Agent } from '@phoenix-ai/dsh-agent'
import { CallId } from '@phoenix-ai/dsh-llm'
import SystemPrompt from '@phoenix-ai/dsh-system-prompt'
import ToolRuntime from '@phoenix-ai/dsh-tools'
import UserQuestionService, { type AskUserQuestionRequest } from '@phoenix-ai/dsh-user-questions'
import * as plugin from '@phoenix-ai/dsh-tool-ask-user'

const roots: string[] = []
const fibers: Fiber[] = []
const fixturePatient = 'P-FIXTURE1'
const signal = new AbortController().signal

afterEach(async () => {
  await Promise.all(fibers.splice(0).map(fiber => fiber.dispose()))
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function runtime(enabled: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'phoenix-clinical-tools-'))
  roots.push(root)
  const path = join(root, 'isolated-vault.enc')
  vi.stubEnv('PHOENIX_CLINICAL_VAULT_PATH', path)
  vi.stubEnv('PHOENIX_CLINICAL_VAULT_KEY', enabled ? randomBytes(32).toString('hex') : undefined)
  const ctx = new Context()
  for (const child of [AgentRegistry, SystemPrompt, ToolRuntime, UserQuestionService, plugin]) {
    const fiber = ctx.plugin(child)
    fibers.push(fiber)
    await fiber.await()
  }
  return { ctx, path }
}

function call(ctx: Context, args: Record<string, unknown>, agent?: Agent) {
  return ctx.tools.execute({ signal, callId: CallId('clinical-test'), name: 'clinical_longitudinal', arguments: args,
    ...(agent === undefined ? {} : { agent }) })
}

function resultText(result: Awaited<ReturnType<typeof call>>): string {
  return result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

function consent() {
  return { answers: [{ id: 'clinical-vault-authorization', selected: ['Sí, autorizo'] }] }
}

describe('opt-in clinical tool registration and authorization', () => {
  it('does not expose the clinical timeline by default', async () => {
    const { ctx } = await runtime(false)
    expect(ctx.tools.schemas().map(tool => tool.name)).not.toContain('clinical_longitudinal')
    expect(ctx.tools.schemas().map(tool => tool.name)).toContain('ask_user_question')
  })

  it('can create a pseudonym without writing or asking for clinical data', async () => {
    const { ctx, path } = await runtime(true)
    const result = await call(ctx, { action: 'create_patient' })
    expect(result.isError).toBe(false)
    expect(resultText(result)).toMatch(/^\{"patient_id":"P-[0-9A-F]{16}"\}$/u)
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects invalid actions and missing identifiers without opening the vault', async () => {
    const { ctx, path } = await runtime(true)
    expect(resultText(await call(ctx, { action: 'export_everything' }))).toContain('CLINICAL_ACTION_INVALID')
    expect(resultText(await call(ctx, { action: 'timeline' }))).toContain('CLINICAL_PATIENT_ID_REQUIRED')
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['denied', 'absent', 'automatic'] as const)('does not write when the answer is %s', async (response) => {
    const { ctx, path } = await runtime(true)
    ctx.userQuestions.registerProvider({ async ask(request) {
      expect(request.questions[0]).toMatchObject({ sensitive: true, id: 'clinical-vault-authorization' })
      if (response === 'automatic') return { ...consent(), automatic: true }
      return { answers: response === 'absent' ? [] : [{ id: 'clinical-vault-authorization', selected: ['No, cancelar'] }] }
    } })
    const result = await call(ctx, {
      action: 'record', patient_id: fixturePatient,
      observed_at: '2026-10-01', kind: 'visit', description: 'Synthetic denied fixture', source: 'patient-reported',
    })
    expect(resultText(result)).toBe('{"status":"NOT_AUTHORIZED","saved":false}')
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('asks separately for a write and a read, and rejects an incomplete record', async () => {
    const { ctx, path } = await runtime(true)
    const prompts: AskUserQuestionRequest[] = []
    ctx.userQuestions.registerProvider({ async ask(request) {
      prompts.push(request)
      return prompts.length <= 4 ? consent() : { answers: [{ id: 'clinical-vault-authorization', selected: ['No, cancelar'] }] }
    } })
    const id = 'clinical-fixture-agent' as Agent['id']
    const agent = { id, session: { id, header: { delegationDepth: 0 } } } as unknown as Agent
    ctx.agents.enter(agent, undefined)
    expect(resultText(await call(ctx, { action: 'record', patient_id: fixturePatient }, agent)))
      .toContain('CLINICAL_RECORD_INCOMPLETE')
    const record = {
      action: 'record', patient_id: fixturePatient, observed_at: '2026-10-01',
      kind: 'visit', description: 'Synthetic fixture observation', source: 'patient-reported',
    }
    expect(resultText(await call(ctx, record, agent))).toContain('"status":"SAVED"')
    const rich = { ...record, kind: 'laboratory', analyte: 'FIXTURE', value: 7, unit: 'fixture-unit' }
    expect(resultText(await call(ctx, rich, agent))).toContain('"status":"SAVED"')
    const timeline = await call(ctx, { action: 'timeline', patient_id: fixturePatient }, agent)
    expect(timeline.isError).toBe(false)
    expect(resultText(timeline)).toContain('Synthetic fixture observation')
    expect(resultText(timeline)).toContain('Requires clinical review; deltas are not diagnoses.')
    expect(prompts).toHaveLength(4)
    expect(prompts[3]?.questions[0]?.question).toContain('consultar')
    expect(prompts.every(prompt => prompt.questions[0]?.sensitive === true && prompt.agent === agent)).toBe(true)
    const deniedRead = await call(ctx, { action: 'timeline', patient_id: fixturePatient }, agent)
    expect(resultText(deniedRead)).toBe('{"status":"NOT_AUTHORIZED","saved":false}')
    expect(prompts).toHaveLength(5)
    expect((await readFile(path, 'utf8'))).not.toContain('Synthetic fixture observation')
  })
})
