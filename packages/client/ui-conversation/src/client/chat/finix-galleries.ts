import type { MascotPose, ThinkingGesture } from './LivingMascot.tsx'
import type { TurnActivity } from './turn-progress.ts'

/** Scene identifiers rendered on the computer stage of the Finix mascot. */
export const SCREEN_SCENES = ['screen-page', 'screen-tabs', 'screen-search', 'screen-document', 'screen-image', 'screen-compare', 'screen-table', 'screen-chart', 'screen-code', 'screen-terminal', 'screen-canvas', 'screen-colors', 'screen-layers', 'screen-window', 'screen-folder', 'screen-cursor'] as const
/** Identifier for a computer-stage scene in a gallery. */
export type ScreenScene = typeof SCREEN_SCENES[number]
/** Either a mascot gesture or a computer-stage scene. */
export type GalleryScene = ThinkingGesture | ScreenScene

/** Activity decks of allowed gestures and scenes used by the Finix stage. */
export const FINIX_GALLERIES = {
  idle: ['ponder'],
  preparing: ['ponder', 'sort-notes', 'notes', 'revise-draft', 'sequence', 'connect-ideas', 'idea-board'],
  thinking: ['ponder', 'glance', 'chin', 'focus', 'scratch', 'stretch', 'spark', 'weigh-options', 'puzzle', 'timeline', 'connect-ideas', 'compare-cards', 'decision-tree', 'question-cards', 'compass', 'blocks', 'assemble-model', 'gears'],
  verifying: ['ponder', 'idea-board', 'cross-reference', 'magnifier', 'stamp', 'compare-cards', 'sort-evidence', 'test-tubes', 'measure', 'debug'],
  planning: ['ponder', 'timeline', 'decision-tree', 'sequence', 'sort-notes', 'assemble-model', 'blocks'],
  searching: ['ponder', 'magnifier', 'globe', 'evidence-files', 'telescope', 'lantern', 'sort-evidence'],
  reading: ['ponder', 'book', 'highlight-text', 'notes', 'cross-reference', 'evidence-files'],
  writing: ['notes', 'revise-draft', 'highlight-text', 'sort-notes', 'idea-board'],
  browsing: ['screen-page', 'screen-tabs', 'screen-search', 'screen-document', 'screen-image', 'screen-compare'],
  coding: ['screen-code', 'screen-terminal', 'debug', 'gears', 'assemble-model'],
  data: ['screen-table', 'screen-chart', 'chart', 'abacus', 'calculator', 'measure'],
  calculation: ['ponder', 'calculator', 'abacus', 'measure', 'chart'],
  painting: ['screen-canvas', 'screen-colors', 'screen-layers', 'screen-image', 'paint-doodle'],
  desktop: ['screen-window', 'screen-folder', 'screen-cursor', 'screen-tabs'],
  tools: ['ponder', 'gears', 'assemble-model', 'measure'],
} as const satisfies Record<string, readonly GalleryScene[]>
/** Selection key for one activity deck in the Finix gallery. */
export type FinixGallery = keyof typeof FINIX_GALLERIES

/** Select a scene deck from observed activity rather than user text.
 * @param pose - Observed mascot pose.
 * @param activity - Observed turn activity.
 * @param toolName - Observed tool or validated action identity.
 * @returns The contextual gallery.
 */
export function galleryFor(pose: MascotPose, activity?: TurnActivity, toolName?: string): FinixGallery {
  const name = (toolName ?? '').toLowerCase().replace(/[_.:/-]+/g, ' ')
  if (pose === 'paint') return 'painting'
  if (pose === 'listen' || pose === 'talk') return 'idle'
  if (pose === 'calculate') return 'calculation'
  if (activity === 'verifying' || pose === 'verify') return 'verifying'
  if (pose === 'plan') return 'planning'
  if (activity === 'browsing' || pose === 'browse' || (pose === 'search' && /\b(web|browser|internet|https?)\b/u.test(name))) return 'browsing'
  if (pose !== 'ready' && pose !== 'thinking' && /\b(windows|desktop|uia|computer|mouse|keyboard)\b/u.test(name)) return 'desktop'
  if (pose !== 'ready' && pose !== 'thinking' && /\b(data|excel|spreadsheet|pandas|statistics|analytics|univer|csv|plot|chart)\b/u.test(name)) return 'data'
  if (activity === 'writing') return 'writing'
  switch (pose) {
    case 'ready': return 'preparing'
    case 'thinking': return 'thinking'
    case 'search': return 'searching'
    case 'read': return 'reading'
    case 'code': return 'coding'
    case 'tools': return 'tools'
    default: return 'idle'
  }
}

/**
 * Distinguish computer-stage scenes from mascot gestures.
 * @param scene - Candidate gallery scene.
 * @returns Whether the scene identifier belongs to the computer stage.
 */
export function isScreenScene(scene: GalleryScene): scene is ScreenScene {
  return (SCREEN_SCENES as readonly string[]).includes(scene)
}

/** Only a public-looking HTTPS origin, never URL paths, credentials or search parameters.
 * @param observedUrl - URL reported by the active browser.
 * @returns An origin-only favicon candidate or undefined.
 */
export function faviconSource(observedUrl: string | undefined): string | undefined {
  if (!observedUrl || observedUrl.length > 2048) return undefined
  try {
    const url = new URL(observedUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/iu.test(url.hostname)) return undefined
    if (/(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/iu.test(url.hostname)) return undefined
    return url.origin + '/favicon.ico'
  } catch { return undefined }
}
