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

test('FLUX3 profile binds both source images in the tested sixteen-step graph', () => {
  const graph = fluxWorkflow({ profile: 'flux3-klein-int8', prompt: 'character and style', width: 768, height: 1024, seed: 7521, reference: 'phoenix-abril.jpg', secondaryReference: 'phoenix-style.png' })
  assert.equal(graph.model.inputs.unet_name, 'flux3-image-klein-int8-convrot.safetensors')
  assert.equal(graph.clip.inputs.clip_name, 'qwen3vl_4b_int8_convrot.safetensors')
  assert.equal(graph.clip.inputs.type, 'flux3')
  assert.equal(graph.sample.class_type, 'KSampler')
  assert.equal(graph.sample.inputs.steps, 16)
  assert.equal(graph.sample.inputs.cfg, 1)
  assert.equal(graph.reference.inputs.image, 'phoenix-abril.jpg')
  assert.equal(graph.secondaryReference.inputs.image, 'phoenix-style.png')
  assert.equal(graph.referenceConditioning.class_type, 'ReferenceMultiLatent')
  assert.deepEqual(graph.referenceConditioning.inputs['images.image0'], ['reference', 0])
  assert.deepEqual(graph.referenceConditioning.inputs['images.image1'], ['secondaryReference', 0])
  assert.deepEqual(graph.sample.inputs.positive, ['referenceConditioning', 0])
  assert.deepEqual(graph.sample.inputs.negative, ['referenceConditioning', 1])
  assert.equal(graph.output.inputs.filename_prefix, 'phoenix-flux')
})
test('FLUX3 supports a text-only scene without fabricating references', () => {
  const graph = fluxWorkflow({ profile: 'flux3-klein-int8', prompt: 'a landscape', width: 864, height: 480+32, seed: 42 })
  assert.equal(graph.model.inputs.unet_name, 'flux3-image-klein-int8-convrot.safetensors')
  assert.equal(graph.reference, undefined)
  assert.equal(graph.secondaryReference, undefined)
  assert.deepEqual(graph.sample.inputs.positive, ['text', 0])
  assert.deepEqual(graph.sample.inputs.negative, ['negative', 0])
})
test('unknown FLUX profile fails closed instead of selecting retired weights', () => {
  assert.throws(() => fluxWorkflow({ profile: 'unverified', prompt: 'portrait', width: 1024, height: 1024, seed: 42 }), /profile/i)
})

test('FLUX3 never compiles a reference marker that has no corresponding uploaded image',()=>{
  const base={profile:'flux3-klein-int8',prompt:'Use <ref_image_1>.',width:1024,height:768,seed:42}
  assert.throws(()=>fluxWorkflow({...base,reference:'phoenix-abc.png'}),/reference marker/i)
  assert.throws(()=>fluxWorkflow({...base,prompt:'Use <ref_image_0>.'}),/reference marker/i)
  assert.throws(()=>fluxWorkflow({...base,prompt:'Use <ref_image_01>.',reference:'phoenix-abc.png',secondaryReference:'phoenix-def.png'}),/reference marker/i)
  const graph=fluxWorkflow({...base,reference:'phoenix-abc.png',secondaryReference:'phoenix-def.png'})
  assert.match(graph.text.inputs.text,/<ref_image_0>/)
  assert.match(graph.text.inputs.text,/<ref_image_1>/)
})