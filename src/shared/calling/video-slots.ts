// Welche Kamera auf welcher Empfangs-m-Zeile läuft. In Besprechungen schickt Teams nur so viele Kameras, wie das
// Angebot Video-m-Zeilen hat, und welche, bestellt Plenum per Quellanfrage.

// slots: Empfangs-m-Zeilen (MIDs) in ihrer Reihenfolge, current: bisher bestellte Quelle (MSI) je m-Zeile,
// ranked: Kameras, die zu sehen sein sollen, zuletzt gesprochen zuerst. Wer schon eine m-Zeile hat und weiter
// dazugehört, behält sie. Ein Wechsel kostet ein neues Schlüsselbild, und bis es kommt, zeigt die m-Zeile das alte
// Bild unter dem neuen Namen. Deshalb bekommen nur freie m-Zeilen neue Kameras, und die Kacheln bleiben an ihrem Platz.
export function assignVideoSlots<T>(slots: string[], current: ReadonlyMap<string, number>, ranked: T[], sourceOf: (c: T) => number): Map<string, T> {
  const wanted = ranked.slice(0, slots.length)
  const out = new Map<string, T>()
  const placed = new Set<T>()
  for (const slot of slots) {
    const keep = wanted.find((c) => !placed.has(c) && sourceOf(c) === current.get(slot))
    if (keep === undefined) continue
    out.set(slot, keep)
    placed.add(keep)
  }
  const rest = wanted.filter((c) => !placed.has(c))
  for (const slot of slots) {
    if (out.has(slot)) continue
    const next = rest.shift()
    if (next === undefined) break
    out.set(slot, next)
  }
  return out
}
