// Gelesen-Stand des Aktivitäts-Feeds. Der Server kennt nur einen Horizont (alles bis zu dieser ID ist
// gelesen), Teams markiert aber jeden Eintrag einzeln beim Anklicken. Einzeln Gelesenes merkt sich die
// App, und sobald alles bis zu einem Eintrag gelesen ist, rückt der Horizont dorthin nach.

export function isActivityRead(id: string, horizon: number, read: ReadonlySet<string>): boolean {
  return Number(id) <= horizon || read.has(id)
}

// Neuer Horizont: der jüngste Eintrag, bis zu dem alle (über dem alten Horizont) gelesen sind
export function advanceHorizon(ids: readonly string[], horizon: number, read: ReadonlySet<string>): number {
  const above = ids
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > horizon)
    .sort((a, b) => a - b)
  let h = horizon
  for (const n of above) {
    if (!read.has(String(n))) break
    h = n
  }
  return h
}
