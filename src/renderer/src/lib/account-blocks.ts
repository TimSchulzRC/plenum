// Welche Konten in der Chatliste aufgeklappt sind, nach einem Klick auf einen Kontokopf.
// Ein Klick zeigt nur dieses Konto (Wechsel mit einem Klick); ist es schon das einzige offene,
// klappt er es zu. Mit gedrückter Befehlstaste (Strg) klappt der Klick nur dieses Konto auf oder zu
// und lässt die anderen, so lassen sich mehrere Konten nebeneinander aufklappen.
export function nextOpenAccounts(ids: string[], isOpen: (id: string) => boolean, clicked: string, additive: boolean): Record<string, boolean> {
  const next: Record<string, boolean> = {}
  const open = ids.filter(isOpen)
  const onlyThis = open.length === 1 && open[0] === clicked
  for (const id of ids) {
    if (additive) next[id] = id === clicked ? !isOpen(id) : isOpen(id)
    else next[id] = id === clicked && !onlyThis
  }
  return next
}
