import type { MailSummary } from '@shared/types'

// Unterhaltungen in der Mailliste wie in Outlook: Je Unterhaltung steht die neueste geladene Mail als Zeile,
// ein Pfeil klappt die übrigen Mails darunter auf (getMailConversation, auch aus anderen Ordnern).

type Mail = Pick<MailSummary, 'accountId' | 'id' | 'conversationId' | 'received'>

const mailKey = (m: { accountId: string; id: string }) => `${m.accountId}|${m.id}`

// Schlüssel der Unterhaltung, Konto|Verlaufs-ID. Ohne Verlaufs-ID (iCloud) steht jede Mail für sich.
export function conversationKey(m: Pick<MailSummary, 'accountId' | 'conversationId'>): string | undefined {
  return m.conversationId ? `${m.accountId}|${m.conversationId}` : undefined
}

export interface ConversationRows<T extends Mail> {
  // Konto|ID der Zeile → alle geladenen Mails ihrer Unterhaltung, neueste zuerst (die Zeile selbst vorn)
  groups: Map<string, T[]>
  // Konto|ID der Mails, die in der Zeile ihrer Unterhaltung stecken
  hidden: Set<string>
}

// items: neueste zuerst (mergeMail)
export function conversationRows<T extends Mail>(items: T[]): ConversationRows<T> {
  const byConv = new Map<string, T[]>()
  for (const m of items) {
    const c = conversationKey(m)
    if (!c) continue
    const list = byConv.get(c)
    if (list) list.push(m)
    else byConv.set(c, [m])
  }
  const groups = new Map<string, T[]>()
  const hidden = new Set<string>()
  for (const list of byConv.values()) {
    list.sort((a, b) => b.received - a.received)
    groups.set(mailKey(list[0]), list)
    for (const m of list.slice(1)) hidden.add(mailKey(m))
  }
  return { groups, hidden }
}

// Antwort oder Weiterleitung am Betreff: Dann gibt es sehr wahrscheinlich ältere Mails im Verlauf.
// Präfixe wie bei isForwardSubject im Hauptprozess, dazu RE/AW/SV/Antw.
const REPLY_SUBJECT = /^\s*(re|aw|sv|antw|fwd?|wg|tr|rv|enc|vb|vs|doorst)\s*:/i

// Pfeil an der Zeile: Die Liste kennt schon mehrere Mails der Unterhaltung, eine eigene Antwort danach
// oder der Betreff sagt, dass es eine Antwort ist. Die genaue Zahl kennt erst getMailConversation.
// loaded: Antwort von getMailConversation, falls schon geladen.
export function mayExpand(group: Pick<MailSummary, 'id' | 'subject' | 'repliedAt'>[], loaded?: Pick<MailSummary, 'id'>[]): boolean {
  if (group.length > 1) return true
  if (loaded) return loaded.some((m) => m.id !== group[0]?.id)
  const m = group[0]
  return !!m && (!!m.repliedAt || REPLY_SUBJECT.test(m.subject))
}

// Aufgeklappt unter der Zeile: alle anderen Mails der Unterhaltung, neueste zuerst. Die aus der Liste
// bleiben immer dabei (mit ihrem Stand in der Liste), auch in Ordnern, die der Server weglässt (Papierkorb),
// dazu die übrigen vom Server.
export function conversationChildren<T extends Pick<MailSummary, 'id' | 'received'>>(row: { id: string }, group: T[], loaded: T[] = []): T[] {
  return [...group, ...loaded.filter((m) => !group.some((g) => g.id === m.id))].filter((m) => m.id !== row.id).sort((a, b) => b.received - a.received)
}
