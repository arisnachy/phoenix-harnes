import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CANONICAL_CUT_MARKER, assertSharedContinuityGuards, classifyContinuity, parseContinuityMarkers } from '../src/local-h3-continuity-contract.ts'
import { localH3FinishPlan } from '../src/local-h3-production.ts'
import { compileNikoTimeline } from '../src/local-h3-niko-timeline.ts'

const plan={ workspace:'unused',imagePrompt:'A lighthouse keeper watches the storm from the gallery.',
  videoPrompt:'A night at the lighthouse',visualStyle:'Hand-drawn anime',
  scenes:['[cast: Elena] Elena watches the storm from the gallery.',
    '[cut] [cast: Elena] [anchor: Elena stands at the lighthouse door.] Elena steps inside and bolts the door.',
    '[scene change] [cast: Elena] [anchor: Elena sits at a worktable in daylight.] [transition: dos años después] Elena trims a wick.'],
  dialogue:['','',''],nativeAudio:{ language:'Spanish',voice:'none',soundscape:'wind',music:'N/A' },durationSeconds:18 }

test('la marca canónica unifica la detección entre las rutas heredadas y Niko',()=>{
  // «hard cut to» ya lo detectaba legacy pero no Niko; «cambio de escena» al revés.
  assert.equal(CANONICAL_CUT_MARKER.test('hard cut to Elena'),true)
  assert.equal(CANONICAL_CUT_MARKER.test('cambio de escena: el faro de día'),true)
  assert.equal(CANONICAL_CUT_MARKER.test('[cut] [cast: Elena] Elena entra.'),true)
  assert.equal(CANONICAL_CUT_MARKER.test('[scene change] [transition: elipsis] Outro.'),true)
  assert.equal(CANONICAL_CUT_MARKER.test('Elena mira el mar en silencio.'),false)
  assert.deepEqual(parseContinuityMarkers('Elena mira.'),{ cut:false,sceneChange:false })
  const markers=parseContinuityMarkers('[scene change] [transition: horas después] [state-in: Elena en la base] [state-out: en la puerta]')
  assert.deepEqual(markers,{ cut:true,sceneChange:true,transition:'horas después',stateIn:'Elena en la base',stateOut:'en la puerta' })
})

test('el defecto latente del maestro defensivo: un cambio de escena ya no continua la base',()=>{
  // Antes: la regex legacy no reconocía «cambio de escena» y la toma 2 heredaba postura/props de la 1.
  const finish=localH3FinishPlan(['Elena vigila la tormenta desde la galería.','cambio de escena: el faro de día'],undefined,false)
  assert.deepEqual(finish.map(f=>f.matchPrevious),[false,false])
})

test('un cambio narrativo sin transición explícita bloquea la generación en toda ruta',()=>{
  assert.throws(()=>assertSharedContinuityGuards(['Elena entra en el faro.','[scene change] Otro lugar, otro día.']),/transition/i)
  assert.throws(()=>compileNikoTimeline({ ...plan,scenes:[plan.scenes[0]!,'[scene change] [cast: Elena] [anchor: Elena camina por el muelle.] Elena cruza el pueblo.','[cut] [cast: Elena] [anchor: Elena en la galería.] Elena mira el mar.'] }),/transition/i)
})

test('clasificación de seis vías por frontera',()=>{
  const boundaries=classifyContinuity([
    'Toma inicial.',
    'Elena camina hacia la puerta.',
    '[cut] Elena en plano cerrado junto a la barandilla.',
    '[scene change] [transition: corte motivado por el reloj] Outro en la plaza.',
    '[scene change] [transition: dos años después] Faro de día.',
    '[scene change] [transition: flashback a su infancia] Niña en el muelle.',
  ])
  assert.deepEqual(boundaries.map(b=>b.kind),['first-shot','continuous','camera-cut','scene-change','ellipsis','flashback'])
  assert.deepEqual(boundaries.map(b=>b.continuation),[false,true,false,false,false,false])
})

