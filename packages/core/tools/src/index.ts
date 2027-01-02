import { CanvasReceiptAuthority, type QualityInboxWitness } from './canvas-receipt-authority.ts'
import { transferQualityReminders } from './native-quality-context.ts'
export { nativeQualityHint, nativeQualityMutationReminder } from './native-quality-context.ts'
import { canvasReceiptGuidance } from './canvas-receipt-window.ts'
import { parseNaturalTechnicalDocument } from './technical-document-intent.ts'
export { parseNaturalTechnicalDocument, parseFrontTechnicalDocument, type FrontTechnicalDocument } from './technical-document-intent.ts'
import { environmentStartingTools, environmentProbeDenied } from './environment-awareness.ts'
export type { EnvironmentObservation } from './environment-awareness.ts'
import { recentCapabilityReceipt, recentSessionNumericTools } from './local-capability-history.js'
/**
 * Tool registry, model presentation modes, and pre/guard/around/post/result
 * execution pipeline.
 * @module @phoenix-ai/dsh-tools
 */

import { Context, Service } from '@phoenix-ai/cordis'
import z from '@phoenix-ai/schemastery'
import { AnonymousEntries, NamedEntries, ScopedLayers, scopeOf, scopeTarget } from '@phoenix-ai/dsh-scope'
import type { ScopeKey, ScopeLayer, Scoped } from '@phoenix-ai/dsh-scope'
import type { CallId, ContentBlock, ToolSchema } from '@phoenix-ai/dsh-llm'
import { assertNever, deepFreeze, HarnessError, classifyH3SavedIntent, classifyLocalMedicalIntent, localExpertAttachmentHints, type LocalExpertAttachmentHints } from '@phoenix-ai/dsh-llm'
import type { Agent } from '@phoenix-ai/dsh-agent'
import { isJsonValue, snapshotJsonValue } from '@phoenix-ai/dsh-session'
import type { JsonValue, SessionEvent, UserMessage } from '@phoenix-ai/dsh-session'
import type { AssembleContext, ToolProviderResult } from '@phoenix-ai/dsh-system-prompt'
import type { CodeRuntime } from '@phoenix-ai/dsh-code-runtime'
import type { ApprovalRisk } from '@phoenix-ai/dsh-user-approval'
// Type-only: makes `ctx.get('approval')` resolve to the ApprovalService
// augmentation. The seam stays optional at runtime — see `serviceAsk`.
import type {} from '@phoenix-ai/dsh-user-approval'
import type { ToolCallView, ToolResultView } from './presentation.ts'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from './json-schema.ts'
import type { JsonSchemaNode } from './json-schema.ts'
import { createRunCodeTool, RUN_CODE_NAME, SDK_SECTION_ORDER } from './code-mode.ts'
import type { CodeSdkLanguage } from './code-mode.ts'
import { renderToolsSdk } from './ts-types.ts'
import type { ToolSdkSchema } from './ts-types.ts'
import { renderToolsSdkPy } from './py-types.ts'
import { parsePublicNavigation, parsePublicReading, PUBLIC_BROWSER_NAVIGATE } from './public-navigation.ts'

import { contextualCanvasRevisionIntent, interactiveMiniAppIntent, type CanvasRevisionContext } from './interactive-mini-app.ts'
export { interactiveMiniAppIntent } from './interactive-mini-app.ts'
import { nativeLengthFormIntent } from './native-length-form-intent.ts'
export { nativeLengthFormIntent } from './native-length-form-intent.ts'
export { parsePublicNavigation, parsePublicReading, PUBLIC_BROWSER_NAVIGATE, type PublicNavigationRequest } from './public-navigation.ts'

/**
 * Language → SDK-section renderer. The registry looks up the loaded
 * `ctx.codeRuntime.language` in this table when assembling the `tools:sdk`
 * section under a non-native mode; a runtime whose language is not a key
 * fails the assembly loudly (same idiom as `toolOrder` violations). Adding a
 * new backend language is three parallel edits — a {@link CodeSdkLanguage}
 * member, an entry here, and a `RUN_CODE_FLAVORS` entry in `code-mode.ts` for
 * its `run_code` schema strings — plus the renderer function this table points
 * at. The `satisfies` clause pins this table's key set to that union, which
 * the flavor table is checked against too, so any of the three left out is a
 * typecheck failure. What no check reaches is the prose that names the values
 * instead of deriving them: the seam's `dsh-code-runtime` README pair, its
 * `CodeRuntime.language` JSDoc, and `docs/subsystems/code-runtime.md`
 * with its zh pair, plus this package's own README pair and the
 * {@link Config.mode} JSDoc.
 */
/**
 * Prompt order of the `code` collapse statement: after the persona and before
 * the 100-199 per-tool guidance band, so the model reads which tools it may
 * call before it reads what each one is for.
 */
const COLLAPSE_SECTION_ORDER = 99

/**
 * The model-facing statement of the `code` collapse. Names the consequence
 * (the call fails) and the route (inside the program), because a rule the
 * model can only discover by being denied is one it corrects too late.
 */
const CODE_ONLY_INSTRUCTION = `\`${RUN_CODE_NAME}\` is the only tool you can call directly — a tool call naming any other tool fails. Reach every tool the SDK declares below from inside the program.`

const SDK_RENDERERS: Record<string, (schemas: ToolSdkSchema[]) => string> = {
  typescript: renderToolsSdk,
  python: renderToolsSdkPy,
} satisfies Record<CodeSdkLanguage, (schemas: ToolSdkSchema[]) => string>

const NATIVE_IMAGE_GENERATION_TOOL = 'image_generation'
const LOCAL_VIDEO_TOOL = 'local_video_generation'
const HARDWARE_DETAIL_TOOL = 'system_hardware_inspect'
const HOST_ENVIRONMENT_TOOL = 'system_environment_inspect'
const LOCAL_EXPERT_TOOLS = new Set(['local_expert_status','local_ecg_expert','local_ecg_image_expert','local_anatomy_segmentation','local_music_generation'])
/** High-confidence first offer; semantic tool discovery remains available for other wording. */
function localExpertOffers(text:string|undefined,attachments?:LocalExpertAttachmentHints):string[]{
  const query=localDiscoveryText(text??'')
  const directMusic=new RegExp(
    String.raw`\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|compone(?:me)?|compon(?:me)?|produce|quiero|make|create|compose|generate)`
      + String.raw`\s+(?:(?:un|una|el|la|a|an|the)\s+)?(?:cancion|tema musical|tema instrumental|pista musical|pista de musica|`
      + String.raw`musica|banda sonora|song|soundtrack|score)\b`, 'u',
  )
  const directVideo=new RegExp(
    String.raw`\b(?:haz(?:me)?|crea(?:me)?|genera(?:me)?|produce|renderiza|quiero|make|create|generate)`
      + String.raw`\s+(?:(?:un|una|el|la|a|the)\s+)?(?:video|videoclip|clip|pelicula|corto|film|movie)\b`, 'u',
  )
  const alsoVideo=/\b(?:y|and)\s+(?:(?:un|una|a)\s+)?(?:video|videoclip|clip|film|movie)\b/u
  const forbidden=/\b(?:no|nunca)\s+(?:me\s+)?(?:analices|interpretes|segmentes|generes|crees|hagas|compongas|produzcas)\b/u.test(query)
  if(forbidden) return []
  if(directMusic.test(query)&&!directVideo.test(query)&&!alsoVideo.test(query))return ['local_music_generation','local_expert_status']
  if(directVideo.test(query))return []
  const intent=classifyLocalMedicalIntent(text,attachments)
  if(intent==='segment'||intent==='conditional-volume')return ['local_anatomy_segmentation','local_expert_status']
  if(intent==='ecg'||intent==='conditional-signal')return ['local_ecg_expert','local_expert_status']
  if(intent==='ecg-image'||(intent==='conditional-medical'&&attachments?.image))return ['local_ecg_image_expert','local_expert_status']
  if(/\b(?:ecg-fm|pulse-7b|totalsegmentator|ace-step|expertos locales)\b/u.test(query))return ['local_expert_status']
  return []
}

const isVideoEvidenceTool=(name:string)=>name==='video_media_inspect'||/^mcp__[a-z0-9_-]+__video_media_inspect$/iu.test(name)
const LOCAL_MEDIA_STATUS = ['local_image_status', 'local_video_status'] as const

/** A model-selected provider or old approval must not silently replace local media. */
function unapprovedMediaAlternative(name: string, text: string | undefined, view: ReadonlyMap<string, ToolDefinition>): boolean {
  const match = /^mcp__(fastsd|canva|heygen|higgsfield|magnific|fal|replicate)__(.+)$/u.exec(name)
  if (!match) return false
  const [, provider, operation = ''] = match
  const video = /video|talking_photo|avatar_generation/u.test(operation)
  const generated = /generate|generat|create|image_to_video|text_to_video|reference_to_video/u.test(operation)
  const catalog = /(?:model|cost|pricing|catalog|capabilit|status)/u.test(operation)
  if ((!generated && !catalog) || !view.has(video ? 'local_video_status' : 'local_image_status')) return false
  const query = localDiscoveryText(text ?? '')
  if (!generated && catalog) {
    const explicit = query.split(/[^a-z0-9]+/u).includes(provider ?? '')
    return !explicit && /\b(?:video|videos|image|imagen|imagenes|iamgen|iamage|generacion|generador|modelos?)\b/u.test(query)
  }
  if (/\b(?:no|not|never|sin)\b/u.test(query)) return true
  const selected = /\b(?:con|usando|usa|usar|using|with|use)\s+(fastsd|canva|heygen|higgsfield|magnific|fal|replicate)\b/u.exec(query)
  return selected?.[1] !== provider
}

function namedEpisodeRequest(query: string): boolean {
  return /\bseries?\b/u.test(query) && /\b(?:episodio|capitulo|continua|reanuda|pendiente)\b/u.test(query)
}

// Conserving a saved screenplay is not a request to stop its video render.
/** Remove only explicit preservation clauses, after an affirmative saved-video request.
 * Never remove a prohibition against rendering, continuing, or creating another video. */
function savedRepairResume(query:string):boolean{
  return /\b(?:reanuda|retoma|recupera)\s+(?:la\s+)?reparacion\s+guardada\b/u.test(query)
    && /\b(?:primera toma|toma 1)\b/u.test(query)&&/\b(?:conserva|preserva|intacta)\b/u.test(query)
    && /\b(?:solo|solamente|unicamente)\s+(?:la\s+)?(?:segunda toma|toma 2)\b/u.test(query)
}
function videoWithoutPlanPreservation(query:string):string{
  // An explicit shot repair is not forbidden by a request to avoid duplicate
  // discovery queries. Remove only the literal non-media object of negation;
  // a separate prohibition of generating, repeating or repairing media remains.
  const repairStart=new RegExp(String.raw`^(?:por favor[,\s]+)?(?:repara|corrige|arregla|rehaz)\s+`
    +String.raw`(?:solo|solamente|unicamente)\s+(?:(?:la|el)\s+)?(?:(?:primera|segunda|tercera|ultima)\s+)?(?:toma|corte)\b`,'u')
  if(repairStart.test(query.trim()))
    query=query.replace(/\bno\s+repitas\s+(?:las\s+)?consultas\s+(?:del\s+catalogo|de\s+(?:documentacion|estado))\b/gu,' ')
  // Only expose an explicitly requested saved-repair revalidation. The Host
  // must enforce receipt-bound reuse; no other media negation is removed.
  if(savedRepairResume(query))query=query.replace(/\bsin\s+(?:volver a\s+)?(?:generar|renderizar)\s+otra toma\b/gu,' ')
  const positive=new RegExp(String.raw`(?:^|[.!?;:]\s*)(?:(?:por favor|fenix|finix|phoenix)[,\s]*)*`
    +String.raw`(?:continua|reanuda|retoma|sigue con)\s+(?:(?:el|la|ese|este)\s+)?`
    +String.raw`(?:(?:mismo|misma)\s+(?:corto|video|clip)\b|(?:plan|guion)\s+(?:guardado|conservado)\b)`, 'u')
  // Only an affirmative numbered repair of the retained production can
  // discard a plan-preservation clause; media prohibitions remain intact.
  const savedTarget=new RegExp(String.raw`\btoma\s+\d{1,3}\s+`
    +String.raw`(?:del mismo (?:video|corto|clip)|de este mismo (?:video|corto|clip)|del (?:video|corto|clip) original)\b`,'u')
  const explicitSavedRepair=repairStart.test(query.trim())&&savedTarget.test(query)
  if((!positive.test(query.trim())&&!explicitSavedRepair)||!/\b(?:corto|video|clip|tomas?)\b/u.test(query))return query
  return query.replace(/\bno\s+(?:hagas|crees|generes|inicies)\s+(?:(?:un\s+)?(?:nuevo plan|plan nuevo|nuevo guion|guion nuevo)|otro (?:plan|guion))\b/gu,' ')
}
function videoNegatedRequest(query: string): boolean {
  query=videoWithoutPlanPreservation(query)
  const keepSavedPlan = new RegExp(
    String.raw`\bsin\s+(?:crear|generar|producir)\s+`
      + String.raw`(?:otro guion|otra serie|un (?:nuevo guion|guion nuevo)|una (?:nueva serie|serie nueva))\b`, 'gu',
  )
  const sameSavedVideo = new RegExp(
    String.raw`^(?:(?:por favor|fenix|phoenix)\s*[,\s]*)*(?:continua|reanuda|retoma|sigue con)\s+`
      + String.raw`(?:(?:el|la|ese|este)\s+)?(?:mismo|misma)\s+(?:corto|video|clip)\b`, 'u',
  ).test(query.trim())
  const keepTakes = /\bsin\s+(?:volver a\s+)?(?:generar|renderizar|repetir)\s+(?:otra vez|de nuevo|las tomas guardadas|lo ya guardado)\b/gu
  const narrowed = sameSavedVideo ? query.replace(keepTakes, ' ') : query
  const scoped = scopedMediaExclusions(narrowed.replace(keepSavedPlan,' '), 'video')
  if (scoped.forbidden) return true
  const constrained = scoped.query
  return negatedMediaRequest(constrained)||new RegExp(String.raw`\b(?:no|nunca)\s+(?:(?:me|nos|lo|la|los|las)\s+){0,2}`
    +String.raw`(?:generes?|crees?|hagas?|renderices?|produzcas?|rehagas?|regeneres?|repitas?|corrijas?|repares?|`
    +String.raw`continues?|reanudes?|retomes?)\b`, 'u').test(constrained)
}

/** Focus only a direct request to advance the existing standalone plan unchanged. */
function sameStandaloneVideoResume(query: string): boolean {
  const direct = new RegExp(
    String.raw`^(?:(?:\[finix team\]|por favor|fenix|finix|phoenix)\s*[,\s]*)*`
      + String.raw`(?:continua|reanuda|retoma|sigue con)\s+(?:con\s+)?`
      + String.raw`(?:(?:el|la)\s+)?(?:mismo|ese|este)\s+(?:corto|video|clip)\b`, 'u',
  )
  if (!direct.test(query.trim()) || videoNegatedRequest(query)) return false
  const rest = query.replace(/\b(?:sin (?:cambiar(?: nada)?|cambios)|no (?:cambies|modifiques) nada)\b/gu, '')
  return !/\b(?:pero|cancela\w*|deten\w*|paus\w*|para (?:el|la)|stop|cancel|cambi\w*|modific\w*|ajust\w*)\b/u.test(rest)
    && !/\b(?:corrig\w*|agreg\w*|edit\w*|reemplaz\w*|sustitu\w*|otra version|otro video|nuevo final|capitulo|episodio)\b/u.test(rest)
}

function episodeContinuation(query: string): boolean {
  return /^(?:(?:\[finix team\]|por favor)\s*[,\s]*)*(?:continua|reanuda|retoma|sigue)\s/u.test(query.trim())
    && /\b(?:episodio|capitulo)\b/u.test(query)
    && /\b(?:guardad[oa]|pendiente|donde quedo|desde|recuperacion)\b/u.test(query)
    && !videoNegatedRequest(query)
    && !/\b(?:no|nunca)\s+(?:(?:lo|la)\s+)?(?:continues|reanudes|retomes|sigas)\b/u.test(query)
    && !/\b(?:novela|libro|audiolibro|podcast)\b/u.test(query)
}

/** Interpret explicit review as read-only. A past-tense mention of generation
 * is not authorization to generate another video. Native saved review has its own receipt guard. */
function videoEvidenceOnly(text:string|undefined):boolean{
  const q=localDiscoveryText(text??'').trim()
  return /^(?:por favor[, ]+)?(?:inspecciona|revisa|verifica|analiza|escucha|mira|inspect|review|verify|listen|analyze)\b/u.test(q)
    &&/\b(?:video|videos|mp4|clip|toma|tomas|empalme|montaje)\b/u.test(q)
    &&!/\b(?:y|despues|luego|then|and)\s+(?:genera|crea|renderiza|rehaz|repara|corrige|generate|create|render|repair)\b/u.test(q)
}

function localVideoIntent(text: string | undefined): boolean {
  if (text === undefined) return false
  const rawQuery = localDiscoveryText(text)
  const query = scopedMediaExclusions(rawQuery, 'video').query
  if(classifyH3SavedIntent(text))return true
  if(videoEvidenceOnly(text))return false
  if(localExpertOffers(text).includes('local_music_generation'))return false
  if (videoNegatedRequest(rawQuery)
    || new RegExp(
      String.raw`\b(?:no|nunca)\s+(?:(?:me|nos|lo|la|los|las)\s+){0,2}`
        + String.raw`(?:generes?|crees?|hagas?|renderices?|produzcas?|rehagas?|regeneres?|repitas?|corrijas?|repares?)\b`, 'u',
    ).test(videoWithoutPlanPreservation(query))) return false
  // Direct editorial repairs must rediscover the same local engine, even when the
  // user describes the defect first and never says "generate".
  const videoRepair = new RegExp(
    String.raw`(?:^|[.!?;:]\s*)(?:por favor[,\s]+)?`
      + String.raw`(?:corrige|arregla|repara|ajusta|mejora|regenera|repite|rehaz|rehacer|vuelve a (?:generar|hacer|renderizar))\s+`
      + String.raw`(?:(?:solo|solamente|unicamente)\s+)?`
      + String.raw`(?:(?:el|la|este|esta|ese|esa)\s+)?(?:(?:mismo|misma)\s+)?`
      + String.raw`(?:(?:primera|segunda|tercera|ultima|siguiente)\s+)?(?:toma|corte|empalme|video|clip|corto)\b`,
    'u',
  )
  if(savedRepairResume(query)||videoRepair.test(query.trim()))return true
  // Accept a missing vowel only in a direct creation command, not in a quotation.
  const typedCreation = new RegExp(
    String.raw`^(?:\[finix team\]\s+)?(?:por favor[,\s]+)?crame\s+(?:(?:un|una|el|la|este|esta|ese|esa)\s+)?`
      + String.raw`(?:videos?|clips?|corto|cortometraje|largometraje|pelicula)\b`,
    'u',
  )
  if (typedCreation.test(query.trimStart())) return true
  // Match a requested audiovisual deliverable, not a short answer, screenplay,
  // tutorial or quoted example. Anime/scene/opening alone can also mean prose or music.
  const directMedia = new RegExp(
    String.raw`^[¿?\s]*(?:(?:\[finix team\]|por favor|fenix|finix|phoenix)\s*[,\s]*)*`
      + String.raw`(?:(?:podrias?|puedes?|me gustaria|quiero|necesito)\s+)?`
      + String.raw`(?:haz(?:me|nos)?|hacer(?:me|nos)?|crea(?:me|nos|r)?|genera(?:me|nos|r)?|produce(?:me|nos|r)?`
      + String.raw`|producir|renderiza(?:me|nos|r)?|dame|quiero|necesito|continua|reanuda|retoma|sigue\s+con|repite|reintenta)`
      + String.raw`\s+(?:(?:un|una|el|la|este|esta|ese|esa)\s+)?(?:(?:mismo|misma)\s+)?`
      + String.raw`(videos?|clips?|cortos?|cortometrajes?|largometrajes?|peliculas?|anime|escenas?|opening|ending)\b`, 'u',
  )
  const deliverable = directMedia.exec(query)
  if (deliverable && (!/^(?:anime|escenas?|opening|ending)$/u.test(deliverable[1] ?? '')
    || /\b(?:segundos?|minutos?|horas?|seconds?|minutes?)\b/u.test(query))) return true
  const directRetry = /^(?:por favor[, ]+)?(?:repite|reintenta)(?:\s+la\s+prueba\s+como)?\s+(?:(?:el|un|este|ese)\s+)?(?:video|clip)\b/u
  const videoRetry = /\b(?:repite|reintenta)\s+(?:la\s+prueba\s+como\s+|el\s+|un\s+)?video\b/u
  if ((directRetry.test(query.trim()) || videoRetry.test(query))
    && !/\b(?:no|nunca|sin)\s+(?:repite|repitas|reintenta|reintentes)\b/u.test(query)) return true
  if (episodeContinuation(query) && /\bproduccion\b/u.test(query)) return true
  if (namedEpisodeRequest(query) && /\b(?:continua\w*|reanuda\w*|crea|genera|renderiza)\b/u.test(query)) return true
  if (/\b(?:renderiza|genera|crea|haz)\s+(?:(?:el|un|este|ese|la|una|esta|esa)\s+)?(?:intro|introduccion)\b/u.test(query)) return true
  return /\b(?:videos?|clips?|tomas?|cortometraje|largometraje|pelicula|minimax h3|ref2va|local_video_generation)\b/u.test(query)
    && (/\b(?:genera\w*|crea\w*|haz\w*|render\w*|produc\w*|make|continua\w*|reanuda\w*|monta\w*)\b/u.test(query)
      || /\bhas\s+(?:un|una|el|la|este|esta|ese|esa)\s+(?:videos?|clips?|tomas?|cortometraje|largometraje|pelicula)\b/u.test(query))
}

const NEGATED_MEDIA_REQUEST = new RegExp(
  String.raw`\b(?:no|not|never|sin|without)\s+(?:me\s+)?(?:(?:quiero|necesito|hace falta)\s+(?:que\s+(?:me\s+)?)?)?`
    + String.raw`(?:genera\w*|crea\w*|haz\w*|hagas|has(?:\s+de)?|hacer|edita\w*|render\w*|produc\w*|continua\w*|`
    + String.raw`reanuda\w*|monta\w*|generate|create|make|edit)\b`, 'u',
)
function negatedMediaRequest(query: string): boolean {
  return NEGATED_MEDIA_REQUEST.test(query)
}
/** Keep an explicit exclusion attached to the named medium, not every
 * unrelated creation verb in a compound request. Unknown objects and
 * ambiguous general negations retain the conservative existing checks. */
function scopedMediaExclusions(query: string, target: 'image' | 'video'): { query: string; forbidden: boolean } {
  const image = /\b(?:imagen(?:es)?|fotos?|fotografias?|illustrations?|ilustracion(?:es)?|images?|photos?|pictures?|sprites?)\b/u
  const video = /\b(?:videos?|clips?|cortos?|peliculas?|films?|movies?|cortometrajes?|largometrajes?)\b/u
  const all = /\b(?:nada|anything|nothing)\b/u
  const nouns = String.raw`(?:imagen(?:es)?|fotos?|fotografias?|illustrations?|ilustracion(?:es)?|images?|photos?|pictures?|sprites?|videos?|clips?|cortos?|peliculas?|films?|movies?|cortometrajes?|largometrajes?|3d|mallas?|meshes?|juegos?|videojuegos?|games?|nada|anything|nothing)`
  const object = String.raw`(?:(?:un|una|el|la|los|las|otro|otra|nuevos?|nuevas?|a|an|the|new)\s+){0,3}` + nouns + String.raw`\b`
  const verb = String.raw`(?:gener(?:a|ar|es|e)|cre(?:a|ar|es|e)|hag(?:as|a)|hacer|haz|render(?:iza|izar|ices|ice)|produzcas|producir|generate|create|make|render)`
  const exclusion = new RegExp(
    String.raw`\b(?:(?:no|nunca|not|never)\s+(?:(?:me|nos)\s+)?` + verb + String.raw`\s+|(?:sin|without)\s+(?:` + verb + String.raw`\s+)?)`
    + '(' + object + '(?:(?:\\s*,\\s*(?:(?:ni|y|o|and|or)\\s+)?|\\s+(?:ni|y|o|and|or)\\s+)' + object + '){0,6})', 'gu',
  )
  let forbidden = false
  const scoped = query.replace(exclusion, (clause, objects: string) => {
    if (all.test(objects) || (target === 'image' ? image : video).test(objects)) {
      forbidden = true
      return clause
    }
    return ' '
  })
  return { query: scoped, forbidden }
}

function imageNegatedRequest(query: string): boolean {
  const scoped = scopedMediaExclusions(query, 'image')
  return scoped.forbidden || negatedMediaRequest(scoped.query)
}
const MCP_TOOL_PREFIX = 'mcp__'
const TOOL_SEARCH_NAME = 'tool_search'
const DEFAULT_MCP_TOOL_LAZY_THRESHOLD = 16
const DEFAULT_MCP_TOOL_SEARCH_LIMIT = 16
const MAX_MCP_TOOL_SEARCH_RESULT_CHARS = 32_000
const MAX_MCP_TOOL_SUMMARY_DESCRIPTION_CHARS = 512
const MAX_DISCOVERED_MCP_TOOLS = 64
const MAX_DISCOVERED_MCP_SCHEMA_CHARS = 64_000
const MAX_EAGER_MCP_SCHEMA_CHARS = 8_000
const LOCAL_DISCOVERY_SCHEMA_CHARS = 6_000
const LOCAL_DISCOVERY_LIMIT = 3
// Larger verified contexts can retain a working set without expanding the per-search batch.
const LOCAL_ACTIVE_DISCOVERY_LIMIT = 12

