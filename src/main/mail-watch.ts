// Neue Mails im Posteingang für Mitteilungen. Ohne Electron-Abhängigkeit, damit `pnpm test` die Logik prüfen kann.
//
// Für Mail gibt es keinen Echtzeit-Kanal wie den Trouter für Chats: Das Konto fragt jede Minute die
// ungelesenen Mails im Posteingang ab (query), seit dem ersten erfolgreichen Abruf (mit etwas Puffer
// für eine abweichende Uhr). Der erste Abruf merkt sich nur, was schon da war. Danach meldet update,
// was neu ist. Eine ältere Mail, die man wieder als ungelesen markiert, liegt vor dem Start und kommt
// nicht.
import type { MailSummary } from '@shared/types'
import type { MailQuery } from './engine/mail'

export const MAIL_WATCH_INTERVAL = 60_000
// Abweichung zwischen der Uhr des Rechners und der von Exchange
const SLACK = 10 * 60_000
// So viele ungelesene Mails holt ein Abruf, die neuesten zuerst
const TOP = 10
// So viele Mitteilungen höchstens je Abruf, etwa nach dem Aufwachen aus dem Ruhezustand
export const MAX_NOTIFY = 3
// Bekannte IDs, damit die Liste nicht endlos wächst
const MAX_SEEN = 500

export class MailWatch {
  private since?: number
  private seen = new Set<string>()
  // Ungelesen laut letztem Abruf (ID → Eingang): Liest man eine Mail woanders, schließt ihre Mitteilung
  private unread = new Map<string, number>()

  query(now: number): MailQuery {
    return { folder: 'inbox', unreadOnly: true, since: (this.since ?? now) - SLACK, top: TOP }
  }

  // Ergebnis eines Abrufs. Gibt die neuen Mails zurück, älteste zuerst, höchstens MAX_NOTIFY.
  update(items: MailSummary[], now: number): MailSummary[] {
    const unread = items.filter((m) => !m.isRead && !m.isDraft)
    const next = new Map(unread.map((m) => [m.id, m.received]))
    // Volle Seite: Ältere ungelesene Mails liegen dahinter und gelten weiter als ungelesen. Wer woanders
    // gelesen wurde, behält seine Mitteilung dann, bis die Seite wieder Platz hat.
    if (items.length >= TOP) {
      const oldest = Math.min(...items.map((m) => m.received))
      for (const [id, at] of this.unread) if (at <= oldest && !next.has(id)) next.set(id, at)
    }
    this.unread = next
    const first = this.since === undefined
    if (first) this.since = now
    const fresh = first ? [] : unread.filter((m) => !this.seen.has(m.id))
    for (const m of unread) this.seen.add(m.id)
    for (const id of this.seen) {
      if (this.seen.size <= MAX_SEEN) break
      this.seen.delete(id)
    }
    return fresh.sort((a, b) => a.received - b.received).slice(-MAX_NOTIFY)
  }

  isUnread(id: string): boolean {
    return this.unread.has(id)
  }

  // In der App gelesen, gelöscht oder verschoben: Die Mitteilung kann gleich weg
  forget(id: string): boolean {
    return this.unread.delete(id)
  }
}
