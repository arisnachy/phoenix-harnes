import {
  siAlibabacloud,
  siAnthropic,
  siCloudflare,
  siDeepseek,
  siGithubcopilot,
  siGoogle,
  siGooglegemini,
  siHuggingface,
  siKimi,
  siMeta,
  siMinimax,
  siMistralai,
  siMoonshotai,
  siNvidia,
  siOllama,
  siOpencode,
  siOpenrouter,
  siPerplexity,
  siQwen,
  siVercel,
  siXiaomi,
  siZdotai,
} from 'simple-icons'
import { coreBrandSvg } from './brand-assets-core.ts'
import { cloudBrandSvg } from './brand-assets-cloud.ts'
import { localBrandSvg } from './brand-assets-local.ts'
import { mediaBrandSvg } from './brand-assets-media.ts'
import { extraBrandSvg } from './brand-assets-extra.ts'
import { runtimeBrandSvg } from './brand-assets-runtime.ts'

/**
 * Fénix Eclipse is the display name; phoenix-auto remains the stable orchestration route ID.
 * @param modelId - Stable model identifier.
 * @param modelName - Adapter-provided model label.
 * @returns Whether the model represents the Eclipse orchestration route.
 */
export function isPhoenixAutoRouting(modelId: string, modelName: string): boolean {
  return modelId.toLowerCase() === 'phoenix-auto'
    || /^phoenix[\s-]+auto$/iu.test(modelName.trim())
}

/** Presentation-only metadata for one Host-advertised model row. */
export interface ModelPresentation {
  readonly displayName: string
  readonly description?: string
  readonly badge?: 'Preview'
}

interface SimpleIconData {
  readonly hex: string
  readonly path: string
  readonly slug: string
}

/** Official provider mark data used by the offline model selector. */
export interface ProviderMark {
  readonly aliases: readonly string[]
  readonly hex: string
  readonly path: string
  readonly slug: string
  readonly asset?: string
  readonly transform?: string
}

const openAiMark: ProviderMark = {
  aliases: ['openai', 'codex', 'chatgpt'],
  hex: '10A37F',
  path: 'M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a.08.08 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681z',
  slug: 'openai',
}

const providerMark = (aliases: readonly string[], icon: SimpleIconData): ProviderMark => ({
  aliases,
  hex: icon.hex,
  path: icon.path,
  slug: icon.slug,
})

/** Known marks come from packaged official paths; unknown ids use a monogram. */
const PROVIDER_MARKS: readonly ProviderMark[] = [
  openAiMark,
  providerMark(['openrouter'], siOpenrouter),
  providerMark(['deepseek'], siDeepseek),
  // Antigravity silhouette from the public Paseo icon; see https://antigravity.google/press.
  {
    aliases: ['antigravity'],
    slug: 'antigravity',
    hex: '4285F4',
    path: 'M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z',
    transform: 'translate(12 12) scale(0.24) translate(-55.738 -56.945)',
  },
  providerMark(['google', 'gemini', 'vertex'], siGooglegemini),
  providerMark(['anthropic', 'claude'], siAnthropic),
  providerMark(['mistral'], siMistralai),
  providerMark(['meta', 'llama'], siMeta),
  providerMark(['nvidia'], siNvidia),
  providerMark(['huggingface', 'hugging face'], siHuggingface),
  providerMark(['ollama'], siOllama),
  providerMark(['perplexity'], siPerplexity),
  providerMark(['qwen'], siQwen),
  providerMark(['kimi'], siKimi),
  providerMark(['moonshot'], siMoonshotai),
  providerMark(['alibaba'], siAlibabacloud),
  providerMark(['github-copilot', 'githubcopilot', 'copilot'], siGithubcopilot),
  providerMark(['minimax'], siMinimax),
  providerMark(['xiaomi'], siXiaomi),
  providerMark(['zai', 'z.ai'], siZdotai),
  providerMark(['cloudflare'], siCloudflare),
  providerMark(['opencode'], siOpencode),
  providerMark(['vercel'], siVercel),
]

const svgAssets = { ...coreBrandSvg, ...cloudBrandSvg, ...localBrandSvg, ...mediaBrandSvg, ...extraBrandSvg, ...runtimeBrandSvg }
const bundledMark = (slug: string, aliases: readonly string[], assetKey: string, fallbackSlug = slug): ProviderMark => {
  const fallback = PROVIDER_MARKS.find(mark => mark.slug === fallbackSlug)
  const svg = svgAssets[assetKey]
  return {
    aliases, slug, hex: fallback?.hex ?? '53565A', path: fallback?.path ?? '',
    ...(fallback?.transform === undefined ? {} : { transform: fallback.transform }),
    ...(svg === undefined ? {} : { asset: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) }),
  }
}

