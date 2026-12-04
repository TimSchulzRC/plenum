// Globale Suche (⌘E) über alle Konten und Gastmandanten. Jeder Treffer trägt sein Konto, denn
// Chat, Kanal und Personen gehören zu genau einem Konto und öffnen dort.
import type { FromAccount } from './accounts'
import type { Channel, ChatSummary, Team } from './types'

export interface SearchSource {
  accountId: string
  chats: ChatSummary[]
  teams: Team[]
}

export interface ChannelHit {
  team: Team
  channel: Channel
}

// Was mit der Eingabe beginnt, steht vor dem, was sie nur enthält
function rank(text: string, q: string): number {
  const s = text.toLowerCase()
  if (s.startsWith(q)) return 0
  if (s.split(/[\s,(]+/).some((w) => w.startsWith(q))) return 1
  return s.includes(q) ? 2 : -1
}

// Chats aller Konten: bessere Treffer zuerst, sonst der zuletzt aktive. Ausgeblendete fallen weg.
export function searchChats(sources: SearchSource[], query: string, limit = 8): FromAccount<ChatSummary>[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return sources
    .flatMap(({ accountId, chats }) => chats.filter((c) => !c.hidden).map((item) => ({ accountId, item, r: rank(item.title, q) })))
    .filter((h) => h.r >= 0)
    .sort((a, b) => a.r - b.r || b.item.lastActivity - a.item.lastActivity)
    .slice(0, limit)
    .map(({ accountId, item }) => ({ accountId, item }))
}

// Kanäle aller Konten, gefunden über den Namen des Kanals oder des Teams. Archivierte Teams fallen weg.
export function searchChannels(sources: SearchSource[], query: string, limit = 6): FromAccount<ChannelHit>[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return sources
    .flatMap(({ accountId, teams }) =>
      teams
        .filter((t) => !t.isArchived)
        .flatMap((team) => team.channels.map((channel) => ({ accountId, item: { team, channel }, r: Math.min(...[rank(channel.displayName, q), rank(team.displayName, q)].map((r) => (r < 0 ? 9 : r))) })))
    )
    .filter((h) => h.r < 9)
    .sort((a, b) => a.r - b.r)
    .slice(0, limit)
    .map(({ accountId, item }) => ({ accountId, item }))
}

// Personen aus der Suche je Konto zu einer Liste: reihum der beste Treffer jedes Kontos, damit das erste
// Konto die anderen nicht verdrängt. Dieselbe Person in zwei Konten bleibt zweimal, mit ihrem Konto.
export function interleave<T>(lists: { accountId: string; items: T[] }[], limit = 8): FromAccount<T>[] {
  const out: FromAccount<T>[] = []
  for (let i = 0; out.length < limit && lists.some((l) => i < l.items.length); i++) {
    for (const l of lists) if (i < l.items.length && out.length < limit) out.push({ accountId: l.accountId, item: l.items[i] })
  }
  return out
}
