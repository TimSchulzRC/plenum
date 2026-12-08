import { MAIL_REACTIONS, type MailReactions, type MailReactionType } from '@shared/types'

// Stand nach der eigenen Reaktion, bis der Server antwortet: alte eigene Reaktion weg, neue dazu.
// Je Person höchstens eine Reaktion, wie in Outlook. me: eigene Adresse für die Liste der Reagierenden.
export function withMyReaction(state: MailReactions, next: MailReactionType | null, me: string): MailReactions {
  const own = me.toLowerCase()
  const groups = state.groups
    .map((g) => {
      if (g.type !== state.mine) return g
      const reactors = g.reactors.filter((r) => r.address.toLowerCase() !== own)
      return { ...g, count: g.count - 1, reactors }
    })
    .filter((g) => g.count > 0)
  if (next) {
    const at = Date.now()
    const i = groups.findIndex((g) => g.type === next)
    if (i >= 0) groups[i] = { ...groups[i], count: groups[i].count + 1, reactors: [...groups[i].reactors, { address: me, at }] }
    else groups.push({ type: next, count: 1, reactors: [{ address: me, at }] })
  }
  // Feste Reihenfolge wie im Auswahlfeld
  groups.sort((a, b) => MAIL_REACTIONS.indexOf(a.type) - MAIL_REACTIONS.indexOf(b.type))
  return { mine: next ?? undefined, groups }
}
