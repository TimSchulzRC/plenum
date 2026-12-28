// Nachrichten eines Chats als Zeilen von alt nach neu: Tageszeilen, Blasen in Gruppen je Absender und
// Ereignisse wie Anrufe in der Mitte. Reine Funktionen, getestet in
// test/mobile-chat-view.test.ts.
import type { Message } from '@shared/types'
import { daysBetween } from './format'

// Mehr Abstand als das, und die nächste Blase beginnt eine neue Gruppe
const GROUP_MS = 5 * 60_000

export type ChatItem =
  | { kind: 'day'; key: string; time: number }
  | { kind: 'event'; key: string; message: Message }
  | { kind: 'message'; key: string; message: Message; first: boolean; last: boolean; showName: boolean }

function isEvent(m: Message): boolean {
  return m.kind === 'system' || m.kind === 'call'
}

// Zwischengespeicherte Seite, ältere Seiten und eigene, noch nicht bestätigte Nachrichten zusammen.
// Bestätigt das Gerät eine eigene, ersetzt sie den Platzhalter mit derselben clientMessageId.
export function mergeMessages(...lists: (Message[] | undefined)[]): Message[] {
  const byId = new Map<string, Message>()
  const confirmed = new Set<string>()
  for (const list of lists) {
    for (const m of list ?? []) {
      if (m.pending || m.failed) continue
      byId.set(m.id, m)
      if (m.clientMessageId) confirmed.add(m.clientMessageId)
    }
  }
  for (const list of lists) {
    for (const m of list ?? []) {
      if (!(m.pending || m.failed)) continue
      if (m.clientMessageId && confirmed.has(m.clientMessageId)) continue
      if (!byId.has(m.id)) byId.set(m.id, m)
    }
  }
  return [...byId.values()].sort((a, b) => a.time - b.time)
}

export function chatItems(messages: Message[], group: boolean): ChatItem[] {
  const out: ChatItem[] = []
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    const prev = messages[i - 1]
    const next = messages[i + 1]
    if (!prev || daysBetween(prev.time, m.time) !== 0) out.push({ kind: 'day', key: `day:${m.time}`, time: m.time })
    if (isEvent(m)) {
      out.push({ kind: 'event', key: m.id, message: m })
      continue
    }
    const joins = (a: Message | undefined, b: Message | undefined) =>
      !!a && !!b && !isEvent(a) && !isEvent(b) && a.from === b.from && a.isMine === b.isMine && b.time - a.time < GROUP_MS && daysBetween(a.time, b.time) === 0
    const first = !joins(prev, m)
    const last = !joins(m, next)
    out.push({ kind: 'message', key: m.id, message: m, first, last, showName: group && !m.isMine && first })
  }
  return out
}

// Neueste Nachricht von jemand anderem, die das Gerät schon kennt: bis dorthin gilt der Chat als gelesen
export function lastReadable(messages: Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (!m.pending && !m.failed && !m.isMine) return m
  }
  return undefined
}
