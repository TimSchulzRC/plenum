// Pfade der App für Mitteilungen und Links (plenum://…). Reine Funktionen, getestet in
// test/mobile-routes.test.ts.
import type { PushKind, PushRoute } from '@shared/phone/push'

// Jeder Bereich hat seinen eigenen Stapel. Details öffnen im Stapel des Tabs, aus dem sie kommen.
export type Tab = 'calendar' | 'chats' | 'mail' | 'activity' | 'search'

const enc = encodeURIComponent

export function chatPath(account: string, conversationId: string, tab: Tab = 'chats'): string {
  return `/(tabs)/(${tab})/chat/${enc(account)}/${enc(conversationId)}`
}

export function mailPath(account: string, messageId: string, tab: Tab = 'mail'): string {
  return `/(tabs)/(${tab})/message/${enc(account)}/${enc(messageId)}`
}

export function eventPath(account: string, eventId: string, tab: Tab = 'calendar'): string {
  return `/(tabs)/(${tab})/event/${enc(account)}/${enc(eventId)}`
}

export const TAB_PATHS: Record<Tab, string> = {
  calendar: '/(tabs)/(calendar)',
  chats: '/(tabs)/(chats)/chats',
  mail: '/(tabs)/(mail)/inbox',
  activity: '/(tabs)/(activity)/activity',
  search: '/(tabs)/(search)/search'
}

const KIND_TAB: Record<PushKind, string> = {
  chat: TAB_PATHS.chats,
  channel: TAB_PATHS.activity,
  activity: TAB_PATHS.activity,
  mail: TAB_PATHS.mail,
  meeting: TAB_PATHS.calendar,
  call: `${TAB_PATHS.activity}?view=calls`
}

function isKind(v: unknown): v is PushKind {
  return typeof v === 'string' && v in KIND_TAB
}

export function routePath(r: PushRoute): string {
  switch (r.screen) {
    case 'chat':
      return chatPath(r.account, r.conversationId)
    case 'mail':
      return mailPath(r.account, r.messageId)
    case 'event':
      return r.eventId ? eventPath(r.account, r.eventId) : TAB_PATHS.calendar
    case 'calls':
      return `${TAB_PATHS.activity}?view=calls`
    case 'activity':
      return TAB_PATHS.activity
  }
}

// Ziel einer Mitteilung. Der Server schickt `plenum: { kind, account, route? }` (convex/pushLib.ts). Ohne
// Vorschau fehlt route, dann öffnet der Bereich zur Art.
export function pushTarget(data: unknown): string | null {
  const p = (data as { plenum?: unknown } | null)?.plenum as { kind?: unknown; route?: unknown } | undefined
  if (!p || typeof p !== 'object') return null
  const r = p.route as PushRoute | undefined
  if (r && typeof r === 'object' && typeof r.account === 'string') {
    if (r.screen === 'chat' && typeof r.conversationId === 'string') return routePath(r)
    if (r.screen === 'mail' && typeof r.messageId === 'string') return routePath(r)
    if (r.screen === 'event' || r.screen === 'calls' || r.screen === 'activity') return routePath(r)
  }
  return isKind(p.kind) ? KIND_TAB[p.kind] : null
}

// Links von außen (plenum://chat/<konto>/<chat>) auf Pfade der App. Unbekanntes bleibt, wie es ist.
export function linkPath(path: string): string {
  const [rawPath, query] = path.replace(/^plenum:\/\//, '/').replace(/^\/+/, '/').split('?')
  const parts = rawPath.split('/').filter(Boolean)
  const q = query ? `?${query}` : ''
  const [head, a, b] = parts
  switch (head) {
    case undefined:
    case 'calendar':
      return parts.length >= 3 && head === 'calendar' ? eventPath(dec(a), dec(b)) : TAB_PATHS.calendar + q
    case 'event':
      return a && b ? eventPath(dec(a), dec(b)) : TAB_PATHS.calendar
    case 'chats':
      return TAB_PATHS.chats + q
    case 'chat':
      return a && b ? chatPath(dec(a), dec(b)) : TAB_PATHS.chats
    case 'mail':
    case 'inbox':
      return a && b ? mailPath(dec(a), dec(b)) : TAB_PATHS.mail + q
    case 'activity':
      return TAB_PATHS.activity + q
    case 'calls':
      return `${TAB_PATHS.activity}?view=calls`
    case 'search':
      return TAB_PATHS.search + q
    default:
      return rawPath + q
  }
}

function dec(s: string | undefined): string {
  try {
    return decodeURIComponent(s ?? '')
  } catch {
    return s ?? ''
  }
}
