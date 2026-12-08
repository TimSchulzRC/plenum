import type { MailReply, MailSummary, MailThread } from '@shared/types'

// Eigene Antworten, die nach der geöffneten Mail kamen, bis zur nächsten fremden Nachricht im Verlauf,
// älteste zuerst. Sie stehen nicht in der geöffneten Mail, die Chat-Ansicht hängt sie unten an.
// Antworten nach einer späteren fremden Mail gehören zu der und erscheinen dort.
export function laterReplies(thread: MailThread | undefined, base: { id: string; received: number }): MailReply[] {
  if (!thread) return []
  const next = Math.min(...thread.others.filter((at) => at > base.received))
  return thread.replies.filter((r) => r.id !== base.id && r.sent > base.received && r.sent < next).sort((a, b) => a.sent - b.sent)
}

// In dieser Sitzung gesendete Antworten, die der Verlauf vom Server noch nicht enthält. Jede Antwort vom
// Server deckt eine gesendete ab: Exchange setzt die Sendezeit nach dem Klick auf Senden, 30 Sekunden
// Spielraum für abweichende Uhren.
export function unsyncedSent<T extends { at: number }>(sent: T[], replies: MailReply[]): T[] {
  const used = new Set<MailReply>()
  return sent.filter((x) => {
    const r = replies.find((r) => !used.has(r) && r.sent >= x.at - 30_000)
    if (r) used.add(r)
    return !r
  })
}

// Posteingang: Mails, deren Verlauf mit einer eigenen Antwort endet. Kam nach der Antwort noch eine
// Mail im selben Verlauf (in der geladenen Liste), endet er nicht mit mir. Schlüssel: Konto|ID.
export function repliedLast(items: MailSummary[]): Set<string> {
  const newest = new Map<string, number>()
  for (const m of items) {
    if (!m.conversationId) continue
    const k = `${m.accountId}|${m.conversationId}`
    newest.set(k, Math.max(newest.get(k) ?? 0, m.received))
  }
  const out = new Set<string>()
  for (const m of items) {
    if (!m.repliedAt || !m.conversationId) continue
    if (m.repliedAt > (newest.get(`${m.accountId}|${m.conversationId}`) ?? 0)) out.add(`${m.accountId}|${m.id}`)
  }
  return out
}
