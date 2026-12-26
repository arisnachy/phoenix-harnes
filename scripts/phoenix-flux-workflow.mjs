const node = (class_type, inputs) => ({ class_type, inputs })
const pipe = (id, output = 0) => [id, output]

/** Build a bounded graph for the official FLUX.2 Klein 4B distilled weights. */
export function fluxWorkflow({ prompt, width, height, seed, reference, secondaryReference, profile = 'flux2-klein-4b' }) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32_768) throw new TypeError('Invalid FLUX prompt')
  if (![width, height].every(x => Number.isInteger(x) && x >= 512 && x <= 1536 && x % 16 === 0)
    || width * height > 1536 * 1024) throw new RangeError('Unsupported FLUX image size')
  if (!Number.isSafeInteger(seed) || seed < 0) throw new RangeError('Invalid FLUX seed')
  if (reference !== undefined && (typeof reference !== 'string' || !/^phoenix-[a-z0-9-]+\.(png|jpg|webp)$/u.test(reference))) {
    throw new TypeError('Invalid FLUX reference filename')
  }
  if (secondaryReference !== undefined && (reference === undefined || secondaryReference === reference ||
    typeof secondaryReference !== 'string' || !/^phoenix-[a-z0-9-]+\.(png|jpg|webp)$/u.test(secondaryReference))) {
    throw new TypeError('Invalid FLUX secondary reference filename')
  }
  if (!['flux2-klein-4b', 'flux3-klein-int8'].includes(profile)) throw new TypeError('Unknown FLUX profile')
  if (profile === 'flux3-klein-int8') {
    const referenceCount = secondaryReference !== undefined ? 2 : reference !== undefined ? 1 : 0
    for (const match of prompt.matchAll(/<ref_image_([^<>]*)>/gu)) {
      if (!/^(0|1)$/u.test(match[1]) || Number(match[1]) >= referenceCount) {
        throw new TypeError('FLUX reference marker has no supplied image')
      }
    }
    const conditioned = reference !== undefined
    const text = prompt + (reference === undefined || prompt.includes('<ref_image_0>') ? '' : '\nThe first supplied visual reference is <ref_image_0>.')
      + (secondaryReference === undefined || prompt.includes('<ref_image_1>') ? '' : '\nThe second supplied visual reference is <ref_image_1>.')
    return {
      model: node('UNETLoader', { unet_name: 'flux3-image-klein-int8-convrot.safetensors', weight_dtype: 'default' }),
      clip: node('CLIPLoader', { clip_name: 'qwen3vl_4b_int8_convrot.safetensors', type: 'flux3', device: 'default' }),
      vae: node('VAELoader', { vae_name: 'flux2-vae.safetensors' }),
      text: node('CLIPTextEncode', { clip: pipe('clip'), text }),
      negative: node('ConditioningZeroOut', { conditioning: pipe('text') }),
      ...(conditioned ? {
        reference: node('LoadImage', { image: reference }),
        ...(secondaryReference === undefined ? {} : { secondaryReference: node('LoadImage', { image: secondaryReference }) }),
        referenceConditioning: node('ReferenceMultiLatent', {
          positive: pipe('text'), negative: pipe('negative'), vae: pipe('vae'),
          resolution: 'resize', 'resolution.megapixels': 1,
          'images.image0': pipe('reference'),
          ...(secondaryReference === undefined ? {} : { 'images.image1': pipe('secondaryReference') }),
        }),
      } : {}),
      latent: node('EmptyFlux2LatentImage', { width, height, batch_size: 1 }),
      sample: node('KSampler', {
        model: pipe('model'), positive: conditioned ? pipe('referenceConditioning') : pipe('text'),
        negative: conditioned ? pipe('referenceConditioning', 1) : pipe('negative'),
        latent_image: pipe('latent'), seed, steps: 16, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
      }),
      decode: node('VAEDecode', { samples: pipe('sample'), vae: pipe('vae') }),
      output: node('SaveImage', { images: pipe('decode'), filename_prefix: 'phoenix-flux' }),
    }
  }
  return {
    model: node('UNETLoader', { unet_name: 'flux-2-klein-4b-fp8.safetensors', weight_dtype: 'default' }),
    clip: node('CLIPLoader', { clip_name: 'qwen_3_4b.safetensors', type: 'flux2', device: 'cpu' }),
    vae: node('VAELoader', { vae_name: 'flux2-vae.safetensors' }),
    text: node('CLIPTextEncode', { clip: pipe('clip'), text: prompt }),
    ...(reference === undefined ? {} : {
      reference: node('LoadImage', { image: reference }),
      referenceLatent: node('VAEEncode', { pixels: pipe('reference'), vae: pipe('vae') }),
      referenceConditioning: node('ReferenceLatent', { conditioning: pipe('text'), latent: pipe('referenceLatent') }),
    }),
    ...(secondaryReference === undefined ? {} : {
      secondaryReference: node('LoadImage', { image: secondaryReference }),
      secondaryLatent: node('VAEEncode', { pixels: pipe('secondaryReference'), vae: pipe('vae') }),
      secondaryConditioning: node('ReferenceLatent', { conditioning: pipe('referenceConditioning'), latent: pipe('secondaryLatent') }),
    }),
    guide: node('BasicGuider', { model: pipe('model'),
      conditioning: pipe(secondaryReference !== undefined ? 'secondaryConditioning' : reference === undefined ? 'text' : 'referenceConditioning') }),
    noise: node('RandomNoise', { noise_seed: seed }),
    sampler: node('KSamplerSelect', { sampler_name: 'euler' }),
    schedule: node('Flux2Scheduler', { steps: 4, width, height }),
    latent: node('EmptyFlux2LatentImage', { width, height, batch_size: 1 }),
    sample: node('SamplerCustomAdvanced', {
      noise: pipe('noise'), guider: pipe('guide'), sampler: pipe('sampler'), sigmas: pipe('schedule'), latent_image: pipe('latent'),
    }),
    decode: node('VAEDecode', { samples: pipe('sample'), vae: pipe('vae') }),
    output: node('SaveImage', { images: pipe('decode'), filename_prefix: 'phoenix-flux' }),
  }
}
