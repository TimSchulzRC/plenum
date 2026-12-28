// Reaktionen auf Chatnachrichten: die sechs von Teams und Emojis aus Schlüsseln wie "1f44d_thumbsup".
// Wie reactionEmoji in src/renderer/src/lib/html.ts, ohne den großen Katalog. Getestet in
// test/mobile-reactions.test.ts.
import { msg, type Msg } from '@shared/i18n'
import type { Reaction } from '@shared/types'

export const REACTIONS: { key: string; emoji: string; label: Msg }[] = [
  { key: 'like', emoji: '👍', label: msg('Gefällt mir') },
  { key: 'heart', emoji: '❤️', label: msg('Herz') },
  { key: 'laugh', emoji: '😆', label: msg('Lachen') },
  { key: 'surprised', emoji: '😮', label: msg('Überrascht') },
  { key: 'sad', emoji: '🙁', label: msg('Traurig') },
  { key: 'angry', emoji: '😠', label: msg('Wütend') }
]

const EXTRA: Record<string, string> = { thinking: '🤔', pray: '🙏', tada: '🎉', rocket: '🚀', eyes: '👀', yes: '👍', no: '👎', clap: '👏', fire: '🔥' }

export function reactionEmoji(key: string): string {
  const known = REACTIONS.find((r) => r.key === key)?.emoji ?? EXTRA[key]
  if (known) return known
  const m = key.match(/^([0-9a-f]{4,6}(?:[-_][0-9a-f]{4,6})*)(?:[_-]|$)/i)
  if (m) {
    try {
      return m[1]
        .split(/[-_]/)
        .map((p) => String.fromCodePoint(parseInt(p, 16)))
        .join('')
    } catch {
      // kein gültiger Code
    }
  }
  if (/\p{Extended_Pictographic}/u.test(key)) return key
  return '👍'
}

export interface ReactionPill {
  key: string
  emoji: string
  count: number
  mine: boolean
}

// Gleiche Emojis zusammen, meiste zuerst
export function reactionPills(reactions: Reaction[], me: string | undefined): ReactionPill[] {
  const byEmoji = new Map<string, ReactionPill>()
  for (const r of reactions) {
    if (!r.users.length) continue
    const emoji = reactionEmoji(r.key)
    const prev = byEmoji.get(emoji)
    const mine = !!me && r.users.some((u) => u.mri === me)
    if (prev) {
      prev.count += r.users.length
      prev.mine ||= mine
    } else byEmoji.set(emoji, { key: r.key, emoji, count: r.users.length, mine })
  }
  return [...byEmoji.values()].sort((a, b) => b.count - a.count)
}

// Eigene Reaktion an- oder ausschalten, bevor das Gerät antwortet
export function toggleReaction(reactions: Reaction[], key: string, me: string, on: boolean, now = Date.now()): Reaction[] {
  const rest = reactions.filter((r) => r.key !== key)
  const current = reactions.find((r) => r.key === key)
  const users = (current?.users ?? []).filter((u) => u.mri !== me)
  if (on) users.push({ mri: me, time: now })
  return users.length ? [...rest, { key, users }] : rest
}
