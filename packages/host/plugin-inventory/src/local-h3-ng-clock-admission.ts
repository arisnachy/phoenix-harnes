/** Exact 4-second clocks admitted by NG, not the legacy Ref2VA or pinned22 clock.
 * The six-cut 24-second qualification retains its separate, stricter admission.
 */
interface EditorialClock {
  readonly durationSeconds: number
  readonly scenes: readonly unknown[]
}

function requiresNgEditorialClock(plan: EditorialClock): boolean {
  return (plan.durationSeconds === 12 && plan.scenes.length === 3)
    || (plan.durationSeconds === 16 && plan.scenes.length === 4)
    || (plan.durationSeconds === 60 && plan.scenes.length === 15)
}

function unavailable(plan: EditorialClock): Error {
  return Error('El reloj de ' + plan.durationSeconds + ' segundos en ' + plan.scenes.length
    + ' tomas de cuatro segundos requiere el director NG local calificado. No se inicia otro render ni se cambia el plan guardado.')
}

/** The live Host supplies profile/installation evidence and the exact qualified
 * route, not model-provided flags. No probes for ordinary legacy shot plans.
 */
export async function assertNgEditorialClock(plan: EditorialClock, options: {
  singularity: boolean
  ref2vaAvailable: boolean
  eligible: () => boolean | Promise<boolean>
  enabled: (durationSeconds: number) => Promise<boolean>
}): Promise<void> {
  if (!requiresNgEditorialClock(plan)) return
  if (!options.singularity || !options.ref2vaAvailable || !await options.eligible()
    || !await options.enabled(plan.durationSeconds)) throw unavailable(plan)
}

/** The NG route already rechecks its marker. If that route was not taken, a
 * special editorial clock may not silently enter a different renderer.
 */
export function assertNgEditorialClockBeforeFallback(plan: EditorialClock): void {
  if (requiresNgEditorialClock(plan)) throw unavailable(plan)
}
