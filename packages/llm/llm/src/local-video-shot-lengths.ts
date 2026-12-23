/** Balanced explicit shot counts; the legacy count and short pair retain their old timeline. */
export function localVideoShotLengths(seconds: number, requestedShots?: number, allowStandaloneSplit24=false,
  allowStandaloneSplit60=false): number[] {
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) throw Error('Duración de 5 a 3600 segundos.')
  if (requestedShots === 3 && seconds === 12) return [4, 4, 4] // exact NG editorial qualification
  if(allowStandaloneSplit24&&seconds===24&&requestedShots===6)return Array.from({ length:6 },()=>4) // Host still requires the exact marker
  if(allowStandaloneSplit60&&seconds===60&&requestedShots===15)return Array.from({ length:15 },()=>4)
  if (requestedShots === 4 && seconds === 16) return [4, 4, 4, 4] // gated NG qualification
  if (requestedShots === 2 && seconds >= 6 && seconds <= 15) {
    return [Math.ceil(seconds / 2), Math.floor(seconds / 2)]
  }
  const standardCount = Math.ceil(seconds / 15)
  if (requestedShots !== undefined && requestedShots !== standardCount) {
    if (!Number.isInteger(requestedShots) || requestedShots < standardCount || requestedShots > 240
      || Math.floor(seconds / requestedShots) < 5) {
      throw Error('Se requiere un plan con hasta 240 tomas equilibradas de 5 a 15 segundos.')
    }
    const floor = Math.floor(seconds / requestedShots)
    const remainder = seconds % requestedShots
    return Array.from({ length: requestedShots }, (_, i) => floor + Number(i < remainder))
  }
  const lengths: number[] = []
  while (seconds > 15) {
    const n = Math.min(15, seconds - 5)
    lengths.push(n)
    seconds -= n
  }
  return [...lengths, seconds]
}

/** Narrow authored request: the temporary 24-second profile is not ordinary
 * episode subdivision, and the model cannot activate it with its own args. */
export function explicitStandaloneSplit24Request(text:string):boolean{
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  return /\b(?:24|veinticuatro|twenty-four)\s*(?:segundos?|seconds?|s)\b/u.test(q)
    &&/\b(?:6|seis|six)\s+(?:tomas?|cortes?|shots?|cuts?)\b/u.test(q)
}

/** A model cannot authorize the experimental one-minute clock itself. */
export function explicitStandaloneSplit60Request(text:string):boolean{
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  return /\b(?:(?:60|sesenta|sixty)\s*(?:segundos?|seconds?|s)|(?:1|un|one)\s*(?:minuto|minute|min))\b/u.test(q)
    &&/\b(?:15|quince|fifteen)\s+(?:tomas?|cortes?|shots?|cuts?)\b/u.test(q)
}

/** Only an explicit request for one continuous native fifteen-second take. */
export function explicitStandaloneSingle15Request(text:string):boolean{
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  return /\b(?:15|quince|fifteen)\s*(?:segundos?|seconds?|s)\b/u.test(q)
    &&/\b(?:1|una|un|one|single)\s+(?:sola\s+|single\s+|continuous\s+)?(?:toma|corte|shot|take)\b/u.test(q)
    &&/\b(?:continua|continuo|continuous|sin cortes|without cuts|una sola|single)\b/u.test(q)
    &&!/\b(?:episodio|episode|serie|series|minuto|minute|reanuda|resume|retoma|regenera)\b/u.test(q)
    &&!/\b(?:[2-9]|[1-9][0-9]+|dos|tres|cuatro|cinco|two|three|four|five)\s+(?:tomas?|cortes?|shots?|takes?)\b/u.test(q)
}

/** Explicit one-take conversation rather than a model-selected dialog mode. */
export function explicitStandaloneSingle15Conversation(text:string):boolean{
  const q=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
  return explicitStandaloneSingle15Request(text)&&/\b(?:dialogo|conversacion|conversation|dialogue|conversan|intercambio)\b/u.test(q)
    &&/\b(?:entre|between|dos|two|interlocutores|personajes|characters)\b/u.test(q)
    &&!/\b(?:sin dialogo|sin voces|no dialogue|without dialogue)\b/u.test(q)
}
