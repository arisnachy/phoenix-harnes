/**
 * Deterministic presentation of Kira's structured sports tool results.
 * The model may still write prose, but cannot accidentally discard a proven
 * match/MLB comparison/ticket card by omitting a generative-ui fence.
 *
 * This is a DISPLAY adapter. It never calls providers or places a wager.
 * It does not derive facts from unstructured prose, screenshots, or search.
 */
import { parseGenerativeUiBlock, splitGenerativeUiText, type GenerativeUiBlock } from './GenerativeUi.tsx'

/** Narrow untrusted tool payloads without treating arbitrary JSON as typed data. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function unknownArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : []
}
/**
 * The tool-sports registry grows by discipline (MLB/Soccer/NBA/WNBA/NHL/NFL/
 * ATP/WTA/NCAA/...). A static list silently discarded newly added specialists.
 *
 * Only the PHOENIX first-party sports naming contract may publish cards:
 * direct sports_chat_* calls, or the explicit tool_sports MCP namespace.
 * The payload is still untrusted and must pass parseGenerativeUiBlock's full
 * field, URL and component validation before any element is rendered.
 * @param name - Untrusted tool name from the transcript.
 * @returns Whether the name is in the first-party sports tool namespace.
 */
export function isFirstPartySportsTool(name: unknown): boolean {
  if(typeof name!=='string')return false
  const direct=name.startsWith('mcp__tool_sports__')
    ?name.slice('mcp__tool_sports__'.length)
    :name.startsWith('mcp__tool-sports__')
      ?name.slice('mcp__tool-sports__'.length)
      :name.startsWith('mcp__')?'':name
  return /^sports_chat_[a-z][a-z0-9_]{0,80}$/u.test(direct)
}
const ALLOWED_COMPONENTS = new Set([
  'sports_game_card','sports_schedule_card','sports_ticket_card','sports_odds_card','sports_espn_dashboard','sports_research_table','comparison','smart_card',
])
const MAX_TEXT_BYTES = 1_000_000
const MAX_SPORTS_CARDS = 96
const MAX_NODES = 768

/** Distinguish a validated first-party sports card from arbitrary model JSON. */
function verifiedCard(value: unknown): GenerativeUiBlock | null {
  const card=parseGenerativeUiBlock(value)
  return card!==null && ALLOWED_COMPONENTS.has(card.component) ? card : null
}
/**
 * Read only first-party sports tools, including settled Code Mode nested calls.
 * @param root - A tool-result tree from a durable transcript.
 * @returns Cards with schema validation, no executable content.
 */
export function sportsCardsFromToolResult(root: unknown): GenerativeUiBlock[] {
  if(!isRecord(root))return []
  const stack:[unknown,number][]=[[root,0]]
  const cards:GenerativeUiBlock[]=[]
  let visited=0
  while(stack.length&&visited<MAX_NODES&&cards.length<MAX_SPORTS_CARDS){
    const next=stack.pop()
    if(!next)break
    const [tool,depth]=next
    visited++
    if(!isRecord(tool))continue
    if(depth<10){
      for(const child of unknownArray(tool.subCalls).slice(0,96).reverse()){
        if(isRecord(child))stack.push([child,depth+1])
      }
    }
    if(tool.kind!=='tool-result')continue
    // MCP bridges can prefix the canonical tool name. Accept only known
    // namespaces and the same strict first-party allowlist, never arbitrary JSON.
    const called=isRecord(tool.call)?tool.call.name:null
    if(!isFirstPartySportsTool(called))continue
    if(tool.isError)continue
    const data=unknownArray(tool.content)
    const text=data.flatMap(block=>
      isRecord(block)&&block.type==='text'&&typeof block.text==='string'?[block.text]:[]).join('')
    if(text.length>MAX_TEXT_BYTES||text.length<2)continue
    let parsed:unknown
    try{parsed=JSON.parse(text)}catch{continue}
    if(parsed===null||typeof parsed!=='object'||Array.isArray(parsed))continue
    const result=parsed as Record<string,unknown>
    // Expected native output: uiBlock or uiBlocks, not model-invented prose.
    const values=Array.isArray(result.uiBlocks)?result.uiBlocks.slice(0,MAX_SPORTS_CARDS)
      :result.uiBlock===undefined?[]:[result.uiBlock]
    for(const value of values){
      const card=verifiedCard(value)
      if(card!==null&&cards.length<MAX_SPORTS_CARDS)cards.push(card)
    }
  }
  return cards
}
/**
 * Remove exact duplicates authored by the assistant and duplicates across
 * repeated tool calls. Existing valid cards remain visible in their own prose.
 * @param cards - Only first-party cards validated on the client.
 * @param assistantTexts - Public text blocks in the final assistant step.
 * @returns Stable, bounded cards not already rendered from assistant prose.
 */
export function unrenderedSportsCards(
  cards:readonly GenerativeUiBlock[],assistantTexts:readonly string[],
): GenerativeUiBlock[]{
  const present=new Set<string>()
  for(const text of assistantTexts){
    for(const part of splitGenerativeUiText(text)){
      if(part.kind==='ui')present.add(JSON.stringify(part.block))
    }
  }
  const added=new Set<string>(),output:GenerativeUiBlock[]=[]
  // The requested ticket must never disappear behind six earlier fixtures
  // from the same research round. Preserve original order inside each tier.
  // When Kira is publishing the six evidence stages, preserve their
  // chronological research order; the final ticket belongs AFTER the tables.
  // Ordinary quick-ticket responses retain legacy ticket-first behavior.
  const hasProgressiveStages=cards.some(card=>card.component==='sports_research_table')
  const prioritized=hasProgressiveStages?[...cards]:[...cards].sort((a,b)=>
    Number(b.component==='sports_ticket_card')-Number(a.component==='sports_ticket_card'))
  for(const card of prioritized){
    if(output.length>=MAX_SPORTS_CARDS)break
    const signature=JSON.stringify(card)
    if(present.has(signature)||added.has(signature))continue
    added.add(signature);output.push(card)
  }
  return output
}
