import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'
import type { Plan } from '../src/local-h3-production.ts'

const actions = ['Ana waits.', 'Ana turns.', 'Ana walks.', 'Ana stops.', 'Ana watches.', 'Ana smiles.']
function plan(count: number, duration = 30, cutAt?: number): Plan {
  const scenes = actions.slice(0, count).map((action, index) => cutAt === undefined ? action
    : (index === cutAt ? '[cut] [anchor: Ana stands by the station window.] ' : '') + '[cast: Ana] ' + action)
  return {
    workspace: 'unused', imagePrompt: 'Ana stands at the station window.', videoPrompt: 'A station scene.',
    visualStyle: 'Anime', scenes, dialogue: scenes.map(() => ''), durationSeconds: duration,
    nativeAudio: { language: 'Spanish', voice: 'none', soundscape: 'wind', music: 'N/A' },
  }
}
function diagnostic(input: Plan): string {
  try {
    compileNikoTimeline(input)
    assert.fail('Expected duration incompatibility')
  } catch (error) {
    assert.ok(error instanceof Error)
    assert.match(error.message, /duración pide replanificar/)
    return error.message
  }
}

void test('five continuous shots report actual shortage and one mathematically feasible editorial alternative', () => {
  const message = diagnostic(plan(5))
  assert.match(message, /solicitados 720.*generados 702.*delta -18/i)
  assert.match(message, /5 tomas.*1 independiente.*4 continuaciones.*0 cortes/i)
  assert.match(message, /1 fronteras?.*18 cuadros/i)
  assert.match(message, /5 tomas.*2 independientes.*3 continuaciones.*1 corte.*724 cuadros.*recortar 4/i)
  assert.match(message, /solo si.*narrativa/i)
  assert.match(message, /no.*corte artificial/i)
})

void test('six continuous shots report excess and do not suggest adding another continuation', () => {
  const message = diagnostic(plan(6))
  assert.match(message, /solicitados 720.*generados 838.*delta \+118/i)
  assert.match(message, /6 tomas.*1 independiente.*5 continuaciones.*0 cortes/i)
  assert.match(message, /5 tomas.*2 independientes.*3 continuaciones.*1 corte.*724 cuadros.*recortar 4/i)
  assert.match(message, /\[cast:.*\[anchor:/i)
})

void test('suggested one-cut combination compiles to exactly 720 frames, cropping only independent boundaries', () => {
  const timeline = compileNikoTimeline(plan(5, 30, 2))
  assert.equal(timeline.targetFrames, 720)
  assert.deepEqual(timeline.shots.map(shot => shot.deliveredFrames), [158,136,158,136,136])
  assert.deepEqual(timeline.shots.map(shot => shot.keepFrames), [158,134,158,136,134])
  assert.equal(timeline.shots.filter(shot => !shot.continuation).length, 2)
})

void test('diagnostic does not suggest impossible combination for sub-qualified durations', () => {
  const message = diagnostic(plan(1, 1))
  assert.match(message, /solicitados 24.*generados 158.*delta \+134/i)
  assert.match(message, /ninguna combinación.*replanifica.*duración/i)
  assert.doesNotMatch(message, /Sugerencia de reloj: \d+ tomas/i)
})

void test('existing short independent editorial and two-frame shortage tolerance remain unchanged', () => {
  const short = compileNikoTimeline(plan(2, 8, 1))
  assert.deepEqual(short.shots.map(shot => shot.keepFrames), [96,96])
  const near = compileNikoTimeline(plan(1, 160 / 24))
  assert.equal(near.targetFrames, 158)
  assert.match(near.finishWarning ?? '', /no añade fotogramas inventados/)
})

void test('does not invent a cut when a purely continuous admissible clock is available', () => {
  const message = diagnostic(plan(3, 282 / 24))
  assert.match(message, /Sugerencia de reloj, no de montaje: 2 tomas, 1 independiente.*1 continuación.*0 cortes.*294 cuadros.*recortar 12/i)
  const accepted = compileNikoTimeline(plan(2, 282 / 24))
  assert.equal(accepted.targetFrames, 282)
  assert.deepEqual(accepted.shots.map(shot => shot.keepFrames), [158,124])
})