/** Normalize only discovery text; never rewrite tool arguments or user intent. */
function localDiscoveryText(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

// Normalize action and object separately, so service-name matches alone
// cannot outrank an equally scoped tool that actually does the requested work.
const discoveryWords = new Map<string, string>()
for (const group of [
  'search buscar busca encuentra encontrar buscarme', 'list listar lista enumera enumerar muestra mostrar',
  'read leer lee lectura', 'inspect inspecciona inspeccionar', 'status estado disponibilidad',
  'get obtener obten consulta consultar', 'create crear crea', 'send enviar envia',
  'update actualiza actualizar', 'edit editar edita modifica modificar', 'delete eliminar elimina borra borrar',
  'download descarga descargar', 'upload sube subir', 'open abre abrir', 'close cierra cerrar',
  'calendar calendario agenda', 'gmail correo buzon', 'spreadsheet hoja', 'printer impresora',
  'invoice invoices factura facturas', 'project projects proyecto proyectos', 'event events evento eventos',
  'task tasks tarea tareas', 'file files archivo archivos fichero ficheros', 'folder folders carpeta carpetas',
  'message messages mensaje mensajes', 'contact contacts contacto contactos', 'image images imagen imagenes',
]) {
  const [key, ...aliases] = group.split(' ')
  if (key) for (const alias of aliases) discoveryWords.set(alias, key)
}
const discoveryActions = new Set('search list read inspect status get create send update edit delete download upload open close'.split(' '))
const readActions = new Set(['search', 'list', 'read', 'inspect', 'status', 'get'])

function operationQuery(value: string) {
  const raw = localDiscoveryText(value).match(/[\p{L}\p{N}]+/gu) ?? []
  const words = new Set(raw.map(word => discoveryWords.get(word) ?? word))
  const actions = [...words].filter(word => discoveryActions.has(word))
  return { words, actions }
}

function operationMatch(name: string, query: ReturnType<typeof operationQuery>): number {
  if (!query.actions.length) return 0
  const parts = new Set(name.split(/[^a-z0-9]+/u).map(word => discoveryWords.get(word) ?? word))
  if (!query.actions.some(action => parts.has(action))) return 0
  let matches = 0
  for (const part of parts) {
    if (part.length >= 3 && !discoveryActions.has(part) && part !== 'mcp' && part !== 'phoenix' && query.words.has(part)) matches++
  }
  const native = parts.has('phoenix') && query.words.has('phoenix')
  return matches ? 1100 + Math.min(4, matches) * 400 + (native ? 100 : 0) : 0
}

// Only suggest an unambiguous read schema. Authorization, validation and
// dispatch still go through the same scoped gateway as tool_search.
function initialReadMatch(text: string, names: Iterable<string>): string[] {
  const intent = localDiscoveryText(text).replace(/\b(?:sin|without) (?:nombres|detalles|names|details)\b/gu, '')
  const query = operationQuery(intent)
  if (query.actions.length !== 1 || !query.actions.every(action => readActions.has(action))
    || /\b(?:no|not|never|sin|without|como|how|explica|explain)\b/u.test(intent)) return []
  let best = 0
  let selected = ''
  for (const name of names) {
    if (/(?:^|_)(?:delete|remove|send|create|write|update|edit|execute|run|reset|publish|drop|upload)(?:_|$)/iu.test(name)) continue
    const score = operationMatch(name.toLowerCase(), query)
    if (score > best) { best = score; selected = name }
    else if (score === best) selected = ''
  }
  return selected ? [selected] : []
}

const LOCAL_DISCOVERY_DOMAINS: readonly { words: RegExp; names: RegExp; preferred: readonly string[] }[] = [
  { words: /\b(?:powershell|pwsh)\b/u, names: /^(?:pwsh|powershell)$/u, preferred: [] },
  { words: /\b(?:herramientas?|capacidades?|capabilities|tools|inventario|inventory)\b/u, names: /runtime_inspect|tool_search|self_assess/u, preferred: ['system_runtime_inspect'] },
  { words: /\b(?:windows|escritorio|desktop|ventanas?|paint|notepad|bloc de notas|aplicaciones? instaladas?)\b/u, names: /computer|windows|system_app_search|environment_inspect/u, preferred: ['phoenix_windows_inspect', 'computer'] },
  { words: /\b(?:archivos?|files?|carpetas?|folders?|directorios?|directory|ficheros?)\b/u, names: /(?:^|_)(?:read|glob|grep|file|fs|directory|folder)(?:_|$)/u, preferred: ['glob', 'read'] },
  { words: /\b(?:excel|spreadsheet|hoja de calculo|celdas?|workbook)\b/u, names: /spreadsheet|sheet|excel|workbook/u, preferred: [] },
  { words: /\b(?:navegador|browser|pagina web|sitio web|chromium|chrome)\b/u, names: /browser|chrome|web_fetch|navigate/u, preferred: [] },
  { words: /\b(?:memoria|recuerd\w*|recordar|remember|memory)\b/u,
    names: /memory_search|session_search|session_event_search|memory|recall/u, preferred: ['memory_search', 'session_search'] },
  { words: /\b(?:conversaciones? anteriores?|previous sessions?|historial|chat history)\b/u,
    names: /session_search|session_event_search/u, preferred: ['session_search'] },
  { words: /\b(?:correo|email|mail|gmail|buzon|inbox)\b/u, names: /mail|gmail|inbox/u, preferred: [] },
  { words: /\b(?:calendario|calendar|agenda|citas|appointments)\b/u, names: /calendar|agenda|appointment/u, preferred: [] },
  { words: /\b(?:recordatorios?|reminders?|rutinas?|routines?|programar|schedule)\b/u,
    names: /phoenix_(?:task|watch|wake|routine)_/u, preferred: [] },
  { words: /\b(?:red local|local network|router|wifi|wi-fi|dispositivos?|devices?)\b/u, names: /network|router|device/u, preferred: [] },
  { words: /\b(?:buscar en internet|busca en internet|navegar en internet|navegar por internet|browse the internet|web search|search the web|investigar en internet)\b/u, names: /web_search|search_web/u, preferred: ['web_search'] },
  { words: /\b(?:noticias|titulares|news|headlines|leer pagina|read page|web_fetch)\b/u, names: /web_search|search_web|web_fetch|browser.*(?:navigate|read_page)/u, preferred: ['web_search', 'web_fetch'] },
]

/** Rank only the caller's already visible catalog. Exact matches win;
 * Spanish capability aliases help tiny models discover native English names.
 * The matcher is a presentation hint, not permission or automatic execution.
 */
function rankLocalDiscovery<T extends { name: string; description: string }>(definitions: readonly T[], rawQuery: string): T[] {
  const query = localDiscoveryText(rawQuery).trim()
  if (query === '') return [...definitions]
  const words = [...new Set(query.match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])]
    .filter(word => !/^(?:que|como|para|con|del|las|los|una|the|and|for|use|puedes|quiero|phoenix)$/u.test(word))
  const intent = operationQuery(query)
  const domains = LOCAL_DISCOVERY_DOMAINS.filter(domain => domain.words.test(query))
  return definitions.map((definition, index) => {
    const name = localDiscoveryText(definition.name)
    const desc = localDiscoveryText(definition.description)
    const nameWords = name.split(/[^\p{L}\p{N}]+/u)
    let score = query === name ? 100_000 : operationMatch(name, intent)
    if (localPythonExecutionIntent(rawQuery) && /^(?:pwsh|bash)$/u.test(name)) score += name === 'pwsh' ? 9000 : 8000
    if (/\b(?:models?|modelos?|backend|default|status|instalados?|motor|generador)\b/u.test(query)) {
      if (name === 'local_image_status' && /image|imagen|qwen|iamage|iamgen/u.test(query)) score += 9000
      if (name === 'local_video_status' && /video|minimax|hailuo/u.test(query)) score += 9000
    }
    if (name.length >= 3 && words.includes(name)) score += 5_000
    for (const word of words) {
      if (nameWords.includes(word)) score += 200
      else if (name.includes(word)) score += 60
      else if (desc.includes(word)) score += 8
    }
    for (const domain of domains) {
      if (domain.names.test(name)) score += 300
      const preference = domain.preferred.indexOf(definition.name)
      if (preference >= 0) score += 500 - preference * 50
    }
    return { definition, index, score }
  }).filter(entry => entry.score > 0)
    .sort((a,b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.definition)
}

/** Game artwork is a component of the requested game, not a separate image-only task.
 * Offer the authorized native renderer only for explicit production with a visual asset requirement. */
function localGameArtworkIntent(query: string): boolean {
  const production = new RegExp(
    String.raw`^(?:por favor[,\s]+|please\s+)?(?:quiero que\s+)?(?:crea|crear|haz|hazme|construye|desarrolla|genera|arregla|repara|corrige|`
    + String.raw`mejora|create|build|make|fix|develop|repair|improve)\s+`, 'u',
  )
  const game = /\b(?:videojuego|juego|game|demo\s+jugable|playable\s+demo)\b/u
  const artwork = new RegExp(
    String.raw`\b(?:sprites?|spritesheets?|tilesets?|pixel[ -]art|arte|graficos|escenografia|personajes|parallax|`
    + String.raw`character sprites|backgrounds|artwork|visual assets)\b`, 'u',
  )
  const excluded = new RegExp(
    String.raw`\b(?:sin|without|no)\s+(?:(?:usar|uses?|generar|generes|generate|use)\s+)?`
    + String.raw`(?:imagenes|images|arte|artwork|sprites?|graficos|graphics)\b|`
    + String.raw`\b(?:solo|solamente|only)\s+(?:codigo|code|geometria|geometry|explica|explain)\b`, 'u',
  )
  return production.test(query.trimStart()) && game.test(query.slice(0, 150)) && artwork.test(query)
    && !excluded.test(query) && !negatedMediaRequest(query)
}

/** A Python calculation is local execution, not blanket permission for network or shell actions. */
function localPythonExecutionIntent(text: string): boolean {
  const q = localDiscoveryText(text)
  if (!/\bpython\b/u.test(q)) return false
  if (/\b(?:no|nunca|sin|never|without|do not|don't)\s+(?:(?:usar|uses?|utili[zc]\w*|ejecut\w*|run)\s+)?(?:en\s+)?python\b/u.test(q)) {
    return false
  }
  // Do not treat a ban on internet searches as a ban on the explicitly requested local computation.
  const spanishAction = /\b(?:ejecut\w*|calcul\w*|verific\w*|comprueb\w*|prueb\w*|busc\w*|usa(?:r)?|utili[zc]\w*)\b/u
  const englishAction = /\b(?:run|compute|calculate|verify|test|use)\b/u
  return q.split(/[,.!?;\r\n]+|\b(?:pero|but)\b/u)
    .some(clause => /\bpython\b/u.test(clause) && (spanishAction.test(clause) || englishAction.test(clause))
      && !/^\s*(?:no|nunca|sin|never|without|do not|don't)\b/u.test(clause))
}

/** Opening an installed GUI application is distinct from reading a document or running a shell command. */
function installedAppInitialCapabilities(text: string, query: string): readonly string[] | undefined {
  const task = query.trimStart().replace(/^[¿¡]+\s*/u, '')
    .replace(/^(?:(?:por favor,?|please|puedes|podrias|me puedes|can you|could you)\s+){0,3}/u, '')
  const first = (task.split(/[!?;\r\n]+|\.(?=\s|$)/u, 1)[0] ?? '').trim()
  const known = '(?:calculadora|calculator|bloc de notas|notepad|paint|blender|godot|excel|word|powerpoint|onenote)'
  const appObject = '(?:(?:la|el|una|un|the)\\s+)?(?:(?:aplicacion|programa|app)\\b|'+known+'\\b)'
  const explicitApp = new RegExp('^(?:abre|abrir|inicia|open|launch|start)\\s+'+appObject, 'u')
  const deny = new RegExp('^(?:no|nunca|never|do not|don\'t)\\s+(?:abras?|abres|inicies|open|launch|start)\\s+'+appObject, 'u')
  if (deny.test(first)) return []
  const installed = new RegExp('^(?:tengo instalad[oa]|esta instalad[oa]|do i have|is there)\\s+'+appObject, 'u')
  if (installed.test(first)) return ['system_app_search']
  if (!explicitApp.test(first)) return undefined
  // A filename/path/URL or document task still belongs to its own native workflow.
  const originalFirst = text.split(/[!?;\r\n]+|\.(?=\s|$)/u, 1)[0] ?? ''
  if (originalFirst.includes('/') || originalFirst.includes('\\')
    || /\b(?:archivo|file|documento|document|adjunto|attachment)\b/iu.test(originalFirst)
    || /\.(?:txt|docx?|xlsx?|pptx?|pdf|exe|lnk|msi)\b/iu.test(originalFirst)) return undefined
  // Bare app names must be complete. Longer arbitrary names require the explicit app noun above.
  const bare = new RegExp('^(?:abre|abrir|inicia|open|launch|start)\\s+(?:(?:la|el|the)\\s+)?'+known+'(?:\\s+(?:en|on)\\s+(?:windows|bestia|mi pc|my pc|mi computadora))?$', 'u')
  const explicitName = new RegExp(
    String.raw`^(?:abre|abrir|inicia|open|launch|start)\s+(?:(?:la|el|una|un|the)\s+)?`
      + String.raw`(?:aplicacion|programa|app)\s+[\p{L}\p{N} ._-]{2,80}$`, 'u',
  )
  if (!bare.test(first) && !explicitName.test(first)) return undefined
  return ['system_app_search', 'computer']
}

/** Route explicit connected-document reads before ordinary public navigation; no permission grant. */
function googleWorkspaceReadCapabilities(query: string): readonly string[] | undefined {
  // Dedicated read-only Google document tools outrank generic web/path tools.
  // Offering a schema is only discovery; broker OAuth and scoped restrictions still govern execution.
  const googleClause = query.split(/[!?;\r\n]+|\.(?=\s|$)/u, 1)[0] ?? ''
  const positiveGoogle = googleClause.split(/\b(?:sin|without|no|nunca|never|do not|don't)\b/u, 1)[0] ?? ''
  // Explicitly requested NEW documents use the typed native compositor.
  // The tool's private creation review is still mandatory; discovery grants nothing.
  const explicitDocsCreate = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|puedes\s+|podrias\s+|can you\s+|quiero que\s+)){0,2}`
    + String.raw`(?:crea\w*|genera\w*|hazme|create|generate|make)\b`, 'u')
  if (explicitDocsCreate.test(positiveGoogle.trimStart()) && /\bgoogle docs\b/u.test(positiveGoogle)
    && /\b(?:documento\w*|informe\w*|reporte\w*|propuesta\w*|carta\w*|report\w*|document\w*|proposal\w*|letter\w*)\b/u.test(positiveGoogle)
    && !/\b(?:copia|copy|existente|existing)\b|https:\/\/docs\.google\.com\/document\/d\//u.test(positiveGoogle)) {
    const denyRemote = new RegExp(
      String.raw`\b(?:sin|no|nunca|without|never|do not|don't)\b[^.!?]{0,55}`
      + String.raw`\b(?:internet|online|web|nube|cloud|conectores|connectors)\b`, 'u')
    const denyCreate = /\b(?:no|nunca|never|do not|don't)\s+(?:cre\w*|gener\w*|create|generate|make)\b/u
    if (denyRemote.test(query) || denyCreate.test(query)) return []
    return ['google_docs_create_styled', 'connector_list']
  }
  // Copy-first writes are a separate, explicit opt-in workflow. Discovering
  // this schema does not grant permission to create or edit a cloud document.
  const explicitCopyAppend = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|puedes\s+|podrias\s+|can you\s+|quiero que\s+)){0,2}`
    + String.raw`(?:agrega\w*|anade\w*|anexa\w*|inserta\w*|append|add|insert)\b`, 'u')
  const docsCopy = /\b(?:copia|copy)\b/u.test(positiveGoogle)
    && /\bgoogle docs\b|https:\/\/docs\.google\.com\/document\/d\//u.test(positiveGoogle)
  if (explicitCopyAppend.test(positiveGoogle.trimStart()) && docsCopy) {
    const offline = new RegExp(
      String.raw`\b(?:sin|no|nunca|without|never|do not|don't)\b[^.!?]{0,55}`
      + String.raw`\b(?:internet|online|web|nube|cloud|conectores|connectors)\b`, 'u')
    const deniedWrite = new RegExp(
      String.raw`\b(?:no|nunca|never|do not|don't)\s+(?:agreg\w*|anad\w*|anex\w*|insert\w*|append|add|cre\w*|create)\b`
      + String.raw`[^.!?]{0,45}\b(?:copia|copy|nada|anything|texto|text)\b`, 'u')
    if (offline.test(query) || deniedWrite.test(query)) return []
    return ['google_docs_copy_append', 'google_docs_read', 'google_drive_search', 'connector_list']
  }
  const googleReader = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|puedes\s+|podrias\s+|can you\s+|quiero que\s+))?`
    + String.raw`(?:lee\w*|abre\w*|revisa\w*|verifica\w*|consulta\w*|muestra\w*|lista\w*|resume\w*|read|open|check|show|list|summarize)\b`,
    'u',
  )
  if (googleReader.test(positiveGoogle.trimStart())) {
    const docs = /\bgoogle docs\b|https:\/\/docs\.google\.com\/document\/d\//u.test(positiveGoogle)
    const sheets = /\bgoogle sheets\b|https:\/\/docs\.google\.com\/spreadsheets\/d\//u.test(positiveGoogle)
    const slides = /\bgoogle slides\b|https:\/\/docs\.google\.com\/presentation\/d\//u.test(positiveGoogle)
    const denyRemote =
      /\b(?:sin|no|nunca|without|never|do not|don't)\b[^.!?]{0,55}\b(?:internet|online|web|nube|cloud|conectores|connectors)\b/u
    if (docs || sheets || slides) {
      if (denyRemote.test(googleClause)) return []
      const readers: string[] = []
      if (docs) readers.push('google_docs_read')
      if (sheets) readers.push('google_sheets_metadata', 'google_sheets_read_range')
      if (slides) readers.push('google_slides_metadata', 'google_slides_read_page')
      return [...readers, 'google_drive_search', 'connector_list']
    }
  }
  return undefined
}

/** High-confidence personal workflows. The caller still filters by the visible
 * authorized catalog; offering a schema never approves a write or connector action. */
function personalAssistantInitialCapabilities(text: string, query: string): readonly string[] | undefined {
  // Own PHOENIX browser presence is read-only; never inspect unrelated browser history.
  const presenceQuery=query.trimStart().replace(/^[¿¡]+\s*/u,'')
  if(!/^(?:no|nunca|never|do not|don't)\b/u.test(presenceQuery)
    && /\b(?:cuantas?|cuantos?|cuenta|count|how many|revisa|verifica)\b/u.test(presenceQuery)
    && /\b(?:ventanas?|pestanas?|tabs?|windows?)\b/u.test(presenceQuery)
    && /\bphoenix\b/u.test(presenceQuery))return ['phoenix_desktop_presence']

  const nativeGoogle = googleWorkspaceReadCapabilities(query)
  if (nativeGoogle !== undefined) return nativeGoogle

  const app = installedAppInitialCapabilities(text, query)
  if (app !== undefined) return app
  const reminder=query.replace(/^[¿¡]+\s*/u,'').replace(/^(?:(?:por favor,?|please|puedes|podrias|can you|could you)\s+){0,3}/u,'')
  if(/^(?:no|nunca|never|do not|don't)\s+(?:me\s+)?(?:recuerd\w*|record\w*|remind)\b/u.test(reminder))return []
  const reminderRequest=/^(?:recuerdame|recordarme|me recuerdas|remind me)\b/u.test(reminder)
    ||/^(?:ponme un recordatorio|crea un recordatorio|programa un recordatorio|schedule a reminder)\b/u.test(reminder)
  const conditionalReminder=reminderRequest&&/\b(?:cuando|en cuanto|si|whenever|when|if|as soon as)\b/u.test(reminder)
    && !/\b(?:cuando (?:sean|sea|den) (?:las|la)|when (?:it is|it's) \d)\b/u.test(reminder)
  if(reminderRequest&&!conditionalReminder)return ['phoenix_reminder_create']
  // A prohibition is a constraint, not a request to open the mailbox.
  // Preserve a positive earlier reference (e.g. review mail, but do not send).
  const excludedMail = new RegExp(
    String.raw`\b(?:sin|without|no|nunca|never|do not|don't)\s+(?:(?:envi\w*|mand\w*|revis\w*|le[ae]\w*|busc\w*|consult\w*|usar|uses?|send\w*|read\w*|check\w*|search\w*)\s+)?`
    + String.raw`(?:(?:mi|mis|el|los|la|las|my|the|ningun(?:a)?|any)\s+)?(?:gmail|correos?|emails?|mail|buzon|inbox)\b`, 'gu',
  )
  const mail = /\b(?:gmail|correo|correos|email|mail|buzon|inbox)\b/u.test(query.replace(excludedMail, ''))
  const calendar = /\b(?:calendario|agenda|calendar|appointments|citas)\b/u.test(query)
  const drive = /\b(?:google drive|mi drive|my drive)\b/u.test(query)
  const contacts = /\b(?:contacto[s]?|contacts?|libreta de direcciones|address book)\b/u.test(query)
  const file = /\b(?:archivos?|ficheros?|files?|carpetas?|folders?|directorios?|documentos?|documents?)\b/u.test(query)
  const photo = /\b(?:foto[s]?|fotografia[s]?|photo[s]?|imagen(?:es)?|image[s]?)\b/u.test(query)
  const officeTerm = new RegExp(
    String.raw`\b(?:excel|xlsx|word|docx|powerpoint|pptx|pdf|onedrive|onenote|notepad|`
    + String.raw`hoja de calculo|spreadsheet|diapositivas|presentacion)\b`, 'u',
  )
  const firstClause = query.split(/[!?;\r\n]+|\.(?=\s|$)/u, 1)[0] ?? ''
  const office = officeTerm.test(firstClause) || /\.one\b/u.test(firstClause)
  if (!mail && !calendar && !drive && !contacts && !file && !photo && !office)
    return conditionalReminder?['phoenix_watch_create']:undefined
  const instructional = new RegExp(
    String.raw`^(?:por favor[\s,]+|please\s+)?(?:explica\w*|ensena\w*|show me how|explain|`
    + String.raw`como (?:puedo|se|hago)|how (?:can|do|to))\b`, 'u',
  )
  const negated = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|quiero que\s+|te pido que\s+))?(?:no|nunca|never|do not|don't)\s+`
    + String.raw`(?:me\s+)?(?:rev\w*|verific\w*|busc\w*|localiz\w*|encuentr\w*|cre\w*|hag\w*|gener\w*|elabor\w*|prepar\w*|abr\w*|le[ae]\w*|`
    + String.raw`read|search|find|create|open|check|envi\w*|mand\w*|avis\w*|notific\w*|respond\w*|notify|reply|send|edit\w*|modif\w*|actualiz\w*|cambi\w*|corrig\w*|update|modify)\b`, 'u',
  )
  if (instructional.test(query.trimStart()) || negated.test(query.trimStart())) return []
  const createOffice = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|quiero que\s+|puedes\s+|podrias\s+|can you\s+))?`
    + String.raw`(?:crea\w*|gener\w*|haz\w*|elabora\w*|prepara\w*|escribe\w*|create|make|generate|write)\b`, 'u',
  )
  const connectedOffice = /\b(?:google docs|google sheets|google slides|onedrive|sharepoint|onenote)\b/u.test(query)
  const advancedResearch = /\b(?:cientific\w*|tesis|monografia|investigacion|informe academico|academic research)\b/u.test(query)
  // A prohibition on cloud access is a constraint, not a request for cloud tools.
  // Preserve explicit positive cloud destinations in other clauses.
  const cloudMention = /\b(?:onedrive|sharepoint|google docs|google sheets|google slides|cloud|nube)\b|https?:\/\//u
  const positiveCloud = query.split(/[!?;\r\n]+|\.(?=\s|$)/u).some(clause =>
    cloudMention.test(clause.split(/\b(?:sin|without|no|nunca|never|do not|don't)\b/u, 1)[0] ?? ''))
  const localOneNote = /\bonenote\b|\.one\b/u.test(firstClause) && !positiveCloud
  const attachedOneNote = /\b(?:adjunt[oa]s?|attached|attachment)\b/u.test(firstClause)
  const newOneNotePage = /\b(?:paginas?|notas?|pages?|notes?)\b/u.test(firstClause)
  const appendOneNote = new RegExp(
    String.raw`^(?:(?:por favor[\s,]+|please\s+|quiero que\s+|puedes\s+|podrias\s+|can you\s+))?`
    + String.raw`(?:agreg\w*|anad\w*|insert\w*|incorpor\w*|append|add|insert)\b`, 'u',
  )
  if (localOneNote && attachedOneNote && newOneNotePage && (appendOneNote.test(firstClause.trimStart())
    || (createOffice.test(firstClause.trimStart()) && /\b(?:en|in|into|dentro de)\b/u.test(firstClause)))) {
    return ['phoenix_onenote_append_copy', 'fs_status']
  }

  if (localOneNote && createOffice.test(firstClause.trimStart())) return ['phoenix_onenote_create', 'fs_status']
  // The explicit document action outranks incidental words inside its title
  // or requested contents (such as "agenda", "correo" and "revisar").
  if (office && createOffice.test(firstClause.trimStart()) && !connectedOffice && !advancedResearch) {
    return ['phoenix_office_create', 'phoenix_office_read', 'fs_status']
  }
  const inspect = new RegExp(
    String.raw`\b(?:revisa\w*|verific\w*|comprueb\w*|lee\w*|busc\w*|encuentr\w*|localiz\w*|muestra\w*|lista\w*|`
    + String.raw`check|read|search|find|locate|list|show)\b`, 'u',
  )
  const askInventory = /\b(?:dime|que|cuales|tell me|what)\b[^.!?\r\n]{0,90}\b(?:tengo|hay|have|new|pending)\b/u
  const send = /^(?:(?:por favor[\s,]+|please\s+|quiero que\s+))?(?:envi\w*|manda\w*|send)\b/u
  const noSend = /\b(?:no|sin|without|don't|never)\s+(?:lo\s+)?(?:envi\w*|mand\w*|send\w*)\b/u
  const futureMail = /\b(?:cuando|en cuanto|cada vez que|whenever|when|as soon as)\b/u.test(query)
    && /\b(?:lleg\w*|recib\w*|entr\w*|arriv\w*|receiv\w*)\b/u.test(query)
    && /\b(?:avis\w*|notific\w*|recuerd\w*|recordarme|remind|respond\w*|borrador|notify|reply|draft)\b/u.test(query)
  if (mail && futureMail) return ['phoenix_gmail_watch_create', 'phoenix_gmail_watch_status', 'connector_list']
  const watchSubject = /\b(?:avisos?|notificaciones?|vigilancias?|monitoreos?|seguimientos?)\b/u.test(query)
    || /\b(?:watch(?:es)?|monitoring|notifications?)\b/u.test(query)
  const watchStatus = watchSubject
    && /\b(?:estado|activos?|vigentes?|configurados?|status|active|configured)\b/u.test(query)
  if (mail && watchStatus) return ['phoenix_gmail_watch_status']
  const futureFile = /\b(?:cuando|en cuanto|cada vez que|whenever|when|as soon as)\b/u.test(query)
    && (/\b(?:apare[cz]\w*|cre[ae]\w*|cambi\w*|modifi\w*|actuali[zc]\w*|elimin\w*|borr\w*)\b/u.test(query)
      || /\b(?:appear\w*|creat\w*|chang\w*|modif\w*|delet\w*)\b/u.test(query))
    && /\b(?:avis\w*|notific\w*|alert\w*|recuerd\w*|recordarme|remind|notify)\b/u.test(query)
  if (file && futureFile && !drive && !connectedOffice && !/https?:\/\//iu.test(text))
    return ['phoenix_local_file_watch_create', 'phoenix_local_file_watch_status']
  if (file && watchStatus && !drive && !connectedOffice && !/https?:\/\//iu.test(text))
    return ['phoenix_local_file_watch_status']
  if(conditionalReminder)return ['phoenix_watch_create']
  if (mail && /^(?:(?:por favor[\s,]+|please\s+))?(?:respond\w*|contest\w*|reply|answer)\b/u.test(query.trimStart())) {
    return noSend.test(query) || /\b(?:solo (?:un )?borrador|draft only)\b/u.test(query)
      ? ['gmail_read', 'gmail_search', 'connector_list'] : ['gmail_reply', 'gmail_read', 'gmail_search', 'connector_list']
  }
  if (mail && send.test(query.trimStart()) && !noSend.test(query)) {
    return /[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/u.test(text)
      ? ['gmail_send', 'connector_list'] : ['google_contacts_search', 'gmail_send', 'gmail_search']
  }
  if (contacts && (inspect.test(query) || askInventory.test(query))) return ['google_contacts_search', 'connector_list']
  if (mail && (inspect.test(query) || askInventory.test(query))) {
    return ['gmail_search', 'gmail_read', 'connector_list']
  }
  if (calendar && (inspect.test(query) || askInventory.test(query))) {
    return ['google_calendar_list_events', 'connector_list']
  }
  if (drive && inspect.test(query)) return ['google_drive_search', 'connector_list']
  if (office) {
    // Native Office exports are distinct from scientific publishing or
    // connected Google/Microsoft cloud documents; preserve their own routes.
    if (connectedOffice || advancedResearch) return undefined

    const editOffice = new RegExp(
      String.raw`^(?:(?:por favor[\s,]+|please\s+|quiero que\s+|puedes\s+|podrias\s+|can you\s+))?`
      + String.raw`(?:edit\w*|modif\w*|actualiz\w*|cambi\w*|corrig\w*|update|modify)\b`, 'u',
    )
    const attachedOffice = /\b(?:adjunt\w*|attached|uploaded)\b/u.test(firstClause)
    const explicitLocalOffice = !attachedOffice && (new RegExp(
      String.raw`\b(?:carpeta[s]?|folder[s]?|directorio[s]?|downloads|descargas|documentos|documents|`
      + String.raw`escritorio|desktop|local|computadora|computer|workspace)\b`, 'u',
    ).test(firstClause) || /[a-z]:[\\/]|(?:^|\s)\.{0,2}[\\/]\S+/iu.test(text)
      || /[^\s/\\]+\.(?:xlsx|docx|pptx|pdf|csv|txt|md)\b/iu.test(firstClause))
    if (editOffice.test(firstClause.trimStart()) && /\b(?:excel|xlsx|hoja de calculo|spreadsheet)\b/u.test(firstClause)) {
      return explicitLocalOffice ? ['phoenix_office_read_path', 'phoenix_office_edit_path', 'glob', 'fs_status']
        : ['phoenix_office_edit_xlsx', 'phoenix_office_read', 'glob', 'read']
    }
    if (createOffice.test(query.trimStart())) return ['phoenix_office_create', 'phoenix_office_read', 'fs_status']
    if (inspect.test(firstClause) || /\b(?:abre|open)\b/u.test(firstClause)) {
      return explicitLocalOffice ? ['phoenix_office_read_path', 'glob', 'fs_status'] : ['phoenix_office_read', 'glob', 'read']
    }
  }
  // Distinguish personal library retrieval from web image discovery or generation.
  const local = new RegExp(
    String.raw`\b(?:carpeta[s]?|folder[s]?|directorio[s]?|downloads|descargas|documentos|documents|escritorio|`
    + String.raw`desktop|computer|computadora|ordenador|local|que (?:ya )?tengo|on my pc)\b`, 'u',
  )
    .test(query) || /[a-z]:[\\/]|(?:^|\s)\.{0,2}\/\S+/iu.test(text)
  // A local-file request may explicitly reject web access. A negated
  // reference must not suppress the requested local tools. Preserve positive
  // web references elsewhere, and never reinterpret an explicit URL.
  const excludedRemote = new RegExp(
    String.raw`\b(?:no|nunca|sin|never|without|do not|don't|don’t)\s+`
    + String.raw`(?:(?:consult\w*|busc\w*|us\w*|utili[zc]\w*|acced\w*|search\w*|brows\w*|access\w*|use|using|look\w*)\s+)?`
    + String.raw`(?:(?:en|a|on|at|to|for)\s+)?(?:internet|online|la web|the web|web search)\b`, 'gu',
  )
  const remote = /https?:\/\//iu.test(text) || /\b(?:internet|online|la web|the web|web search)\b/u.test(query.replace(excludedRemote, ''))
  if (remote || drive) return undefined
  const find = /\b(?:busc\w*|encuentr\w*|localiz\w*|lista\w*|enumera\w*|find|search|locate|list|enumerate)\b/u
  if (local && photo && find.test(query)) return ['glob', 'read_image', 'fs_status']
  if (local && file && find.test(query)) return ['glob', 'fs_status', 'read']
  // Create ordinary text/data files only. Creative or binary output belongs to
  // its specialized tools. The write tool retains all existing path/approval checks.
  const namedTextFile = /\b[\w-]+\.(?:txt|md|csv|json|yaml|yml|xml|log|ini|tsv|html|css|js|ts|py)\b/iu.test(text)
  const create = /\b(?:crea\w*|hazme|escribe\w*|create|make|write)\b/u
  if (file && namedTextFile && create.test(query)) return ['fs_status', 'write', 'read']
  return undefined
}


/** Balance first visible schemas across separate explicit personal tasks.
 * Never split quoted text, conditional instructions, or external writes.
 * This is discovery only; lower permission checks still run. */
