// Änderungen an den Mitteilungs-Einstellungen (NotificationPrefs in src/shared/phone/push.ts). Jede gibt
// ein neues Objekt zurück, das die App mit push:setPrefs speichert. Getestet in test/mobile-prefs.test.ts.
import { MAX_MUTED, type NotificationPrefs, type PushKind } from '@shared/phone/push'

export function setKind(p: NotificationPrefs, kind: PushKind, on: boolean): NotificationPrefs {
  return { ...p, kinds: { ...p.kinds, [kind]: on } }
}

export function setAccountMuted(p: NotificationPrefs, account: string, muted: boolean): NotificationPrefs {
  return { ...p, accounts: { ...p.accounts, [account]: { ...p.accounts[account], muted } } }
}

// Art für ein Konto: an (wie global) oder aus. „An“ entfernt den Eintrag wieder.
export function setAccountKind(p: NotificationPrefs, account: string, kind: PushKind, on: boolean): NotificationPrefs {
  const prev = p.accounts[account] ?? {}
  const kinds = { ...prev.kinds }
  if (on) delete kinds[kind]
  else kinds[kind] = false
  return { ...p, accounts: { ...p.accounts, [account]: { ...prev, kinds } } }
}

export function accountKindOn(p: NotificationPrefs, account: string, kind: PushKind): boolean {
  return p.accounts[account]?.kinds?.[kind] !== false
}

// MRI bei Teams, Mailadresse bei Mails, wie der Server vergleicht
export function personId(id: string): string {
  return id.trim().toLowerCase().replace(/^mailto:/, '')
}

export function isPersonMuted(p: NotificationPrefs, id: string): boolean {
  const key = personId(id)
  return p.mutedPeople.some((m) => m.id === key)
}

export function mutePerson(p: NotificationPrefs, id: string, name: string): NotificationPrefs {
  const key = personId(id)
  if (!key || isPersonMuted(p, key)) return p
  return { ...p, mutedPeople: [{ id: key, name }, ...p.mutedPeople].slice(0, MAX_MUTED) }
}

export function unmutePerson(p: NotificationPrefs, id: string): NotificationPrefs {
  const key = personId(id)
  return { ...p, mutedPeople: p.mutedPeople.filter((m) => m.id !== key) }
}

export function isConversationMuted(p: NotificationPrefs, account: string, id: string): boolean {
  return p.mutedConversations.some((c) => c.account === account && c.id === id)
}

export function muteConversation(p: NotificationPrefs, account: string, id: string, title: string): NotificationPrefs {
  if (isConversationMuted(p, account, id)) return p
  return { ...p, mutedConversations: [{ account, id, title }, ...p.mutedConversations].slice(0, MAX_MUTED) }
}

export function unmuteConversation(p: NotificationPrefs, account: string, id: string): NotificationPrefs {
  return { ...p, mutedConversations: p.mutedConversations.filter((c) => !(c.account === account && c.id === id)) }
}
