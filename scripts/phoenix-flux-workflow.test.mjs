import test from 'node:test'
import assert from 'node:assert/strict'
import { fluxWorkflow } from './phoenix-flux-workflow.mjs'

test('FLUX generates at the requested dimensions with pinned weights and seed', () => {
  const graph = fluxWorkflow({ prompt: 'portrait', width: 1024, height: 1024, seed: 42 })
  assert.equal(graph.latent.inputs.width, 1024)
  assert.equal(graph.latent.inputs.height, 1024)
  assert.equal(graph.noise.inputs.noise_seed, 42)
  assert.equal(graph.model.inputs.unet_name, 'flux-2-klein-4b-fp8.safetensors')
  assert.equal(graph.output.class_type, 'SaveImage')
  assert.deepEqual(graph.guide.inputs.conditioning, ['text', 0])
})

test('FLUX editing uses the uploaded reference as conditioning', () => {
  const graph = fluxWorkflow({ prompt: 'change the lighting', width: 1024, height: 1024, seed: 42, reference: 'phoenix-abc.png' })
  assert.equal(graph.reference.inputs.image, 'phoenix-abc.png')
  assert.deepEqual(graph.referenceConditioning.inputs.latent, ['referenceLatent', 0])
  assert.deepEqual(graph.guide.inputs.conditioning, ['referenceConditioning', 0])
})

test('rejects oversize dimensions, empty prompt, and path traversal', () => {
  assert.throws(() => fluxWorkflow({ prompt: 'x', width: 4096, height: 4096, seed: 42 }))
  assert.throws(() => fluxWorkflow({ prompt: '  ', width: 1024, height: 1024, seed: 42 }))
  assert.throws(() => fluxWorkflow({ prompt: 'x', width: 1024, height: 1024, seed: 42, reference: '../x.png' }))
})

test('two distinct reference images condition FLUX independently without composing a collage', () => {
  const graph=fluxWorkflow({prompt:'scene and object',width:1024,height:768,seed:42,reference:'phoenix-wide.png',secondaryReference:'phoenix-object.png'})
  assert.equal(graph.reference.inputs.image,'phoenix-wide.png')
  assert.equal(graph.secondaryReference.inputs.image,'phoenix-object.png')
  assert.deepEqual(graph.secondaryConditioning.inputs.conditioning,['referenceConditioning',0])
  assert.deepEqual(graph.secondaryConditioning.inputs.latent,['secondaryLatent',0])
  assert.deepEqual(graph.guide.inputs.conditioning,['secondaryConditioning',0])
  assert.throws(()=>fluxWorkflow({prompt:'x',width:1024,height:768,seed:42,secondaryReference:'phoenix-object.png'}))
  assert.throws(()=>fluxWorkflow({prompt:'x',width:1024,height:768,seed:42,reference:'phoenix-wide.png',secondaryReference:'../x.png'}))
})
