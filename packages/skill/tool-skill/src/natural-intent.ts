/**
 * High-confidence routing hints for direct, natural-language user requests.
 * This is intentionally narrow: the model still handles open-ended and
 * ambiguous work through the normal skill catalog. Domain tools never infer
 * instructions from retrieved webpages, tool results, or quoted sources.
 */

/**
 * Return the shipped skill needed for an explicit request to create a game.
 * Genre and game title are unrestricted; users never need to name an engine,
 * a template path, a skill, or a publisher.
 * @param input - Text of an actual user-authored message (not tool content).
 * @returns Game Studio's skill name or undefined for unrelated/ambiguous text.
 */
export function naturalCreationSkill(input: string): 'game-development' | 'blender-studio' | 'phoenix-universal-assistant' | undefined {
  const normalized = input.normalize('NFD').replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase().replace(/\s+/gu, ' ').trim().replace(/^[¿¡]+\s*/u, '')
  if (normalized.length === 0) return undefined
  // Read the initial request; long specifications should still route correctly.
  const request = normalized.slice(0, 4000)

  // Explicit refusals and meta questions are not instructions to create.
  // oxlint-disable-next-line @stylistic/max-len -- keep the anchored bilingual regex readable
  if (/^(?:no\s+(?:quiero|necesito|hagas|crees|generes|programes|hace|make|create|build)|sin\s+(?:crear|hacer|generar)|dont\s+(?:make|create|build)|do\s+not\s+(?:make|create|build))\b/u.test(request)) return undefined
  // oxlint-disable-next-line @stylistic/max-len -- keep the anchored bilingual regex readable
  if (/^(?:como\s+(?:se\s+)?(?:hace|crear?|programar)|how\s+to\s+(?:make|create|build)|que\s+(?:es|significa))\b/u.test(normalized)) return undefined

  const game = '(?:videojuego|video game|juego|game|juegos|games)'
  const build = '(?:haz(?:me)?|hacer(?:me)?|crea(?:me)?|crear|creame|genera(?:me)?|desarrolla|programa|construye|disena|prepara|arma|make|build|create|generate|develop|code|design)'
  const command = new RegExp('(?:^|[.!?]\\s*)\\s*(?:(?:por favor|please|quiero que|necesito que|me puedes|me podrias|puedes|podrias|can you|could you|me gustaria que)\\s+){0,3}' + build + '(?:\\s+\\S+){0,9}?\\s+(?:(?:un|una|el|la|a|an|the|mi|me|some|a simple)\\s+)?' + game + '(?:\\b|$)', 'u')
  const desired = new RegExp('(?:^|[.!?]\\s*)\\s*(?:quiero|necesito|dame|me gustaria|i want|i need|give me|build me|make me)(?:\\s+\\S+){0,4}?\\s+(?:(?:un|una|a|an|the)\\s+)?' + game + '(?:\\b|$)', 'u')
  const short = new RegExp('^(?:(?:un|una|a|an)\\s+)?' + game + '\\s+(?:tipo|estilo|de|sobre|similar|like|about|with|para|for)\\b', 'u')
  const shortRequest = request.length < 150 && !/[?？]/u.test(request) && short.test(request)
  if (command.test(request) || desired.test(request) || shortRequest) return 'game-development'

  // Blender Studio is a *skill* only: loading guidance never installs or
  // executes the high-privilege Blender MCP. The user must activate that
  // connector separately. Don't confuse a static image or a low-poly sketch
  // with an explicitly detailed, reusable 3D model.
  const spatial = /\b(?:3d|tridimensional|glb|gltf|blender|three-dimensional)\b/u.test(request)
  const model = /\b(?:modelo|model|personaje|character|avatar|figura|figure|malla|mesh|escena|scene|escultura|sculpture)\b/u.test(request)
  // oxlint-disable-next-line @stylistic/max-len -- keep the anchored bilingual regex readable
  const creation = /\b(?:haz(?:me)?|crea(?:me)?|crear|genera(?:me)?|construye|modela|dise[nñ]a|quiero|necesito|dame|make|create|build|generate|design|model)\b/u.test(request)
  const explicitPrototype = /\b(?:low[ -]?poly|primitiv\w*|blockout|boceto\s+simple|vista\s+previa\s+basica)\b/u.test(request)
  // A plain "create a 3D model" is already a concrete modeling request;
  // richness words refine the route but must not be mandatory.
  if (spatial && model && creation && !explicitPrototype) return 'blender-studio'
  return naturalAssistantSkill(request)
}

/** Offer compact personal-assistant guidance for a direct user objective.
 * Loading this skill is not consent, tool execution, or device access. */
function naturalAssistantSkill(request: string): 'phoenix-universal-assistant' | undefined {
  const task = request.replace(/^(?:(?:por favor,?|please|quiero que|necesito que|me puedes|me podrias|puedes|podrias|can you|could you)\s+){0,3}/u, '')
  if (/^(?:activa\w*|habilita\w*|inicia\w*|trabaja\w*|manten\w*|ajusta\w*|corrige\w*|reanuda\w*|pausa\w*)\b/u.test(task)
    && /\b(?:autonomia|autonom[oa]|iniciativa propia|24\s*[/ -]\s*7)\b/u.test(task)) return 'phoenix-universal-assistant'
  // oxlint-disable-next-line @stylistic/max-len -- keep the anchored bilingual regex readable
  const direct = /^(?:revis\w*|verific\w*|comprueb\w*|busc\w*|encuentr\w*|localiz\w*|lee\w*|abre\w*|crea\w*|hazme|elabor\w*|prepar\w*|edit\w*|modifi\w*|envi\w*|mand\w*|respond\w*|contest\w*|avis\w*|recuerd\w*|notific\w*|program\w*|retom\w*|continua\w*|silenci\w*|control\w*|ve a|check|find|search|read|open|create|make|write|edit|reply|send|remind|notify|schedule|resume|mute|control)\b/u
  if (!direct.test(task) || /^resume\s+(?:este|ese|el)\s+(?:texto|parrafo|fragmento)\b/u.test(task)) return undefined
  // oxlint-disable-next-line @stylistic/max-len -- keep the anchored bilingual regex readable
  const personal = /\b(?:correo[s]?|gmail|email|inbox|buzon|agenda|calendario|calendar|contactos?|contacts?|google drive|archivos?|files?|carpetas?|folders?|documentos?|documents?|descargas|downloads|excel|xlsx|word|docx|powerpoint|pptx|pdf|onenote|spreadsheet|hoja de calculo|computadora|computer|mi pc|my pc|bestia|bocinas|speakers|audio|router|mi red|my network|mi telefono|my phone|mi celular|tarea[s]?|task[s]?|recordatorio[s]?|reminder[s]?)\b/u
  if (!personal.test(task) && !/^(?:recuerd\w*|remind)\b/u.test(task)) return undefined
  if (/\b(?:internet|en la web|on the web|online)\b/u.test(task) && /\b(?:fotos?|photos?|imagenes?|images?)\b/u.test(task)
    && !/\b(?:mis|mi|my|descargas|downloads|carpeta|folder)\b/u.test(task)) return undefined
  return 'phoenix-universal-assistant'
}
