// Angezeigte Systemmitteilungen. Ohne Electron-Abhängigkeit, damit `pnpm test` die Logik prüfen kann.
//
// Electron entfernt eine Mitteilung aus der Mitteilungszentrale, sobald das Notification-Objekt eingesammelt
// wird. Diese Liste hält die Objekte darum fest, bis die Unterhaltung gelesen ist (dann verschwindet die
// Mitteilung wie in Teams) oder die Mitteilung angeklickt oder geschlossen wurde. Bei Mails ist conversationId die ID der Mail, bei
// Terminerinnerungen die des Termins (sie bleiben bis zu seinem Ende).

export interface NotificationKey {
  accountId: string
  conversationId: string
  kind: 'chat' | 'channel' | 'activity' | 'mail' | 'event'
  activityId?: string
  // Termine: Ende, danach schließt die Erinnerung, und woran ein Anruf die Besprechung erkennt
  until?: number
  threadId?: string
  joinUrl?: string
}

interface Closable {
  close(): void
}

export class LiveNotifications<T extends Closable> {
  private live: { item: T; key: NotificationKey }[] = []
  private readonly max: number

  constructor(max = 50) {
    this.max = max
  }

  get size(): number {
    return this.live.length
  }

  add(item: T, key: NotificationKey): void {
    this.live.push({ item, key })
    while (this.live.length > this.max) this.live.shift()?.item.close()
  }

  // Nach Klick oder Schließen: nur die Referenz loslassen
  forget(item: T): void {
    this.live = this.live.filter((l) => l.item !== item)
  }

  closeWhere(match: (key: NotificationKey) => boolean): void {
    this.closeRead((k) => !match(k))
  }

  // Schließt die Mitteilungen, deren Unterhaltung nicht mehr ungelesen ist. Gibt die Anzahl zurück.
  closeRead(isUnread: (key: NotificationKey) => boolean): number {
    const keep: typeof this.live = []
    let closed = 0
    for (const l of this.live) {
      if (isUnread(l.key)) keep.push(l)
      else {
        l.item.close()
        closed++
      }
    }
    this.live = keep
    return closed
  }
}
