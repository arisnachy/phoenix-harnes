// On-demand environment sources. Selection advertises a tool schema only;
// permissions and execution stay in each existing adapter.
/** Source-scoped, time-bounded environment evidence. Observation never grants execution authority.
 * @typeParam T - Source-specific observation data.
 */
export interface EnvironmentObservation<T> {
  readonly scope: 'current-host' | 'client' | 'user-configured-place' | 'authorized-network' | 'external-world'
  readonly source: string
  readonly observedAt: number
  readonly expiresAt: number
  readonly authority: 'observed-read-only' | 'user-configured' | 'authorized-source' | 'unknown'
  readonly status: 'observed' | 'partial' | 'unknown'
  readonly data: T
}
interface EnvironmentSource {
  readonly tool: string
  readonly matches: (query: string) => boolean
}
const hostEs = new RegExp(String.raw`\b(?:mi (?:pc|computadora|ordenador|equipo|bestia|laptop|placa madre)|la bestia|`
  + String.raw`esta (?:pc|computadora|maquina)|host actual|equipo actual|tengo)\b`, 'u')
const hostEn = /\b(?:(?:my|this|current) (?:pc|computer|laptop|workstation|motherboard|host|hardware)|do i have|is installed here)\b/u
const client = /\b(?:mi (?:celular|telefono|movil)|my (?:phone|mobile|tablet)|this phone)\b/u
const zhHost = /(?:本机|本地电脑|我的电脑|我的主机|当前主机)/u
const zhHardware = /(?:内存|显卡|处理器|主板|硬件|固态硬盘|电源|磁盘|内存条|CPU|GPU|RAM|BIOS)/iu
const hardware = new RegExp(String.raw`\b(?:ram|memorias?|dimms?|sodimms?|ddr[345]|bios|uefi|motherboard|placa (?:madre|base)|`
  + String.raw`procesador|cpu|gpu|tarjeta (?:grafica|de video)|disco|ssd|fuente|hardware|componentes?)\b`, 'u')
const sources: readonly EnvironmentSource[] = [
  { tool: 'system_hardware_inspect', matches: q => !client.test(q) && (((hostEs.test(q)||hostEn.test(q)) && hardware.test(q)) || (zhHost.test(q) && zhHardware.test(q)))
    && !/\b(?:memoria de (?:conversacion|chat|usuario)|recordar|recuerda)\b/u.test(q) },
  { tool: 'phoenix_reality_now', matches: q =>
    new RegExp(String.raw`\b(?:(?:en que|cual es (?:mi|nuestra)) (?:ciudad|pais|zona horaria)|`
      + String.raw`donde (?:me encuentro|estoy ahora|estas montado)|(?:desde que|en que) dispositivo (?:te escribo|estoy)|`
      + String.raw`(?:what|which) (?:city|country|device) (?:am i|i am))\b`, 'u').test(q) },
]
const normalized = (text:string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
/**
 * Detect explicit no-probe instructions for detailed and aggregate Host inspection.
 * @param text - Current user request, not historical or tool-produced content.
 * @returns Whether local environment probing has been explicitly declined.
 */
export function environmentProbeDenied(text:string):boolean {
  const query=normalized(text)
  return new RegExp(String.raw`\b(?:no|nunca|never|do not|don't|sin|without|avoid)\s+`
    + String.raw`(?:(?:me|nos|volver a|hacer|automatically)\s+)?`
    + String.raw`(?:busques|buscar|revises|revisar|inspecciones|inspeccionar|consultes|consultar|`
    + String.raw`search(?:ing)?|inspect(?:ing)?|check(?:ing)?|scan(?:ning)?)\b`
    + String.raw`(?!(?:\s+(?:en|in|on|the|la|el))*\s+(?:internet|web|online|cloud|nube)\b)`, 'u').test(query)
    || /(?:不要|无需|不用|禁止|别)(?:再|自动)?(?:检查|扫描|查询|查看)/u.test(query)
}
/**
 * Select relevant existing environment schemas without executing or authorizing tools.
 * @param text - Current user request to classify.
 * @returns Matching tool names, or an empty list when probing is declined or irrelevant.
 */
export function environmentStartingTools(text: string): readonly string[] {
  if(environmentProbeDenied(text))return []
  const query=normalized(text)
  return sources.filter(source => source.matches(query)).map(source => source.tool)
}
