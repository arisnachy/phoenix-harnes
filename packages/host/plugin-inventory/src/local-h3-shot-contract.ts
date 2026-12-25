import { visualPlan } from './local-h3-visual-plan.js'

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

/** Validate planned boundaries without assuming that a camera cut changes world state. */
export function directShots(input: { imagePrompt: string; videoPrompt: string; scenes?: readonly string[] }) {
  const issues: string[] = []
  const scenes = input.scenes ?? [input.videoPrompt]
  const states = scenes.map((raw, index) => {
    const ordinal = index + 1
    const field = (name: string) => {
      const matches = [...raw.matchAll(new RegExp('\\[' + name + ':\\s*([^\\]\\r\\n]+)\\]', 'giu'))]
      const tags = [...raw.matchAll(new RegExp('\\[' + name + '\\s*:', 'giu'))]
      if (tags.length !== matches.length || matches.some(item => !item[1]?.trim())) issues.push('Toma ' + ordinal + ' debe completar ' + name)
      if (matches.length > 1) issues.push('Toma ' + ordinal + ' repite ' + name)
      return matches[0]?.[1]?.trim() ?? ''
    }
    const start = field('state-in'), end = field('state-out')
    const transition = field('transition')
    const change = /\[scene change\]/iu.test(raw)
    const cast = field('cast').split(',').map(name => name.trim()).filter(name => name && name !== 'none')
    const anchor = field('anchor') || start || (index === 0 ? input.imagePrompt : '')
    const scene = raw
      .replace(/^\s*\[(?:cut|scene change)\]\s*/iu, '').replace(/\[(?:state-in|state-out|anchor|transition|cast):[^\]]+\]/giu, ' ').trim()
    if (new Set(cast.map(normalize)).size !== cast.length) issues.push('Toma ' + ordinal + ' duplica un actor')
    if (start || end) {
      if (!start || !end) issues.push('Toma ' + ordinal + ' necesita estado inicial y final')
      if (change && !transition) issues.push('Toma ' + ordinal + ' requiere explicar el cambio de escena')
    }
    const speaker = field('speaker')
    if (cast.length && speaker && !cast.some(actor => normalize(actor) === normalize(speaker))
      && !/off[- ]screen|voice[- ]over|voz en off|fuera de (?:campo|cuadro)/iu.test(scene)) {
      issues.push('Toma ' + ordinal + ' debe identificar al hablante visible o señalar su voz fuera de campo')
    }
    return { ordinal, anchor, cast, scene, start, end, change, transition }
  })
  for (const [i, current] of states.entries()) {
    const prior = states[i - 1]
    if (prior && !current.change && (prior.end || current.start) && normalize(prior.end) !== normalize(current.start)) {
      issues.push('Tomas ' + prior.ordinal + ' y ' + current.ordinal + ' cambian el estado sin mostrar el paso intermedio')
    }
  }
  if (issues.length) throw Error('Revisa el guion antes de generar. ' + issues.join('. '))
  return visualPlan(states).map((shot, i) => {
    const state = states[i]
    const opening = state?.start || shot.anchor
    const closing = state?.end ?? ''
    const direction = [
      shot.staging, state?.transition, opening && (i > 0 || state?.start || opening !== input.imagePrompt) ? 'Opening: ' + opening : '',
      shot.action, closing ? 'End state: ' + closing : '',
    ].filter(Boolean).join(' ')
    return { ...shot, opening, closing, direction }
  })
}