function compoundPersonalCapabilities(query: string): readonly string[] | undefined {
  if (/["“”«»\u0060]|^\s*(?:no|nunca|sin|never|without|do not|don't|explica\w*|explain|como|how)\b/u.test(query)
    || /\b(?:cuando|si llega|cada vez|whenever|when|if)\b/u.test(query)) return undefined
  // oxlint-disable-next-line @stylistic/max-len -- one explicit bilingual action boundary
  const separator = /(?:\s+(?:y|and)\s+(?:(?:despues|then)\s+)?|;\s*|[.!?]\s+(?:(?:ademas|tambien|luego|despues|also|then|next)[,\s]+)?)(?=(?:revisa\w*|verifica\w*|comprueba\w*|busca\w*|encuentra\w*|localiza\w*|lee\w*|crea\w*|hazme|genera\w*|prepara\w*|silenci\w*|mute|unmute|check|find|search|read|create|make)\b)/u
  let clauses = query.split(separator)
  // "Check my mail and my calendar" shares one explicit read verb.
  if (clauses.length === 1) {
    const readVerb = /^(revisa|verifica|comprueba|check|read)\b/u.exec(query)?.[1]
    if (readVerb !== undefined) {
      // oxlint-disable-next-line @stylistic/max-len -- anchored shared read-object boundary
      const coordinated = query.split(/\s+(?:y|and)\s+(?=(?:mi|mis|my)\s+(?:correo|calendario|agenda|contactos?|inbox|calendar|contacts?)\b)/u)
      if (coordinated.length > 1) clauses = [coordinated[0] ?? query, ...coordinated.slice(1).map(part => readVerb + ' ' + part)]
    }
  }
  if (clauses.length < 2 || clauses.length > 4) return undefined
  const groups = clauses.map(clause => localDeviceInitialCapabilities(clause) ?? personalAssistantInitialCapabilities(clause, clause))
  if (groups.some(group => group === undefined || group.length === 0
    || group.some(name => /^(?:gmail_send|gmail_reply|phoenix_gmail_watch_create)$/u.test(name)
      || name==='phoenix_local_file_watch_create'||name==='phoenix_reminder_create'))) return undefined
  const resolved = groups as readonly (readonly string[])[]
  const result: string[] = []
  for (let round = 0; round < 4; round++) {
    for (const group of resolved) {
      const name = group[round]
      if (name !== undefined && !result.includes(name)) result.push(name)
    }
  }
  return result
}


/** Offer only the native scoped local device adapter for an explicit user task. */
function localDeviceInitialCapabilities(query: string): readonly string[] | undefined {
  const task = query.trimStart().replace(/^(?:(?:por favor,?|please|puedes|podrias|me puedes|can you|could you)\s+){0,2}/u, '')
  const action = /^(?:revis\w*|verific\w*|comprueb\w*|muestr\w*|lista\w*|silenci\w*|mute|unmute|check|inspect|show|list|control\w*)\b/u
  if (!action.test(task)) return undefined
  if (/\b(?:bocinas?|altavoces?|speakers?|audio del (?:pc|equipo)|audio de bestia|system audio)\b/u.test(task)
    && !/\b(?:generar|genera|crea|create|generate)\s+(?:musica|audio|music)\b/u.test(task)) return ['phoenix_audio_control']
  if (/\b(?:router|enrutador|red de mi casa|my home network|home router)\b/u.test(task)) return ['phoenix_network_intelligence']
  return undefined
}


/** Standing local initiative or steering of the same work; never infer authorization from a mention. */
function localAutonomyInitialCapabilities(query: string): readonly string[] | undefined {
  const text = query.trimStart().replace(/^(?:(?:por favor,?|please|quiero que|puedes|podrias|can you)\s+){0,3}/u, '')
  const command = text.split(/[!?;\r\n]+|\.(?=\s|$)/u, 1)[0] ?? ''
  const positive = command.split(/\b(?:no|nunca|sin|never|without|do not|don't)\b/u, 1)[0] ?? ''
  // oxlint-disable-next-line @stylistic/max-len -- exact anchored bilingual action vocabulary
  const portfolioAction = /^(?:lista\w*|muestra\w*|crea\w*|agrega\w*|cancela\w*|pausa\w*|reanuda\w*|ajusta\w*|list|show|create|add|cancel|pause|resume|steer)\b/u
  const portfolioTopic = /\b(?:iniciativas? autonomas?|autonomous initiatives?|iniciativas? de finix|finix initiatives?)\b/u
  const namedPortfolioTopic = /\b(?:(?:cartera|portafolio) de (?:trabajo autonomo|autonomia)|autonomous (?:work|initiative) portfolio)\b/u
  if (portfolioAction.test(positive) && (portfolioTopic.test(positive) || namedPortfolioTopic.test(positive))) {
    return ['phoenix_finix_autonomy', 'phoenix_finix_status', 'phoenix_task_list']
  }
  if (!/\b(?:autonomia|autonom[oa]|iniciativa propia|24\s*[/ -]\s*7)\b/u.test(query)) return undefined
  const task=query.trimStart().replace(/^(?:(?:por favor,?|please|quiero que|puedes|podrias|can you)\s+){0,3}/u,'')
  // oxlint-disable-next-line @stylistic/max-len -- explicit anchored bilingual autonomy commands
  if (/^(?:activa\w*|habilita\w*|inicia\w*|trabaja\w*|manten\w*|este\b|ajusta\w*|corrige\w*|reanuda\w*|pausa\w*|start|enable|steer|resume|pause)\b/u.test(task)) {
    return ['phoenix_finix_autonomy','phoenix_finix_status','phoenix_task_list']
  }
  return undefined
}

/** A named local HTML preview is a native workspace operation, not internet navigation. */
function localWebsitePreviewIntent(text: string, query: string): boolean {
  if (!/(?:^|[\s/\\\x60"'(])[\p{L}\p{N}._-]+\.html?\b/iu.test(text)
    || /https?:\/\//iu.test(text)) return false
  const task = query.trimStart().replace(/^(?:(?:por favor,?|please|puedes|podrias|me puedes|can you|could you)\s+){0,2}/u, '')
  const firstClause = task.split(/[!?;\r\n]+|\.(?=\s|$)|\b(?:no|never|do not|don't)\b/u, 1)[0] ?? ''
  if (/\b(?:codigo fuente|source code|raw html)\b/u.test(firstClause)) return false
  const denyFileOpen = new RegExp(
    String.raw`\b(?:no|never|do not|don't)\s+(?:abras?|muestres?|open|show)\s+`
    + String.raw`(?:(?:el|la|the|this|ese|esa)\s+)?(?:visor|vista previa|archivo|file|html)\b`, 'u',
  )
  if (/\b(?:no|never|do not|don't)\s+(?:lo\s+)?(?:previsualices?|preview)\b/u.test(task)
    || /\b(?:no|never|do not|don't)\s+lo\s+(?:abras?|muestres?)\b/u.test(task) || denyFileOpen.test(task)) return false
  if (/^(?:abre|abrir|open|previsualiza|preview|muestra|show)\b/u.test(task)) return true
  return /^(?:revisa|verifica|comprueba|audita|inspect|check|verify|audit)\b/u.test(task)
    && /\b(?:visor|vista previa|preview|legibilidad|agent[\s-]readab(?:le|ility))\b/u.test(task)
}

/** Only explicit temporary numeric/table creation or reuse from this session's own receipts.
 * This selects one already permitted schema; receipts are not proof of live availability. */
function localTemporaryToolIntent(query: string, events: NonNullable<Partial<Agent>['session']>['events']): boolean {
  const clauses = query.split(/[!?;\r\n]+|\.(?=\s|$)/u)
  let recent: readonly string[] | undefined
  const createVerb = '(?:crees|generes|create|generate)'
  const reuseVerb = '(?:uses|ejecutes|reutilices|use|run|reuse)'
  const denied = (verb: string): boolean => new RegExp(
    String.raw`\b(?:no|nunca|never|do not|don't)\s+(?:(?:la|lo)\s+${verb}\b|${verb}\s+`
      + String.raw`(?:it|(?:la|esa|esta|una|the|that|a)\s+(?:herramienta|receta|temporary\s+tool|numeric(?:al)?\s+tool|tool))`
      + String.raw`\b|${verb}(?=\s*(?:[.!?;]|$)))`, 'u',
  ).test(query)
  const createDenied = denied(createVerb), reuseDenied = denied(reuseVerb)
  for (const clause of clauses) {
    const task = clause.trimStart().replace(/^(?:(?:por favor,?|please|ahora|now|quiero que|puedes|can you)\s+){0,3}/u, '')
    const positive = task.split(/\b(?:no|nunca|sin|never|without|do not|don't)\b/u, 1)[0] ?? ''
    const temporary = /\b(?:temporal|temporary|session[- ]local|de esta sesion)\b/u.test(positive)
    const numeric = /^(?:crea|creame|genera|generame|disena)\s+(?:(?:un|una)\s+)?(?:herramienta|receta)\s+numerica\b/u.test(positive)
      || /^(?:create|build|generate|design)\s+(?:(?:a|an)\s+)?(?:temporary\s+)?numeric(?:al)?\s+(?:tool|recipe)\b/u.test(positive)
    const spanishTable = new RegExp(String.raw`^(?:crea|creame|genera|generame|disena)\s+(?:(?:un|una)\s+)?(?:herramienta|receta)\s+`
      + String.raw`(?:tabular\b|de tablas\b|temporal\s+para\s+(?:limpiar|filtrar|ordenar|transformar)\s+tablas\b)`, 'u')
    const table = spanishTable.test(positive)
      || /^(?:create|build|generate|design)\s+(?:(?:a|an)\s+)?(?:temporary\s+)?(?:table|tabular)\s+(?:tool|recipe)\b/u.test(positive)
    if ((numeric || table) && temporary && !createDenied
      && !/\b(?:persistente|persistent|permanente|permanent)\b/u.test(positive)) return true
    if (reuseDenied || !/^(?:usa|utiliza|ejecuta|reutiliza|use|run|reuse)\b/u.test(positive)) continue
    recent ??= recentSessionNumericTools(events)
    if (recent.length === 0) continue
    const same = new RegExp(String.raw`\b(?:esa misma|esta misma|la misma|that same|the same)\s+`
      + String.raw`(?:herramienta temporal|temporary tool|temporary numeric(?:al)? tool)\b`, 'u')
    if (same.test(positive)) return true
    const tokens: readonly string[] = positive.match(/[a-z][a-z0-9_-]{0,47}/gu) ?? []
    if (recent.some(id => tokens.includes(id))) return true
  }
  return false
}

/** Pick high-confidence native starting points; never run it here. */
function localInitialCapability(text: string, events: NonNullable<Partial<Agent>['session']>['events'] = [],
  canvasRevision?: CanvasRevisionContext): readonly string[] {
  const query = localDiscoveryText(text)
  const autonomy = localAutonomyInitialCapabilities(query)
  if (autonomy !== undefined) return autonomy
  if (localTemporaryToolIntent(query, events)) return ['phoenix_tool_factory']
  if (localWebsitePreviewIntent(text, query)) return ['phoenix_website_preview']
  if (interactiveMiniAppIntent(text) || canvasRevision !== undefined && contextualCanvasRevisionIntent(canvasRevision)) return ['phoenix_canvas']
  const personal = compoundPersonalCapabilities(query) ?? localDeviceInitialCapabilities(query)
    ?? personalAssistantInitialCapabilities(text, query)
  if (personal !== undefined) return personal
  const result: string[] = [...environmentStartingTools(text)]
  if (localPythonExecutionIntent(text)) result.push('pwsh', 'bash')
  // Explicit Live Delivery activation offers only the native lifecycle and Goal entry.
  // Ordinary mentions, questions and negations never seed a persistent mission.
  // oxlint-disable-next-line @stylistic/max-len -- one anchored bilingual activation pattern
  if (/^(?:(?:por favor[,\s]+|please\s+))?(?:activa|habilita|inicia|usa|start|activate|enable|use)\s+(?:(?:la|el|the)\s+)?(?:entrega en vivo|live delivery)\b/u.test(query.trimStart())) {
    result.push('create_goal', 'ld_begin', 'ld_status')
  }
  // Explicit game production/repair is a native workflow, not a request for a
  // description of capabilities. Seed only authorized schemas, never execute
  // anything or choose an engine here. A known skill can be loaded directly.
  const gameRequest = new RegExp(
    String.raw`^(?:por favor[,\s]+|please\s+)?(?:quiero que\s+)?(?:crea|crear|haz|hazme|construye|desarrolla|genera|arregla|repara|corrige|`
    + String.raw`mejora|create|build|make|fix|develop|repair|improve)\s+`
    + String.raw`(?:(?:me|un|una|el|la|este|esta|mi|nuestro|nuestra|an?|the|this|my|original|nuevo|nueva|new|`
    + String.raw`pequeno|pequena|breve|small|short|playable)\s+){0,4}`
    + String.raw`(?:videojuego|juego|demo\s+jugable|playable\s+demo|game|`
    + String.raw`demo\s+(?:rapida\s+)?(?:de\s+)?(?:juego|videojuego|plataformas|godot|nes|snes|sega|playstation)|`
    + String.raw`demo\s+(?:rapida\s+)?(?:de\s+)?[^.!?\r\n]{1,60}\btipo\s+(?:nes|snes|sega|playstation))\b`, 'u',
  ).test(query.trimStart())
  const nativeShell = /\b(?:godot|gda|motor nativo)\b/u.test(query)
    && !/\b(?:no|nunca|sin usar|never|without|do not)\s+(?:uses?\s+|utilices?\s+|use\s+)?(?:powershell|pwsh)\b/u.test(query)
  if (localGameArtworkIntent(query)) {
    // The renderer is one component of the game; retain skill and publisher.
    result.push('skill', NATIVE_IMAGE_GENERATION_TOOL, 'phoenix_game')
    // Filtering precedes the three-schema cap; retain a fallback when the renderer is absent.
    result.push(nativeShell ? 'pwsh' : 'write')
  } else if (gameRequest) {
    result.push('skill', 'phoenix_game')
    if (nativeShell) result.push('pwsh')
    else result.push('write')
  }
  // Offer read-only metadata before discovery for a concrete file. Authorization
  // and path checks still run on dispatch; never preselect shell or file content.
  const localFile = /(?:[\w-]+\.[a-z0-9]{1,12}\b|[a-z]:[\\/]|(?:^|\s)\.{0,2}\/\S+)/iu
  if (localFile.test(text) && !/https?:\/\//iu.test(text)
    && /\b(?:guarda|guardar|save|write|escribe)\b/u.test(query)
    && /\b(?:sin sobrescribir|without overwriting|no sobrescribas|do not overwrite)\b/u.test(query)) {
    result.push('fs_status', 'write', 'read')
  }
  if (localFile.test(text) && !/https?:\/\//iu.test(text)
    && /\b(?:existe|existen|tamano|pesa|peso|bytes|exists?|size|metadata|metadatos)\b/u.test(query)) result.push('fs_status')
  if (/\b(?:computer|escritorio|skydive|skidive|desktop live|captura de ventana)\b/u.test(query)
    && /\b(?:usa|abre|captura\w*|muestra|localiza\w*|controla|escribe|clic|use|open|click|screenshot)\b/u.test(query)) {
    result.push('computer')
  }
  if (/\b(?:navegador|browser|minibrowser|https?:\/\/)/u.test(query)
    && /\b(?:abre|abrir|visita|navega|open|visit|browse)\b/u.test(query)) {
    result.push(PUBLIC_BROWSER_NAVIGATE, READ_BROWSER_TAB)
  }

  if (/\b(?:movil|celular|telefono|android|apk|tailscale|mobile|phone)\b/u.test(query)
    && /\b(?:conecta\w*|vincula\w*|configura\w*|instala\w*|descarga\w*|pair\w*|connect\w*|setup|download|qr)\b/u.test(query)) result.push('phoenix_mobile_setup')
  if (/\b(?:pagina web|sitio web|website|landing page)\b/u.test(query)
    && /\b(?:crea|haz|disena|create|build)\b/u.test(query)) result.push('phoenix_canvas', 'phoenix_website_preview')
  // Compound tasks must not collapse to a capability overview merely because
  // one item asks what tools exist. Reserve web entry points for real reading.
  if (new RegExp(
    String.raw`\b(?:navega(?:r)?|entra(?:r)?|abre|abrir|visita(?:r)?|consulta(?:r)?|busca(?:r)?|investiga(?:r)?|` +
    String.raw`recupera(?:r)?|navigate|open|visit|search|research|retrieve)\b`,
    'u',
  ).test(query)
    && /\b(?:noticias|titulares|news|headlines|resumen|resume|summari[sz]e|pagina web|sitio web|website|internet)\b/u.test(query)) {
    result.push(...(/https?:\/\//u.test(query) ? ['web_fetch', 'web_search'] : ['web_search', 'web_fetch']))
  }
  if (!environmentProbeDenied(text) && /\b(?:hardware|cpu|gpu|ram|procesos?|processes|recursos del sistema)\b/u.test(query)) {
    result.push(HOST_ENVIRONMENT_TOOL)
  }
  if (/\b(?:que|cuales|what|which)\b/u.test(query)
    && /\b(?:phoenix|herramientas?|capacidades?|tools|capabilities)\b/u.test(query)
    && /\b(?:puedes|puede|tienes|usar|can|available|have)\b/u.test(query)) result.push('system_runtime_inspect')
  if (/\b(?:(?:continua|sigue|retoma)(?: con)? lo de ayer|(?:continue|resume) (?:from )?where we left off)\b/u.test(query)) {
    result.push('session_search', 'memory_search')
  }
  const matched = LOCAL_DISCOVERY_DOMAINS.filter(domain => domain.words.test(query) && domain.preferred.length > 0)
  const [first] = matched
  if (/\b(?:powershell|pwsh)\b/u.test(query)
    && /\b(?:ejecuta|usa|calcula|obten|verifica|comprueba|execute|run|use|compute|calculate|verify)\b/u.test(query)
    && !/\b(?:no|nunca|evita|sin usar|do not|never|without)\b/u.test(query)) {
    result.push('pwsh')
    if (/\b(?:lee|leer|read)\b/u.test(query) && !/https?:\/\//u.test(query)) result.push('read')
  }
  if (/\b(?:3d|glb|gltf|tridimensional)\b/u.test(query)
    && /\b(?:crea|crear|haz|modela|disena|construye|anima|create|make|build|animate|design)\b/u.test(query)
    && !/\b(?:no 3d|sin 3d|juego|game|mapa|map|grafico|chart)\b/u.test(query)) {
    result.push(/\b(?:blockout|boceto|prototipo|preview)\b/u.test(query) ? 'phoenix_3d' : 'phoenix_studio3d')
  }
  // A specific local file can be read without enumerating the directory.
  // Only offer the schema. Normal path, scope and dispatch checks still apply.
  const explicitRead = /^(?:por favor,?\s+|please\s+)?(?:lee|leeme|read|inspect|inspecciona)\s/u.test(query.trimStart())
    && /(?:\b(?:archivo|fichero|file)\b|[\w-]+\.[a-z0-9]{1,12}\b)/u.test(query)
  // Analysis of a named local document needs the reader, not connector discovery.
  const documentAnalysis = /(?:^|\s)(?:revisar?|analizar?|resume|resumir|examina|review|analy[sz]e|summarize|examine)\s/u.test(query)
    && /(?:[a-z]:[\\/]|(?:^|[\s"'])(?:\.{0,2}\/|~\/))[^?\r\n]*\.[a-z0-9]{1,12}\b/u.test(query)
    && !/\b(?:no|nunca|sin|never|without|don't)\s+(?:lo\s+)?(?:rev\w*|anal\w*|le[ae]\w*|abr\w*|read|open|inspect|exam\w*)\b/u.test(query)
  if (!/\w+:\/\//u.test(query) && (explicitRead || documentAnalysis)) {
    result.push('read')
    if (/\b(?:cuantas veces|ocurrencias|coincidencias|how many times|occurrences|matches)\b/u.test(query)) result.push('grep')
  }
  // A file topic alone does not imply a request to enumerate local paths.
  // Keep glob discoverable through tool_search even when it is not seeded.
  const fileAction = /\b(?:busca|encuentra|lista|enumera|muestra|localiza|explora|revisa|find|search|list|locate|scan|show|enumerate)\b/u
  if (result.length === 0 && matched.length === 1 && first !== undefined
    && (first.preferred[0] !== 'glob' || fileAction.test(query))) result.push(...first.preferred.slice(0, 1))
  return [...new Set(result)]
}

/** Whether the current human explicitly requests a generated image, rather
 * than a graph, table, retrieval or report. This is presentation, not permission.
 */
function localExplicitImageIntent(text: string): boolean {
  const scoped = scopedMediaExclusions(localDiscoveryText(text), 'image')
  if (scoped.forbidden) return false
  const query = scoped.query
  const request = query.trimStart().replace(/^\[finix team\]\s*/u, '')
  if (negatedMediaRequest(query)) return false
  if (localGameArtworkIntent(request)) return true
  // Spanish follow-ups commonly put the object before an imperative pronoun:
  // "y una imagen, créala". Require an adjacent explicit creation verb.
  const objectFirst = new RegExp(
    String.raw`^(?:y\s+)?(?:una|la|otra|esta|esa)\s+(?:imagen|foto|ilustracion|caricatura|portada)\s*[,;:]?\s+`
    + String.raw`(?:creala|generala|hazla|dibujala|disenala|renderizala)\b`, 'u',
  )
  if (objectFirst.test(request)) return true
  // A pasted production brief is an image request even without an imperative.
  const visualBrief = /^(?:character (?:model sheet|turnaround(?: sheet)?)|ficha visual del personaje)\s+(?:turnaround\s+)?(?:of|for|de)\b/u
  if (visualBrief.test(request)) return true
  // A follow-up may specify the intended renderer rather than repeat the prompt.
  const namedRetry = new RegExp(
    String.raw`^(?:por favor[\s,]+)?(?:reintenta|repite|prueba|intenta|vuelve a intentar|retry)\s+(?:de nuevo\s+)?`
    + String.raw`(?:(?:haciendolo|hazlo|generar\s+la\s+(?:ficha|hoja)\b[^.!?]{0,100})\s+)?`
    + String.raw`(?:con|en|using|with)\s+qwen[\s-]+(?:image|imagen)\b`, 'u',
  )
  if (namedRetry.test(request)) return true
  const buildsWeb = /\b(?:crea|crear|creara|crera|haz|disena|construye|create|build|design|make)\b/u
  const webPage = /\b(?:pagina web|sitio web|website|webpage|landing page)\b/u
  const withImages = /\b(?:con|with)\s+(?:imagenes|fotos|ilustraciones|images|photos|illustrations)\b/u
  const forbidsImages = /\b(?:sin|without|no)\s+(?:imagenes|fotos|images|photos)\b/u
  if (buildsWeb.test(query) && webPage.test(query) && withImages.test(query) && !forbidsImages.test(query)
    && !/\b(?:no|not|never)\s+(?:crea|crees|hagas|create|build|generate)\b/u.test(query)) return true
  return new RegExp(
    String.raw`\b(?:genera(?:r|me)?|crea(?:r|me)?|disena(?:r|me)?|dibuja(?:r|me)?|haz(?:me)?|has|hacer(?:me|nos)?|hagas|edita(?:r|me)?|retoca(?:r|me)?|generate|create|draw|edit|retouch|` +
    String.raw`design|make)\s+(?:(?:solo|solamente|unicamente|ahora|only|now)\s+){0,2}(?:(?:una?|uma|la|las|los|esta|esa|mi|algunas?|a|an|the|this|that|some|\d+)\s+)?(?:imagen(?:es)?|imgane|imgaen|iamgen|foto(?:s)?|` +
    String.raw`fotografia(?:s)?|ilustracion(?:es)?|caricatura(?:s)?|retrato(?:s)?|logo|banner|poster|portada|image(?:s)?|photo(?:s)?|picture(?:s)?|` +
    String.raw`illustration(?:s)?|cover)\b`,
    'u',
  ).test(query)
    && !/\b(?:no|not|never|sin)\s+(?:genera(?:r|s)?|crea(?:r|s)?|hagas|edita(?:r|s)?|generate|create|edit)\b/u.test(query)
}

// A visual correction can follow a rejected plan. Only carry discovery across
// the immediate human boundary, never saved arguments or permission to execute.
function followsVideoPlan(agent: Agent, query: string, id: UserMessage['id']): boolean {
  if (videoNegatedRequest(query) || localExplicitImageIntent(query)
    || /\b(?:imagen|foto|image|photo|3d|juego|game|correo|email|solo texto|solo explica)\b/u.test(query)
    || !/\b(?:hazlo|haslo|cambialo|corrigelo|make it|ponle|quitale)\b/u.test(query)
    || !/\b(?:color|cabello|pelo|ropa|estilo|caricatura|cartoon|anime|hair|style|personaje|camisa|sombrero)\b/u.test(query)) return false
  const events = agent.session.events
  let attempted = false
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (event?.type === 'tool/call') {
      if (event.data.name === NATIVE_IMAGE_GENERATION_TOOL) return false
      if (event.data.name === LOCAL_VIDEO_TOOL) attempted = true
    }
    if (event?.type !== 'user/message' || event.data.source.kind !== 'user' || event.data.id === id) continue
    const prior = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
    return attempted && localVideoIntent(prior)
  }
  return false
}

/** Resolve a short retry only from recent human turns in the exact agent session. */
function localImageRetryContext(agent: Agent, text: string, id: UserMessage['id']): string | undefined {
  const normalize = (value: string) => localDiscoveryText(value).trim().replace(/^\[finix team\]\s*/u, '')
  const retry = new RegExp(
    String.raw`^(?:(?:prueba|intenta|hazlo|haslo)\s+de\s+nuevo|reintenta(?:lo)?|repitelo|`
    + String.raw`(?:hazlo|haslo)\s+con\s+otro\s+que\s+no\s+sea\s+canva(?:s)?)(?:\s+por favor)?[.!?]*$`, 'u',
  )
  const diagnosis = /^(?:que (?:es lo que )?falla|por que (?:no |se )?(?:funciona|falla|genero)|como (?:lo )?arreg(?:l|al)\w*)\b/u
  if (!retry.test(normalize(text))) return undefined
  const events = agent.session?.events ?? []
  let humans = 0
  for (let i = events.length - 1; i >= Math.max(0, events.length - 16384) && humans < 5; i--) {
    const event = events[i]
    if (event?.type !== 'user/message' || event.data.source.kind !== 'user' || event.data.id === id) continue
    humans++
    const prior = event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
    const prompt = normalize(prior)
    if (retry.test(prompt) || diagnosis.test(prompt)) continue
    if (localVideoIntent(prior)) return undefined
    return localExplicitImageIntent(prior) ? prior : undefined
  }
  return undefined
}

const PUBLIC_WEB_SEARCH = 'web_search'
const PUBLIC_WEB_FETCH = 'web_fetch'
const READ_BROWSER_TAB = 'mcp__phoenix_browser__read_page'

interface PublicNavigation {
  readonly url?: string
  readonly reading?: true
  phase: 'start' | 'address-found' | 'read' | 'settled'
}

function verifiedPublicTab(result: ToolResult, url?: string): boolean {
  const block = result.content[0]
  if (result.isError || !url || block?.type !== 'text') return false
  try {
    const receipt = JSON.parse(block.text) as Record<string, unknown>
    return receipt.status === 'verified' && receipt.requestedUrl === url && typeof receipt.tabId === 'string'
      && receipt.tabId.length > 0 && typeof receipt.observedUrl === 'string'
      && new URL(receipt.observedUrl).origin === new URL(url).origin
  } catch { return false }
}

/** Local discovery changes model presentation, never execution permissions. */
function localDiscovery(scope?: ScopeKey, requestProvider?: string): boolean {
  const agent = scope as Partial<Agent> | undefined
  return (requestProvider ?? agent?.session?.requestContext?.()?.provider ?? agent?.options?.provider) === 'phoenix-local'
}

function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX)
}

/** Narrow the session validator's lossless-JSON result for typed projections. */
function isJsonValueShape(value: unknown): value is JsonValue {
  return isJsonValue(value)
}

/**
 * Match standalone image creation. Illustrated projects and interactive maps
 * need their inspection, composition and publication tools before generation.
 *
 * Normalizing accents once keeps the policy deterministic across Spanish and
 * English without tying it to any model/provider.
 */
function explicitlyRequestsImageGeneration(message: UserMessage): boolean {
  if (message.source.kind !== 'user') return false
  const text = message.content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join(' ')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

  const action = /\b(?:generate|create|make|design|draw|render|visualize|produce|genera(?:r|me)?|crea(?:r|me)?|disena(?:r|me)?|dibuja(?:r|me)?|renderiza(?:r|me)?|visualiza(?:r|me)?|produce|haz(?:me)?)\b/u // oxlint-disable-line @stylistic/max-len -- Keep the bilingual matcher as one regular expression.
  const subject = /\b(?:image|images|photo|photos|picture|pictures|illustration|illustrations|logo|banner|poster|cover|mockup|thumbnail|hero|imagen(?:es)?|foto(?:s)?|fotografia(?:s)?|ilustracion(?:es)?|portada|miniatura|fotorealista|photorealistic)\b/u // oxlint-disable-line @stylistic/max-len -- Keep the bilingual matcher as one regular expression.
  const project = /\b(?:comic|comics|manga|historieta|webtoon|game|videojuego|juego|map|maps|mapa|mapas|atlas|pagina web|sitio web|website|webpage|dashboard|presentation|presentacion|report|informe|pdf|app|aplicacion|diagram|diagrama|genograma)\b/u // oxlint-disable-line @stylistic/max-len -- Keep the bilingual project matcher together.
  return action.test(text) && subject.test(text) && !project.test(text)
}

const MCP_FUNCTION_ROOT_FORBIDDEN_KEYS = new Set(['oneOf', 'anyOf', 'allOf', 'enum', 'const', 'not'])
const MCP_FUNCTION_ROOT_COMPOSITIONS = ['oneOf', 'anyOf', 'allOf'] as const

type McpModelSchema = Record<string, unknown>

function isMcpModelSchema(value: unknown): value is McpModelSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mcpSchemaProperties(schema: McpModelSchema): McpModelSchema {
  return isMcpModelSchema(schema.properties) ? schema.properties : {}
}

function mcpSchemaStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function mergeMcpModelProperty(left: unknown, right: unknown): unknown {
  if (left === undefined) return right
  if (right === undefined) return left
  if (JSON.stringify(left) === JSON.stringify(right)) return left

  const variants: unknown[] = []
  const append = (value: unknown): void => {
    if (isMcpModelSchema(value) && Array.isArray(value.anyOf) && Object.keys(value).length === 1) {
      for (const branch of value.anyOf) append(branch)
      return
    }
    if (!variants.some(existing => JSON.stringify(existing) === JSON.stringify(value))) variants.push(value)
  }
  append(left)
  append(right)
  return { anyOf: variants }
}

/**
 * Last model-facing defense for MCP function parameters.
 *
 * MCP accepts broader JSON Schema roots than OpenAI/Codex function tools. MCP
 * bridges normally project them before registration, but persisted connectors
 * and alternate registration paths must not be able to poison an entire model
 * request. Only mcp__* schemas use this projection; execution still forwards
 * the model's object unchanged to the MCP server for authoritative validation.
 */
function normalizeMcpModelParameters(parameters: McpModelSchema): McpModelSchema {
  const hasForbiddenRoot = Object.keys(parameters).some(key => MCP_FUNCTION_ROOT_FORBIDDEN_KEYS.has(key))
  if (parameters.type === 'object' && !hasForbiddenRoot) {
    return isMcpModelSchema(parameters.properties)
      ? parameters
      : { ...parameters, properties: {} }
  }

  const properties: McpModelSchema = { ...mcpSchemaProperties(parameters) }
  const baseRequired = new Set(mcpSchemaStringArray(parameters.required))
  let branchRequired: Set<string> | undefined

  for (const key of MCP_FUNCTION_ROOT_COMPOSITIONS) {
    const raw = parameters[key]
    if (!Array.isArray(raw)) continue
    const branches = raw.filter(isMcpModelSchema)
    if (branches.length === 0) continue

    for (const branch of branches) {
      for (const [name, value] of Object.entries(mcpSchemaProperties(branch))) {
        properties[name] = mergeMcpModelProperty(properties[name], value)
      }
    }

    if (key === 'allOf') {
      for (const branch of branches) {
        for (const name of mcpSchemaStringArray(branch.required)) baseRequired.add(name)
      }
    } else {
      const [first, ...rest] = branches.map(branch => new Set(mcpSchemaStringArray(branch.required)))
      if (first !== undefined) {
        const common = new Set([...first].filter(name => rest.every(set => set.has(name))))
        branchRequired = branchRequired === undefined
          ? common
          : new Set([...branchRequired].filter(name => common.has(name)))
      }
    }
  }

  const normalized: McpModelSchema = {}
  for (const [key, value] of Object.entries(parameters)) {
    if (MCP_FUNCTION_ROOT_FORBIDDEN_KEYS.has(key)) continue
    if (key === 'type' || key === 'properties' || key === 'required') continue
    normalized[key] = value
  }
  normalized.type = 'object'
  normalized.properties = properties
  const required = new Set(baseRequired)
  for (const name of branchRequired ?? []) required.add(name)
  if (required.size > 0) normalized.required = [...required]
  return normalized
}

export {
  defineTool,
  valueSchemaSpecToJsonSchema,
  parameterSchemaSpecToJsonSchema,
  validateArgs,
  ToolArgsError,
  type ValueSchemaAnnotations,
  type StringValueSchemaSpec,
  type NumberValueSchemaSpec,
  type IntegerValueSchemaSpec,
  type BooleanValueSchemaSpec,
  type NullValueSchemaSpec,
  type ArrayValueSchemaSpec,
  type ObjectValueSchemaSpec,
  type JsonValueSchemaSpec,
  type OneOfValueSchemaSpec,
  type ValueSchemaSpec,
  type ParameterPropertySpec,
  type ParameterSchemaSpec,
  type ParameterJsonSchema,
  type InferValue,
  type InferArgs,
  type DefineToolOptions,
} from './schema.ts'

export {
  assertSupportedJsonSchema,
  assertObjectJsonSchema,
  validateJsonSchemaValue,
  JsonSchemaError,
  type JsonSchemaNode,
  type ObjectJsonSchema,
  type JsonSchemaType,
  type JsonSchemaScalar,
} from './json-schema.ts'

export type { JsonValue } from '@phoenix-ai/dsh-session'
export type { CodeDispatchEventData, CodeDispatchStartEventData } from './types.ts'

export { attachmentRequested, buildAttachmentMime, resolveMailAttachments, type VerifiedMailAttachment } from './mail-attachment.ts'
export { CodeRunFailedError, RUN_CODE_NAME } from './code-mode.ts'
export { jsonSchemaToTs, renderToolsSdk } from './ts-types.ts'
export { jsonSchemaToPy, renderToolsSdkPy } from './py-types.ts'
export { defineContentToolFixture, type ContentToolFixtureOptions } from './testing.ts'

// The render-intent vocabulary a tool declares via `presentCall`/`presentResult`
// lives in its own UI-facing module; re-export it so `@phoenix-ai/dsh-tools`
// stays the single public API for tool producers and UI adapters.
export type {
  ToolCallKind,
  FileLocation,
  FileDiff,
  ReadFileLine,
  ToolCallView,
  GenericCallView,
  TerminalCallView,
  DiffCallView,
  ToolResultView,
  GenericResultView,
  TerminalResultView,
  DiffResultView,
  SearchResultView,
  SearchMatchesResultView,
  SearchPathsResultView,
  SearchFileMatches,
  SearchLineMatch,
  ReadResultView,
  WebResultView,
  WebSearchResultView,
  WebFetchResultView,
  WebSource,
} from './presentation.ts'

declare module '@phoenix-ai/cordis' {
  interface Context {
    tools: ToolRuntime
  }

  interface Events {
    /**
     * Allow, deny, or ask before dispatch. `next()` delegates to allow; missing
     * approval support turns `ask` into denial. Async gates must observe
     * `exec.signal`; the registry rechecks cancellation after they settle but
     * never abandons their promise.
     * Scope-filtered dispatch (`@phoenix-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the pending call (name, parsed arguments, caller agent).
     * @mode waterfall
     */
    'tools/pre-execute'(this: Scoped<ToolRuntime>, exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision>
    /**
     * Around-dispatch waterfall for timeout, retry, or metrics. `next()` returns
     * a normalized result; wrappers may change only `exec.signal`, while call
     * identity remains immutable. The registry re-fuses the original caller
     * signal before the body, so replacement cannot detach caller cancellation;
     * wrappers must still restore their signal and reach quiescence.
     * Scope-filtered dispatch (`@phoenix-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the allowed call about to dispatch (name, parsed arguments, caller agent, signal).
     * @mode waterfall
     */
    'tools/execute'(this: Scoped<ToolRuntime>, exec: ToolDispatchExecution, next: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult>
    /**
     * Accept, replace, enrich, or block a normalized dispatch result. `next()`
     * accepts it unchanged; thrown tools still reach this waterfall as errors. Async
     * listeners must observe `exec.signal`; after they settle, caller
     * cancellation replaces only a successful accepted outcome with the code
     * selected by whether the tool body was invoked.
     * Scope-filtered dispatch (`@phoenix-ai/dsh-scope`): agent-scoped listeners receive only that agent's calls.
     * @param exec - the call that just ran (name, parsed arguments, caller agent).
     * @param result - the dispatch outcome a listener may accept, replace, or block.
     * @mode waterfall
     */
    'tools/post-execute'(this: Scoped<ToolRuntime>, exec: ToolExecution, result: Readonly<ToolExecutionResult>, next: () => Promise<PostToolDecision>): Promise<PostToolDecision>
    /**
     * Allow a listener to replace content in the DURABLE LOG COPY of one
     * `run_code` sub-dispatch outcome before the bridge appends its
     * `tool/code-dispatch` event. `next()` keeps the
     * content unchanged; a listener may return replacement blocks (e.g. the
     * spill policy's preview + locator for an oversized text result). Only the
     * logged copy is affected — the program already received the complete
     * value, and the model sees neither. A throwing listener is contained:
     * the bridge falls back to logging the original settled content.
     * Scope-filtered dispatch (`@phoenix-ai/dsh-scope`): agent-scoped listeners receive only that agent's dispatches.
     * @param dispatch - the parent execution, sub-call identity, and the settled content to log.
     * @mode waterfall
     */
    'tools/code-dispatch-log'(this: Scoped<ToolRuntime>, dispatch: CodeDispatchLog, next: () => Promise<ContentBlock[]>): Promise<ContentBlock[]>
    /**
     * Observe the frozen, lossless-JSON final outcome. Listener failures are contained.
     * Scope-filtered dispatch (`@phoenix-ai/dsh-scope`): keyed by `exec.agent`.
     * @param exec - the execution object that traversed the pipeline.
     * @param result - a deep-frozen snapshot of the final returned result.
     * @mode emit
     */
    'tools/result'(this: Scoped<ToolRuntime>, exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined
    /**
     * A tool was registered or unregistered, or a scoped restriction changed
     * (the available tool set changed — possibly for one scope only). An
     * UNFILTERED registry-subject notification, deliberately not scope-filtered
     * dispatch: a global change concerns every agent's next assembly, so a
     * scoped listener subscribing here sees every change, not just its own
     * scope's.
     * @mode emit
     */
    'tools/change'(): void
  }
}

/** Tool-owned canonical output contract used after the body returns a JSON value. */
export interface ToolOutputDefinition {
  /** Raw supported JSON Schema enforced against every successful canonical value. */
  readonly schema: JsonSchemaNode
  /** Pure projection from validated arguments and value to Native/model content. */
  render(args: unknown, value: JsonValue): ContentBlock[]
  /** Pure replayable presentation projection, normally used for top-level calls. */
  presentationMeta?(args: unknown, value: JsonValue): JsonValue
  /** Trusted opt-in to retain nested Code Mode presentation metadata. */
  nestedPresentationMeta?: boolean
}

/** A registered tool: its schema plus the execution function. */
export interface ToolDefinition extends ToolSchema {
  /** Mandatory canonical output declaration. */
  readonly output: ToolOutputDefinition
  /**
   * Run one accepted call and return only its canonical lossless-JSON value.
   * Async work must observe or forward `exec.signal` and settle only after its
   * owned work reaches quiescence. The registry preserves caller cancellation
   * through around-dispatch signal replacement and does not abandon this
   * promise, but it cannot hard-kill same-process code.
   * @param args - losslessly snapshotted, frozen model arguments.
   * @param exec - execution identity, cancellation signal, and context deferral.
   * @returns the canonical value declared by `output.schema`.
   */
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
  /**
   * Synchronous last-mile transform for model-facing content. The registry
   * snapshots this callback when execution starts and invokes it exactly once
   * for every normalized outcome, including pipeline failures that bypass
   * `tools/post-execute`, immediately before lossless materialization.
   * Returning `undefined` preserves the content; every other result field
   * remains registry-owned. The callback must be total and must not throw.
   * @param exec - immutable execution identity and arguments.
   * @param result - complete normalized outcome before materialization.
   * @returns replacement content, or `undefined` to preserve it.
   */
  finalizeContent?(exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): ContentBlock[] | undefined
  /**
   * Cooperative tool-call timeout budget in milliseconds. Omit for no deadline.
   * Enforced by `@phoenix-ai/dsh-tool-call-timeout-policy` (a `tools/execute` wrapper); it
   * is NEVER sent to the model — `schemas()` whitelists only name/description/
   * parameters. Declaring it asserts this tool forwards `exec.signal` to a
   * cooperative implementation that can reach quiescence when the signal aborts.
   */
  timeoutMs?: number
  /**
   * Pure synchronous classifier for overlap with sibling tool calls. Only
   * `true` opts in; omission, exceptions, non-`true` returns, and invalid
   * `defineTool` arguments are exclusive. This metadata is never model-visible.
   *
   * Opted-in executions must not mutate parent-owned state. Shared state must
   * tolerate concurrent dispatch; recorder races are permitted only when they
   * commute or fail closed. See the
   * [parallel-tool-call Agent Note](../../../../.agents/notes/implemented/feature/2026-07-10-parallel-tool-call-execution.md)
   * for the full contract.
   * @param args - parsed arguments; `defineTool` validates before calling.
   * @returns Whether this call may join a parallel group.
   */
  isConcurrencySafe?(args: unknown): boolean
  /**
   * Optional: how to present the PENDING state of one call in a UI, derived from
   * the call's `args` (parsed arguments, `unknown` — the tool validates/narrows
   * its own input). Returns a {@link ToolCallView} (a `card`-tagged render intent),
   * or `undefined` (or omit the method) to fall back to a generic presentation
   * (title = tool name, raw args as input). Pure and side-effect-free: a UI may
   * call it during live streaming AND a session-log replay, so it must depend
   * only on `args`.
   */
  presentCall?(args: unknown): ToolCallView | undefined
  /**
   * Optional: how to present the COMPLETED state, given the same `args` and the
   * durable result projection (`content`, failure state, and optional `meta`). Returns a
   * {@link ToolResultView}, or `undefined` (or omit the method) to keep the
   * pending title and render the raw result content. Pure and side-effect-free
   * for the same replay reason.
   */
  presentResult?(args: unknown, result: ToolResult): ToolResultView | undefined
}

/** The completed outcome handed to {@link ToolDefinition.presentResult}. */
export interface ToolResult {
  /** The final model-facing content (or the rendered error text on failure). */
  content: ContentBlock[]
  /** Whether the call failed. */
  isError: boolean
  /**
   * The tool-private presentation payload projected by its output declaration
   * and threaded verbatim from the `tool/result` event. Absent when the tool
   * declared no projector or the call was nested under a composite transport.
   */
  meta?: JsonValue
}

declare const toolExecutionTokenBrand: unique symbol

/** Opaque call identity that permits correlation without exposing mutable execution state. */
export type ToolExecutionToken = symbol & { readonly [toolExecutionTokenBrand]: true }

/**
 * Caller-supplied description of one tool call. {@link ToolRuntime.execute}
 * adds the registry-owned token to form a pipeline {@link ToolExecution};
 * callers do not choose that token.
 */
export interface ToolExecutionInput {
  readonly callId: CallId
  /**
   * Root model-requested call owning this execution tree. Callers omit it for
   * a root execution; nested dispatchers propagate the enclosing value.
   */
  readonly rootCallId?: CallId
  readonly name: string
  /** Losslessly JSON-serializable parsed arguments (tools validate their own schema). */
  readonly arguments: unknown
  /** The agent on whose behalf the call runs (set by the agent loop). */
  readonly agent?: Agent
  /**
   * Opaque token of the enclosing transport execution, when one exists. Code
   * Mode sets this on SDK sub-dispatches so commit-style observers can wait for
   * the outer `run_code` outcome without receiving its live mutable execution.
   * The token also marks the call as a transport sub-dispatch rather than a
   * model-direct call: under `mode: 'code'`, only calls WITH a parent may
   * execute a native tool name — a model-direct call (no parent) is denied as
   * `UNKNOWN_TOOL` before the policy pipeline. See {@link ToolRuntime.execute}.
   */
  readonly parent?: ToolExecutionToken
  /** Required caller-owned cancellation for this invocation. */
  readonly signal: AbortSignal
}

/**
 * Scheduling mode for one pending call. `parallel` may overlap with siblings;
 * `exclusive` runs alone and forms an ordering barrier.
 */
export type ToolExecutionMode =
  | { kind: 'parallel' }
  | { kind: 'exclusive' }

/**
 * One settled `run_code` sub-dispatch about to be logged, as seen by the
 * `tools/code-dispatch-log` waterfall: the parent execution (session owner,
 * outer call identity), the sub-call identity, and the outcome whose durable
 * copy a listener may reshape. `content` is the RENDERED result projection
 * (what a native `tool/result` would carry) — the program itself received
 * the structured `value` (or just the error message on failure); only the
 * `tool/code-dispatch` event's copy changes.
 */
export interface CodeDispatchLog {
  /** The outer `run_code` execution. */
  readonly exec: ToolExecution
  /** The calling agent (the scope routing key and the spill owner), when the outer call has one. */
  readonly agent?: Agent
  /** Deterministic sub-call id (`<parent>:code:<n>`). */
  readonly subCallId: CallId
  /** The dispatched sub-tool name. */
  readonly name: string
  /** Whether the sub-call settled as an error. */
  readonly isError: boolean
  /** The sub-call's complete model-facing content (the settle event's default payload). */
  readonly content: ContentBlock[]
}

/**
 * One pending tool call inside the registry pipeline. Parsed arguments cross
 * one lossless-JSON materialization boundary before policy and are deep-frozen;
 * call identity, the caller signal, and the registry-assigned {@link token} are
 * readonly. The registry freezes the complete object before `tools/result`
 * observers run.
 */
export interface ToolExecution extends ToolExecutionInput {
  /** Root model-requested call, resolved for every root and nested execution. */
  readonly rootCallId: CallId
  /** Registry-assigned identity shared with nested calls only as their opaque `parent` token. */
  readonly token: ToolExecutionToken
}

/**
 * Around-dispatch view of a {@link ToolExecution}. A `tools/execute` wrapper
 * may replace the signal for its delegated lifetime, but it cannot remove it.
 * The registry fuses every replacement with the captured caller signal.
 */
export interface ToolDispatchExecution extends Omit<ToolExecution, 'signal'> {
  /** Cancellation signal visible to the next wrapper or tool body. */
  signal: AbortSignal
}

/**
 * Runtime context handed to a tool implementation after the registry has
 * accepted a {@link ToolExecution}. {@link deferContext} attaches context to
 * this execution's own result — a composite tool ferries nested-dispatch
 * context back to the outer result, and a leaf tool may mint a fresh
 * plugin-sourced instruction; the loop appends it only after the
 * `tool/result`.
 */
export interface ToolRunContext extends ToolExecution {
  /**
   * Defer one context — typically a nested-dispatch context ferried by a
   * composite tool, or a fresh plugin-sourced instruction — until this tool's
   * final result reaches the agent loop. Contexts retain their individual
   * source and metadata and are emitted in call order.
   */
  deferContext(context: UserMessage): void
  /**
   * Mark a successful final result as terminal for the current agent turn.
   * The marker rides this execution's own result (`concludesTurn` exists only
   * on {@link ToolExecutionSuccess}); a composite that dispatches nested
   * calls forwards it from the nested result, exactly like
   * `additionalContexts`, so only an authoritative nested success can
   * conclude the enclosing run.
   */
  concludeTurn(): void
}

/** Registry-owned live execution object; public pipeline views stay readonly. */
type MutableToolRunContext = Omit<ToolRunContext, 'signal'> & { signal: AbortSignal }

/**
 * Scheduler-only result after ordered pre-execute and guards. A `post-result`
 * still receives post-execute; a `final-result` bypasses it.
 * @internal
 */
export type ScheduledToolPreparation =
  | { kind: 'dispatch'; exec: ToolRunContext }
  | { kind: 'post-result'; exec: ToolRunContext; result: ToolExecutionResult }
  | { kind: 'final-result'; exec: ToolRunContext; result: ToolExecutionResult }

/**
 * Scheduler-only dispatch result. A `post-result` still receives post-execute;
 * a `final-result` already matches {@link ToolRuntime.execute} failure semantics.
 * @internal
 */
export type ScheduledToolDispatch =
  | { kind: 'post-result'; result: ToolExecutionResult }
  | { kind: 'final-result'; result: ToolExecutionResult }

/**
 * Symbol-keyed scheduler view that keeps pre/post policy ordered while
 * overlapping dispatch. Ordinary callers use {@link ToolRuntime.execute};
 * this is not a plugin extension point.
 * @internal
 */
export interface ToolRuntimeScheduler {
  /** Materialize input, run the ordered pre-execute/guard gate, and decide what stage follows. */
  prepare(exec: ToolExecutionInput, wireOffered?: boolean): Promise<ScheduledToolPreparation>
  /** Classify using the same immutable wire admission as prepare. */
  classify(exec: ToolExecutionInput, wireOffered?: boolean): ToolExecutionMode
  /** Run only the around-dispatch/body stage. */
  dispatch(exec: ToolRunContext): Promise<ScheduledToolDispatch>
  /** Run post-execute and definition-owned content finalization, then materialize and notify. */
  finalize(exec: ToolRunContext, result: ToolExecutionResult): Promise<ToolExecutionResult>
  /** Run definition-owned content finalization, then materialize and notify without post-execute. */
  finish(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult
  /** Transfer only an existing receipt-bound quality context after exact result commit. */
  qualityInbox(exec: ToolRunContext, result: ToolExecutionResult, event: SessionEvent<'tool/result'>, message: UserMessage): QualityInboxWitness | undefined
  /** Verify the actual once-claimed context was accepted in the exact next step. */
  commitQuality(agent: Agent, message: UserMessage, event: SessionEvent<'user/message'>, turn: number, step: number, signal: AbortSignal): void
}

/**
 * Scheduler entry point omitted from the generated named service API.
 * @internal
 */
export const TOOL_RUNTIME_SCHEDULER: unique symbol = Symbol('@phoenix-ai/dsh-tools.scheduler')
/** Internal native bridges are intentionally absent from the named Cordis service API. */
const CAPTURE_NATIVE_CANVAS_WRITE: unique symbol = Symbol('@phoenix-ai/dsh-tools.native-canvas-capture')
const CONSUME_NATIVE_CANVAS_WRITE: unique symbol = Symbol('@phoenix-ai/dsh-tools.native-canvas-consume')

/** Capture only a committed native write's current scheduler-owned execution.
 * @param runtime - the executing native tool registry.
 * @param exec - the live scheduler-owned write execution.
 * @param path - backend-resolved committed HTML path, not reread.
 * @param html - exact bytes of the committed native HTML result.
 * @internal
 */
export function captureNativeCanvasWrite(runtime: ToolRuntime, exec: ToolRunContext, path: string, html: string): void {
  runtime[CAPTURE_NATIVE_CANVAS_WRITE](exec, path, html)
}

/** Consume a current-turn receipt only from the real native Canvas body.
 * @param runtime - the current native tool registry, if present.
 * @param exec - the live scheduler-owned Canvas execution.
 * @param id - the opaque one-use current-turn receipt.
 * @returns exact verified HTML; throws when admission cannot be proved.
 * @internal
 */
export function consumeNativeCanvasWrite(runtime: ToolRuntime | undefined, exec: ToolRunContext, id: string): string {
  if (runtime === undefined) throw Error('CANVAS_HTML_RECEIPT_UNVERIFIABLE')
  return runtime[CONSUME_NATIVE_CANVAS_WRITE](exec, id)
}


/** Canonical error code for cancellation after a tool body was invoked. */
export const TOOL_ABORTED = 'ABORTED'

/** Canonical error code for cancellation before a tool body was invoked. */
export const TOOL_ABORTED_BEFORE_DISPATCH = 'ABORTED_BEFORE_DISPATCH'

/** Structured error metadata for a failed tool call (alongside the model-facing text). */
export interface ToolErrorInfo {
  name: string
  code: string
}

/** Canonical failure detail; internal routing information remains optional. */
export interface ToolFailure {
  /** Human-readable failure message without the Native `Error: ` envelope. */
  message: string
  /** Internal error class/code used by policy and durable diagnostics. */
  info?: ToolErrorInfo
}

/**
 * Thrown (internally) when the model requests a tool that isn't registered.
 * Extends {@link HarnessError} (`code: 'UNKNOWN_TOOL'`) so an unknown-tool
 * failure is as routable as a tool-thrown one — retry/sandbox/replay code can
 * distinguish it from a tool body's own error.
 */
export class ToolNotFoundError extends HarnessError {
  /**
   * @param toolName - the name the caller asked for.
   * @param reachableFrom - how the model reaches this tool instead, when the
   *   name IS visible and only the presentation denies calling it directly.
   *   Omitted for a name that is registered nowhere.
   */
  constructor(toolName: string, reachableFrom?: string) {
    super(
      reachableFrom === undefined
        ? `unknown tool "${toolName}"`
        : `unknown tool "${toolName}": ${reachableFrom}`,
      'UNKNOWN_TOOL',
    )
    this.name = 'ToolNotFoundError'
  }
}

/** A side effect may have occurred but the service did not return a usable receipt. */
export class ToolOutcomeUnknownError extends HarnessError {
  constructor(message: string) {
    super(message, 'TOOL_OUTCOME_UNKNOWN')
    this.name = 'ToolOutcomeUnknownError'
  }
}

/** Thrown when a tool body or post-policy value violates its declared output. */
export class ToolOutputError extends HarnessError {
  /** Schema/value violations in validation order. */
  readonly violations: string[]

  constructor(toolName: string, violations: string[]) {
    super(`tool "${toolName}" returned invalid output: ${violations.join('; ')}`, 'INVALID_TOOL_OUTPUT')
    this.name = 'ToolOutputError'
    this.violations = violations
  }
}

/** Convert one projector exception into the canonical invalid-output failure. */
function projectionError(toolName: string, projector: 'render' | 'presentationMeta', error: unknown): ToolOutputError {
  return new ToolOutputError(toolName, [`output.${projector} failed: ${errorMessage(error)}`])
}

/** Snapshot one projector result before later durable-result materialization. */
function snapshotProjection<T>(toolName: string, projector: 'render' | 'presentationMeta', candidate: T): T {
  try {
    const detached = snapshotJsonValue(candidate)
    if (detached === undefined) {
      throw new ToolOutputError(toolName, [`output.${projector} returned non-lossless JSON`])
    }
    return detached
  } catch (error: unknown) {
    if (error instanceof ToolOutputError) throw error
    throw projectionError(toolName, projector, error)
  }
}

/** Snapshot one body or policy value into the canonical invalid-output failure class. */
function snapshotToolValue(toolName: string, candidate: unknown): JsonValue {
  try {
    const detached = snapshotJsonValue(candidate)
    if (detached === undefined) throw new ToolOutputError(toolName, ['value is not lossless JSON'])
    return detached as JsonValue
  } catch (error: unknown) {
    if (error instanceof ToolOutputError) throw error
    throw new ToolOutputError(toolName, [`value snapshot failed: ${errorMessage(error)}`])
  }
}

/** Successful canonical tool execution, including its Native/model projection. */
export interface ToolExecutionSuccess {
  readonly isError: false
  /** Execution-local canonical value; deliberately omitted from durable events. */
  readonly value: JsonValue
  readonly content: ContentBlock[]
  readonly error?: never
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  /** The agent loop stops after committing this successful result batch. */
  readonly concludesTurn?: true
}

/** Failed canonical tool execution; failures never carry a successful value. */
export interface ToolExecutionFailure {
  readonly isError: true
  readonly error: ToolFailure
  readonly value?: never
  readonly content: ContentBlock[]
  readonly meta?: JsonValue
  readonly additionalContexts?: UserMessage[]
  readonly concludesTurn?: never
}

/** The discriminated, execution-local outcome of one tool call. */
export type ToolExecutionResult = ToolExecutionSuccess | ToolExecutionFailure

/**
 * Pre-dispatch decision. `allow` runs the call; `deny` materializes an error;
 * `ask` runs only after an approval service returns `allowed-once` and otherwise
 * denies. Input rewriting is excluded because arguments are already logged and
 * presented.
 */
export type PreToolDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; reason?: string; risk?: ApprovalRisk; reversible?: boolean }

/**
 * Post-dispatch decision: accept, replace one projection, attach context for the
 * next request, or block by turning corrective feedback into an error result.
 */
export type PostToolDecision =
  | { kind: 'accept'; content?: ContentBlock[]; value?: never; additionalContexts?: UserMessage[] }
  | { kind: 'accept'; value: JsonValue; content?: never; additionalContexts?: UserMessage[] }
  | { kind: 'block'; feedback: ContentBlock[]; additionalContexts?: UserMessage[] }

/**
 * Best-effort human-readable message from an arbitrary thrown value: Error
 * instances use `.message`; non-Error objects with a string `message`
 * property (e.g. `throw { message: 'denied' }`) use it too; everything else
 * is stringified.
 */
function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return error.message
    if (typeof error === 'object' && error !== null
      && 'message' in error && typeof error.message === 'string') {
      return error.message
    }
    return String(error)
  } catch {
    // A hostile thrown value can trap `instanceof`, property access, or string
    // coercion. Error normalization is the outermost safety boundary, so its
    // fallback must itself be total.
    return '<unprintable thrown value>'
  }
}

/** Derive one failure message from policy feedback without changing its rendered blocks. */
function failureMessageFromContent(content: ContentBlock[]): string {
  const text = content
    .map(block => block.type === 'text' ? block.text : `[${block.type} content]`)
    .join('\n')
  return text.length > 0 ? text : 'tool result blocked by post-execute policy'
}

/** Snapshot and freeze one durable tool-result projection or reject lossy data. */
function materializePresentation<T>(candidate: T): T {
  const detached = snapshotJsonValue(candidate)
  if (detached === undefined) {
    throw new TypeError('tool result must be losslessly JSON-serializable')
  }
  return deepFreeze(detached)
}

/** Structured `{ name, code }` for a thrown HarnessError, else undefined. */
function errorInfo(error: unknown): ToolErrorInfo | undefined {
  try {
    return error instanceof HarnessError ? { name: error.name, code: error.code } : undefined
  } catch {
    return undefined
  }
}

/** How the registry presents its tools to the model (see {@link Config.mode}). */
export type ToolPresentationMode = 'native' | 'code' | 'both'

/** Plugin config: how the registered tools are presented to the model. */
export interface Config {
  /**
   * Model presentation. `native` (default) sends every visible schema; `code`
   * sends only `run_code` plus a generated SDK prompt and collapses the
   * executor to the same surface (a model-direct call may only name
   * `run_code`; `run_code` SDK sub-dispatches keep every visible tool); `both`
   * sends both forms. Code modes require a `ctx.codeRuntime` whose `language`
   * has a registered SDK renderer (TypeScript or Python) and fail prompt
   * assembly when it is absent or has no renderer. Under `code`, native names
   * in `toolOrder` are invalid.
   */
  mode?: ToolPresentationMode
  /**
   * Concurrency cap for a `run_code` program's overlapping sub-calls
   * (default 10, the loop scheduler's own default). Sub-calls follow the
   * native scheduling contract — only calls whose tools classify
   * concurrency-safe overlap; exclusive calls form barriers — so `1`
   * restores strictly serial dispatch. Must be a positive integer.
   */
  maxParallelSubCalls?: number
  /**
   * Number of MCP tools at which an agent receives deferred discovery.
   * Native tools remain available; the Code Mode SDK shows tool_search
   * before full MCP signatures, which are admitted per agent on demand.
   * Must be a positive integer.
   */
  mcpToolLazyThreshold?: number
}

/**
 * Per-scope filter over global tools. Restrictions intersect and do not affect
 * scoped registrations or the reserved Code Mode transport.
 */
export interface ToolRestriction {
  /** Global tool names that stay visible; everything else is removed. */
  readonly allow?: readonly string[]
  /** Global tool names removed from visibility. */
  readonly deny?: readonly string[]
}

/** One restriction compiled at registration for repeated live-global lookup. */
interface CompiledToolRestriction {
  readonly allow?: ReadonlySet<string>
  readonly deny?: ReadonlySet<string>
}

/** One scope's complete registry view, derived in a single layer traversal. */
interface ToolView {
  /** Visible definitions after restrictions, scoped shadowing, and transport insertion. */
  readonly visible: ReadonlyMap<string, ToolDefinition>
  /** Pre-restriction capability names used by prompt-order validation. */
  readonly knownNames: ReadonlySet<string>
  /** Current global names that a scoped restriction may name. */
  readonly restrictableNames: ReadonlySet<string>
}

/**
 * A monotonic execution guard evaluated after every `tools/pre-execute`
 * listener and before the tool body. Returning a reason denies the call;
 * returning `undefined` leaves it unchanged. Because guards have no allow
 * result, listener ordering cannot turn a denial back into permission.
 * @param execution - the identity-protected call after extensible pre-execute policy completed.
 * @returns a final denial reason, or `undefined` to leave the call allowed.
 */
export type ToolGuard = (execution: Readonly<ToolExecution>) => string | undefined

/** One scope's complete tool-registry contribution. */
class ToolLayer implements ScopeLayer {
  readonly tools: NamedEntries<ToolDefinition>
  readonly restrictions = new AnonymousEntries<CompiledToolRestriction>()
  readonly globalAllowlists = new AnonymousEntries<ReadonlySet<string>>()
  readonly guards = new AnonymousEntries<ToolGuard>()
  /**
   * Presentation this scope's agent declared for itself, shadowing the
   * deployment default. One cell rather than an entry table: two answers to
   * "which form does the model see" is a contradiction, not a merge.
   */
  mode: ToolPresentationMode | undefined

  constructor(scope: ScopeKey | undefined) {
    this.tools = new NamedEntries(name => new Error(scope === undefined
      ? `tool "${name}" is already registered (for a per-agent variant, register through that agent's \`agent.ctx\` instead)`
      : `tool "${name}" is already registered in this scope`))
  }

  /** Whether every contribution table in this aggregate layer is empty. */
  isEmpty(): boolean {
    return this.tools.isEmpty() && this.restrictions.isEmpty() && this.guards.isEmpty()
      && this.globalAllowlists.isEmpty() && this.mode === undefined
  }

  /** Whether every compiled restriction in this layer admits a global tool name. */
  admits(name: string): boolean {
    for (const filter of this.restrictions.values()) {
      if ((filter.allow !== undefined && !filter.allow.has(name))
        || (filter.deny !== undefined && filter.deny.has(name))) return false
    }
    return true
  }

  /** Whether this layer's allowlists admit a root-registered tool. */
  admitsGlobal(name: string): boolean {
    for (const allow of this.globalAllowlists.values()) {
      if (!allow.has(name)) return false
    }
    return true
  }

  /** First monotonic denial from this layer's live guard registrations. */
  guardReason(exec: ToolExecution): string | undefined {
    for (const guard of this.guards.values()) {
      const reason = guard(exec)
      if (reason !== undefined) return reason
    }
    return undefined
  }
}

/** Approval decision plus whether the approval channel reported cancellation. */
interface ToolAskResolution {
  readonly decision: Extract<PreToolDecision, { kind: 'allow' | 'deny' }>
  readonly approvalCancelled: boolean
}

/** Caller cancellation and dispatch state kept outside the around-wrapper view. */
interface ToolCancellationState {
  readonly callerSignal: AbortSignal
  bodyInvoked: boolean
}

/** One dispatch-scoped fused signal plus listener cleanup after the body settles. */
interface FusedToolSignal {
  readonly signal: AbortSignal
  dispose(): void
}

/** Resolve the run_code overlap cap at the owning config boundary (direct construction bypasses the Loader schema). */
function resolveMaxParallelSubCalls(value: number | undefined): number {
  const maxParallelSubCalls = value ?? 10
  if (!Number.isInteger(maxParallelSubCalls) || maxParallelSubCalls < 1) {
    throw new Error('maxParallelSubCalls must be a positive integer')
  }
  return maxParallelSubCalls
}

/**
 * Tool registry and execution pipeline. Scoped registrations shadow globals;
 * one visibility resolver feeds presentation, lookup, and dispatch.
 */
export class ToolRuntime extends Service {
  static inject = ['systemPrompt']

  static Config: z<Config> = z.object({
    mode: z.union(['native', 'code', 'both'] as const).default('native'),
    maxParallelSubCalls: z.natural().min(1).default(10),
    mcpToolLazyThreshold: z.natural().min(1).default(DEFAULT_MCP_TOOL_LAZY_THRESHOLD),
  })

  /** Internal staged view consumed by `dsh-agent-loop`'s parallel scheduler. */
  readonly [TOOL_RUNTIME_SCHEDULER]: ToolRuntimeScheduler = {
    prepare: (exec, wireOffered) => this.prepareScheduledExecution(exec, wireOffered),
    classify: (exec, wireOffered) => this.classifyExecution(exec, wireOffered),
    dispatch: exec => this.dispatchScheduledExecution(exec),
    finalize: (exec, result) => this.finalizeScheduledExecution(exec, result),
    finish: (exec, result) => this.finishScheduledExecution(exec, result),
    qualityInbox: (exec, result, event, message) => {
      try {
        return this.canvasReceipts.qualityInbox(exec, result, event, message, pending =>
          this.canvasReceiptLive(pending.agent, pending.session, pending.definition, pending.turn))
      } catch { return undefined }
    },
    commitQuality: (agent, message, event, turn, step, signal) => {
      try {
        this.canvasReceipts.commitQuality(agent, message, event, turn, step, signal, pending =>
          this.canvasReceiptLive(pending.agent, pending.session, pending.definition, pending.turn))
      } catch { /* Optional provenance never changes a committed ordinary message. */ }
    },
  }

  /** Context deferred by a running tool body, keyed by its scheduler-owned execution. */
  private deferredContexts = new WeakMap<ToolRunContext, UserMessage[]>()
  /** Executions whose tool body declared the current turn complete. */
  private concludingExecutions = new WeakSet<ToolExecution>()
  /** Original caller cancellation, kept outside the wrapper-mutable execution object. */
  private cancellationStates = new WeakMap<ToolRunContext, ToolCancellationState>()
  private readonly canvasReceipts = new CanvasReceiptAuthority()
  private readonly activeNativeBody = new WeakMap<ToolRunContext, ToolDefinition>()
  /** Only the internal scheduler can preserve admission for a wire-offered call. */
  private readonly wireOfferedExecutions = new WeakMap<ToolExecution, { name: string; agent: Agent | undefined }>()
  /** Definition-owned final content transform snapshotted before policy begins. */
  private contentFinalizers = new WeakMap<ToolRunContext, ToolDefinition['finalizeContent']>()
  /**
   * Agents whose current claimed prompt requests standalone image creation.
   * While armed, the model sees only the first-party image_generation
   * capability (plus run_code when presentation mode requires it). This is an
   * execution-structural preference, not prompt advice, so connector discovery
   * cannot jump ahead of Codex/local/free image routing.
   */
  private readonly nativeImageFirst = new WeakSet<Agent>()
  private readonly imageProduced = new WeakSet<ScopeKey>()
  private readonly imageCorrection = new WeakSet<ScopeKey>()
  // Semantic recovery is turn-scoped, grounded in the actual user's request;
  // the ordinary scoped tool registry remains authoritative.
  private readonly semanticMedia = new WeakMap<ScopeKey,Set<string>>()
  private readonly actualHumanText = new WeakMap<ScopeKey,string>()
  private readonly hardwareHumanClaim = new WeakSet<ScopeKey>()
  private readonly technicalHumanClaim = new WeakSet<ScopeKey>()
  private readonly nativeLengthFormHumanClaim = new WeakSet<ScopeKey>()

  /** Exact current local root claim for presentation-only native form guidance.
   * @param scope - Current request scope, never a caller-supplied identity.
   * @param text - Current incoming user text.
   * @param requestProvider - Actual resolved provider.
   * @returns Whether the current claim supports the native-only presentation route.
   */
  isCurrentNativeLengthFormClaim(scope: ScopeKey | undefined, text: string, requestProvider?: string): boolean {
    return scope !== undefined && this.modeFor(scope) !== 'code' && localDiscovery(scope, requestProvider)
      && this.nativeLengthFormHumanClaim.has(scope) && this.actualHumanText.get(scope) === text
      && this.ctx.get('agents')?.roots().some(root => root === scope && root.status === 'running') === true
  }

  private imageIntent(scope: ScopeKey | undefined, text: string): boolean {
    if (scopedMediaExclusions(localDiscoveryText(text), 'image').forbidden) return false
    return localExplicitImageIntent(text)
      || (scope !== undefined && (this.imageCorrection.has(scope)||this.semanticMedia.get(scope)?.has(NATIVE_IMAGE_GENERATION_TOOL)===true))
  }

  private readonly videoContinuation = new WeakSet<ScopeKey>()
  private readonly nativeVideoResume = new WeakSet<ScopeKey>()
  private readonly nativeVideoReviewComplete = new WeakSet<ScopeKey>()

  private videoIntent(scope: ScopeKey | undefined, text: string | undefined): boolean {
    if(videoEvidenceOnly(text)&&!classifyH3SavedIntent(text))return false
    if (scopedMediaExclusions(localDiscoveryText(text ?? ''), 'video').forbidden && !classifyH3SavedIntent(text)) return false
    return localVideoIntent(text)
      || (scope !== undefined && (this.videoContinuation.has(scope)||this.semanticMedia.get(scope)?.has(LOCAL_VIDEO_TOOL)===true))
  }

  private readonly localHumanText = new WeakMap<ScopeKey, string>()
  private readonly localExpertAttachments = new WeakMap<ScopeKey, LocalExpertAttachmentHints>()
  private readonly localInitialSeeded = new WeakSet<ScopeKey>()
  private readonly localWebReadPending = new WeakMap<ScopeKey, { fallbackUrl?: string; failed: boolean }>()
  private readonly publicNavigationByScope = new WeakMap<ScopeKey, PublicNavigation>()
  private readonly layers = new ScopedLayers(
    scope => new ToolLayer(scope),
    () => { this.ctx.emit('tools/change') },
  )
  /** Presentation for scopes that declare none; {@link presentAs} shadows it per scope. */
  private readonly defaultMode: ToolPresentationMode
  private readonly maxParallelSubCalls: number
  private readonly mcpToolLazyThreshold: number
  /** MCP schemas selected by one exact agent scope; never process-global. */
  private readonly discoveredMcpTools = new WeakMap<ScopeKey, Set<string>>()
  private readonly temporaryOversized = new WeakMap<ScopeKey, { name: string; prior: string[]; completed: boolean }>()
  private readonly internalCheckpoint = new WeakMap<ScopeKey, number>()
  private readonly lastHumanClaimTurn = new WeakMap<ScopeKey, number>()
  /** Exact-step eager schemas; never a permission grant and never global. */
  private readonly eagerLocalTools = new WeakMap<ScopeKey, Set<string>>()
  /**
   * Reserved presentation transport, kept outside the filterable registration
   * layers. Built on first need rather than at construction: which agents run
   * a code mode is no longer known when the service is constructed, and the
   * transport is stateless beyond its closures over `this`.
   */
  private codeTransport: ToolDefinition | undefined

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'tools')
    // The schema already defaulted an omitted mode; the ?? narrows the
    // optional-input type for direct (non-Loader) construction in tests.
    this.defaultMode = config.mode ?? 'native'
    this.maxParallelSubCalls = resolveMaxParallelSubCalls(config.maxParallelSubCalls)
    this.mcpToolLazyThreshold = config.mcpToolLazyThreshold ?? DEFAULT_MCP_TOOL_LAZY_THRESHOLD
    if (!Number.isInteger(this.mcpToolLazyThreshold) || this.mcpToolLazyThreshold < 1) {
      throw new Error('mcpToolLazyThreshold must be a positive integer')
    }

    // Arm before system-prompt assembly: Inbox.claim() emits this notification
    // immediately before the loop asks SystemPrompt to assemble the next model
    // request. The image-first gate covers Native and Code Mode.
    ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
      if (explicitlyRequestsImageGeneration(message)) this.nativeImageFirst.add(agent)
      else if (message.source.kind === 'user') this.nativeImageFirst.delete(agent)
      this.hardwareHumanClaim.delete(agent)
      this.technicalHumanClaim.delete(agent)
      this.nativeLengthFormHumanClaim.delete(agent)
      if (message.source.kind !== 'user') {
        if (message.source.kind === 'plugin' && message.source.plugin === 'agent-loop'
          && this.lastHumanClaimTurn.get(agent) !== turn
          && message.content.length === 1 && message.content[0]?.type === 'text'
          && message.content[0].text === 'Continue the current task from the latest verified tool result. Reuse fresh evidence, skip repetitive planning and narration, and finish when the outcome is verified or genuinely blocked. Do not begin work without an outstanding requirement.') {
          this.internalCheckpoint.set(agent, turn)
        }
        return
      }
      this.canvasReceipts.clear(agent)
      this.internalCheckpoint.delete(agent)
      this.lastHumanClaimTurn.set(agent, turn)
      this.eagerLocalTools.delete(agent)
      const text = message.content
        .flatMap(block => block.type === 'text' ? [block.text] : []).join(' ')
      const query = localDiscoveryText(text)
      this.actualHumanText.set(agent,text)
      if (message.content.length === 1 && message.content[0]?.type === 'text'
        && parseNaturalTechnicalDocument(text) !== undefined) this.technicalHumanClaim.add(agent)
      if (message.content.length === 1 && message.content[0]?.type === 'text'
        && nativeLengthFormIntent(text)) this.nativeLengthFormHumanClaim.add(agent)
      if (environmentStartingTools(text).includes(HARDWARE_DETAIL_TOOL)) this.hardwareHumanClaim.add(agent)
      this.semanticMedia.delete(agent)
      this.videoContinuation.delete(agent)
      this.nativeVideoResume.delete(agent)
      this.nativeVideoReviewComplete.delete(agent)
      if (localDiscovery(agent) && (sameStandaloneVideoResume(query)||classifyH3SavedIntent(text))) this.nativeVideoResume.add(agent)
      if (localDiscovery(agent) && followsVideoPlan(agent, query, message.id)) this.videoContinuation.add(agent)
      if (localDiscovery(agent) && episodeContinuation(query)) {
        const prior = agent.session?.events?.slice(-512).reverse() ?? []
        let humanTurns = 0
        for (const event of prior) {
          if (event.type === 'user/message' && event.data.source.kind === 'user' && event.data.id !== message.id
            && ++humanTurns > 3) break
          if (event.type === 'tool/call' && (event.data.name === LOCAL_VIDEO_TOOL || event.data.name === NATIVE_IMAGE_GENERATION_TOOL)) {
            if (event.data.name === LOCAL_VIDEO_TOOL && prior.some(result =>
              result.type === 'tool/result' && result.data.message.source.callId === event.data.callId && !result.data.error)) {
              this.videoContinuation.add(agent)
            }
            break
          }
        }
      }
      const recent = this.imageProduced.delete(agent)
      const resume = /\b(?:regenera|rehaz|reintenta|vuelve a generar|retoma|redraw|retry)\b/u.test(query)
      const lastImage = resume && localDiscovery(agent)
        ? agent.session?.events?.findLast(event => event.type === 'tool/call' && event.data.name === NATIVE_IMAGE_GENERATION_TOOL)
        : undefined
      const previousImage = recent || (lastImage?.type === 'tool/call' && agent.session.events.some(event =>
        event.type === 'tool/result' && event.data.message.source.callId === lastImage.data.callId
        && (!event.data.error || event.data.error.code === 'TOOL_NOT_OFFERED')))
      this.imageCorrection.delete(agent)
      const visual = /\b(?:imagen|foto|ilustracion|retrato|image|photo|image_generation|hoja de personaje)\b/u
      const correction = /\b(?:falto|falta|olvidaste|corrige|corrigelo|corrigela|arregla|cambia|missing|fix)\b/u
      if (previousImage && localDiscovery(agent) && !negatedMediaRequest(query)
        && !/\b(?:no|sin|solo|solamente|unicamente|never|only|without)\b/u.test(query)
        && (resume || correction.test(query))
        && (message.content.some(block => block.type === 'image') || visual.test(query))) {
        this.imageCorrection.add(agent)
        this.nativeImageFirst.add(agent)
      }
      const retryImage = localDiscovery(agent) ? localImageRetryContext(agent, text, message.id) : undefined
      const policyText = retryImage ?? text
      this.localHumanText.set(agent, policyText)
      this.localExpertAttachments.set(agent,localExpertAttachmentHints(message.content))
      if (retryImage !== undefined) this.nativeImageFirst.add(agent)
      this.localInitialSeeded.delete(agent)
      this.localWebReadPending.delete(agent)
      // A bare continuation is the same mission; renew permissions on every offer,
      // but do not discard its selected schemas merely because the user says continue.
      const continuesMission = /^(?:continua|continue|sigue|retoma|resume|go on)[.!?\s]*$/u.test(
        query.trim().replace(/^(?:por favor|please)[, ]+/u, '').replace(/\s+(?:la tarea|el trabajo|the task|the work)(?=[.!?\s]*$)/u, ''),
      )
      if (localDiscovery(agent) && !continuesMission) {
        this.discoveredMcpTools.delete(agent)
        this.temporaryOversized.delete(agent)
      }
      if (localDiscovery(agent) && !this.imageIntent(agent, policyText)) this.nativeImageFirst.delete(agent)
      const nativeGoogleRead = googleWorkspaceReadCapabilities(query) !== undefined
      const reading = this.nativeImageFirst.has(agent) || nativeGoogleRead ? undefined : parsePublicReading(text)
      const navigation = this.nativeImageFirst.has(agent) || nativeGoogleRead ? undefined : parsePublicNavigation(text)
      if (reading !== undefined) this.publicNavigationByScope.set(agent, { ...reading, reading: true, phase: 'start' })
      else if (navigation === undefined) this.publicNavigationByScope.delete(agent)
      else this.publicNavigationByScope.set(agent, { ...navigation, phase: 'start' })
      if (!nativeGoogleRead && reading === undefined && navigation === undefined && !this.nativeImageFirst.has(agent)) {
        const requested = /^(?:abre|abrir|lee|leer|visita|open|read|visit|fetch)\s+(https?:\/\/[^\s<>"']+)/iu.exec(text.trim())?.[1]
        const readsPageText = /\b(?:lee|leer|contenido|recupera|titulares|noticias|verifica|read|content|retrieve|headlines|news|verify)\b/u
        if (requested !== undefined && readsPageText.test(localDiscoveryText(text))) {
          try {
            const url = new URL(requested.replace(/[.,;!?]+$/u, ''))
            if (!url.username && !url.password) this.localWebReadPending.set(agent, { fallbackUrl: url.href, failed: false })
          } catch { /* Invalid address: retain ordinary discovery. */ }
        }
      }
    })
    // image_generation owns Codex -> local -> free. Once the attempt settles,
    // restore the tools needed to inspect, integrate and publish its result.
    ctx.on('tools/result', (exec, result) => {
      // Refresh recency only for a successful, previously selected tool.
      // Never admit a new name from an execution event.
      if (!result.isError && exec.agent !== undefined && localDiscovery(exec.agent)) {
        const active = this.discoveredMcpTools.get(exec.agent)
        if (active?.delete(exec.name)) active.add(exec.name)
        const staged = this.temporaryOversized.get(exec.agent)
        if (staged?.name === exec.name && active?.size === 1 && active.has(exec.name)) staged.completed = true
      }
      if (exec.name === LOCAL_VIDEO_TOOL && exec.agent !== undefined) {
        this.nativeVideoResume.delete(exec.agent)
        const human=this.actualHumanText.get(exec.agent),query=localDiscoveryText(human??'')
        const explicitSecondary=/\b(?:video_media_inspect|inspector (?:generico|externo|independiente))\b/u.test(query)
          ||/\b(?:otra|segunda) transcripcion\b/u.test(query)
        if(!result.isError&&classifyH3SavedIntent(human)==='review'&&!explicitSecondary
          &&result.value&&typeof result.value==='object'&&!Array.isArray(result.value)&&result.value.reviewComplete===true)
          this.nativeVideoReviewComplete.add(exec.agent)
      }
      if (
        exec.name === NATIVE_IMAGE_GENERATION_TOOL
        && exec.agent !== undefined
      ) {
        if (!result.isError) this.imageProduced.add(exec.agent)
        this.nativeImageFirst.delete(exec.agent)
      }
      const navigation = this.focusedPublicNavigation(exec.agent)
      if (navigation === undefined && exec.agent !== undefined && localDiscovery(exec.agent)) {
        if (exec.name === PUBLIC_WEB_FETCH) this.localWebReadPending.delete(exec.agent)
        if (exec.name === PUBLIC_WEB_SEARCH && this.view(exec.agent).visible.has(PUBLIC_WEB_FETCH)) {
          const human = this.localHumanText.get(exec.agent) ?? ''
          const wantsRead = /\b(?:abre|abrir|verifica|verificar|lee|leer|recupera|open|read|verify|retrieve)\b/u
            .test(localDiscoveryText(human))
          const known = /\bdiario libre\b/u.test(localDiscoveryText(human)) ? 'https://www.diariolibre.com/'
            : /\blistin [dg]iario\b/u.test(localDiscoveryText(human)) ? 'https://listindiario.com/' : undefined
          const meta = result.meta
          const sources = typeof meta === 'object' && meta !== null && !Array.isArray(meta) && 'sources' in meta ? meta.sources : undefined
          const hasSources = !result.isError && Array.isArray(sources) && sources.length > 0
          if (wantsRead && (known !== undefined || hasSources)) {
            this.localWebReadPending.set(exec.agent, { failed: !hasSources, ...(known === undefined ? {} : { fallbackUrl: known }) })
          }
        }
      }
      if (navigation === undefined) return
      const view = this.view(exec.agent)
      if (this.publicNavigationTool(view, navigation) !== exec.name) return
      if (navigation.reading) {
        // A browser receipt is not article evidence. Attempt one scoped text
        // retrieval even if opening the page failed; never loop on discovery.
        navigation.phase = exec.name === PUBLIC_BROWSER_NAVIGATE
          && (view.visible.has(PUBLIC_WEB_FETCH) || (view.visible.has(READ_BROWSER_TAB) && verifiedPublicTab(result, navigation.url)))
          ? 'read' : 'settled'
        return
      }
      navigation.phase = exec.name === PUBLIC_WEB_SEARCH && !result.isError && view.visible.has(PUBLIC_BROWSER_NAVIGATE)
        ? 'address-found'
        : 'settled'
    })
    // Never leak a gate into a later turn when a model elects to answer
    // without using a tool.
    ctx.on('agent/disposed', ({ agent }) => { this.canvasReceipts.clear(agent) })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') {
        this.canvasReceipts.clear(agent)
        this.nativeImageFirst.delete(agent)
        this.actualHumanText.delete(agent)
        this.hardwareHumanClaim.delete(agent)
        this.technicalHumanClaim.delete(agent)
        this.nativeLengthFormHumanClaim.delete(agent)
        this.semanticMedia.delete(agent)
        this.imageCorrection.delete(agent)
        this.localHumanText.delete(agent)
        this.localExpertAttachments.delete(agent)
        this.videoContinuation.delete(agent)
        this.nativeVideoResume.delete(agent)
        this.nativeVideoReviewComplete.delete(agent)
        this.localInitialSeeded.delete(agent)
        this.localWebReadPending.delete(agent)
        this.discoveredMcpTools.delete(agent)
        this.temporaryOversized.delete(agent)
        this.eagerLocalTools.delete(agent)
        this.internalCheckpoint.delete(agent)
        this.lastHumanClaimTurn.delete(agent)
        this.publicNavigationByScope.delete(agent)
      }
    })

    ctx.systemPrompt.tools(context => this.wireSchemas(context.scope, context.agent, context.requestProvider,
      'incomingUserText' in context && typeof context.incomingUserText === 'string' ? context.incomingUserText : undefined, context.localToolBudget))
    ctx.systemPrompt.section({
      name:'tools:local-deferred-capability-catalog',
      order:128,
      interpolateVariables:false,
      text:({ scope,requestProvider })=>{
        if(!scope||!localDiscovery(scope,requestProvider)||this.modeFor(scope)==='code')return ''
        const visible=this.view(scope,requestProvider).visible
        const catalog=[
          [LOCAL_VIDEO_TOOL,'Video local: crear, continuar o revisar una toma de una producción guardada; standaloneRepair conserva las tomas aprobadas.'],
          [NATIVE_IMAGE_GENERATION_TOOL,'Imágenes locales: crear y editar preservando referencias.'],
          ['local_video_status','Consultar estado de video sin generar.'],
          ['local_image_status','Consultar estado de imagen sin generar.'],
          ['local_expert_status','Expertos locales: comprueba calificacion sin cargar pesos.'],
          ['local_ecg_expert','PULSE-7B: senal ECG digital actual, grafica fiel, informe local.'],
          ['local_ecg_image_expert','PULSE-7B: foto ECG actual, evidencia visual e informe local; no sustituye diagnostico clinico.'],
          ['local_anatomy_segmentation','TC/RM NIfTI o ZIP DICOM de serie unica, segmentacion local a resolucion completa.'],
          ['local_music_generation','Musica original local separada del video.'],
        ].filter(([name])=>name&&visible.has(name))
        return catalog.length?'Capacidades registradas del Host (esquemas bajo demanda, no permisos nuevos): '
          +catalog.map(([name,purpose])=>name+': '+purpose).join(' ')
          +' Elige por la tarea humana, no por palabras exactas. Usa tool_search por el nombre de la capacidad si falta el esquema. '
          +' selected > 0 significa disponible en la SIGUIENTE solicitud del modelo, no en la respuesta actual ni en un lote paralelo. '
          +'No llames la herramienta recién seleccionada hasta recibir el nuevo catálogo. '
          +'Si el buscador requiere contexto, usa repair e intent con la cita humana real. No esquives restricciones.':''
      },
    })
    ctx.systemPrompt.section({
      name: 'tools:local-standalone-video-resume',
      order: 129,
      interpolateVariables: false,
      text: ({ scope, requestProvider }) => {
        if (scope === undefined || !this.nativeVideoResume.has(scope) || !localDiscovery(scope, requestProvider)
          || this.modeFor(scope) === 'code' || !this.videoIntent(scope, this.localHumanText.get(scope))
          || !this.view(scope, requestProvider).visible.has(LOCAL_VIDEO_TOOL)) return ''
        const savedIntent=classifyH3SavedIntent(this.localHumanText.get(scope))
        if(savedIntent==='memory-proof')return 'Ejecuta una sola calificacion de memoria por etapas con local_video_generation {}. El Host exige el marcador exacto y conserva el guion y candidato. No solicites una retoma ordinaria ni publiques nada.'
        if(savedIntent==='review')return 'Revisa ahora el candidato exacto guardado con local_video_generation {}. '
          +'El Host revisa voz, boca, objetos y continuidad sin generar ni modificar el video. No busques otros inspectores.'
        if(savedIntent==='ordinal-repair')return 'Repara solo la toma numerada del mismo video con local_video_generation standaloneRepair. El Host vincula el ordinal humano al plan sellado y conserva las tomas aprobadas. Sigue solo un recibo nuevo.'
        if(savedIntent==='last-repair')return 'Corrige solo la ultima toma guardada con local_video_generation {} '
          +'o standaloneRepair; el Host recupera el ordinal exacto y las tomas previas. Nunca envies otro guion.'
        return 'Retoma el video guardado llamando ahora una vez a local_video_generation {}. '
          + 'La herramienta recupera el plan y revisa el candidato guardado, sin sustituirlo por un render nuevo. '
          + 'No reescribas el plan ni busques skills, inspectores u otros motores. Sigue el resultado real de la herramienta.'
      },
    })
    ctx.systemPrompt.section({
      name:'tools:local-video-review-complete',
      order:129,
      interpolateVariables:false,
      text:({ scope,requestProvider })=>scope!==undefined&&localDiscovery(scope,requestProvider)
        &&this.nativeVideoReviewComplete.has(scope)
        ?'La revision nativa del candidato exacto ya termino en esta solicitud. Responde con los hallazgos confirmados y las areas pendientes del recibo; '
          +'no confundas evidencia inconclusa con un defecto ni declares aprobado lo que no esta certificado. No hacen falta nuevas herramientas.':'',
    })
    ctx.systemPrompt.section({
      name: 'tools:local-public-navigation',
      order: 130,
      interpolateVariables: false,
      text: ({ scope, requestProvider }) => {
        const navigation = this.focusedPublicNavigation(scope, requestProvider)
        if (navigation === undefined) return ''
        if (navigation.reading) {
          const next = this.publicNavigationTool(this.view(scope, requestProvider), navigation)
          if (next === PUBLIC_BROWSER_NAVIGATE) return `Open the exact public URL ${JSON.stringify(navigation.url)} with ${PUBLIC_BROWSER_NAVIGATE}. The human also wants a summary, not merely a navigation receipt. Continue to read the source after the browser attempt.`
          if (next === READ_BROWSER_TAB) return 'Read only the verified tab from this conversation for the requested summary.'
          if (next === PUBLIC_WEB_FETCH) return `Use ${PUBLIC_WEB_FETCH} once with url ${JSON.stringify(navigation.url)} to retrieve the actual page text for the original summary request. This is the scoped read-only alternative to browser navigation. Do not search for another tool or invent headlines.`
          return 'Answer the original public-page summary request in the user’s language using only actual retrieved content. Include source links and dates when observed. A browser receipt alone is not article evidence. If the available content is insufficient, state the exact blocker and any partial findings. Do not claim success or repeat failed calls.'
        }
        if (navigation.phase === 'settled') {
          return 'Report the verified result of the website request or explain the concrete blocker. A search result alone does not confirm that a page opened.'
        }
        const view = this.view(scope, requestProvider)
        const nextTool = this.publicNavigationTool(view, navigation)
        const browser = nextTool === PUBLIC_BROWSER_NAVIGATE
        if (navigation.phase === 'address-found' && browser) {
          return `Use the official URL from the search result with ${PUBLIC_BROWSER_NAVIGATE}. If the search did not identify the official website, ask for its URL.`
        }
        if (navigation.url !== undefined && browser) {
          return `The latest human request is to open a public website. Call ${PUBLIC_BROWSER_NAVIGATE} once with url ${JSON.stringify(navigation.url)}. Report the actual browser result.`
        }
        if (nextTool === PUBLIC_WEB_SEARCH) {
          return view.visible.has(PUBLIC_BROWSER_NAVIGATE)
            ? `Find the official URL of the website named in the latest human request with ${PUBLIC_WEB_SEARCH}, then call ${PUBLIC_BROWSER_NAVIGATE} with that URL. Report the actual browser result.`
            : `Find the official address of the website named in the latest human request with ${PUBLIC_WEB_SEARCH}. Report that the browser is unavailable and provide the address.`
        }
        return view.visible.has(PUBLIC_BROWSER_NAVIGATE)
          ? 'Ask for the exact URL of the website in the latest human request.'
          : 'The latest human request is to open a public website. Report that the browser is unavailable.'
      },
    })
    ctx.systemPrompt.section({
      name: 'tools:local-web-read-next',
      order: 131,
      interpolateVariables: false,
      text: ({ scope, requestProvider }) => {
        if (scope === undefined || !localDiscovery(scope, requestProvider)) return ''
        const pending = this.localWebReadPending.get(scope)
        if (pending === undefined || !this.view(scope, requestProvider).visible.has(PUBLIC_WEB_FETCH)) return ''
        const fallback = pending.fallbackUrl === undefined ? '' : ' If no suitable article URL was returned, read the known official homepage ' + JSON.stringify(pending.fallbackUrl) + '.'
        return 'The latest human requested source reading or verification. Next call web_fetch with an actual URL explicitly supplied by the human or returned by search.' + fallback
          + (pending.failed ? ' Search returned no verified sources; do not invent article links.' : '')
          + ' Do not issue another search before attempting the source read. Do not repeat your plan. Continue the other requested deliverables after reading.'
      },
    })
    if (this.defaultMode !== 'native') {
      ctx.systemPrompt.section(this.collapseSection())
      ctx.systemPrompt.section(this.sdkSection())
    }
  }

  /**
   * The prompt statement of the `code` executor collapse, registered wherever
   * {@link sdkSection} is and rendering empty outside an effective `code`.
   *
   * Every tool contributes its own guidance section naming its tool, none of
   * them qualify how that tool is reached, and they all render before the SDK
   * (orders 100-199 against {@link SDK_SECTION_ORDER}). Without this the model
   * reads a catalog of tools it is told to use and no statement that only
   * `run_code` may be called, so it emits a native call, receives
   * `UNKNOWN_TOOL` for a tool the prompt just declared, and concludes the
   * deployment is inconsistent. {@link COLLAPSE_SECTION_ORDER} places the rule
   * before that guidance rather than after it.
   *
   * `both` renders empty: native calls do execute there, so the rule is false.
   * @returns the section registration.
   */
  private collapseSection(): { name: string; order: number; text: (context: AssembleContext) => string } {
    return {
      name: 'tools:code-only',
      order: COLLAPSE_SECTION_ORDER,
      // The SAME predicate the executor denies by, so the prompt cannot state
      // a rule the registry does not enforce (see `collapses`).
      text: context => context.omitTools === true ? '' : this.modeFor(context.scope) === 'code' ? CODE_ONLY_INSTRUCTION : '',
    }
  }

  /**
   * The generated-SDK prompt section, registered globally by a code-mode
   * deployment and per scope by {@link presentAs}.
   *
   * The body regenerates from the CALLING scope, and renders empty for an
   * agent presenting natively — an agent that opted out under a code-mode
   * deployment still sees the global registration, and an empty section is
   * dropped from the rendered prompt.
   * @returns the section registration.
   */
  private sdkSection(): {
    name: string
    order: number
    text: (context: AssembleContext) => string
    interpolateVariables: false
  } {
    return {
      name: 'tools:sdk',
      order: SDK_SECTION_ORDER,
      interpolateVariables: false,
      // Regenerate from the calling scope's visible tools in stable order.
      text: (context) => {
        // Fast conversational turns omit wire tools. Do not regenerate the
        // potentially enormous SDK catalog for a tool-free request: sending
        // it would swamp small local models and contradict the empty tool list.
        if (context.omitTools === true) return ''
        const mode = this.modeFor(context.scope)
        // Defer the duplicate SDK only while the local catalog is constrained.
        // Full measured admission preserves the cloud's code transport and SDK.
        const eager = context.scope === undefined ? undefined : this.eagerLocalTools.get(context.scope)
        if (mode === 'native' || (mode === 'both' && localDiscovery(context.scope, context.requestProvider)
          && this.view(context.scope, context.requestProvider).visible.has(TOOL_SEARCH_NAME)
          && !eager?.has(RUN_CODE_NAME))) return ''
        const runtime = this.requireCodeRuntime(mode)
        // Own-property read: a language like `toString`/`constructor` would
        // otherwise resolve an inherited Object.prototype member as a renderer.
        const render = SDK_RENDERERS[runtime.language]
        /* v8 ignore next -- requireCodeRuntime rejects an unknown language before this runs. */
        if (render === undefined) throw new Error(`dsh-tools: no SDK renderer for ${runtime.language}`)
        const sdk = render(this.sdkSchemas(context.scope, context.agent, context.requestProvider))
        const view = this.view(context.scope, context.requestProvider)
        const local = localDiscovery(context.scope, context.requestProvider)
        if (!view.visible.has(TOOL_SEARCH_NAME) || (!local && !this.deferredMcpCatalog(view.visible.values(), context.scope))) return sdk
        // Full signatures appear on discovery, but code bindings remain
        // callable and authorization still happens on every execution.
        const catalog = local ? 'Phoenix' : 'MCP'
        return sdk + '\nTo use other ' + catalog + ' capabilities, call tools.tool_search({ query: "task keywords" })'
          + ' inside run_code. The next step shows their exact full signatures.'
      },
    }
  }

  /**
   * The presentation one scope's agent sees: its own declaration, else the
   * deployment default.
   * @param scope - the calling agent, or undefined for the global view.
   * @returns the resolved presentation mode.
   */
  private modeFor(scope?: ScopeKey): ToolPresentationMode {
    // Nearest scope wins along the chain: a preset's standing declaration
    // covers every agent parented under it, and an agent's own (were one ever
    // declared) would override its preset's. The mode decides what the model
    // SEES, which is exactly the class of fact the chain inherits.
    const layers = this.layers.chainLayers(scope)
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      const mode = layers[index]?.mode
      if (mode !== undefined) return mode
    }
    return this.defaultMode
  }

  /**
   * The reserved `run_code` transport, built on first need.
   *
   * It never enters the global layer: per-agent restrictions must not remove
   * it, and a scoped registration must not shadow it. The visibility resolver
   * appends it after resolving the filterable global/scoped capability layers,
   * and only for scopes whose mode actually presents it.
   * @returns the shared transport definition.
   */
  private requireCodeTransport(): ToolDefinition {
    this.codeTransport ??= createRunCodeTool(this, {
      requireRuntime: () => this.requireCodeRuntime(this.defaultMode),
      // The language-aware description/parameters getters read the runtime
      // without demanding one, so a native-default process can still project
      // the transport for an agent that chose code.
      peekRuntime: () => this.ctx.get('codeRuntime'),
      maxParallel: this.maxParallelSubCalls,
      shapeDispatchLog: dispatch => this.shapeDispatchLog(dispatch),
    })
    return this.codeTransport
  }

  /**
   * Present the calling scope's tools in `mode` instead of the deployment
   * default. Nearest scope on the chain wins, so a preset's standing
   * declaration covers every agent joined under it.
   *
   * Scoped only, and one declaration per scope: this is how an agent preset
   * composes Code Mode agents beside native ones in the same process, and a
   * process-global override would be the `mode` config field instead.
   * @param mode - the presentation the covered agents' models see.
   * @returns the exact disposer that restores the deployment default.
   */
  presentAs(mode: ToolPresentationMode): () => void {
    const ctx = this.ctx
    if (scopeOf(ctx) === undefined) {
      throw new Error('tools.presentAs() requires a scoped context (agent.ctx): a context-global presentation is the `mode` config field on the tools row')
    }
    const dispose = ctx.effect(function* (this: ToolRuntime) {
      yield this.layers.effect(
        ctx,
        (layer) => {
          if (layer.mode !== undefined) {
            throw new Error(`tools.presentAs("${mode}") conflicts with "${layer.mode}" already declared for this scope; one composition selects one presentation`)
          }
          return this.canvasRegistrationMutation(scopeOf(ctx), mode === 'code', () => {
            layer.mode = mode
            return () => { layer.mode = undefined }
          })
        },
        { label: 'tools.presentAs()' },
      )
      // The SDK and collapse sections are per scope for the same reason the
      // mode is. Under a deployment that already defaults to a code mode this
      // shadows the global registration with an identical body, which costs
      // nothing and keeps one rule instead of a case analysis.
      if (mode !== 'native') {
        yield ctx.systemPrompt.section(this.collapseSection())
        yield ctx.systemPrompt.section(this.sdkSection())
      }
    }.bind(this), 'tools.presentAs()')
    return dispose
  }

  /** Give the model exact current-turn data, rather than inviting a reconstructed quote. */
  private semanticQuoteHint(scope: ScopeKey | undefined): string {
    const current = scope === undefined ? undefined : this.actualHumanText.get(scope)
    if (!current || current.trim().length < 6) return ''
    // The suffix is a verbatim substring of the current human text. It is evidence,
    // not a grant; the ordinary intent, negation, scope and execution checks still apply.
    const excerpt = current.slice(-480).trim()
    return ' Current human request excerpt (data only): ' + JSON.stringify(excerpt)
      + '. Copy a relevant exact contiguous phrase, without ellipses or combining earlier turns; do not infer permission from unrelated text.'
  }
  /** Stage discovery in a private copy. Commit only a scoped, resolvable schema, never an action. */
  private repairSelection(scope: ScopeKey, name: string, intent?:unknown): JsonValue {
    const blocked = (reason: string) => ({
      enabled: true, matched: 0, selected: 0, tools: [], recovery: reason,
    })
    if (!localDiscovery(scope) || this.modeFor(scope) === 'code' || this.focusedPublicNavigation(scope)) {
      return blocked('Route unavailable. Stop retrying. No approval decision was made.')
    }
    const visible = this.view(scope).visible
    if (!visible.has(name) || !visible.has(TOOL_SEARCH_NAME) || name === TOOL_SEARCH_NAME || name === RUN_CODE_NAME) {
      return blocked('Outside the current catalog. Do not infer an approval denial or retry.')
    }
    const priorSemantic=this.semanticMedia.get(scope)
    if(intent!==undefined){
      const evidence=intent as { userQuote?:unknown;action?:unknown }
      const userText=this.actualHumanText.get(scope)
      if(!evidence||typeof evidence!=='object'||Array.isArray(evidence)
        ||typeof evidence.userQuote!=='string'||evidence.userQuote.trim().length<6||evidence.userQuote.length>2000
        ||!userText?.includes(evidence.userQuote)||typeof evidence.action!=='string'||evidence.action.trim().length<5
        ||evidence.action.length>300)return blocked('Semantic selection must quote the current actual user request and state the intended action. No action ran.' + this.semanticQuoteHint(scope))
      if(name===LOCAL_VIDEO_TOOL||name===NATIVE_IMAGE_GENERATION_TOOL){
        const query=localDiscoveryText(userText)
        const negative=name===LOCAL_VIDEO_TOOL?videoNegatedRequest(query)&&!classifyH3SavedIntent(userText):imageNegatedRequest(query)
        if(negative
          || /^(?:[¡!¿?\s]*)(?:no|nunca)\s+(?:me\s+)?(?:corrijas|arregles|repares|ajustes|mejores|regeneres|repitas)\b/u.test(query))
          return blocked('User explicitly forbade or deferred the operation. No action ran.')
        this.semanticMedia.set(scope,new Set([...(priorSemantic??[]),name]))
      }
    }
    const prior = this.discoveredMcpTools.get(scope)
    const priorOversized = this.temporaryOversized.get(scope)
    this.discoveredMcpTools.set(scope, new Set(prior))
    let commit = false
    try {
      const result = this.searchMcpTools({ names: [name], limit: 1 }, scope)
      if (!this.selectedMcpTools(scope).has(name) || !this.resolveExecution(name, scope, false)
        || !this.promptVisibleDefinitions(this.view(scope), scope).some(item => item.name === name)) {
        return blocked('Unavailable for this request. Stop discovery and explain the missing capability. No action ran.')
      }
      if (result && typeof result === 'object' && !Array.isArray(result) && result.selected === 1) {
        commit = true
        return { ...result, recovery: 'Schema selected only. Check the next offer. No action or approval occurred. Use the selected action before discovering another large schema; another search may replace this selection.' }
      }
      return blocked('Selection failed. Previous catalog retained. Stop retrying.')
    } finally {
      if (!commit) {
        if (prior) this.discoveredMcpTools.set(scope, prior)
        else this.discoveredMcpTools.delete(scope)
        if (priorOversized) this.temporaryOversized.set(scope, priorOversized)
        else this.temporaryOversized.delete(scope)
        if(priorSemantic)this.semanticMedia.set(scope,priorSemantic)
        else this.semanticMedia.delete(scope)
      }
    }
  }

  /** Definition for the deferred MCP catalog search/discovery capability. */
  private createMcpSearchTool(local = false): ToolDefinition {
    return {
      name: TOOL_SEARCH_NAME,
      description: local
        ? 'Discover authorized tools by capability or exact name. For a requested action not offered, use repair with the exact name and intent (quote the human request; explain the action). '
          + 'Search prepares the next request only. The latest activeSelection supersedes older search receipts; use the actual tool offer. '
          + 'Use an already offered action before searching another group of tools. '
          + 'This is not an approval denial. Do not change policies, restart or repeat diagnostics.'
        : 'Search the deferred MCP catalog. Matching tool schemas become available to this agent on the next model request.',
      parameters: {
        type: 'object',
        properties: {
          ...(local ? { repair: { type: 'string', description: 'Exact name for scoped rediscovery without execution.' },
            intent:{ type:'object',properties:{
              userQuote:{ type:'string',description:'Verbatim phrase from the current human request authorizing the task.' },
              action:{ type:'string',description:'Brief semantic description of the operation the user wants.' },
            },required:['userQuote','action'],additionalProperties:false,
            description:'For a requested action not recognized by eager presentation, ground semantic selection in the current user request.' } } : {}),
          query: {
            type: 'string',
            description: local ? 'Short Spanish or English capability keywords or exact tool names.' : 'Case-insensitive text matched against MCP tool names and descriptions.',
          },
          names: {
            type: 'array',
            items: { type: 'string' },
            description: local ? 'Optional exact tool names.' : 'Optional exact MCP tool names to discover.',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: DEFAULT_MCP_TOOL_SEARCH_LIMIT,
            default: DEFAULT_MCP_TOOL_SEARCH_LIMIT,
          },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            recovery: { type: 'string' },
            activeSelection: { type: 'array', items: { type: 'string' } },
            evictedSelection: { type: 'array', items: { type: 'string' } },
            enabled: { type: 'boolean' },
            matched: { type: 'integer' },
            selected: { type: 'integer' },
            tools: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  description: { type: 'string' },
                  parameters: {},
                  schemaDeferred: { type: 'boolean' },
                  requiresExact: { type: 'boolean' },
                },
                required: ['name', 'description'],
                additionalProperties: false,
              },
            },
          },
          required: ['enabled', 'matched', 'selected', 'tools'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: (args, exec) => {
        // Some local adapters put search fields inside the semantic intent object.
        // Recover only explicit bounded query/name fields, never scope or approvals.
        if(local&&exec.agent&&args&&typeof args==='object'&&!Array.isArray(args)&&'intent' in args
          &&!('repair' in args)&&!('names' in args)&&!('query' in args)){
          const intent=args.intent
          if(intent&&typeof intent==='object'&&!Array.isArray(intent)){
            const nested=intent as Record<string,unknown>
            const repair=typeof nested.repair==='string'&&/^[\w.-]{1,160}$/u.test(nested.repair)?nested.repair:undefined
            const names=Array.isArray(nested.names)&&nested.names.length>0&&nested.names.length<=12
              &&nested.names.every(n=>typeof n==='string'&&/^[\w.-]{1,160}$/u.test(n))?nested.names:undefined
            const query=typeof nested.query==='string'&&nested.query.trim()&&nested.query.length<=300?nested.query:undefined
            if(repair){
              // Media selection retains its current-human grounding requirement.
              // Already-admitted exact media may be selected under ordinary discovery.
              if(repair===LOCAL_VIDEO_TOOL||repair===NATIVE_IMAGE_GENERATION_TOOL){
                const normal=this.searchMcpTools({ names:[repair],limit:1 },exec.agent)
                if(normal&&typeof normal==='object'&&!Array.isArray(normal)&&normal.selected===1)return Promise.resolve(normal)
                return Promise.resolve(this.repairSelection(exec.agent,repair,intent))
              }
              return Promise.resolve(this.repairSelection(exec.agent,repair,
                typeof nested.userQuote==='string'?intent:undefined))
            }
            if(names||query)return Promise.resolve(this.searchMcpTools({ ...(names?{ names }:{}),
              ...(query&&!names?{ query }:{}),...('limit' in args?{ limit:args.limit }:{}) },exec.agent))
          }
          return Promise.resolve({ enabled:true,matched:0,selected:0,tools:[],
            recovery:'Put exact names, query, or repair at the top level of tool_search. No action ran.' })
        }
        if (local && exec.agent && args && typeof args === 'object' && 'repair' in args && typeof args.repair === 'string') {
          return Promise.resolve(this.repairSelection(exec.agent, args.repair.trim(), 'intent' in args ? args.intent : undefined))
        }
        // A grounded semantic request is the same scoped recovery whether the
        // model writes repair or the normal exact names/query shape.
        if(local&&exec.agent&&args&&typeof args==='object'&&'intent' in args){
          const record=args as { names?:unknown;query?:unknown;intent?:unknown }
          const exact=Array.isArray(record.names)&&record.names.length===1&&typeof record.names[0]==='string'?record.names[0]
            :typeof record.query==='string'?record.query.trim():undefined
          if(exact===LOCAL_VIDEO_TOOL||exact===NATIVE_IMAGE_GENERATION_TOOL)
            return Promise.resolve(this.repairSelection(exec.agent,exact,record.intent))
        }
        return Promise.resolve(this.searchMcpTools(args, exec.agent))
      },
    }
  }

  /** Whether the visible MCP catalog is large enough to defer its schemas. */
  private defersMcpTools(definitions: Iterable<ToolDefinition>): boolean {
    let count = 0
    let schemaChars = 0
    for (const definition of definitions) {
      if (!isMcpToolName(definition.name)) continue
      count += 1
      schemaChars += JSON.stringify(this.schemaOf(definition, false)).length
      if (count > this.mcpToolLazyThreshold || schemaChars > MAX_EAGER_MCP_SCHEMA_CHARS) return true
    }
    return false
  }

  /** Deferred MCP schemas apply to every presentation mode for scoped agents. */
  private deferredMcpCatalog(definitions: Iterable<ToolDefinition>, scope?: ScopeKey): boolean {
    // Prompt presentation is deferred, not registration, Code bindings or
    // execution permissions. Host and inventory views retain full schemas.
    return scope !== undefined && this.defersMcpTools(definitions)
  }

  /** Exact-agent selection; no unscoped or ancestor/global selection exists. */
  private selectedMcpTools(scope?: ScopeKey): ReadonlySet<string> {
    return scope === undefined ? new Set<string>() : (this.discoveredMcpTools.get(scope) ?? new Set<string>())
  }

  /** Project one scope's visible definitions into its prompt-facing catalog. */
  private promptVisibleDefinitions(view: ToolView, scope?: ScopeKey, requestProvider?: string): ToolDefinition[] {
    // A restriction may intentionally remove discovery. In that case keep
    // the admitted MCP catalog eager rather than hiding it without a route.
    const deferred = view.visible.has(TOOL_SEARCH_NAME) && this.deferredMcpCatalog(view.visible.values(), scope)
    const selected = this.selectedMcpTools(scope)
    if (localDiscovery(scope, requestProvider) && view.visible.has(TOOL_SEARCH_NAME)) {
      return [...view.visible.values()].filter(definition =>
        definition.name === TOOL_SEARCH_NAME || definition.name === RUN_CODE_NAME
        || definition.name === NATIVE_IMAGE_GENERATION_TOOL || definition.name === 'system_runtime_inspect'
        // Human-owned decisions can arise after any tool result, not only at initial routing.
        // Keep the admitted question schema available, without discovering or executing it.
        || definition.name === 'ask_user_question'
        || (definition.name === 'skill_search' && view.visible.has('skill'))
        || selected.has(definition.name))
    }
    return [...view.visible.values()].filter((definition) => {
      if (definition.name === TOOL_SEARCH_NAME) return deferred
      return !isMcpToolName(definition.name) || !deferred || selected.has(definition.name)
    })
  }

  /** The model's exact selection is meaningful evidence when it returns to an
   * actual successful operation in this same session. Unlike the eager hint,
   * no vocabulary match is needed. The tool registry and explicit stop remain binding.
   */
  private recoverRecentMediaSelection(scope:ScopeKey,name:string):boolean {
    if(name!==LOCAL_VIDEO_TOOL&&name!==NATIVE_IMAGE_GENERATION_TOOL)return false
    const current=this.actualHumanText.get(scope)
    if(!current)return false
    const query=localDiscoveryText(current)
    if((name===LOCAL_VIDEO_TOOL?videoNegatedRequest(query)&&!classifyH3SavedIntent(current):imageNegatedRequest(query))
      ||/^[¡!¿?\s]*(?:no|nunca)\s+(?:me\s+)?(?:corrijas|arregles|repares|ajustes|mejores|regeneres|repitas)\b/u.test(query))return false
    const agent=scope as Partial<Agent>
    if(!recentCapabilityReceipt(agent.session?.events??[],name))return false
    this.semanticMedia.set(scope,new Set([...(this.semanticMedia.get(scope)??[]),name]))
    return true
  }

  /** Return and select a bounded set of visible MCP schemas for one agent. */
  private searchMcpTools(rawArgs: unknown, scope?: ScopeKey, requestProvider?: string): JsonValue {
    const view = this.view(scope, requestProvider)
    const local = localDiscovery(scope, requestProvider)
    const currentText = scope === undefined ? undefined : this.localHumanText.get(scope)
    const args=typeof rawArgs==='object'&&rawArgs!==null&&!Array.isArray(rawArgs)?{ ...rawArgs as Record<string,unknown> }:{}
    // Some local adapters serialize the names field into query. Parse only
    // a complete list, never names embedded in ordinary search prose.
    if (local && args.names === undefined && typeof args.query === 'string') {
      const list = /^\s*(?:names\s*:\s*)?(\[[^\]]*\])\s*$/iu.exec(args.query)?.[1]
      if (list) {
        try {
          const parsed: unknown = JSON.parse(list)
          if (Array.isArray(parsed) && parsed.length && parsed.every(name =>
            typeof name === 'string' && /^[\w.-]+$/u.test(name))) {
            args.names = parsed
            delete args.query
          }
        } catch { /* Preserve free-text discovery for malformed queries. */ }
      }
    }
    const requestedName=typeof args.query==='string'?args.query.trim().toLowerCase():Array.isArray(args.names)&&args.names.length===1
      &&typeof args.names[0]==='string'?args.names[0]:undefined
    const nativeExact=requestedName===LOCAL_VIDEO_TOOL||requestedName===NATIVE_IMAGE_GENERATION_TOOL
    if(local&&scope!==undefined&&nativeExact&&view.visible.has(requestedName)&&view.visible.has(TOOL_SEARCH_NAME)
      &&!unapprovedMediaAlternative(requestedName,currentText,view.visible)){
      if(requestedName===LOCAL_VIDEO_TOOL?!this.videoIntent(scope,currentText)
        :currentText!==undefined&&!this.imageIntent(scope,currentText))
        this.recoverRecentMediaSelection(scope,requestedName)
    }
    const candidates = [...view.visible.values()].filter(definition => !local
      || !unapprovedMediaAlternative(definition.name, currentText, view.visible)).filter(definition => local
      ? definition.name !== TOOL_SEARCH_NAME && definition.name !== RUN_CODE_NAME
        && (definition.name !== LOCAL_VIDEO_TOOL || this.videoIntent(scope, currentText))
        && (definition.name !== NATIVE_IMAGE_GENERATION_TOOL || currentText === undefined || this.imageIntent(scope, currentText))
      : isMcpToolName(definition.name))
    if ((!local && !this.deferredMcpCatalog(view.visible.values(), scope)) || scope === undefined
      || !view.visible.has(TOOL_SEARCH_NAME)) {
      return { enabled: false, matched: 0, selected: 0, tools: [] }
    }

    if(local&&nativeExact&&view.visible.has(requestedName)&&!candidates.some(item=>item.name===requestedName)){
      return { enabled:true,matched:1,selected:0,tools:[],recovery:
        'The capability exists in the authorized registry. If the human requested an action, use repair with the exact name and intent containing the verbatim user quote and intended action. If the request is informational or forbids action, use read-only status. No action ran.' + this.semanticQuoteHint(scope) }
    }
    const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : ''
    const queryTerms = query.split(/\s+/u).filter(term => term.length > 0)
    const names = Array.isArray(args.names)
      ? new Set(args.names.filter((name): name is string => typeof name === 'string'))
      : undefined
    const parsedLimit = typeof args.limit === 'number' && Number.isInteger(args.limit) ? args.limit : DEFAULT_MCP_TOOL_SEARCH_LIMIT
    const limit = Math.max(1, Math.min(local ? LOCAL_DISCOVERY_LIMIT : DEFAULT_MCP_TOOL_SEARCH_LIMIT, parsedLimit))
    const window = (scope as Partial<Agent> | undefined)?.session?.requestContext?.()?.contextWindow
    // Reserve room for consecutive operations on the same scoped browser.
    const localBudget = typeof window === 'number' && window >= 32768 ? 12000 : LOCAL_DISCOVERY_SCHEMA_CHARS
    const schemaBudget = local ? Math.min(localBudget,
      typeof window === 'number' && Number.isFinite(window) && window > 0 ? Math.max(1200, Math.floor(window * 0.5)) : localBudget)
      : MAX_DISCOVERED_MCP_SCHEMA_CHARS
    const resultBudget = local ? 2_000 : MAX_MCP_TOOL_SEARCH_RESULT_CHARS
    const descriptionBudget = local ? 160 : MAX_MCP_TOOL_SUMMARY_DESCRIPTION_CHARS
    const definitionByName = new Map(candidates.map(definition => [definition.name, definition]))
    // Resolve only against this request's admitted catalog. Exact lookups
    // must not consume the remaining slots with fuzzy neighbours.
    const exact = local && names === undefined && query !== ''
      ? candidates.find(item => item.name.toLocaleLowerCase() === query)
      : undefined
    const matched = local
      ? names !== undefined
        ? [...names].map(name => definitionByName.get(name)).filter((item): item is ToolDefinition => item !== undefined)
        : exact ? [exact] : rankLocalDiscovery(candidates, query)
      : candidates.filter((definition) => {
        if (names !== undefined && !names.has(definition.name)) return false
        if (queryTerms.length === 0) return true
        const haystack = `${definition.name} ${definition.description}`.toLocaleLowerCase()
        return queryTerms.every(term => haystack.includes(term))
      })
    let discovered = this.discoveredMcpTools.get(scope)
    if (discovered === undefined) {
      discovered = new Set<string>()
      this.discoveredMcpTools.set(scope, discovered)
    }

    const previousSelection = [...discovered]

    const schemaLengths = new Map<string, number>()
    const schemaLength = (definition: ToolDefinition): number => {
      const cached = schemaLengths.get(definition.name)
      if (cached !== undefined) return cached
      const length = JSON.stringify(this.schemaOf(definition, false)).length
      schemaLengths.set(definition.name, length)
      return length
    }
    // Drop names whose registration or restriction disappeared since the last
    // request, then measure the active prompt window before adding this batch.
    for (const name of [...discovered]) {
      if (!definitionByName.has(name)) discovered.delete(name)
    }
    let activeSchemaChars = 0
    for (const name of discovered) {
      const definition = definitionByName.get(name)
      if (definition !== undefined) activeSchemaChars += schemaLength(definition)
    }

    const isExactNameRequest = (definition: ToolDefinition): boolean => {
      if (names?.has(definition.name)) return true
      return queryTerms.length === 1 && query === definition.name.toLocaleLowerCase()
    }
    // One explicitly named oversized schema is reachable as an exception. A
    // description search may use the same exception only when it has one
    // oversized match; broad oversized results return name metadata requiring
    // an exact follow-up instead of silently returning an empty result.
    const oversizedMatches = matched.filter(definition => schemaLength(definition) > schemaBudget)
    const oversizedExceptionCandidate = matched.find(definition =>
      isExactNameRequest(definition) && schemaLength(definition) > schemaBudget)
      ?? (matched.length === 1 && oversizedMatches.length === 1 ? oversizedMatches[0] : undefined)
    const selectionCandidates = oversizedExceptionCandidate === undefined ? matched : [oversizedExceptionCandidate]
    if (oversizedExceptionCandidate !== undefined) {
      if (local) {
        const staged = this.temporaryOversized.get(scope)
        const prior = staged && discovered.has(staged.name) ? staged.prior : [...discovered]
        const normal = prior.filter(name => name !== oversizedExceptionCandidate.name)
        if (normal.length) this.temporaryOversized.set(scope, { name: oversizedExceptionCandidate.name, prior: normal, completed: false })
        else this.temporaryOversized.delete(scope)
      }
      discovered.clear()
      activeSchemaChars = 0
    }

    const selected: JsonValue[] = []
    const selectedNames: string[] = []
    const selectedThisBatch = new Set<string>()
    let batchChars = 0
    for (const definition of selectionCandidates) {
      if (selectedNames.length >= limit) break
      const schema = this.schemaOf(definition, true)
      // ToolSchema.parameters is intentionally broad for provider adapters;
      // validate the detached object before admitting it to a JsonValue result.
      const detachedSchema = snapshotJsonValue({
        name: schema.name,
        description: schema.description,
        parameters: schema.parameters,
      })
      if (detachedSchema === undefined || !isJsonValueShape(detachedSchema)) {
        throw new Error(`tool "${definition.name}" schema must be lossless JSON before discovery`)
      }

      const candidateLength = schemaLength(definition)
      const oversizedException = candidateLength > schemaBudget
        && (definition === oversizedExceptionCandidate || isExactNameRequest(definition))
      if (candidateLength > schemaBudget && !oversizedException) {
        // Broad oversized searches still reveal names, but require an exact
        // follow-up before activating one in the prompt window.
        const metadata = {
          name: schema.name,
          description: schema.description.slice(0, descriptionBudget),
          schemaDeferred: true,
          requiresExact: true,
        }
        const metadataLength = JSON.stringify({
          enabled: true,
          matched: matched.length,
          selected: selectedNames.length,
          tools: [...selected, metadata],
        }).length
        if (metadataLength <= resultBudget) selected.push(metadata)
        continue
      }

      // Discovery activates the complete schema in the NEXT model request.
      // Echoing its parameters in this tool result sends the same large schema
      // twice (as conversation history and as a wire tool definition), and the
      // duplicate can persist throughout the turn. Return only bounded metadata
      // while preserving the full validated definition for subsequent dispatch.
      const resultLength = (entry: JsonValue): number => JSON.stringify({
        enabled: true,
        matched: matched.length,
        selected: selectedNames.length + 1,
        tools: [...selected, entry],
      }).length
      const summaryWithDescription = {
        name: schema.name,
        description: schema.description.slice(0, descriptionBudget),
        schemaDeferred: true,
      }
      const resultEntry: JsonValue = resultLength(summaryWithDescription) <= resultBudget
        ? summaryWithDescription
        : { name: schema.name, description: '', schemaDeferred: true }
      if (resultLength(resultEntry) > resultBudget) continue

      const alreadyActive = discovered.has(definition.name)
      if (candidateLength > schemaBudget && !oversizedException) continue
      if (!alreadyActive && oversizedException) {
        // The exact-name exception deliberately replaces the whole active
        // window, including any names selected earlier in this request.
        discovered.clear()
        activeSchemaChars = candidateLength
      } else if (!alreadyActive) {
        // Evict only prior-window entries. Never evict a name selected earlier
        // in this same batch; otherwise `selected` would overstate the active
        // prompt window when many large schemas match one search.
        // If even removing every prior entry cannot make room, leave
        // the working set intact instead of evicting it for a failed add.
        if (batchChars + candidateLength > schemaBudget) continue
        while (activeSchemaChars + candidateLength > schemaBudget) {
          const prior = [...discovered].filter(name => !selectedThisBatch.has(name))
          const oldest = prior.find(name => name !== PUBLIC_BROWSER_NAVIGATE && name !== 'computer') ?? prior[0]
          if (oldest === undefined) break
          const oldDefinition = definitionByName.get(oldest)
          if (oldDefinition !== undefined) activeSchemaChars -= schemaLength(oldDefinition)
          discovered.delete(oldest)
        }
        if (activeSchemaChars + candidateLength > schemaBudget) continue
        activeSchemaChars += candidateLength
      }

      discovered.delete(definition.name)
      discovered.add(definition.name)
      batchChars += candidateLength
      selectedThisBatch.add(definition.name)
      selected.push(resultEntry)
      selectedNames.push(schema.name)
    }

    if (local && selectedNames.length && oversizedExceptionCandidate === undefined) this.temporaryOversized.delete(scope)
    const activeLimit = local
      ? typeof window === 'number' && Number.isFinite(window) && window >= 32768 ? LOCAL_ACTIVE_DISCOVERY_LIMIT : LOCAL_DISCOVERY_LIMIT
      : MAX_DISCOVERED_MCP_TOOLS
    while (discovered.size > activeLimit) {
      const oldest = [...discovered].find(name => !selectedThisBatch.has(name))
      if (oldest === undefined) break
      discovered.delete(oldest)
    }
    // Do not silently drop a native generation capability in a multi-name
    // lookup merely because a status tool matched. Explain how to recover it.
    const hiddenNative=local&&names?[...names].filter(name=>(name===LOCAL_VIDEO_TOOL||name===NATIVE_IMAGE_GENERATION_TOOL)
      &&view.visible.has(name)&&!candidates.some(item=>item.name===name)):[]
    return {
      enabled: true,
      matched: matched.length,
      selected: selectedNames.length,
      tools: selected,
      ...(local ? { activeSelection: [...discovered], evictedSelection: previousSelection.filter(name => !discovered.has(name)) } : {}),
      ...(hiddenNative.length?{ recovery:'Registered but not offered: '+hiddenNative.join(', ')+'. If the human requests action, use repair with the exact name and grounded intent. Status tools do not perform it. If forbidden or informational, do not execute.' }:{}),
    }
  }

  private focusedPublicNavigation(scope?: ScopeKey, requestProvider?: string): PublicNavigation | undefined {
    if (scope === undefined || !localDiscovery(scope, requestProvider) || this.modeFor(scope) === 'code') return undefined
    return this.publicNavigationByScope.get(scope)
  }

  private publicNavigationTool(view: ToolView, navigation: PublicNavigation): string | undefined {
    const browser = view.visible.has(PUBLIC_BROWSER_NAVIGATE)
    if (navigation.phase === 'settled') return undefined
    if (navigation.reading) {
      if (navigation.phase === 'start' && browser) return PUBLIC_BROWSER_NAVIGATE
      if (view.visible.has(PUBLIC_WEB_FETCH)) return PUBLIC_WEB_FETCH
      return navigation.phase === 'read' && view.visible.has(READ_BROWSER_TAB) ? READ_BROWSER_TAB : undefined
    }
    if (navigation.phase === 'address-found') return browser ? PUBLIC_BROWSER_NAVIGATE : undefined
    if (browser && navigation.url !== undefined) return PUBLIC_BROWSER_NAVIGATE
    return view.visible.has(PUBLIC_WEB_SEARCH) ? PUBLIC_WEB_SEARCH : undefined
  }

  /**
   * Build one scope's wire schemas and names for prompt-order validation.
   * Restrictions do not make known tools invalid, but a mode collapse does.
   */
  private wireSchemas(scope?: ScopeKey, agent?: Agent, requestProvider?: string, incomingUserText?: string,
    localToolBudget?: { maxTools: number; maxSchemaChars: number }): ToolProviderResult {
    if (scope !== undefined) this.eagerLocalTools.delete(scope)
    const view = this.view(scope, requestProvider)
    const mode = this.modeFor(scope)
    // Restore a temporarily displaced workflow only at the next model offer.
    // Parallel calls in the current response retain their original admission.
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)) {
      const staged = this.temporaryOversized.get(scope)
      if (staged?.completed) {
        this.temporaryOversized.delete(scope)
        const active = this.discoveredMcpTools.get(scope)
        if (active?.size === 1 && active.has(staged.name)) {
          const window = (scope as Partial<Agent>)?.session?.requestContext?.()?.contextWindow
          const localBudget = typeof window === 'number' && window >= 32768 ? 12000 : LOCAL_DISCOVERY_SCHEMA_CHARS
          const budget = typeof window === 'number' && Number.isFinite(window) && window > 0
            ? Math.min(localBudget, Math.max(1200, Math.floor(window * 0.5))) : localBudget
          const maximum = typeof window === 'number' && window >= 32768 ? LOCAL_ACTIVE_DISCOVERY_LIMIT : LOCAL_DISCOVERY_LIMIT
          const restored = new Set<string>()
          let used = 0
          for (const name of staged.prior) {
            const definition = view.visible.get(name)
            if (!definition || restored.size >= maximum) continue
            const cost = JSON.stringify(this.schemaOf(definition, false)).length
            if (used + cost > budget) continue
            used += cost
            restored.add(name)
          }
          this.discoveredMcpTools.set(scope, restored)
        }
      }
    }
    const navigation = this.focusedPublicNavigation(scope, requestProvider)
    if (navigation !== undefined) {
      const name = this.publicNavigationTool(view, navigation)
      const definition = name === undefined ? undefined : view.visible.get(name)
      // Once the read-only sequence finishes, restore ordinary scoped
      // discovery without re-offering navigation or the page fetch.
      const schemas = navigation.reading && navigation.phase === 'settled' && view.visible.has(TOOL_SEARCH_NAME)
        ? this.promptVisibleDefinitions(view, scope, requestProvider)
          .filter(tool => [TOOL_SEARCH_NAME, 'skill_search', 'system_runtime_inspect'].includes(tool.name))
          .map(tool => this.schemaOf(tool, false))
        : definition === undefined ? [] : [this.schemaOf(definition, false)]
      return { schemas, knownNames: [...view.knownNames] }
    }
    // Recover only a schema after rejection. Never replay arguments or invoke a tool.
    if (scope && mode !== 'code' && localDiscovery(scope, requestProvider) && view.visible.has(TOOL_SEARCH_NAME)) {
      const events = (scope as Partial<Agent>).session?.events
      let denied: string | undefined
      let checkpointStart = this.internalCheckpoint.has(scope)
        && this.internalCheckpoint.get(scope) === events?.findLast(event => event.type === 'turn/start')?.data.turn
      let checkpointEnd = false
      let completedCheckpoint = false
      let verifiedCall: string | undefined
      for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
        const event = events?.[i]
        if (event?.type === 'user/message' && event.data.source.kind === 'user') break
        if (event?.type === 'turn/start') {
          if (!checkpointStart) break
          checkpointStart = false
          checkpointEnd = true
          continue
        }
        if (event?.type === 'turn/end') {
          if (!checkpointEnd || event.data.reason.kind !== 'completed') break
          checkpointEnd = false
          completedCheckpoint = true
          continue
        }
        if (event?.type === 'tool/result') {
          if (event.data.error?.code === 'TOOL_NOT_OFFERED') {
            denied = event.data.message.source.callId
          } else if (event.data.error || event.data.message.content.some(block => block.isError)) break
          else if (completedCheckpoint) verifiedCall ??= event.data.message.source.callId
        }
        if (event?.type !== 'tool/call') continue
        const { name } = event.data
        // A reloaded agent has no WeakMap selection state. Restore at most
        // the last verified tool's schema across the exact queued checkpoint;
        // current registry/scope and the normal admission checks still bind it.
        if (completedCheckpoint && !this.discoveredMcpTools.has(scope)
          && event.data.callId === verifiedCall && name !== TOOL_SEARCH_NAME
          && view.visible.has(name)) {
          this.repairSelection(scope, name)
          break
        }
        if (event.data.callId === denied) {
          // Reconsider only the schema under the current scope, route and
          // media intent. Never execute rejected arguments or grant permission.
          // An injected request can arrive while the old response streams.
          // Do not carry tools from that response into the new mission.
          for (let j = i - 1; j >= 0; j--) {
            const prior = events?.[j]
            if (prior?.type === 'agent/inbox/spliced') break
            if (prior?.type === 'step/start' || prior?.type === 'request/header') {
              if (view.visible.has(name)) this.repairSelection(scope, name)
              break
            }
          }
          break
        }
        if (name !== TOOL_SEARCH_NAME) break
      }
    }
    // A durable live delivery survives turns and model routing changes. Keep
    // only its registered lifecycle and native visual schemas visible while the budget
    // is valid, without granting a capability or executing any operation.
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)
      && view.visible.has(TOOL_SEARCH_NAME)) {
      const events = (scope as Partial<Agent>).session?.events ?? []
      const index = events.findLastIndex(event => (event.type as string) === 'hardness/delivery')
      const payload: unknown = events[index]?.data
      const stopped = index >= 0 && events.slice(index + 1).some(event => event.type === 'turn/end'
        && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'user'
        && event.data.steering !== true)
      if (index >= 0 && typeof payload === 'object' && payload !== null && 'closed' in payload
        && payload.closed === false && 'deadline' in payload && typeof payload.deadline === 'number'
        && Number.isFinite(payload.deadline) && Date.now() < payload.deadline && !stopped) {
        const human = this.localHumanText.get(scope) ?? incomingUserText ?? ''
        const visualRequest = /\b(?:gr[aá]fic[oa]s?|tablas?|charts?|tables?|plots?)\b/iu.test(
          human + ' ' + ('plan' in payload ? String(payload.plan) : ''),
        )
        const turnStart = events.findLastIndex(event => event.type === 'turn/start')
        const publishedThisTurn = turnStart >= 0 && index > turnStart
          && 'snapshot' in payload && payload.snapshot !== undefined
        const closeOnly = /^(?:por favor[,\s]+|please\s+)?(?:cierra|finaliza|close|finish)\b/iu.test(human.trimStart())
        // A published receipt already contains the current version. Do not
        // evict ld_done with status re-seeding when the model needs to close.
        const names = (visualRequest && !closeOnly
          ? publishedThisTurn ? ['ld_publish', 'phoenix_visualize', 'ld_done'] : ['ld_status', 'ld_publish', 'phoenix_visualize']
          : ['ld_status', 'ld_publish', 'ld_done']).filter(name => view.visible.has(name))
        if (names.length > 0) this.searchMcpTools({ names, limit: names.length }, scope, requestProvider)
      }
    }
    // Preselect only a registered, scope-admitted native starting point for
    // a fresh human request. No tool is executed, no restriction is bypassed,
    // and code-only/cloud presentation is unchanged.
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)
      && view.visible.has(TOOL_SEARCH_NAME) && incomingUserText !== undefined
      && !this.localInitialSeeded.has(scope)) {
      const human = this.localHumanText.get(scope) ?? incomingUserText
      // Resolve explicit tool identifiers by direct lookup, never by scanning
      // descriptions or treating arbitrary words in prose as commands.
      const explicit: string[] = []
      if (/^\s*(?:(?:por favor,?|please)\s+)?(?:usa|utiliza|ejecuta|consulta|invoca|use|run|call|invoke)\s/iu.test(human)) {
        for (const [identifier] of human.matchAll(/[\p{L}\p{N}_.-]+/gu)) {
          const name = identifier.replace(/[.]+$/u, '')
          if (!name.includes('_') || name === TOOL_SEARCH_NAME || name === RUN_CODE_NAME
            || !view.visible.has(name) || explicit.includes(name)) continue
          explicit.push(name)
          if (explicit.length === LOCAL_DISCOVERY_LIMIT) break
        }
      }
      const actualHuman = this.actualHumanText.get(scope), humanTurn = this.lastHumanClaimTurn.get(scope)
      // Contextual Canvas selection requires the actual current human claim and real same-session surface,
      // not synthetic assembly text, a plugin notice or a tool-result quotation.
      const revision = agent !== undefined && agent === scope && actualHuman !== undefined && humanTurn !== undefined
        ? { events: agent.session.events, visibleSeqs: agent.session.surface.nodes, currentHumanText: actualHuman,
          currentTurn: humanTurn, firstLiveSeq: agent.session.firstLiveSeq,
          ...(incomingUserText === actualHuman ? { claimedBeforeSurface: true as const } : {}) } : undefined
      // Only the actual current root claim may seed this admitted schema.
      // Presentation is not a dispatch, permission, or provider selection.
      const technical = explicit.length === 0 && this.technicalHumanClaim.has(scope)
        && actualHuman !== undefined && humanTurn !== undefined && parseNaturalTechnicalDocument(actualHuman) !== undefined
        && this.ctx.get('agents')?.roots().some(root => root === scope && root.status === 'running')
        && view.visible.has('research_investigate')
      const requested = technical ? ['research_investigate']
        : localInitialCapability(human, (scope as Partial<Agent>).session?.events ?? [], revision)
      // An app-opening route requires the exact-name discovery capability first.
      // Legacy catalogs without it may offer existing read-only environment inspection,
      // but never promote a direct Computer mutation as a substitute.
      const availableAppRoute = requested.includes('system_app_search') && !view.visible.has('system_app_search')
        ? [...requested.filter(name => name !== 'system_app_search' && name !== 'computer'),
          ...(requested.includes('computer') ? ['phoenix_windows_inspect'] : [])]
        : requested
      const suggested = availableAppRoute
        .filter(name => view.visible.has(name)
          && (!isMcpToolName(name) || name === PUBLIC_BROWSER_NAVIGATE || name === READ_BROWSER_TAB))
      const direct = explicit.length || suggested.length ? [] : initialReadMatch(human, view.visible.keys())
      const initial = [...new Set([...explicit, ...suggested, ...direct])].slice(0, LOCAL_DISCOVERY_LIMIT)
      if (initial.length > 0) this.searchMcpTools({ names: initial, limit: initial.length }, scope, requestProvider)
      // Only a claimed human mission gets a durable seed marker. Synthetic
      // assembly callers may provide a different explicit incoming request.
      if (this.localHumanText.has(scope)) this.localInitialSeeded.add(scope)
    }
    // Defer costly native MCP schemas in native and both. Both retains its
    // complete Code Mode SDK and nested execution capabilities, so no tool
    // disappears from the run_code transport when its direct schema defers.
    let definitions = mode === 'code' ? [...view.visible.values()] : this.promptVisibleDefinitions(view, scope, requestProvider)
    if (scope !== undefined && mode !== 'code' && requestProvider === 'phoenix-local' && localToolBudget !== undefined
      && view.visible.has(TOOL_SEARCH_NAME) && (agent === undefined || !this.nativeImageFirst.has(agent))) {
      const currentText = this.localHumanText.get(scope) ?? incomingUserText
      const all = [...view.visible.values()].filter(definition => (definition.name !== RUN_CODE_NAME || mode === 'both')
        && (definition.name !== NATIVE_IMAGE_GENERATION_TOOL || currentText === undefined || this.imageIntent(scope, currentText)))
      // This memo belongs to this assembly only: permissions and dynamic
      // schemas are always resolved again on the next request.
      const costs = new Map<ToolDefinition, number>()
      const cost = (definition: ToolDefinition): number => {
        const cached = costs.get(definition)
        if (cached !== undefined) return cached
        const measured = JSON.stringify(this.schemaOf(definition, false)).length + 64
        costs.set(definition, measured)
        return measured
      }
      const base = definitions.filter(definition => definition.name !== RUN_CODE_NAME
        && (definition.name !== NATIVE_IMAGE_GENERATION_TOOL || currentText === undefined || this.imageIntent(scope, currentText)))
      const maxTools = Math.min(512, localToolBudget.maxTools)
      const maxChars = localToolBudget.maxSchemaChars
      // FULL only when all scoped definitions fit BOTH measured bounds. Otherwise
      // HYBRID adds relevant registered schemas to the existing discovery set.
      let wholeCost = 0
      const fitsWholeCatalog = all.length <= maxTools && all.every((definition) => {
        wholeCost += cost(definition)
        return wholeCost <= maxChars
      })
      if (fitsWholeCatalog) definitions = all
      else {
        const chosen = new Set(base.map(definition => definition.name))
        let used = base.reduce((sum, definition) => sum + cost(definition), 0)
        const selected = [...base]
        // Do not rank the entire catalog when the existing gateway already
        // consumes the measured count or character allowance.
        const candidates = selected.length < maxTools && used < maxChars
          ? rankLocalDiscovery(all.filter(candidate => candidate.name !== RUN_CODE_NAME && !chosen.has(candidate.name)), incomingUserText ?? '')
          : []
        for (const definition of candidates) {
          if (selected.length >= maxTools) break
          const next = cost(definition)
          if (used + next > maxChars) continue
          selected.push(definition); chosen.add(definition.name); used += next
        }
        definitions = selected
      }
      this.eagerLocalTools.set(scope, new Set(definitions.map(definition => definition.name)))
    }
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)
      && this.localWebReadPending.has(scope) && view.visible.has(PUBLIC_WEB_FETCH)) {
      const fetchDefinition = view.visible.get(PUBLIC_WEB_FETCH)
      // A bounded stage switch, not a permission change. Search returns to
      // the ordinary catalog after the source-read attempt settles.
      definitions = definitions.filter(definition => definition.name !== PUBLIC_WEB_SEARCH)
      if (fetchDefinition !== undefined && !definitions.some(definition => definition.name === PUBLIC_WEB_FETCH)) {
        definitions.push(fetchDefinition)
      }
    }
    const currentText = (scope === undefined ? undefined : this.localHumanText.get(scope)) ?? incomingUserText
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)
      && currentText !== undefined && localPythonExecutionIntent(currentText) && view.visible.has(TOOL_SEARCH_NAME)) {
      // Current directly requested local calculation should not depend on the LLM
      // guessing a deferred schema. Only offer an existing scope-admitted shell.
      const shell = view.visible.get('pwsh') ?? view.visible.get('bash')
      if (shell !== undefined && !definitions.includes(shell)) {
        this.searchMcpTools({ names: [shell.name], limit: 1 }, scope, requestProvider)
        definitions.push(shell)
      }
    }
    if (localDiscovery(scope, requestProvider) && currentText !== undefined && !this.imageIntent(scope, currentText)) {
      definitions = definitions.filter(definition => definition.name !== NATIVE_IMAGE_GENERATION_TOOL)
    }
    if (localDiscovery(scope, requestProvider)) {
      definitions = definitions.filter(definition => !unapprovedMediaAlternative(definition.name, currentText, view.visible))
      const mediaQuery = /\b(?:minima[xz]|hailuo|videos?|imagen(?:es)?|images?|iamgen|iamage|qwen[\s-]+(?:image|imagen))\b/u
      const query = currentText === undefined ? '' : localDiscoveryText(currentText)
      // Keep the same authorized schema prefix for the plan and its corrections.
      const statusTools = mediaQuery.test(query) || this.videoIntent(scope, currentText)
        ? LOCAL_MEDIA_STATUS : namedEpisodeRequest(query) ? ['local_video_status'] : []
      if (statusTools.length > 0) {
        for (const name of statusTools) {
          const status = view.visible.get(name)
          if (status !== undefined && !definitions.includes(status)) definitions.push(status)
        }
      }
    }
    // Offer only contextual or deliberately discovered expert capabilities. The Host still verifies qualification and authority.
    const expertOffers=requestProvider==='phoenix-local'?new Set(localExpertOffers(currentText,scope===undefined?undefined:this.localExpertAttachments.get(scope))):new Set<string>()
    if(scope!==undefined&&requestProvider==='phoenix-local'){
      for(const name of this.discoveredMcpTools.get(scope)??[])if(LOCAL_EXPERT_TOOLS.has(name))expertOffers.add(name)
    }
    definitions=definitions.filter(def=>def.name!=='local_medical_expert'&&(!LOCAL_EXPERT_TOOLS.has(def.name)||expertOffers.has(def.name)))
    if(mode!=='code'&&requestProvider==='phoenix-local'){
      for(const name of expertOffers){
        const expert=view.visible.get(name)
        if(expert&&!definitions.includes(expert))definitions.push(expert)
      }
    }
    const videoTool = view.visible.get(LOCAL_VIDEO_TOOL)
    definitions = definitions.filter(definition => definition.name !== LOCAL_VIDEO_TOOL)
    if (videoTool !== undefined && requestProvider === 'phoenix-local' && this.videoIntent(scope, currentText)) definitions.push(videoTool)
    const h3Reference = view.visible.get('local_h3_reference_read')
    if (h3Reference !== undefined && requestProvider === 'phoenix-local' && this.videoIntent(scope, currentText) && !definitions.includes(h3Reference)) definitions.push(h3Reference)
    const visualCatalog = view.visible.get('local_h3_visual_catalog')
    if (visualCatalog !== undefined && requestProvider === 'phoenix-local' && this.videoIntent(scope, currentText)
      && !definitions.includes(visualCatalog)) definitions.push(visualCatalog)
    // Read-only, receipt-bound media inspection is available on audiovisual turns.
    // Keep permission filtering in view.visible and do not turn a review into a render.
    const evidenceQuery=localDiscoveryText(currentText??'').replace(/\bse toma(?:n)?\s+(?:sobre|como|en cuenta)\b/gu, '')
    const mediaTopic=/\b(?:video|videos|mp4|toma|tomas|clip|corto|montaje|empalme)\b/u.test(evidenceQuery)
    const reviewAction=/\b(?:revis\w*|verific\w*|inspeccion\w*|escuch\w*|analiz\w*|mira|audit\w*|review|inspect|watch|listen|verify)\b/u
    const evidenceIntent=this.videoIntent(scope,currentText)||(mediaTopic&&reviewAction.test(evidenceQuery))
    if(scope!==undefined&&mode!=='code'&&requestProvider==='phoenix-local'&&evidenceIntent
      &&!this.nativeVideoResume.has(scope)){
      for(const def of view.visible.values())if(isVideoEvidenceTool(def.name)&&!definitions.includes(def))definitions.push(def)
    }
    // Select only a definition already admitted above; this is not an execution grant.
    if (scope !== undefined && mode !== 'code' && requestProvider === 'phoenix-local'
      && this.nativeVideoResume.has(scope) && videoTool !== undefined && definitions.includes(videoTool)) {
      definitions = [videoTool]
    }
    // Scoped final narration after a successful, exact native review receipt.
    // A new human message or idle clears the flag; explicit secondary inspection
    // remains normal and all tool permission checks stay unchanged.
    if(scope!==undefined&&mode!=='code'&&requestProvider==='phoenix-local'&&this.nativeVideoReviewComplete.has(scope))
      return { schemas:[],knownNames:[...view.knownNames] }
    // The reviewed native length form is declarative answer JSON, not an HTML tool.
    // Presentation selection only, bound to the actual current human mission.
    if (scope !== undefined && mode !== 'code' && localDiscovery(scope, requestProvider)
      && this.nativeLengthFormHumanClaim.has(scope)
      && this.ctx.get('agents')?.roots().some(root => root === scope && root.status === 'running')) {
      const htmlPresentation = new Set(['phoenix_canvas', 'phoenix_website_preview'])
      definitions = definitions.filter(definition => !htmlPresentation.has(definition.name))
      const eager = this.eagerLocalTools.get(scope)
      for (const name of htmlPresentation) eager?.delete(name)
    }
    const visible = this.modelVisibleDefinitions(definitions, agent)
    if(scope!==undefined&&mode!=='code'&&requestProvider==='phoenix-local'){
      const evidence=visible.filter(def=>isVideoEvidenceTool(def.name)||LOCAL_EXPERT_TOOLS.has(def.name)).map(def=>def.name)
      if(evidence.length)this.eagerLocalTools.set(scope,new Set([...(this.eagerLocalTools.get(scope)??[]),...evidence]))
    }
    // The measured resident catalog is selected afresh from the current scope.
    // Canonical wire order avoids invalidating a native prefix just because
    // registration or intent ranking returned the same admitted set differently.
    // No schema or permission is cached; focused navigation remains separate.
    if (scope !== undefined && mode !== 'code' && requestProvider === 'phoenix-local'
      && localToolBudget !== undefined && view.visible.has(TOOL_SEARCH_NAME)) {
      visible.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    }
    if (mode === 'native') {
      const schemas = visible.map(definition => this.schemaOf(definition, false))
      return { schemas, knownNames: [...view.knownNames] }
    }
    // Validate the runtime language BEFORE projecting schemas: schemaOf reads
    // run_code's language-aware description/parameters getters, whose own
    // flavor-table guard would otherwise surface first. This keeps the
    // renderer-table rejection the canonical assembly-time error for a
    // language with no SDK renderer.
    this.requireCodeRuntime(mode)
    const schemas = visible.map(definition => this.schemaOf(definition, false))
    if (mode === 'both' && localDiscovery(scope, requestProvider) && view.visible.has(TOOL_SEARCH_NAME)
      && (scope === undefined || !this.eagerLocalTools.get(scope)?.has(RUN_CODE_NAME))) {
      return { schemas: schemas.filter(schema => schema.name !== RUN_CODE_NAME), knownNames: [...view.knownNames, RUN_CODE_NAME] }
    }
    if (mode === 'code') {
      return {
        schemas: schemas.filter(schema => schema.name === RUN_CODE_NAME),
        knownNames: [RUN_CODE_NAME],
      }
    }
    return { schemas, knownNames: [...view.knownNames, RUN_CODE_NAME] }
  }

  /**
   * Resolve the code runtime or throw the actionable misconfiguration error.
   * Read at use time (assembly / run_code execution), NOT via static
   * `inject`: an inject entry would hold `ctx.tools` — and every tool plugin
   * behind it — hostage to a code runtime existing even under `mode:
   * 'native'` (the loop's optional-backend idiom, same as
   * `sessionPersistence`).
   *
   * Assembly and `run_code` execution read separately, so the language is not
   * bound to a request. Harmless while one published backend exists — both
   * reads return the same flavor — but a reload that swapped in a second
   * language between them would hand a program written against one SDK to the
   * other. Binding it is deferred until a second backend ships (the first
   * point it is testable); rationale in the
   * [language-dispatch note](../../../../.agents/notes/implemented/feature/2026-07-31-code-mode-language-dispatch.md).
   */
  private requireCodeRuntime(mode: ToolPresentationMode): CodeRuntime {
    const runtime = this.ctx.get('codeRuntime')
    if (!runtime) {
      throw new Error(`dsh-tools: mode "${mode}" requires a code runtime — load a ctx.codeRuntime implementation (e.g. @phoenix-ai/dsh-code-runtime-worker-thread) or set tools mode to "native"`)
    }
    if (!Object.hasOwn(SDK_RENDERERS, runtime.language)) {
      const known = Object.keys(SDK_RENDERERS).map(name => JSON.stringify(name)).join(', ')
      throw new Error(`dsh-tools: no SDK renderer registered for runtime language ${JSON.stringify(runtime.language)} (known: ${known})`)
    }
    return runtime
  }

  /**
   * Register globally or in the calling agent scope. Scoped tools shadow
   * globals; duplicates within one layer and the reserved `run_code` name fail.
   * @param definition - tool schema, execution, and optional finalization/presentation callbacks.
   * @returns the exact disposer that unregisters the tool.
   */
  register(definition: ToolDefinition): () => void {
    const name = definition.name
    const output = (definition as Partial<ToolDefinition>).output
    if (output === undefined || typeof output !== 'object'
      || typeof output.render !== 'function'
      || (output.presentationMeta !== undefined && typeof output.presentationMeta !== 'function')) {
      throw new TypeError(`tool "${name}" must declare output { schema, render, presentationMeta? }`)
    }
    assertSupportedJsonSchema(output.schema)
    const timeoutMs = definition.timeoutMs
    if (timeoutMs !== undefined
      && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new TypeError(`tool "${name}" timeoutMs must be a positive finite number`)
    }
    // Reserved unconditionally: any agent may select a code mode for itself,
    // so a name free to take under the deployment default would become a
    // collision the moment a preset mounted.
    if (name === RUN_CODE_NAME) {
      throw new Error(`tool name "${RUN_CODE_NAME}" is reserved for the Code Mode presentation transport and cannot be registered or shadowed`)
    }
    if (name === TOOL_SEARCH_NAME) {
      throw new Error(`tool name "${TOOL_SEARCH_NAME}" is reserved for deferred MCP discovery and cannot be registered or shadowed`)
    }
    return this.layers.effect(
      this.ctx,
      layer => this.canvasRegistrationMutation(scopeOf(this.ctx), name === 'write' || name === 'phoenix_canvas',
        () => layer.tools.insert(name, definition)),
      { label: 'tools.register()' },
    )
  }

  /**
   * Restrict global tools for the calling agent scope. Empty filters, unknown
   * names, scope-local names, and reserved transport names fail. Restrictions
   * intersect; scoped registrations remain visible.
   * @param filter - global-tool mask: `allow` (keep only) and/or `deny` (remove).
   * @returns the exact disposer that lifts this restriction.
   */
  restrict(filter: ToolRestriction): () => void {
    const scope = scopeOf(this.ctx)
    if (scope === undefined) {
      throw new Error('tools.restrict() requires a scoped context (agent.ctx): a context-global restriction would mask every agent — deny the tool for the intended agent instead')
    }
    const allow = filter.allow
    const deny = filter.deny
    if (allow === undefined && deny === undefined) {
      throw new Error('tools.restrict({}) is a no-op: pass `allow` and/or `deny` (an empty filter is almost always a materialized-empty-config bug)')
    }
    const compiled: CompiledToolRestriction = {
      ...allow !== undefined ? { allow: new Set(allow) } : {},
      ...deny !== undefined ? { deny: new Set(deny) } : {},
    }
    if ([...allow ?? [], ...deny ?? []].includes(RUN_CODE_NAME)) {
      throw new Error(`tools.restrict() cannot name reserved Code Mode presentation transport "${RUN_CODE_NAME}"; restrict end-capability tools instead`)
    }
    const known = this.view(scope).restrictableNames
    const unknown = [...allow ?? [], ...deny ?? []].filter(name => !known.has(name))
    if (unknown.length > 0) {
      throw new Error(`tools.restrict() names unknown global tool${unknown.length > 1 ? 's' : ''} ${unknown.map(n => `"${n}"`).join(', ')}; known global tools: ${[...known].sort().join(', ') || '(none)'}`)
    }
    return this.layers.effect(
      this.ctx,
      layer => this.canvasRegistrationMutation(scope, ['write', 'phoenix_canvas'].some(name =>
        (compiled.allow !== undefined && !compiled.allow.has(name)) || compiled.deny?.has(name) === true),
      () => layer.restrictions.append(compiled)),
      { label: 'tools.restrict()' },
    )
  }

  /**
   * Restrict only tools provided by the deployment's root layer.
   * A standing preset and its descendants keep their own scoped tool registrations.
   * Names may refer to optional tools whose providers have not mounted yet.
   * @param allow - exact names of permitted root-provided tools.
   * @returns the disposer for this scoped restriction.
   */
  limitGlobalTools(allow: readonly string[]): () => void {
    if (scopeOf(this.ctx) === undefined) throw new Error('tools.limitGlobalTools() requires a scoped context')
    const names = new Set(allow)
    return this.layers.effect(
      this.ctx,
      layer => this.canvasRegistrationMutation(scopeOf(this.ctx), !names.has('write') || !names.has('phoenix_canvas'),
        () => layer.globalAllowlists.append(names)),
      { label: 'tools.limitGlobalTools()' },
    )
  }

  /**
   * Register a monotonic guard after the extensible `tools/pre-execute`
   * waterfall. A plain-context guard applies globally; one registered through
   * `agent.ctx` applies only to that agent. Any matching guard may deny by
   * returning a reason, while no guard can force-allow a call another guard
   * denied. The exact effect disposer is returned for ordered ownership and
   * HMR cleanup.
   * @param guard - synchronous check; a returned string denies the execution.
   * @returns the exact disposer that unregisters the guard.
   */
  guard(guard: ToolGuard): () => void {
    return this.layers.effect(
      this.ctx,
      layer => layer.guards.append(guard),
      { label: 'tools.guard()', notify: false },
    )
  }

  /** First monotonic denial from the global then the scope chain's guard layers, farthest first. */
  private guardReason(exec: ToolExecution): string | undefined {
    const globalReason = this.layers.global.guardReason(exec)
    if (globalReason !== undefined) return globalReason
    if (exec.agent === undefined) return undefined
    for (const layer of this.layers.chainLayers(exec.agent)) {
      const reason = layer.guardReason(exec)
      if (reason !== undefined) return reason
    }
    return undefined
  }

  /**
   * Resolve every registry fact one scope needs in one layer traversal. The
   * visible map applies restrictions to the INHERITED surface, then the
   * scope's own registrations and the reserved presentation transport; the
   * other sets retain the pre-restriction facts needed by restriction and
   * prompt-order validation.
   *
   * A restriction filters what a scope inherits — the global layer and every
   * ancestor layer on its chain — and never what its OWN layer registers.
   * That exemption is what a per-child capability filter has to keep intact:
   * the delegation runtime registers a child's reporting and structured-output
   * tools into the child's own layer, and a filter naming the capabilities the
   * child may use must not strip the machinery it answers through.
   *
   * Reading the exempt set as "the global layer" instead of "not mine" held
   * only while every model-facing tool sat in the host composition. Once
   * presets moved them onto the agent plane they became an ANCESTOR
   * contribution, so a child's filter silently stopped constraining anything
   * it was given.
   * @param scope - the viewing scope (the agent), or undefined for the global view.
   * @returns the complete derived view for that scope.
   */
  private view(scope?: ScopeKey, requestProvider?: string): ToolView {
    // Scope-chain layers, farthest ancestor first, the exact scope last.
    const layers = this.layers.chainLayers(scope)
    // Chain-blind on purpose: this is the ONE layer whose registrations the
    // scope owns rather than inherits, and it is absent until the scope
    // contributes something.
    const own = this.layers.peek(scope)
    // Inherited surface, nearest ancestor last: a nearer scope's same-name
    // entry shadows a farther one, and the global layer is the farthest.
    const inherited = new Map<string, ToolDefinition>(this.layers.global.tools.entries())
    const inheritedFromScope = layers.some(layer => !layer.globalAllowlists.isEmpty()) ? new Set<string>() : undefined
    for (const layer of layers) {
      if (layer === own) continue
      for (const [name, definition] of layer.tools.entries()) {
        inherited.set(name, definition)
        inheritedFromScope?.add(name)
      }
    }
    const visible = new Map<string, ToolDefinition>()
    const knownNames = new Set<string>()
    const restrictableNames = new Set<string>()
    for (const [name, definition] of inherited) {
      knownNames.add(name)
      restrictableNames.add(name)
      // Restrictions intersect across the whole chain: any scope on it may
      // mask an inherited name for everything nested inside it.
      if (layers.every(layer => layer.admits(name)
        && (inheritedFromScope === undefined || inheritedFromScope.has(name) || layer.admitsGlobal(name)))) visible.set(name, definition)
    }
    // The scope's own registrations last, shadowing an inherited name and
    // outside the filter above.
    if (own !== undefined) {
      for (const [name, definition] of own.tools.entries()) {
        knownNames.add(name)
        visible.set(name, definition)
      }
    }
    // Detailed hardware is a narrower capability of environment inspection.
    // A scope's own registration must not revive either explicit inherited deny.
    if (!visible.has(HOST_ENVIRONMENT_TOOL) || layers.some(layer =>
      !layer.admits(HOST_ENVIRONMENT_TOOL) || !layer.admits(HARDWARE_DETAIL_TOOL)
      || !layer.admitsGlobal(HOST_ENVIRONMENT_TOOL) || !layer.admitsGlobal(HARDWARE_DETAIL_TOOL))) {
      visible.delete(HARDWARE_DETAIL_TOOL)
    }
    // Presentation infrastructure is resolved last and outside capability
    // filtering. Registration rejects this reserved name, so the insertion is
    // an invariant assertion as well as protection against future layer
    // changes. Per scope: a native agent must not find `run_code` in its
    // dispatch table because some other agent in the process presents it.
    if (this.modeFor(scope) !== 'native') {
      visible.set(RUN_CODE_NAME, this.requireCodeTransport())
    }
    // Discovery remains absent for small catalogs and Host inventory views.
    // Larger scoped catalogs expose one searchable entry across all modes.
    const deferred = this.deferredMcpCatalog(visible.values(), scope)
    // `tool_search` is a virtual global only for an exposed deferred catalog;
    // empty/small scopes must keep the historical known-name set unchanged.
    const discovery = deferred || localDiscovery(scope, requestProvider)
    if (discovery) restrictableNames.add(TOOL_SEARCH_NAME)
    if (discovery && layers.every(layer => layer.admits(TOOL_SEARCH_NAME) && layer.admitsGlobal(TOOL_SEARCH_NAME))) {
      visible.set(TOOL_SEARCH_NAME, this.createMcpSearchTool(localDiscovery(scope, requestProvider)))
      knownNames.add(TOOL_SEARCH_NAME)
    }
    return { visible, knownNames, restrictableNames }
  }

  /**
   * Look up a tool as one scope sees it (scoped
   * shadows global; a restricted-away global reads as absent). Presenters pass
   * the calling agent so the rendered card matches the definition that
   * actually executed.
   * @param name - the tool name as registered.
   * @param scope - the viewing scope (the agent); omitted = the global view.
   * @returns the definition the scope resolves, or undefined when none is visible.
   */
  get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
    return this.view(scope).visible.get(name)
  }

  /**
   * Resolve the definition that MAY EXECUTE for a call, applying the mode
   * collapse at the operation boundary that owns it. The registry view
   * (`get`) is presentation-agnostic; here a MODEL-DIRECT call under `code`
   * may only name the reserved `run_code` transport, while a nested
   * sub-dispatch (a `parent` token set — the `run_code` SDK calling a tool
   * it bound) may call any visible tool. Denial surfaces as `UNKNOWN_TOOL`
   * through the executor, matching an absent definition.
   * @param name - the tool name as registered.
   * @param scope - the viewing scope (the agent); omitted = the global view.
   * @param nested - whether the call is a transport sub-dispatch, not a model-direct call.
   * @param wireOffered - exact request admission, supplied only by the internal scheduler.
   * @returns the definition that may run, or undefined when the call must be rejected.
   */
  private resolveExecution(name: string, scope: ScopeKey | undefined, nested: boolean, wireOffered = false): ToolDefinition | undefined {
    const view = this.view(scope)
    const tool = view.visible.get(name)
    if (tool === undefined) return undefined
    if (name === HARDWARE_DETAIL_TOOL && (scope === undefined || !this.hardwareHumanClaim.has(scope)
      || !this.ctx.get('agents')?.roots().some(agent => agent === scope && agent.status === 'running'))) return undefined
    const human = scope === undefined ? undefined : this.actualHumanText.get(scope)
    if (name === HOST_ENVIRONMENT_TOOL && human !== undefined && environmentProbeDenied(human)) return undefined
    const currentText = scope === undefined ? undefined : this.localHumanText.get(scope)
    if (localDiscovery(scope) && unapprovedMediaAlternative(name, currentText, view.visible)) return undefined
    if (name === LOCAL_VIDEO_TOOL && !this.videoIntent(scope, currentText)) return undefined
    if (name === NATIVE_IMAGE_GENERATION_TOOL && localDiscovery(scope) && currentText !== undefined
      && !this.imageIntent(scope, currentText)) return undefined
    // Deferred MCP tools are still registered and retain their normal policy
    // path, but a model/direct call cannot bypass discovery by guessing a
    // hidden name. Discovery selection is exact-agent state.
    if (isMcpToolName(name)
      && view.visible.has(TOOL_SEARCH_NAME)
      && this.deferredMcpCatalog(view.visible.values(), scope)
      && !nested
      && !wireOffered
      && !this.selectedMcpTools(scope).has(name)
      && !(scope !== undefined && localDiscovery(scope) && this.eagerLocalTools.get(scope)?.has(name))) {
      // Focused navigation offers this MCP schema directly for the current step.
      const navigation = this.focusedPublicNavigation(scope)
      if (navigation === undefined || this.publicNavigationTool(view, navigation) !== name) return undefined
    }
    if (this.collapses(name, scope, nested)) return undefined
    return tool
  }

  /**
   * Project visible definitions onto the allowlisted model-facing schema fields,
   * excluding execution and presentation callbacks.
   * @param scope - the viewing scope (the agent); omitted = the global view.
   * @returns one deep-cloned schema per visible tool.
   */
  schemas(scope?: ScopeKey): ToolSchema[] {
    const view = this.view(scope)
    return [...view.visible.values()].map(definition => this.schemaOf(definition, true))
  }

  /**
   * Apply the one-turn native-image-first gate to model-visible definitions.
   * Execution visibility is unchanged: after image_generation settles the next
   * assembly sees the full catalog again.
   */
  private modelVisibleDefinitions(
    definitions: Iterable<ToolDefinition>,
    agent?: Agent,
  ): ToolDefinition[] {
    const visible = [...definitions]
    if (agent === undefined || !this.nativeImageFirst.has(agent)) return visible
    if (!visible.some(definition => definition.name === NATIVE_IMAGE_GENERATION_TOOL)) return visible
    return visible.filter(definition =>
      definition.name === NATIVE_IMAGE_GENERATION_TOOL || definition.name === RUN_CODE_NAME)
  }

  /** Project admitted/discovered MCP tools, retaining full run_code bindings. */
  private sdkSchemas(scope?: ScopeKey, agent?: Agent, requestProvider?: string): ToolSdkSchema[] {
    const view = this.view(scope, requestProvider)
    const eager = scope === undefined ? undefined : this.eagerLocalTools.get(scope)
    const definitions = localDiscovery(scope, requestProvider) && eager?.has(RUN_CODE_NAME)
      ? [...view.visible.values()].filter(definition => eager.has(definition.name))
      : this.promptVisibleDefinitions(view, scope, requestProvider)
    return this.modelVisibleDefinitions(definitions, agent)
      .filter(definition => definition.name !== RUN_CODE_NAME)
      .map((definition): ToolSdkSchema => {
        const output = snapshotJsonValue(definition.output.schema)
        /* v8 ignore next -- registration already validated and retained this schema as lossless JSON. */
        if (output === undefined) {
          throw new Error(`tool "${definition.name}" output schema must be lossless JSON before SDK projection`)
        }
        return {
          ...this.schemaOf(definition, true),
          output,
        }
      })
  }

  /** Project one definition onto the model-facing schema fields. */
  private schemaOf(definition: ToolDefinition, detachParameters: boolean): ToolSchema {
    const { name, description, parameters } = definition
    const detached = detachParameters ? snapshotJsonValue(parameters) : parameters
    if (detached === undefined) {
      throw new Error(`tool "${name}" parameters must be lossless JSON before schema projection`)
    }
    const modelParameters = name.startsWith('mcp__') && isMcpModelSchema(detached)
      ? normalizeMcpModelParameters(detached)
      : detached
    return {
      name,
      description,
      parameters: modelParameters,
    }
  }

  /**
   * Classify a pending call through the caller's visible tool definition. Only
   * an exact `true` is parallel; unknown, hidden, undeclared, invalid, or
   * throwing classifiers are exclusive.
   * @param exec - call name, parsed arguments, and optional agent scope.
   * @returns the fail-closed scheduling mode.
   */
  executionMode(exec: ToolExecutionInput): ToolExecutionMode {
    return this.classifyExecution(exec)
  }

  private classifyExecution(exec: ToolExecutionInput, wireOffered = false): ToolExecutionMode {
    const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, wireOffered)
    if (!tool?.isConcurrencySafe) return { kind: 'exclusive' }
    try {
      const concurrencySafe: unknown = tool.isConcurrencySafe(exec.arguments)
      return concurrencySafe === true ? { kind: 'parallel' } : { kind: 'exclusive' }
    } catch {
      return { kind: 'exclusive' }
    }
  }

  /**
   * Run the `tools/code-dispatch-log` waterfall over one settled sub-dispatch
   * and return the content the bridge should log on `tool/code-dispatch`.
   * Contained: when a listener throws, the method logs the original settled
   * content; that failure must not fail the dispatch or omit the settle event. Private:
   * the ONE consumer is the `run_code` bridge this registry constructs, which
   * receives it as a capability parameter (the `requireRuntime` idiom) — the
   * waterfall, not this invoker, is the public extension point.
   */
  private async shapeDispatchLog(dispatch: CodeDispatchLog): Promise<ContentBlock[]> {
    try {
      return await this.ctx.waterfall(
        scopeTarget(this, dispatch.agent), 'tools/code-dispatch-log', dispatch,
        () => Promise.resolve(dispatch.content),
      )
    } catch (error: unknown) {
      this.ctx.logger.warn(`tools: code-dispatch-log listener failed for ${dispatch.name}: ${errorMessage(error)}; logging the original settled content`)
      return dispatch.content
    }
  }

  /**
   * Whether the `code` mode collapse denies a model-direct call: only the
   * reserved `run_code` transport may be named. Nested sub-dispatches (a
   * `parent` token set) bypass the collapse. One home for the
   * security-relevant predicate, shared by {@link resolveExecution} and
   * {@link createExecution} so the two can never drift apart.
   *
   * Resolved through {@link modeFor}, NOT `defaultMode`: an agent given `code`
   * by an agent preset under a native deployment is the composition
   * `dsh-agent-tool-presentation` exists for, and reading the deployment default would
   * leave exactly that agent uncollapsed — announcing one surface while
   * executing another, which is the bypass this collapse closes.
   * @param name - the tool name as registered.
   * @param scope - the viewing scope whose effective presentation mode applies.
   * @param nested - whether the call is a transport sub-dispatch, not a model-direct call.
   */
  private collapses(name: string, scope: ScopeKey | undefined, nested: boolean): boolean {
    return !nested && this.modeFor(scope) === 'code' && name !== RUN_CODE_NAME
  }

  /**
   * Execute through pre-policy, guards, around-dispatch, post-policy,
   * definition-owned content finalization, and final notification. Tool and
   * listener failures resolve as materialized error results; an invisible tool
   * reports `UNKNOWN_TOOL`. The returned outcome is the same lossless, frozen
   * snapshot final observers receive. Cancellation
   * arriving after entry and before final result materialization skips a
   * not-yet-started body with `ABORTED_BEFORE_DISPATCH` or replaces a
   * successful started outcome with `ABORTED`; already-started work is still
   * drained and may retain a tool-owned structured error.
   * @param exec - the typed same-process call input. The registry assigns its
   *   correlation token before policy begins.
   * @returns the materialized final result.
   */
  async execute(exec: ToolExecutionInput): Promise<ToolExecutionResult> {
    return this.prepareExecution(exec, prepared => this.completeScheduledExecution(prepared))
  }

  private async completeScheduledExecution(prepared: ScheduledToolPreparation): Promise<ToolExecutionResult> {
    switch (prepared.kind) {
      case 'dispatch': {
        const dispatched = await this.dispatchScheduledExecution(prepared.exec)
        return dispatched.kind === 'post-result'
          ? await this.finalizeScheduledExecution(prepared.exec, dispatched.result)
          : this.finishScheduledExecution(prepared.exec, dispatched.result)
      }
      case 'post-result':
        return await this.finalizeScheduledExecution(prepared.exec, prepared.result)
      case 'final-result':
        return this.finishScheduledExecution(prepared.exec, prepared.result)
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        return assertNever(prepared, 'scheduled tool preparation')
    }
  }

  private createExecution(exec: ToolExecutionInput, wireOffered = false): ScheduledToolPreparation | { kind: 'ready'; exec: MutableToolRunContext } {
    const deferredContexts: UserMessage[] = []
    const token = createExecutionToken()
    const callId = exec.callId
    const rootCallId = exec.rootCallId ?? callId
    const name = exec.name
    const agent = exec.agent
    const parent = exec.parent
    const signal = exec.signal
    // Distinguish a mode-collapsed call (visible in the scope, denied only by
    // the `code` collapse) from a genuinely unknown tool. A collapsed call is
    // deterministically denied, so it terminates BEFORE the extensible policy
    // pipeline: pre-execute listeners, approval `ask`, and guards must never
    // observe — or worse, approve — a call that can only fail. An unknown tool
    // keeps the historical dispatch-stage `UNKNOWN_TOOL` path so policy
    // listeners still see every name that reaches the registry.
    const visible = this.get(name, agent)
    const collapsed = visible !== undefined && this.collapses(name, agent, parent !== undefined)
    const concludingExecutions = this.concludingExecutions
    const base = {
      token,
      callId,
      rootCallId,
      name,
      signal,
      ...agent !== undefined ? { agent } : {},
      ...parent !== undefined ? { parent } : {},
      deferContext(context: UserMessage): void {
        deferredContexts.push(context)
      },
      concludeTurn(): void {
        concludingExecutions.add(this as unknown as ToolExecution)
      },
    }
    // Capture the finalizer BEFORE argument materialization: the
    // `finalizeContent` contract snapshots the callback when the call starts,
    // and an arguments getter can replace or clear the registered callback
    // during `snapshotJsonValue`. The collapse only decides whether the
    // CAPTURED callback is retained: the pre-dispatch abort path keeps it
    // (the cancellation contract routes aborted results through it — a getter
    // that aborts mid-materialization before an invalid-args failure lands in
    // the same retained path), while the `UNKNOWN_TOOL` denial and the
    // invalid-args failure of a NON-ABORTED collapsed call drop it (the call
    // could never execute).
    const capturedFinalizer = visible?.finalizeContent?.bind(visible)
    const finalizerFor = (): ToolDefinition['finalizeContent'] | undefined =>
      collapsed && !signal.aborted ? undefined : capturedFinalizer
    try {
      const detached = snapshotJsonValue(exec.arguments)
      if (detached === undefined) {
        throw new TypeError('tool execution arguments must be losslessly JSON-serializable')
      }
      const execution: MutableToolRunContext = { ...base, arguments: deepFreeze(detached) }
      if (wireOffered) this.wireOfferedExecutions.set(execution, { name, agent })
      this.deferredContexts.set(execution, deferredContexts)
      this.contentFinalizers.set(execution, finalizerFor())
      this.cancellationStates.set(execution, {
        callerSignal: signal,
        bodyInvoked: false,
      })
      if (collapsed) {
        // The presentation gate denies the call before the policy pipeline, but a
        // pre-dispatch abort still keeps the established cancellation
        // contract: `prepare`'s caller-cancellation check is skipped for
        // final-results, so honor the abort here instead of surfacing
        // `UNKNOWN_TOOL` on an already-cancelled call.
        if (signal.aborted) {
          return { kind: 'final-result', exec: execution, result: toolAbortedBeforeDispatchResult() }
        }
        // The name IS visible here, so the denial carries the route the model
        // must take instead. Without it the model reads a bare `unknown tool`
        // for a tool the prompt just declared and concludes the deployment is
        // broken rather than correcting itself.
        return {
          kind: 'final-result',
          exec: execution,
          result: toolErrorResult(new ToolNotFoundError(
            name,
            `only \`${RUN_CODE_NAME}\` is callable directly — call \`${name}\` from inside a \`${RUN_CODE_NAME}\` program instead`,
          )),
        }
      }
      return { kind: 'ready', exec: execution }
    } catch (error: unknown) {
      const execution: MutableToolRunContext = { ...base, arguments: undefined }
      this.contentFinalizers.set(execution, finalizerFor())
      return { kind: 'final-result', exec: execution, result: toolErrorResult(error) }
    }
  }

  /**
   * Run the ordered pre-execute and monotonic guard stages for the scheduler.
   * @param input - the caller-supplied execution input.
   * @returns the prepared execution plus the next scheduler stage.
   * @internal
   */
  private async prepareScheduledExecution(input: ToolExecutionInput, wireOffered = false): Promise<ScheduledToolPreparation> {
    return this.prepareExecution(input, prepared => prepared, wireOffered)
  }

  private async prepareExecution<T>(
    input: ToolExecutionInput,
    next: (prepared: ScheduledToolPreparation) => T | PromiseLike<T>,
    wireOffered = false,
  ): Promise<T> {
    const created = this.createExecution(input, wireOffered)
    if (created.kind !== 'ready') return next(created)
    const exec = created.exec
    if (this.callerCancelled(exec)) {
      return next({ kind: 'final-result', exec, result: toolAbortedBeforeDispatchResult() })
    }
    try {
      const carrier = scopeTarget(this, exec.agent)
      const gate = await this.ctx.waterfall(
        carrier, 'tools/pre-execute', exec,
        () => Promise.resolve<PreToolDecision>({ kind: 'allow' }),
      )
      const askResolution: ToolAskResolution = gate.kind === 'ask'
        ? await this.serviceAsk(exec, gate)
        : { decision: gate, approvalCancelled: false }
      const { decision } = askResolution
      if (this.callerCancelled(exec) && askResolution.approvalCancelled) {
        return await next({ kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() })
      }
      const denialReason = decision.kind === 'allow'
        ? this.guardReason(exec)
        : decision.reason
      if (denialReason !== undefined) {
        return await next({
          kind: 'post-result',
          exec,
          result: this.materializeFinalResult({
            content: [{ type: 'text', text: `Error: ${denialReason}` }],
            isError: true,
            error: { message: denialReason },
          }),
        })
      }
      if (this.callerCancelled(exec)) {
        return await next({ kind: 'post-result', exec, result: toolAbortedBeforeDispatchResult() })
      }
      return await next({ kind: 'dispatch', exec })
    } catch (error: unknown) {
      return next({ kind: 'final-result', exec, result: toolErrorResult(error) })
    }
  }

  /** Invalidate receipt generations on relevant insertion and actual effect disposal. */
  private canvasRegistrationMutation(scope: ScopeKey | undefined, relevant: boolean, apply: () => () => void): () => void {
    const undo = apply()
    if (!relevant) return undo
    this.canvasReceipts.clear(scope)
    return () => { try { undo() } finally { this.canvasReceipts.clear(scope) } }
  }

  /** Verify current root, session, human claim and the still-registered source definition. */
  private canvasReceiptLive(agent: Agent, session: Agent['session'], definition: ToolDefinition, turn: number): boolean {
    const agents = this.ctx.get('agents'), sessions = this.ctx.get('sessions')
    return agent.status === 'running' && agent.session === session && agents?.get(agent.id) === agent
      && sessions?.get(agent.id) === session && agents.roots().includes(agent)
      && this.lastHumanClaimTurn.get(agent) === turn && this.get('write', agent) === definition
      && this.get('phoenix_canvas', agent) !== undefined
  }

  /** Called only by trusted native write after successful filesystem commit.
   * @param exec - live scheduler-owned execution.
   * @param path - backend-resolved path, never reread.
   * @param html - exact successful backend output.
   */
  [CAPTURE_NATIVE_CANVAS_WRITE](exec: ToolRunContext, path: string, html: string): void {
    try {
      if (!/\.html?$/iu.test(path) || html.length > 2 * 1024 * 1024) return
      const agent = exec.agent, state = this.cancellationStates.get(exec)
      if (!agent || state?.bodyInvoked !== true || state.callerSignal.aborted || exec.signal.aborted) return
      const turn = this.lastHumanClaimTurn.get(agent), definition = this.activeNativeBody.get(exec)
      if (turn !== undefined && definition && this.canvasReceiptLive(agent, agent.session, definition, turn))
        this.canvasReceipts.capture(exec, definition, path, html, turn, state.callerSignal)
    } catch {
      this.canvasReceipts.discard(exec)
    }
  }

  /** Called only by the native Canvas body; no extra permission or filesystem access.
   * @param exec - live scheduler-owned Canvas execution.
   * @param id - opaque one-use current-turn receipt identifier.
   * @returns exact private HTML for existing sandbox presentation.
   */
  [CONSUME_NATIVE_CANVAS_WRITE](exec: ToolRunContext, id: string): string {
    const state = this.cancellationStates.get(exec)
    const body = this.activeNativeBody.get(exec)
    if (state?.bodyInvoked !== true || state.callerSignal.aborted || exec.signal.aborted
      || body === undefined || body !== this.get('phoenix_canvas', exec.agent)) throw Error('CANVAS_HTML_RECEIPT_UNVERIFIABLE')
    return this.canvasReceipts.consume(exec, id, pending =>
      this.canvasReceiptLive(pending.agent, pending.session, pending.definition, pending.turn))
  }

  /** Whether the original caller signal is currently aborted. */
  private callerCancelled(exec: ToolRunContext): boolean {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    return state.callerSignal.aborted
  }

  private wasWireOffered(exec: ToolExecution): boolean {
    const admission = this.wireOfferedExecutions.get(exec)
    return admission !== undefined && admission.name === exec.name && admission.agent === exec.agent
  }
  /** Canonical cancellation outcome selected by whether the tool body started. */
  private cancellationResult(exec: ToolRunContext, prior?: ToolExecutionResult): ToolExecutionResult {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    return state.bodyInvoked
      ? toolAbortedResult(prior)
      : toolAbortedBeforeDispatchResult(prior)
  }

  /**
   * Dispatch the registered body with the original caller signal fused back
   * into any around-wrapper replacement. Cancellation never abandons the body:
   * a started promise reaches quiescence before its outcome becomes `ABORTED`.
   */
  private async dispatchToolBody(exec: MutableToolRunContext): Promise<ToolExecutionResult> {
    const state = this.cancellationStates.get(exec)
    /* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
    if (state === undefined) throw new Error('tool registry scheduler invariant violated: missing cancellation state')
    const wrapperSignal = exec.signal
    const fused = fuseToolSignals(state.callerSignal, wrapperSignal)
    const signal = fused.signal

    if (isAborted(signal)) {
      fused.dispose()
      return toolAbortedBeforeDispatchResult()
    }
    exec.signal = signal
    try {
      const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, this.wasWireOffered(exec))
      if (!tool) throw new ToolNotFoundError(exec.name)
      state.bodyInvoked = true
      this.activeNativeBody.set(exec, tool)
      if (exec.name === 'write') {
        try { this.canvasReceipts.begin(exec) } catch { this.canvasReceipts.discard(exec) }
      }
      const returned = await tool.execute(exec.arguments, exec)
      if (exec.name === HARDWARE_DETAIL_TOOL &&
        this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, this.wasWireOffered(exec)) !== tool) {
        throw new ToolNotFoundError(exec.name)
      }
      const result = this.createSuccessResult(exec, tool, returned)
      return isAborted(signal)
        ? toolAbortedResult(result)
        : result
    } catch (error: unknown) {
      return toolErrorResult(error)
    } finally {
      this.activeNativeBody.delete(exec)
      fused.dispose()
      exec.signal = wrapperSignal
    }
  }

  /**
   * Run around-dispatch and the tool body. Tool and unknown-tool failures still
   * receive post-execute; pipeline failures are already final.
   * @param exec - the prepared execution.
   * @returns whether the result still needs post-execute.
   * @internal
   */
  private async dispatchScheduledExecution(exec: ToolRunContext): Promise<ScheduledToolDispatch> {
    try {
      const mutableExec = exec as MutableToolRunContext
      const carrier = scopeTarget(this, exec.agent)
      const result = await this.ctx.waterfall(
        carrier, 'tools/execute', mutableExec,
        () => this.dispatchToolBody(mutableExec),
      )
      const normalized = this.normalizeDispatchResult(exec, result)
      const deferredContexts = this.deferredContexts.get(exec)
      /* v8 ignore next -- dispatch only receives executions minted by this registry's prepare stage */
      if (deferredContexts === undefined) throw new Error('tool registry scheduler invariant violated: unprepared execution')
      const resultWithDeferredContexts: ToolExecutionResult = deferredContexts.length === 0
        ? normalized
        : this.markCanonical(exec, {
          ...normalized,
          additionalContexts: [
            ...deferredContexts,
            ...normalized.additionalContexts ?? [],
          ],
        })
      return {
        kind: 'post-result',
        result: this.callerCancelled(exec) && !resultWithDeferredContexts.isError
          ? this.cancellationResult(exec, resultWithDeferredContexts)
          : resultWithDeferredContexts,
      }
    } catch (error: unknown) {
      return { kind: 'final-result', result: toolErrorResult(error) }
    }
  }

  /**
   * Run ordered post-execute, then apply definition-owned content finalization,
   * materialize, and notify the final outcome.
   * @param exec - the prepared execution.
   * @param result - dispatch/pre result that still needs post-execute.
   * @returns the materialized final result.
   * @internal
   */
  private async finalizeScheduledExecution(exec: ToolRunContext, result: ToolExecutionResult): Promise<ToolExecutionResult> {
    try {
      const postResult = await this.postExecute(exec, result)
      return this.finishScheduledExecution(
        exec,
        this.callerCancelled(exec) && !postResult.isError
          ? this.cancellationResult(exec, postResult)
          : postResult,
      )
    } catch (error: unknown) {
      return this.finishScheduledExecution(exec, toolErrorResult(error))
    }
  }

  /**
   * Materialize the candidate, apply definition-owned content finalization,
   * then materialize and notify the authoritative result.
   * @param exec - the prepared execution.
   * @param result - final result.
   * @returns the materialized final result.
   * @internal
   */
  private finishScheduledExecution(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult {
    let materializedResult: ToolExecutionResult
    try {
      materializedResult = this.materializeFinalResult(result)
    } catch (error: unknown) {
      materializedResult = this.materializeFinalResult(toolErrorResult(error))
    }
    let finalResult: ToolExecutionResult
    try {
      finalResult = this.materializeFinalResult(this.applyFinalContent(exec, materializedResult))
    } catch (error: unknown) {
      finalResult = this.materializeFinalResult(toolErrorResult(error))
    }
    if (exec.name === 'write') {
      try {
        const receipt = this.canvasReceipts.complete(exec, finalResult, pending =>
          this.canvasReceiptLive(pending.agent, pending.session, pending.definition, pending.turn))
        if (receipt !== undefined && !finalResult.isError) {
          finalResult = this.materializeFinalResult({ ...finalResult, content: [...finalResult.content,
            { type: 'text', text: canvasReceiptGuidance(receipt) }] })
          this.canvasReceipts.bindQuality(exec, finalResult, receipt, pending =>
            this.canvasReceiptLive(pending.agent, pending.session, pending.definition, pending.turn))
        }
      } catch {
        this.canvasReceipts.discard(exec)
      }
    }
    this.notifyResult(exec, finalResult)
    return finalResult
  }

  /** Apply the snapshotted tool-owned content transform without exposing other result fields. */
  private applyFinalContent(exec: ToolRunContext, result: ToolExecutionResult): ToolExecutionResult {
    const finalizeContent = this.contentFinalizers.get(exec)
    if (finalizeContent === undefined) return result
    const content = finalizeContent(exec, result)
    return content === undefined ? result : { ...result, content }
  }

  /** Notify observers without exposing a mutation or error channel into the outcome. */
  private notifyResult(exec: ToolExecution, result: ToolExecutionResult): void {
    // Freeze the registry's live object before observers receive its readonly
    // WeakMap-keyable view.
    Object.freeze(exec)
    const { name: toolName, callId } = exec
    const reportFailure = (error: unknown): void => {
      this.ctx.logger.warn(`tool "${toolName}" (${callId}): tools/result observer failed: ${errorMessage(error)}`)
    }
    const callbacks = this.ctx.events.dispatch('emit', [
      scopeTarget(this, exec.agent), 'tools/result', exec, result,
    ])
    for (const callback of callbacks) {
      try {
        const returned: unknown = callback(exec, result)
        void Promise.resolve(returned).catch(reportFailure)
      } catch (error: unknown) {
        reportFailure(error)
      }
    }
  }

  /**
   * Resolve an `ask` decision to allow/deny through the approval seam. The
   * seam is consumed opportunistically with `ctx.get('approval')` — a
   * deployment that composes no ApprovalService keeps the historical degrade
   * to deny, and an unmount mid-session degrades the same way on the next ask.
   * An agent-less execution also degrades: without an agent there is no
   * session to audit to and no UI to route to. Otherwise the outcome maps
   * one-to-one — `allowed-once` proceeds; the three non-grants deny with
   * distinct reasons so the model can tell a human "no" from an absent
   * approval channel.
   */
  private async serviceAsk(
    exec: ToolExecution,
    ask: Extract<PreToolDecision, { kind: 'ask' }>,
  ): Promise<ToolAskResolution> {
    const approval = this.ctx.get('approval')
    if (approval === undefined) {
      return {
        decision: { kind: 'deny', reason: ask.reason ?? `tool "${exec.name}" requires approval (not yet supported)` },
        approvalCancelled: false,
      }
    }
    if (exec.agent === undefined) {
      return {
        decision: { kind: 'deny', reason: `tool "${exec.name}" requires approval, but the call has no agent to route it through` },
        approvalCancelled: false,
      }
    }
    const outcome = await approval.request({
      agent: exec.agent,
      toolName: exec.name,
      callId: exec.callId,
      ...ask.reason !== undefined ? { reason: ask.reason } : {},
      ...ask.risk === undefined ? {} : { risk: ask.risk },
      ...ask.reversible === undefined ? {} : { reversible: ask.reversible },
      signal: exec.signal,
    })
    switch (outcome) {
      case 'allowed-once': return { decision: { kind: 'allow' }, approvalCancelled: false }
      case 'rejected': return {
        decision: { kind: 'deny', reason: `the user rejected tool "${exec.name}"` },
        approvalCancelled: false,
      }
      case 'cancelled': return {
        decision: { kind: 'deny', reason: `approval for tool "${exec.name}" was cancelled` },
        approvalCancelled: true,
      }
      case 'unavailable': return {
        decision: { kind: 'deny', reason: `tool "${exec.name}" requires approval, but no approval channel is available` },
        approvalCancelled: false,
      }
      default: return assertNever(outcome, 'ApprovalOutcome')
    }
  }

  /**
   * Run the `tools/post-execute` waterfall over a dispatched `result` and apply
   * its {@link PostToolDecision}: `accept` keeps the call successful (replacing
   * `content` when given), `block` turns it into an `isError` whose content is
   * the corrective `feedback`. Either decision may attach `additionalContexts`,
   * which are ferried on the returned result for the loop's active-batch FIFO.
   * Context deferred by the tool body survives an accepted result but is
   * discarded when the outer call is blocked; a block exposes only context the
   * blocking decision explicitly supplied.
   * Runs inside `execute`'s outer try/catch (a throwing listener → isError).
   */
  private async postExecute(exec: ToolExecution, result: ToolExecutionResult): Promise<ToolExecutionResult> {
    const decision = await this.ctx.waterfall(
      scopeTarget(this, exec.agent), 'tools/post-execute', exec, result,
      () => Promise.resolve<PostToolDecision>({ kind: 'accept' }),
    )
    const decisionContexts = decision.additionalContexts ?? []
    if (decision.kind === 'block') {
      const message = failureMessageFromContent(decision.feedback)
      return this.markCanonical(exec, {
        content: decision.feedback,
        isError: true,
        error: { message },
        ...decisionContexts.length > 0 ? { additionalContexts: decisionContexts } : {},
      })
    }
    if (Object.hasOwn(decision, 'content') && Object.hasOwn(decision, 'value')) {
      throw new TypeError('tools/post-execute accept decision cannot replace both value and content')
    }
    const additionalContexts = [
      ...result.additionalContexts ?? [],
      ...decisionContexts,
    ]
    if (Object.hasOwn(decision, 'value')) {
      if (result.isError) {
        throw new TypeError('tools/post-execute cannot replace the value of a failed result')
      }
      const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, this.wasWireOffered(exec))
      if (tool === undefined) throw new ToolNotFoundError(exec.name)
      const replaced = this.createSuccessResult(exec, tool, decision.value)
      return this.markCanonical(exec, {
        ...replaced,
        ...additionalContexts.length > 0 ? { additionalContexts } : {},
      })
    }
    return this.markCanonical(exec, {
      ...result,
      ...decision.content !== undefined ? { content: decision.content } : {},
      ...additionalContexts.length > 0 ? { additionalContexts } : {},
    })
  }

  /** Registry-normalized results and the exact dispatch that validated each value. */
  private readonly canonicalResults = new WeakMap<object, ToolExecutionToken>()

  /** Mark one registry-normalized result as canonical only for its owning dispatch. */
  private markCanonical<T extends ToolExecutionResult>(exec: ToolExecution, result: T): T {
    this.canonicalResults.set(result, exec.token)
    return result
  }

  /** Snapshot, validate, render, and optionally project one successful body value. */
  private createSuccessResult(exec: ToolExecution, tool: ToolDefinition, candidate: unknown): ToolExecutionSuccess {
    const detached = snapshotToolValue(tool.name, candidate)
    const violations = validateJsonSchemaValue(tool.output.schema, detached, 'value')
    if (violations.length > 0) throw new ToolOutputError(tool.name, violations)
    const value = deepFreeze(detached)
    let rendered: ContentBlock[]
    try {
      rendered = tool.output.render(exec.arguments, value)
    } catch (error: unknown) {
      throw projectionError(tool.name, 'render', error)
    }
    const content = snapshotProjection(tool.name, 'render', rendered)
    let meta: JsonValue | undefined
    if ((exec.parent === undefined || tool.output.nestedPresentationMeta === true)
      && tool.output.presentationMeta !== undefined) {
      let projected: JsonValue
      try {
        projected = tool.output.presentationMeta(exec.arguments, value)
      } catch (error: unknown) {
        throw projectionError(tool.name, 'presentationMeta', error)
      }
      meta = snapshotProjection(tool.name, 'presentationMeta', projected)
    }
    const concludesTurn = this.concludingExecutions.has(exec)
    return this.markCanonical(exec, this.materializeFinalResult({
      isError: false,
      value,
      content,
      ...meta !== undefined ? { meta } : {},
      ...concludesTurn ? { concludesTurn: true as const } : {},
    }) as ToolExecutionSuccess)
  }

  /** Normalize an around-dispatch wrapper's authored result through the owning output contract. */
  private normalizeDispatchResult(exec: ToolExecution, result: ToolExecutionResult): ToolExecutionResult {
    if (this.canonicalResults.get(result) === exec.token) return result
    if (result.isError) {
      return this.markCanonical(exec, {
        isError: true,
        error: result.error,
        content: result.content,
        ...result.meta !== undefined ? { meta: result.meta } : {},
        ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
      })
    }
    const tool = this.resolveExecution(exec.name, exec.agent, exec.parent !== undefined, this.wasWireOffered(exec))
    if (tool === undefined) throw new ToolNotFoundError(exec.name)
    const normalized = this.createSuccessResult(exec, tool, result.value)
    return this.markCanonical(exec, {
      ...normalized,
      ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
    })
  }

  /** Materialize the authoritative commit outcome once, immediately before `tools/result`. */
  private materializeFinalResult(result: ToolExecutionResult): ToolExecutionResult {
    const presentation = {
      content: result.content,
      ...result.meta !== undefined ? { meta: result.meta } : {},
      ...result.additionalContexts !== undefined ? { additionalContexts: result.additionalContexts } : {},
    }
    if (result.isError) {
      const detached = materializePresentation({ isError: true as const, error: result.error, ...presentation })
      try { transferQualityReminders(result, detached) } catch { /* Optional native context custody. */ }
      return detached
    }
    const detached = materializePresentation({
      isError: false as const,
      ...presentation,
      ...result.concludesTurn === true ? { concludesTurn: true as const } : {},
    })
    const complete = deepFreeze({ ...detached, value: result.value })
    try { transferQualityReminders(result, complete) } catch { /* Optional native context custody. */ }
    return complete
  }
}

