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
export function naturalCreationSkill(input: string): 'game-development' | 'blender-studio' | 'phoenix-nvidia-capabilities' | undefined {
  const normalized = input.normalize('NFD').replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase().replace(/\s+/gu, ' ').trim().replace(/^[¿¡]+\s*/u, '')
  if (normalized.length === 0) return undefined
  // Read the initial request; long specifications should still route correctly.
  const request = normalized.slice(0, 4000)

  // Explicit refusals and meta questions are not instructions to create.
  if (/^(?:no\s+(?:quiero|necesito|hagas|crees|generes|programes|hace|make|create|build)|sin\s+(?:crear|hacer|generar)|dont\s+(?:make|create|build)|do\s+not\s+(?:make|create|build))\b/u.test(request)) return undefined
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
  const creation = /\b(?:haz(?:me)?|crea(?:me)?|crear|genera(?:me)?|construye|modela|dise[nñ]a|quiero|necesito|dame|make|create|build|generate|design|model)\b/u.test(request)
  const explicitPrototype = /\b(?:low[ -]?poly|primitiv\w*|blockout|boceto\s+simple|vista\s+previa\s+basica)\b/u.test(request)
  // A plain "create a 3D model" is already a concrete modeling request;
  // richness words refine the route but must not be mandatory.
  if (spatial && model && creation && !explicitPrototype) return 'blender-studio'
  // Explicit NVIDIA capability requests activate guidance, never services or permission grants.
  const nvidia = /\b(?:nvidia|nemotron|nemo retriever|tensorrt(?:-llm)?|cuopt|openshell|cudf|cuvs|cuda-x)\b/u.test(request)
  const useNvidia = /\b(?:usa|usar|utiliza|utilizar|aprovecha|acelera|acelerar|optimiza|optimizar|verifica|comprueba|use|accelerate|optimize|verify|check|rerank|diagnostica|diagnose)\b/u.test(request)
  if (nvidia && useNvidia) return 'phoenix-nvidia-capabilities'
  return undefined
}