test('el contrato de estados authored reutiliza el validador NG sin duplicarlo',()=>{
  const receipt=assertSharedContinuityGuards([
    'Elena sube la escalera. [state-in: Elena en la base] [state-out: Elena asiendo la barandilla]',
    '[cut] [state-in: Elena asiendo la barandilla] Elena mira arriba. [state-out: Elena de pie en la galería]',
  ])
  assert.equal(receipt.verification,'authored-state-contract')
  assert.deepEqual(receipt.boundaries.map(b=>b.kind),['first-shot','camera-cut'])
  assert.throws(()=>assertSharedContinuityGuards([
    'Elena sube. [state-in: Elena en la base] [state-out: en la puerta]',
    '[cut] [state-in: Elena en la ventana] Mira fuera. [state-out: de pie]',
  ]),/Toma 1 a 2/)
})

test('la igualdad gestionada por el revisor local no se reimprime (split 24/60)',()=>{
  const receipt=assertSharedContinuityGuards([
    'Elena sube. [state-in: Elena en la base] [state-out: en la puerta]',
    '[cut] [state-in: Elena en la ventana] Mira fuera. [state-out: de pie]',
  ],{ stateEquality:false })
  assert.equal(receipt.verification,'authored-state-contract')
})

test('la ruta Niko adjunta el recibo de continuidad y respeta el split editorial NG',()=>{
  const timeline=compileNikoTimeline(plan)
  assert.deepEqual(timeline.continuity?.boundaries.map(b=>b.kind),['first-shot','camera-cut','ellipsis'])
  assert.equal(timeline.continuity?.verification,'deterministic-guard')
  assert.deepEqual(timeline.shots.map(s=>s.continuation),[false,false,false])
  // El split editorial NG pasa exactEditorialFrames:96; la igualdad de endpoints la gestiona el revisor del Host.
  const split=compileNikoTimeline({ ...plan,durationSeconds:12 },{ exactEditorialFrames:96 })
  assert.equal(split.continuity?.verification,'deterministic-guard')
  const unequalScenes=['[cast: Elena] Elena watches the storm. [state-in: Elena en la galeria] [state-out: Elena en la base]',
    '[cut] [cast: Elena] [anchor: Elena en la puerta.] [state-in: Elena en la ventana] [state-out: Elena de pie] Elena mira el mar.',
    '[cut] [cast: Elena] [anchor: Elena en la galeria.] [state-in: Elena de pie] [state-out: Elena sonriendo] Elena sonrie.']
  const reviewerManaged=compileNikoTimeline({ ...plan,durationSeconds:12,scenes:unequalScenes },{ exactEditorialFrames:96 })
  assert.equal(reviewerManaged.continuity?.verification,'authored-state-contract')
  assert.throws(()=>compileNikoTimeline({ ...plan,scenes:unequalScenes }),/Toma 1 a 2/)
})

test('ninguna duración permite omitir el contrato de continuidad',()=>{
  // La matriz 5/6/10/15/18/24/30/60 s exige la misma protección: el contrato es estructural,
  // no depende de la duración ni de la calificación del perfil (ngQualificationEligible intacto).
  for(const durationSeconds of [5,6,10,15,18,24,30,60]){
    const scenes=['[state-in: Elena en la base] Elena sube. [state-out: Elena en la puerta]',
      '[cut] [state-in: Elena en la puerta] Elena mira fuera. [state-out: Elena de pie]']
    const receipt=assertSharedContinuityGuards(scenes)
    assert.equal(receipt.boundaries.length,2,'duración '+durationSeconds)
    assert.throws(()=>assertSharedContinuityGuards(['Elena entra.','[scene change] Outro.']),/transition/i,'duración '+durationSeconds)
  }
})

void test('an explicit misplaced cut must never become a latent continuation before rendering',()=>{
  const scenes=['[cast: Elena] Elena watches the storm from the gallery.',
    '[cast: Elena] [cut] [anchor: Elena stands at the lighthouse door.] Elena steps inside.']
  assert.throws(()=>assertSharedContinuityGuards(scenes),/\[cut\].*inicio/u)
  assert.throws(()=>compileNikoTimeline({ ...plan,scenes,dialogue:['',''],durationSeconds:12 }),/\[cut\].*inicio/u)
  const canonical=compileNikoTimeline({ ...plan,scenes:[scenes[0]!,'[cut] [cast: Elena] [anchor: Elena stands at the lighthouse door.] Elena steps inside.'],dialogue:['',''],durationSeconds:12 })
  assert.deepEqual(canonical.shots.map(s=>s.continuation),[false,false])
  assert.deepEqual(canonical.shots.map(s=>s.keepFrames),[144,144])
})