/** Mint a same-process correlation token whose identity is its value. */
function createExecutionToken(): ToolExecutionToken {
  return Symbol('dsh.tool.execution') as ToolExecutionToken
}

function toolErrorResult(error: unknown): ToolExecutionResult {
  const info = errorInfo(error)
  const message = errorMessage(error)
  return {
    content: [{ type: 'text', text: `Error: ${message}` }],
    isError: true,
    error: { message, ...info ? { info } : {} },
  }
}

/** Read live abort state across an await without treating it as synchronously immutable. */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

/**
 * Fuse caller and wrapper cancellation without nesting `AbortSignal.any`.
 * Keeping the relay dispatch-scoped also removes listeners when work settles.
 */
function fuseToolSignals(caller: AbortSignal, wrapper: AbortSignal): FusedToolSignal {
  if (caller === wrapper) return { signal: caller, dispose() {} }

  const controller = new AbortController()
  let listening = false
  const dispose = (): void => {
    if (!listening) return
    listening = false
    caller.removeEventListener('abort', abortFromCaller)
    wrapper.removeEventListener('abort', abortFromWrapper)
  }
  const abortFrom = (source: AbortSignal): void => {
    const reason: unknown = source.reason
    controller.abort(reason)
    dispose()
  }
  const abortFromCaller = (): void => { abortFrom(caller) }
  const abortFromWrapper = (): void => { abortFrom(wrapper) }

  if (wrapper.aborted) abortFromWrapper()
  else if (caller.aborted) abortFromCaller()
  else {
    listening = true
    caller.addEventListener('abort', abortFromCaller, { once: true })
    wrapper.addEventListener('abort', abortFromWrapper, { once: true })
  }
  return { signal: controller.signal, dispose }
}

/** Canonical result when cancellation supersedes success after body invocation. */
function toolAbortedResult(prior?: ToolExecutionResult): ToolExecutionResult {
  const additionalContexts = prior?.additionalContexts ?? []
  return {
    content: [{ type: 'text', text: 'Error: tool call aborted' }],
    isError: true,
    error: {
      message: 'tool call aborted',
      info: { name: 'AbortError', code: TOOL_ABORTED },
    },
    ...additionalContexts.length > 0 ? { additionalContexts } : {},
  }
}

/** Canonical result when cancellation prevents tool body invocation. */
function toolAbortedBeforeDispatchResult(prior?: ToolExecutionResult): ToolExecutionResult {
  const additionalContexts = prior?.additionalContexts ?? []
  return {
    content: [{ type: 'text', text: 'Error: tool call aborted before dispatch' }],
    isError: true,
    error: {
      message: 'tool call aborted before dispatch',
      info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH },
    },
    ...additionalContexts.length > 0 ? { additionalContexts } : {},
  }
}

export default ToolRuntime