// The source revision and license are pinned in the brand-assets modules.
// Monochrome vectors remain available when a multicolor asset fails to decode.
const EXTENDED_MARKS: readonly ProviderMark[] = [
  bundledMark('antigravity', ['google-antigravity', 'google-account', 'antigravity'], 'antigravity-color'),
  bundledMark('codex', ['openai-codex', 'codex'], 'codex-color', 'openai'),
  bundledMark('anthropic', ['anthropic', 'claude', 'claude-code'], 'claude-color'),
  bundledMark('googlegemini', ['google', 'gemini', 'vertex', 'google-vertex', 'gemini-cli'], 'gemini-color'),
  bundledMark('qwen', ['qwen', 'qwen-code'], 'qwen-color'),
  bundledMark('groq', ['groq'], 'groq'),
  bundledMark('grok', ['grok'], 'grok'),
  bundledMark('xai', ['xai', 'x.ai', 'x-ai'], 'xai'),
  bundledMark('azureai', ['azure', 'azure-ai', 'azure-openai', 'azure-ai-foundry'], 'azureai-color'),
  bundledMark('bedrock', ['bedrock', 'amazon-bedrock', 'aws-bedrock'], 'bedrock-color'),
  bundledMark('cerebras', ['cerebras'], 'cerebras-color'),
  bundledMark('cohere', ['cohere'], 'cohere-color'),
  bundledMark('deepinfra', ['deepinfra'], 'deepinfra-color'),
  bundledMark('fireworks', ['fireworks', 'fireworks-ai'], 'fireworks-color'),
  bundledMark('together', ['together', 'together-ai'], 'together-color'),
  bundledMark('replicate', ['replicate'], 'replicate'),
  bundledMark('openrouter', ['openrouter'], 'openrouter'),
  bundledMark('lmstudio', ['lmstudio', 'lm-studio'], 'lmstudio'),
  bundledMark('dolphin', ['dolphin'], 'dolphin'),
  bundledMark('microsoft', ['microsoft', 'phi'], 'microsoft-color'),
  bundledMark('internlm', ['internlm'], 'internlm-color'),
  bundledMark('hunyuan', ['hunyuan', 'tencent-hunyuan'], 'hunyuan-color'),
  bundledMark('baichuan', ['baichuan'], 'baichuan-color'),
  bundledMark('huggingface', ['huggingface', 'hugging-face', 'hf'], 'huggingface-color'),
  bundledMark('fal', ['fal', 'fal-ai'], 'fal-color'),
  bundledMark('elevenlabs', ['elevenlabs'], 'elevenlabs'),
  bundledMark('flux', ['flux', 'black-forest-labs', 'bfl'], 'flux'),
  bundledMark('kling', ['kling', 'kling-ai'], 'kling-color'),
  bundledMark('runway', ['runway'], 'runway'),
  bundledMark('suno', ['suno'], 'suno'),
  bundledMark('comfyui', ['comfyui', 'comfy-ui'], 'comfyui-color'),
  bundledMark('midjourney', ['midjourney'], 'midjourney'),
  bundledMark('sambanova', ['sambanova', 'samba-nova'], 'sambanova-color'),
  bundledMark('chutes', ['chutes'], 'chutes'),
  bundledMark('siliconcloud', ['siliconflow', 'siliconcloud', 'silicon-flow'], 'siliconcloud-color'),
  bundledMark('openai', ['openai', 'chatgpt', 'chatgpt-web'], 'openai'),
  bundledMark('nvidia', ['nvidia', 'nim', 'nvidia-nim'], 'nvidia-color'),
  bundledMark('mistralai', ['mistral', 'mistral-ai'], 'mistral-color'),
  bundledMark('deepseek', ['deepseek'], 'deepseek-color'),
  bundledMark('vllm', ['vllm', 'v-llm'], 'vllm-color'),
  bundledMark('omlx', ['omlx'], 'omlx'),
  bundledMark('ai2', ['ai2', 'allenai', 'allen-ai'], 'ai2-color'),
  bundledMark('ibm', ['ibm', 'watsonx', 'ibm-watsonx'], 'ibm'),
  bundledMark('rwkv', ['rwkv'], 'rwkv-color'),
  bundledMark('yi', ['yi', '01ai', '01-ai'], 'yi-color'),
  bundledMark('arcee', ['arcee', 'arcee-ai'], 'arcee-color'),
  bundledMark('stability', ['stability', 'stability-ai'], 'stability-color'),
]
const ALL_BRAND_MARKS = [...EXTENDED_MARKS, ...PROVIDER_MARKS]
const normalizeBrand = (value: string): string =>
  value.trim().toLowerCase().replace(/[_.\s/]+/gu, '-').replace(/-+/gu, '-')
