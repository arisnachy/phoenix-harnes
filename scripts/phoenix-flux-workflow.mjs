const node = (class_type, inputs) => ({ class_type, inputs })
const pipe = (id, output = 0) => [id, output]

/** Build a bounded graph for the official FLUX.2 Klein 4B distilled weights. */
export function fluxWorkflow({ prompt, width, height, seed, reference, secondaryReference }) {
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
