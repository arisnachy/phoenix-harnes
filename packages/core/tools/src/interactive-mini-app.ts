/** High-confidence presentation-only selection of an ordinary in-chat interactive mini-app. */

const REQUEST = new RegExp(
  String.raw`^¿?(?:(?:por favor[,\s]+|please\s+|quiero que\s+|puedes\s+|podrias\s+|me gustaria que\s+|can you\s+|could you\s+))?`
  + String.raw`(?:crea(?:me|r)?|haz(?:me|lo|la|er|gas)?|disena(?:me|r)?|construye|genera(?:me|r)?|muestra(?:me)?|presenta(?:me)?|`
  + String.raw`dame|quiero(?:\s+(?:ver|probar))?|create|build|make|design|generate|show(?: me)?|give me|`
  + String.raw`i want(?: to (?:see|try))?)\s+`, 'u',
)
const EXPLAIN = /^(?:explica(?:me)?|explain(?: to me)?|ensename|teach me)\s+/u
const EXPLICIT_DEMO = new RegExp(
  String.raw`\b(?:con|mediante|usando|with|using)\s+(?:(?:una?|an?|the)\s+)?`
  + String.raw`(?:demostracion|demo|simulacion|simulation|demonstration|experiencia|experience)\s+interactiv[aoe]s?\b`, 'u',
)
const EXPLICIT_DEMO_EN = /\b(?:with|using)\s+(?:(?:an?|the)\s+)?interactive\s+(?:demo|simulation|demonstration|experience)\b/u
const DIRECT_APP = new RegExp(
  String.raw`^(?:(?:una?|an?|the|el|la|este|esta|this|nuevo|nueva|new|simple|pequeno|pequena|small|interactive|interactiv[ao])\s+){0,5}`
  + String.raw`(?:simulador|simulator|calculadora|calculator|mini[- ]?app|mini[- ]?aplicacion)\b`, 'u',
)
const INTERACTIVE = new RegExp(
  String.raw`\b(?:interactiv[aoe]s?|interactive|controles?|controls?|sliders?|deslizadores?|editable|ajustables?|adjustable|`
  + String.raw`animacion|animation|what[- ]if)\b`, 'u',
)
const EXPERIENCE = new RegExp(
  String.raw`\b(?:interfaz|interface|ui|simulador|simulator|calculadora|calculator|mini[- ]?app|experiencia|experience|simulacion|`
  + String.raw`simulation|demostracion|demonstration|demo|prototipo|prototype|visualizacion|visualization|visualisation)\b`, 'u',
)
const MUTABLE = new RegExp(
  String.raw`\b(?:pueda|puedo|permite|permit[ae]|can|let me|allows? me)\s+`
  + String.raw`(?:ajustar|cambiar|editar|mover|variar|controlar|explorar|pausar|reiniciar|`
  + String.raw`adjust|change|edit|move|vary|control|explore|pause|reset)\b`, 'u',
)
const DIFFERENT_SURFACE = new RegExp(
  String.raw`^(?:(?:una?|an?|the|el|la|este|esta|this|nuevo|nueva|new|simple|interactiv[ao]|interactive)\s+){0,5}`
  + String.raw`(?:grafico|grafica|chart|graph|dashboard|tablero|panel de datos|flujograma|diagrama de flujo|flowchart|workflow|flow|flujo|`
  + String.raw`pagina web|sitio web|webpage|website|landing page|web|videojuego|juego|game|modelo 3d|3d model|`
  + String.raw`escala clinica|clinical scale|`
  + String.raw`hoja de calculo|spreadsheet|informe|report|documento|document|articulo|article|blog|poster|cartel)\b`, 'u',
)
const SOURCE_ONLY = new RegExp(
  String.raw`\b(?:solo\s+(?:el\s+)?(?:codigo|texto)|(?:code|text) only|only (?:code|text)|`
  + String.raw`sin\s+(?:usar\s+)?(?:canvas|html|interfaz|vista previa|interaccion)|`
  + String.raw`without\s+(?:using\s+)?(?:canvas|html|interface|preview|interaction)|`
  + String.raw`no\s+(?:uses?\s+(?:el\s+)?(?:canvas|html)|crees|hagas)|do not\s+(?:use (?:canvas|html)|create|build))\b`, 'u',
)

/** Choose a functional mini-app schema only for a direct, bounded human request.
 * @param text - Original current user request, not tool content.
 * @returns A presentation hint, not permission, execution or a guarantee of correctness.
 */
export function interactiveMiniAppIntent(text: string): boolean {
  if (text.length === 0 || text.length > 4096) return false
  const request = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
  if (SOURCE_ONLY.test(request) || /^(?:no|never|don't|do not)\b/u.test(request)) return false
  // Chinese requests can express the same direct deliverable without Latin word boundaries.
  if (/^(?:请|帮我)?(?:创建|制作|生成|设计|做一个|给我|展示)/u.test(request)) {
    return !/(?:流程图|工作流|网站|网页|游戏|三维模型|3d模型|数据仪表板|电子表格|临床量表|不要|仅代码|只要代码)/u.test(request)
      && (/(?:模拟器|计算器|小应用)/u.test(request)
        || /(?:交互式|可调整|可编辑)/u.test(request) && /(?:界面|演示|模拟|原型)/u.test(request))
  }
  if (EXPLAIN.test(request)) {
    return !/\b(?:como\s+(?:crear|hacer|disenar)|how to (?:create|build|make))\b/u.test(request)
      && (EXPLICIT_DEMO.test(request) || EXPLICIT_DEMO_EN.test(request))
  }
  const match = REQUEST.exec(request)
  if (!match) return false
  const subject = request.slice(match[0].length)
  if (DIFFERENT_SURFACE.test(subject) || /^(?:como|how to|que es|what is)\b/u.test(subject)) return false
  return DIRECT_APP.test(subject) || EXPERIENCE.test(subject) && (INTERACTIVE.test(subject) || MUTABLE.test(subject))
}