const brandBySlug = (slug: string): ProviderMark | undefined => ALL_BRAND_MARKS.find(mark => mark.slug === slug)
const exactBrand = (value: string): ProviderMark | undefined => {
  const normalized = normalizeBrand(value)
  return ALL_BRAND_MARKS.find(mark => mark.aliases.some(alias => normalizeBrand(alias) === normalized))
}

const canonicalToken = (token: string): string => {
  const lower = token.toLowerCase()
  if (lower === 'deepseek') return 'DeepSeek'
  if (lower === 'gemini') return 'Gemini'
  if (lower === 'gpt') return 'GPT'
  if (lower === 'flash') return 'Flash'
  if (lower === 'lite') return 'Lite'
  if (lower === 'vision') return 'Vision'
  if (lower === 'pro') return 'Pro'
  if (lower === 'max') return 'Max'
  if (lower === 'computer') return 'Computer'
  if (lower === 'use') return 'Use'
  if (lower === 'deep') return 'Deep'
  if (lower === 'research') return 'Research'
  if (/^v\d+(?:\.\d+)*$/i.test(token)) return token.toUpperCase()
  return token.length === 0 ? token : `${token[0]?.toUpperCase() ?? ''}${token.slice(1)}`
}

const stripPresentationSuffixes = (name: string): { name: string; preview: boolean; experimental: boolean } => {
  let value = name.trim()
  const preview = /(?:^|[\s-])preview(?:$|[\s-(])/i.test(value)
  const experimental = /(?:^|[\s-])(?:exp|experimental)(?:$|[\s-(])/i.test(value)

  value = value
    .replace(/\s+Preview(?:\s*\([^)]*\))?\s*$/i, '')
    .replace(/-preview(?:-\d{1,4}){1,3}\s*$/i, '')
    .replace(/(?:-|\s)+(?:exp|experimental)\s*$/i, '')
    .trim()

  return { name: value, preview, experimental }
}

/**
 * Convert adapter-oriented catalog labels into compact human-facing copy.
 * Provider/model ids remain untouched; this function is display-only.
 * @param name Adapter-provided model label.
 * @param description Optional adapter-provided description.
 * @returns Presentation-only model metadata.
 */
export function presentModel(name: string, description?: string): ModelPresentation {
  const stripped = stripPresentationSuffixes(name)
  const tokens = stripped.name.split('-').filter(Boolean).map(canonicalToken)
  let displayName = tokens.join(' ').replace(/\s+/g, ' ').trim()
  // GPT family names conventionally keep the family/version dash while most
  // catalog ids become easier to scan as words.
  displayName = displayName.replace(/^GPT\s+(?=\d)/, 'GPT-')
  if (displayName.length === 0) displayName = name.trim()

  const lower = displayName.toLowerCase()
  let inferred: string | undefined
  if (lower.includes('deep research')) inferred = 'Research'
  else if (lower.includes('computer use')) inferred = 'Computer use'
  else if (lower.includes('flash lite')) inferred = 'Lightweight · Fast'
  else if (lower.includes('vision')) inferred = stripped.experimental ? 'Vision · Experimental' : 'Vision'
  else if (lower.includes('deepseek') && lower.includes(' pro')) inferred = 'Advanced reasoning'
  else if (lower.includes('gpt-5.6 sol')) inferred = 'Advanced reasoning'
  else if (lower.includes('flash') || lower.includes('gpt-5.6 luna')) inferred = 'Fast'
  else if (stripped.experimental) inferred = 'Experimental'

  const explicit = description?.trim()
  return {
    displayName,
    ...(explicit !== undefined && explicit.length > 0
      ? { description: explicit }
      : inferred === undefined ? {} : { description: inferred }),
    ...(stripped.preview ? { badge: 'Preview' as const } : {}),
  }
}

/**
 * Resolve route identity first, then an exact display name. Never match an arbitrary
 * substring such as "openai-compatible" in an unrelated gateway.
 */
export function providerBrandMark(providerId: string, providerName: string): ProviderMark | undefined {
  const id = normalizeBrand(providerId)
  const route = exactBrand(id)
  if (route !== undefined) return route
  const variant = id.replace(/-(?:official|api|oauth|cli|cloud|free|web|local)$/u, '')
  if (variant !== id) {
    const mark = exactBrand(variant)
    if (mark !== undefined) return mark
  }
  return exactBrand(providerName)
}

/** A stable neutral glyph when neither a verified model nor provider mark exists. */
export function providerInitial(providerName: string): string {
  return providerName.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '?'
}

const FAMILY_MARKS: readonly [RegExp, string][] = [
  [/^gemma(?:\d|$)/u, 'gemma'],
  [/^gemini(?:\d|$)/u, 'google'],
  [/^qwen(?:\d|$)/u, 'qwen'],
  [/^deepseek(?:\d|$)/u, 'deepseek'],
  [/^llama(?:\d|$)/u, 'meta'],
  [/^(?:mistral|mixtral|codestral|devstral|ministral)(?:\d|$)/u, 'mistralai'],
  [/^(?:gpt|whisper|dall|sora|o1|o3|o4)(?:\d|$)/u, 'openai'],
  [/^claude(?:\d|$)/u, 'anthropic'],
  [/^kimi(?:\d|$)/u, 'kimi'],
  [/^minimax(?:\d|$)/u, 'minimax'],
  [/^(?:glm|chatglm)(?:\d|$)/u, 'zdotai'],
  [/^nemotron(?:\d|$)/u, 'nvidia'],
  [/^(?:xiaomi|mimo)(?:\d|$)/u, 'xiaomi'],
  [/^grok(?:\d|$)/u, 'grok'],
  [/^phi(?:\d|$)/u, 'microsoft'],
  [/^dolphin(?:\d|$)/u, 'dolphin'],
  [/^internlm(?:\d|$)/u, 'internlm'],
  [/^hunyuan(?:\d|$)/u, 'hunyuan'],
  [/^baichuan(?:\d|$)/u, 'baichuan'],
  [/^(?:command|aya)(?:\d|$)/u, 'cohere'],
  [/^flux(?:\d|$)/u, 'flux'],
  [/^kling(?:\d|$)/u, 'kling'],
  [/^olmo(?:\d|$)/u, 'ai2'],
  [/^granite(?:\d|$)/u, 'ibm'],
  [/^rwkv(?:\d|$)/u, 'rwkv'],
  [/^yi(?:\d|$)/u, 'yi'],
  [/^(?:arcee|trinity)(?:\d|$)/u, 'arcee'],
  [/^(?:sdxl|sd3)(?:\d|$)/u, 'stability'],
]
const gemmaMark: ProviderMark = {
  ...providerMark(['gemma'], siGoogle), slug: 'gemma', asset: new URL('./gemma-mark.png', import.meta.url).href,
}
function modelFamily(value: string): ProviderMark | undefined {
  const artifact = value.toLowerCase().replace(/^(?:strata|ollama|lmstudio|localai|vllm|omlx|llama\.cpp):/u, '').split('/').at(-1) ?? ''
  const token = artifact.split(/[^a-z0-9]+/u).find(Boolean) ?? ''
  const family = FAMILY_MARKS.find(([pattern]) => pattern.test(token))?.[1]
  if (family === 'gemma') return gemmaMark
  if (family === 'google') return providerMark(['gemini'], siGoogle)
  if (family !== undefined) return brandBySlug(family)
  if (/^stable[-_ ]diffusion/u.test(artifact)) return brandBySlug('stability')
  return undefined
}

/** Recognize known local families while keeping unknown custom artifacts unbranded. */
export function localModelBrandMark(modelId: string, modelName: string): ProviderMark | undefined {
  return modelFamily(modelId) ?? modelFamily(modelName)
}

const AGGREGATORS = new Set(['openrouter', 'opencode', 'huggingface', 'nvidia', 'deepinfra', 'fireworks', 'together', 'replicate', 'groq', 'cerebras', 'chutes', 'siliconcloud', 'sambanova', 'bedrock', 'azureai'])

/** Provider rows retain their route brand; model rows can show a known author. */
export function modelBrandMark(providerId: string, providerName: string, modelId?: string, modelName?: string): ProviderMark | undefined {
  const route = providerBrandMark(providerId, providerName)
  if (modelId === undefined && modelName === undefined) return route
  if (providerId === 'phoenix-local' || route?.slug === 'lmstudio' || route?.slug === 'ollama' || route?.slug === 'vllm' || route?.slug === 'omlx') {
    const family = localModelBrandMark(modelId ?? '', modelName ?? '')
    if (family !== undefined) return family
    // Local engine fallback must be explicit in the catalog identifier.
    const engine = (modelId ?? '').split(':')[0] ?? ''
    return exactBrand(engine) ?? route
  }
  if (route !== undefined && AGGREGATORS.has(route.slug)) {
    const author = (modelId ?? '').split('/')[0] ?? ''
    const authorMark = (modelId ?? '').includes('/') ? exactBrand(author) : undefined
    return modelFamily(modelId ?? '') ?? authorMark ?? route
  }
  if (route?.slug === 'antigravity') return modelFamily(modelId ?? '') ?? route
  return route
}
