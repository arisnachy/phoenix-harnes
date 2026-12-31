/** Standalone public website requests. @module */

/** Scoped browser tool that produces a canonical navigation receipt. */
export const PUBLIC_BROWSER_NAVIGATE = 'mcp__phoenix_browser__navigate'

/** A standalone browser request, optionally with a known address. */
export interface PublicNavigationRequest {
  readonly url?: string
  readonly language: 'es' | 'en'
}

const spanishModal = /^(?:puedes|podr[ií]as|puede|podr[ií]a)\s+/iu
const spanishNavigation = /^(?:(?:entr(?:a|ar)|ingres(?:a|ar)|ve|ir|naveg(?:a|ar))\s+(?:al?|en)|abre|abrir|visit(?:a|ar))\s+([^\r\n]+)$/iu
const englishModal = /^(?:can|could|would)\s+you\s+/iu
const englishNavigation = /^(?:(?:go|navigate)\s+to|open|visit)\s+([^\r\n]+)$/iu

/**
 * Recognize a standalone request to visit a site by exact URL or known name.
 * @param text - Current human message.
 * @returns A request and its language, or undefined for mixed or unclear tasks.
 */
export function parsePublicNavigation(text: string): PublicNavigationRequest | undefined {
  const request = text.trim().replace(/^¿\s*/u, '').replace(/^(?:por favor|please)[,\s]+/iu, '')
  const spanish = spanishNavigation.exec(request.replace(spanishModal, ''))
  const match = spanish ?? englishNavigation.exec(request.replace(englishModal, ''))
  const target = match?.[1]?.trim()
  if (!target) return undefined
  const language = spanish === null ? 'en' : 'es'
  const label = target.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[.!?]+$/u, '').trim()
  if (/^(?:(?:el|la|the) )?(?:(?:periodico|pagina web|sitio web|website) )?listin [dg]iario$/u.test(label)) {
    return { url: 'https://listindiario.com/', language }
  }
  if (/^(?:(?:el|la|the) )?(?:(?:periodico|pagina web|sitio web|website) )?diario libre$/u.test(label)) {
    return { url: 'https://www.diariolibre.com/', language }
  }
  // Exact public destinations only: never treat a search, playback, account
  // action or compound instruction as a standalone navigation.
  if (/^(?:(?:el|la|the) )?(?:(?:pagina web|sitio web|website) )?(?:you\s*tube|youtubr)$/u.test(label)) {
    return { url: 'https://www.youtube.com/', language }
  }
  const question = spanishModal.test(request) || englishModal.test(request) || text.trimStart().startsWith('¿')
  const address = question ? target.replace(/\?$/u, '') : target
  // A bare filename is not a website. Never send an internal file name to a
  // browser merely because its suffix looks like a top-level domain. An explicit
  // HTTP(S) URL still expresses the user's web-navigation intent.
  const bareFile = new RegExp(
    String.raw`\.(?:xlsx|xlsm|xls|docx|docm|doc|pptx|pptm|ppt|pdf|csv|txt|md|rtf|one|od[stp]|`
    + String.raw`apk|zip|rar|7z|blend|glb|gltf|png|jpe?g|webp|gif|mp[34]|wav|mov|html?|json|ya?ml|ts|js|py)$`, 'iu',
  )
  if (!/^https?:\/\//iu.test(address) && bareFile.test(address)) return undefined
  if (/^(?:https?:\/\/\S+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#]\S*)?)$/iu.test(address)) {
    try {
      const url = new URL(/^https?:\/\//iu.test(address) ? address : 'https://' + address)
      if (!url.username && !url.password) return { url: url.href, language }
    } catch { /* Leave an invalid URL to the normal conversation flow. */ }
  }
  const hasAdditionalClause = /\b(?:y|and|luego|then|ademas|tambien|also|as well|while|mientras|despues)\b/u.test(label)
  if (label.length <= 100 && !hasAdditionalClause
    && /^(?:(?:el|la|the) )?(?:pagina web|sitio web|website|periodico|diario digital)\s+[\p{L}\p{N} .'-]+$/u.test(label)) {
    return { language }
  }
  return undefined
}

/**
 * Recognize a narrow read-only summary of a known public website. Keep this
 * separate from standalone navigation: a navigation receipt is not a summary.
 * @param text - Current human message.
 * @returns Exact known target, or undefined for ambiguous or mixed actions.
 */
export function parsePublicReading(text: string): (PublicNavigationRequest & { readonly url: string }) | undefined {
  if (text.length > 500) return undefined
  const normalized = text.trim().replace(/\s+/gu, ' ')
  const match = /^(.*?)\s+(?:y|and)\s+(.+)$/iu.exec(normalized)
  const opening = match?.[1]
  const task = match?.[2]
  if (opening === undefined || task === undefined) return undefined
  const goal = task.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[.!?]+$/u, '').trim()
  const spanish = new RegExp(
    String.raw`^(?:(?:dime|muestrame|dame|presentame)\s+las noticias(?: mas relevantes| principales| de hoy| actuales|` +
    String.raw` recientes)?(?: con un (?:pequeno |breve )?resumen)?|(?:resume|resumeme|` +
    String.raw`hazme un resumen de)\s+(?:las noticias(?: mas relevantes| principales| de hoy| actuales| recientes)?|` +
    String.raw`la pagina|el contenido))$`,
    'u',
  )
  const english = new RegExp(
    String.raw`^(?:(?:summarize|summarise)\s+(?:the (?:latest |top |main |current )?news|the page|the content)|` +
    String.raw`(?:tell me|show me)\s+the (?:latest |top |main |current )?news(?: with a (?:brief |short )?summary)?)$`,
    'u',
  )
  if (!spanish.test(goal) && !english.test(goal)) return undefined
  const navigation = parsePublicNavigation(opening.replace(/^(entr(?:a|ar)|ingres(?:a|ar))\s+en\s+/iu, '$1 a '))
  if (navigation?.url === undefined) return undefined
  return { ...navigation, url: navigation.url }
}
