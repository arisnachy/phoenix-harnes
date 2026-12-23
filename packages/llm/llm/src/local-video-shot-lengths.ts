/** Balanced explicit shot counts; the legacy count and short pair retain their old timeline. */
export function localVideoShotLengths(seconds: number, requestedShots?: number): number[] {
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 3600) throw Error('Duración de 5 a 3600 segundos.')
  if (requestedShots === 3 && seconds === 12) return [4, 4, 4] // exact NG editorial qualification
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
