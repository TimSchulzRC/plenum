// Suche in dem, was die App schon geladen hat: Personen aus den Chats, Chats nach Name, Mails nach Betreff
// und Absender. Reine Funktionen, getestet in test/mobile-search.test.ts.
import type { MailSummary } from '@shared/types'
import type { PhoneChats } from '@shared/phone/api'
import type { AccountItem, ChatRow } from './merge'

export interface PersonHit {
  account: string
  mri: string
  name: string
  // 1:1-Chat mit der Person, wenn es einen gibt
  chatId?: string
}

// Klein, ohne Akzente: „Müller“ findet man mit „muller“
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

// Alle Wörter der Suche kommen im Text vor, jedes am Wortanfang
export function matches(text: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return false
  const hay = fold(text)
  return words.every((w) => hay.startsWith(w) || hay.includes(` ${w}`) || hay.includes(`.${w}`) || hay.includes(`@${w}`) || hay.includes(`(${w}`) || hay.includes(`-${w}`))
}

export function searchPeople(lists: { account: string; data: PhoneChats | undefined }[], query: string, limit = 12): PersonHit[] {
  const out = new Map<string, PersonHit>()
  for (const { account, data } of lists) {
    if (!data) continue
    const names: Record<string, string> = { ...data.names }
    for (const c of data.chats) Object.assign(names, c.memberNames)
    for (const [mri, name] of Object.entries(names)) {
      if (!name || mri === data.me?.mri || out.has(`${account}|${mri}`)) continue
      if (!matches(name, query)) continue
      const chat = data.chats.find((c) => c.kind === 'oneOnOne' && c.members.includes(mri))
      out.set(`${account}|${mri}`, { account, mri, name, chatId: chat?.id })
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit)
}

export function searchChats(rows: ChatRow[], query: string, limit = 20): ChatRow[] {
  return rows.filter((r) => matches(r.title, query) || (r.chat.topic ? matches(r.chat.topic, query) : false)).slice(0, limit)
}

export function searchMail(items: AccountItem<MailSummary>[], query: string, limit = 30): AccountItem<MailSummary>[] {
  return items
    .filter(({ item }) => matches(item.subject, query) || matches(item.from?.name ?? '', query) || matches(item.from?.address ?? '', query))
    .slice(0, limit)
}
