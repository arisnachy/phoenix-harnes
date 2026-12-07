import type { MascotPose } from '../chat/LivingMascot.tsx'
import type { ProactivityAttentionItem } from '../contract/slots.ts'
import type { Celebration } from './celebrations.ts'

/** Mascot pose and user-facing subtitle selected for the shell welcome. */
export interface WelcomeScene {
  readonly pose: MascotPose
  readonly subtitle: string
}

/** Keep untrusted task titles as short display text, not executable instructions. */
function titleOf(item: ProactivityAttentionItem): string {
  const title = item.title.replace(/\s+/gu, ' ').trim()
  return title.length > 100 ? title.slice(0, 99) + '…' : title
}

/**
 * Select the welcome from observed events, optional celebrations, and local time.
 * @param hour - Hour of day in the user's local time.
 * @param attention - Reported failures, results, and upcoming work.
 * @param celebration - Optional calendar occasion and its tone.
 * @param blocked - Whether an outstanding condition prevents continuing.
 * @returns The mascot pose and subtitle to display.
 */
export function adaptiveWelcome(hour: number, attention: readonly ProactivityAttentionItem[], celebration?: Celebration, blocked = false): WelcomeScene {
  if (blocked) return { pose: 'ready', subtitle: 'Hay una condición que revisar antes de que podamos continuar.' }
  const failure = attention.find(item => item.kind === 'failure')
  if (failure !== undefined) return { pose: 'tools', subtitle: failure.title === 'Finix · revisión del sistema' && failure.detail !== undefined ? failure.detail : 'Necesito avisarte de un problema en «' + titleOf(failure) + '». ¿Lo revisamos?' }
  if (celebration?.tone === 'solemn') return { pose: 'respectful', subtitle: 'Estoy aquí para acompañarte en este día de recuerdo.' }
  const result = attention.find(item => item.kind === 'result')
  if (result !== undefined) return { pose: 'settled', subtitle: result.title === 'Finix · revisión del sistema' && result.detail !== undefined ? result.detail : 'Tengo novedades de «' + titleOf(result) + '» para compartir contigo.' }
  const upcoming = attention.find(item => item.kind === 'upcoming')
  if (upcoming !== undefined) return { pose: 'plan', subtitle: 'Tenemos pendiente «' + titleOf(upcoming) + '». ¿Lo preparamos juntos?' }
  if (celebration?.tone === 'festive') return { pose: 'celebrate', subtitle: 'Hoy es una ocasión especial. ¡Me alegra acompañarte!' }
  if (celebration) return { pose: 'respectful', subtitle: 'Hoy merece un reconocimiento especial.' }
  if (hour < 6 || hour >= 22) return { pose: 'welcome', subtitle: 'Sigo disponible. ¿Quieres retomar algo o conversar un rato?' }
  if (hour < 12) return { pose: 'coffee', subtitle: 'Estoy aquí para ayudarte a organizar el día. ¿Por dónde empezamos?' }
  if (hour < 19) return { pose: 'welcome', subtitle: 'Me alegra verte. Podemos retomar tus tareas o comenzar algo nuevo.' }
  return { pose: 'welcome', subtitle: 'Estoy aquí contigo. ¿Revisamos lo pendiente o empezamos algo nuevo?' }
}
