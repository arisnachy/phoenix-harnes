import { useId, useMemo, useState, type ReactNode } from 'react'
import { simulateFlow, type FlowNode, type FlowSimulation as Simulation, type FlowSimValue, type FlowValue } from '@phoenix-ai/dsh-workflow/flow'
import type { ChatViewSlotProps } from '../contract/slots.ts'
import { es, type ConversationKey } from '../locales.ts'
import type { FlowSimulationSpec } from './FlowSimulationSpec.ts'
import css from './FlowSimulation.module.css'

type Draft = Readonly<Record<string, string | boolean>>
type FlowKey = Extract<ConversationKey, `flow.${string}`>
type TranslateFlow = (key: FlowKey) => string
type Preview = { readonly ok: true; readonly simulation: Simulation } | { readonly ok: false; readonly input?: string }

function initialDraft(spec: FlowSimulationSpec): Draft {
  return Object.fromEntries(Object.entries(spec.props.inputs).map(([id, value]) => [id, typeof value === 'boolean' ? value : String(value)]))
}
function evaluate(spec: FlowSimulationSpec, drafts: Draft): Preview {
  const entries: [string, FlowValue][] = []
  for (const [id, type] of Object.entries(spec.props.definition.inputSchema)) {
    const draft = drafts[id]
    if (type === 'boolean') {
      if (typeof draft !== 'boolean') return { ok: false, input: id }
      entries.push([id, draft])
    } else {
      if (typeof draft !== 'string') return { ok: false, input: id }
      if (type === 'number') {
        const number = Number(draft)
        if (!draft.trim() || !Number.isFinite(number) || Math.abs(number) > 1e12) return { ok: false, input: id }
        entries.push([id, number])
      } else {
        if (draft.length > 4096) return { ok: false, input: id }
        entries.push([id, draft])
      }
    }
  }
  try { return { ok: true, simulation: simulateFlow(spec.props.definition, Object.fromEntries(entries)) } }
  catch { return { ok: false } }
}
function nodeDependencies(node: FlowNode): readonly string[] {
  const dependencies: string[] = []
  if (node.when) dependencies.push(node.when.ref.node)
  if (node.kind === 'condition') dependencies.push(node.left.node, node.right.node)
  if (node.kind === 'recipe') dependencies.push(...Object.values(node.inputs).map(ref => ref.node))
  if (node.kind === 'join') dependencies.push(...node.sources.map(ref => ref.node))
  return [...new Set(dependencies)]
}
function display(value: FlowSimValue, tr: TranslateFlow): ReactNode {
  if (value.kind === 'unknown') return tr('flow.unknown')
  if (value.kind === 'unreachable') return tr('flow.unreachable')
  if (typeof value.value === 'boolean') return tr(value.value ? 'flow.yes' : 'flow.no')
  return String(value.value)
}

/** A native preview only: updates an inert simulation, never a Host run. */
export function FlowSimulation({ spec, t }: { spec: FlowSimulationSpec; t?: ChatViewSlotProps['t'] | undefined }): ReactNode {
  const tr: TranslateFlow = key => t ? t(key) : es[key]
  const id = useId()
  const [drafts, setDrafts] = useState<Draft>(() => initialDraft(spec))
  const preview = useMemo(() => evaluate(spec, drafts), [spec, drafts])
  const { title, subtitle, definition, labels } = spec.props
  const inputLabel = (key: string): string => labels?.inputs?.[key] ?? key
  const nodeLabel = (key: string): string => labels?.nodes?.[key] ?? key
  const outputLabel = (key: string): string => labels?.outputs?.[key] ?? key
  const nodes = useMemo(() => new Map(definition.nodes.map(node => [node.id, node])), [definition])
  const invalidInput = preview.ok ? undefined : preview.input
  function change(key: string, value: string | boolean): void {
    setDrafts(current => ({ ...current, [key]: value }))
  }
  return <section className={css.preview} data-generative-ui="flow_simulation"
    data-effects-executed="0" data-execution-authorized="false" aria-labelledby={id + '-title'}>
    <header className={css.header}>
      <div><span className={css.eyebrow}>{tr('flow.label')}</span><h3 id={id + '-title'}>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>
      <span className={css.badge}>{tr('flow.only')}</span>
    </header>
    <p className={css.disclaimer}>{tr('flow.disclaimer')}</p>
    <div className={css.grid}>
      <fieldset className={css.controls}>
        <legend>{tr('flow.inputs')}</legend>
        {Object.entries(definition.inputSchema).map(([key, type], index) => {
          const fieldId = id + '-field-' + String(index)
          return <div className={css.field} data-port-type={type} key={key}>
            <label htmlFor={fieldId}>{inputLabel(key)}</label>
            {type === 'boolean' ? <input id={fieldId} type="checkbox" checked={drafts[key] === true}
              onChange={event => change(key, event.currentTarget.checked)} />
              : <input id={fieldId} type={type === 'number' ? 'number' : 'text'}
                {...(type === 'number' ? { step: 'any', min: -1e12, max: 1e12 } : { maxLength: 4096 })}
                value={String(drafts[key] ?? '')} aria-invalid={invalidInput === key || undefined}
                aria-describedby={invalidInput === key ? id + '-error' : undefined}
                onChange={event => change(key, event.currentTarget.value)} />}
          </div>
        })}
        <button type="button" className={css.reset} onClick={() => setDrafts(initialDraft(spec))}>{tr('flow.reset')}</button>
        {!preview.ok && <p className={css.error} id={id + '-error'} role="alert">
          {invalidInput !== undefined ? inputLabel(invalidInput) + ': ' : ''}{tr('flow.invalid')}
        </p>}
      </fieldset>
      <div className={css.main}>
        {preview.ok && <>
          <dl className={css.outputs} data-flow-outputs="" aria-live="polite" aria-label={tr('flow.results')}>
            {Object.entries(preview.simulation.outputs).map(([key, value]) => <div className={css.metric} key={key}>
              <dt>{outputLabel(key)}</dt><dd data-value-state={value.kind}>{display(value, tr)}</dd>
            </div>)}
          </dl>
          <h4 className={css.nodeHeading}>{tr('flow.nodes')}</h4>
          <ol className={css.nodes} aria-label={tr('flow.nodes')}>
            {preview.simulation.nodes.map((node) => {
              const definitionNode = nodes.get(node.id)
              const dependencies = definitionNode ? nodeDependencies(definitionNode) : []
              return <li key={node.id} className={css.node} data-node-id={node.id} data-node-status={node.status}>
                <div className={css.nodeTitle}><strong>{nodeLabel(node.id)}</strong>
                  <span className={css.status}>{tr(`flow.status.${node.status}`)}</span></div>
                {definitionNode && <span className={css.kind}>{tr(`flow.kind.${definitionNode.kind}`)}</span>}
                {dependencies.length > 0 && <span className={css.dependencies}>{tr('flow.from')}: {dependencies.map(nodeLabel).join(' · ')}</span>}
              </li>
            })}
          </ol>
        </>}
        {!preview.ok && <p className={css.disclaimer}>{tr('flow.withheld')}</p>}
      </div>
    </div>
    <footer className={css.footer}>{tr('flow.zeroEffects')}</footer>
  </section>
}
