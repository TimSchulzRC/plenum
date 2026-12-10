// Aufgaben, Projekte, Personen und eigene Datenbanken in der Oberfläche: ein Spiegel des Stands im
// Hauptprozess, dazu offene Seite, Auswahl, Dialoge und Rückgängig. Geändert wird nur über den
// Hauptprozess, der jede Änderung mit Herkunft protokolliert und als 'items' zurückmeldet.
import { useMemo } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { Item, ItemPatch, ItemsUpdate, LastContact, NewItem, SourceRef, TypeDef, Value } from '@shared/items/model'
import type { MailAddress, Message } from '@shared/types'
import type { TypeOp } from '@shared/items/ops'
import { itemSource, myPersonIds, type ItemSource } from '@shared/items/query'
import { COMPANY, F, PERSON, PROJECT, TASK } from '@shared/items/system'
import { findPerson } from '@shared/items/values'
import { api, onEvent } from '../api'
import { track } from '../analytics'
import { applyNavigate, useStore } from '../store'
import { ipcErrorText } from './calendar'

// Seite in „Aufgaben“: Heute oder die Liste eines Typs (Aufgaben, Projekte, Personen, eigene)
export type WorkPage = { kind: 'today' } | { kind: 'type'; id: string }

// Woher ein neuer Eintrag kommt, nur für die Nutzungsdaten
export type ItemFrom = 'quick' | 'dialog' | 'mail' | 'chat' | 'event' | 'person' | 'board' | 'relation'

// Neuer Eintrag im Dialog, etwa aus einer Mail
export interface ItemDraft {
  type: string
  title?: string
  body?: string
  values?: Record<string, Value>
  from: ItemFrom
}

interface Notice {
  text: string
  // Knopf im Hinweis, etwa Rückgängig oder Öffnen
  action?: { label: string; run: () => void }
  tone?: 'error'
}

interface ItemsUi {
  loaded: boolean
  error?: string
  readOnly: boolean
  types: Record<string, TypeDef>
  items: Record<string, Item>
  contacts: Record<string, LastContact>
  page: WorkPage
  selected: string | null
  draft: ItemDraft | null
  // Dialog für Felder einer Datenbank: Typ-ID oder 'new'
  database: string | null
  notice: Notice | null
}

export const useItems = create<ItemsUi>(() => ({
  loaded: false,
  readOnly: false,
  types: {},
  items: {},
  contacts: {},
  page: { kind: 'today' },
  selected: null,
  draft: null,
  database: null,
  notice: null
}))

export const useWorkLab = () => useStore((s) => !!s.settings?.workLab)

const byId = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map((x) => [x.id, x]))

let loading: Promise<void> | null = null
// Zählt jedes Ausschalten: Eine Antwort, die erst danach kommt, füllt nichts mehr
let generation = 0
const labOn = () => !!useStore.getState().settings?.workLab

export function loadItems(): Promise<void> {
  if (loading) return loading
  const gen = generation
  const run: Promise<void> = (async () => {
    try {
      const s = await api.getItems()
      if (gen !== generation || !labOn()) return
      useItems.setState({ loaded: true, error: undefined, readOnly: s.readOnly, types: byId(s.types), items: byId(s.items), contacts: s.contacts })
    } catch (e) {
      if (gen === generation) useItems.setState({ error: ipcErrorText(e) })
    }
  })().finally(() => {
    if (loading === run) loading = null
  })
  loading = run
  return run
}

function apply(u: ItemsUpdate): void {
  useItems.setState((s) => ({
    types: u.types ? { ...s.types, ...byId(u.types) } : s.types,
    items: u.items ? { ...s.items, ...byId(u.items) } : s.items
  }))
}

let started = false
export function initItems(): void {
  if (started) return
  started = true
  onEvent('items', (u) => {
    if (useItems.getState().loaded) apply(u)
  })
  onEvent('item-contacts', (c) => {
    if (useItems.getState().loaded) useItems.setState((s) => ({ contacts: { ...s.contacts, ...c } }))
  })
  // Beim Einschalten des Experiments laden, beim Ausschalten vergessen
  let on = !!useStore.getState().settings?.workLab
  if (on) void loadItems()
  useStore.subscribe((s) => {
    const next = !!s.settings?.workLab
    if (next === on) return
    on = next
    if (on) void loadItems()
    else {
      generation++
      loading = null
      useItems.setState({ loaded: false, error: undefined, types: {}, items: {}, contacts: {}, selected: null, draft: null, database: null, notice: null })
    }
  })
}

// Quelle für die Abfragen in shared/items/query.ts, neu nur bei geänderten Daten
export function useItemSource(): ItemSource {
  const types = useItems((s) => s.types)
  const items = useItems((s) => s.items)
  return useMemo(() => itemSource(Object.values(types), Object.values(items)), [types, items])
}

// Eigene Mailadressen, um sich selbst unter den Personen zu finden
export function useMyEmails(): string[] {
  const accounts = useStore((s) => s.accounts)
  const icloud = useStore((s) => s.icloudAccounts)
  return useMemo(() => [...accounts, ...icloud].map((a) => a.upn).filter((x): x is string => !!x), [accounts, icloud])
}

export function useMe(src: ItemSource): string[] {
  const emails = useMyEmails()
  return useMemo(() => myPersonIds(src, emails), [src, emails])
}

// Rolle für Nutzungsdaten: eingebaut oder eigene Datenbank, nie ihr Name
export function typeKind(typeId: string | undefined): string {
  return typeId === TASK || typeId === PROJECT || typeId === PERSON || typeId === COMPANY ? typeId : 'custom'
}

// ---------- Hinweise ----------

let noticeTimer: ReturnType<typeof setTimeout> | undefined
export function notify(notice: Notice | null, ms = 6000): void {
  if (noticeTimer) clearTimeout(noticeTimer)
  useItems.setState({ notice })
  if (notice) noticeTimer = setTimeout(() => useItems.setState({ notice: null }), ms)
}

// ---------- Ändern ----------

// Antwort und Fehler einer Änderung nur zeigen, wenn das Experiment seitdem nicht aus war.
// Sonst füllte eine späte Antwort die eben geleerten Daten wieder. Dann bleibt auch das Versprechen
// offen, damit kein Aufrufer weitermacht (Hinweis „angelegt“, Dialog wieder öffnen).
async function mutate<T>(call: () => Promise<T>, then: (r: T) => void): Promise<T> {
  const gen = generation
  const abandoned = () => new Promise<never>(() => undefined)
  try {
    const r = await call()
    if (gen !== generation) return abandoned()
    then(r)
    return r
  } catch (e) {
    if (gen !== generation) return abandoned()
    notify({ text: ipcErrorText(e), tone: 'error' }, 8000)
    throw e
  }
}

export function createItem(input: NewItem, from: ItemFrom, opts: { select?: boolean; createPeople?: boolean } = {}): Promise<Item> {
  return mutate(
    () => api.createItem(input, { createPeople: opts.createPeople }),
    (item) => {
      // Nicht auf das Ereignis warten: Der neue Eintrag soll gleich offen sein
      apply({ seq: 0, items: [item] })
      track('item_created', { type: typeKind(input.type), from })
      if (opts.select) useItems.setState({ selected: item.id })
    }
  )
}

export function updateItem(id: string, patch: ItemPatch, opts: { createPeople?: boolean } = {}): Promise<Item> {
  return mutate(
    () => api.updateItem(id, patch, opts),
    (item) => apply({ seq: 0, items: [item] })
  )
}

export async function deleteItem(id: string): Promise<void> {
  const before = useItems.getState().items[id]
  await mutate(
    () => api.deleteItem(id),
    (item) => {
      apply({ seq: 0, items: [item] })
      if (useItems.getState().selected === id) useItems.setState({ selected: null })
      track('item_deleted', { type: typeKind(item.type) })
      notify({ text: t('„{title}“ gelöscht', { title: before?.title || t('Ohne Namen') }), action: { label: t('Rückgängig'), run: () => void restoreItem(id) } })
    }
  )
}

export async function restoreItem(id: string): Promise<void> {
  await mutate(
    () => api.restoreItem(id),
    (item) => {
      apply({ seq: 0, items: [item] })
      notify(null)
    }
  )
}

export function typeOp(op: TypeOp): Promise<TypeDef[]> {
  return mutate(
    () => api.itemTypeOp(op),
    (types) => {
      apply({ seq: 0, types })
      if (op.op === 'createType') track('database_created', { fields: op.type.fields?.length ?? 0 })
      if (op.op === 'addField') track('field_added', { kind: op.field.kind, type: typeKind(op.type) })
    }
  )
}

// ---------- Öffnen ----------

export function setWorkPage(page: WorkPage): void {
  const s = useItems.getState()
  if (s.page.kind === page.kind && (page.kind === 'today' || (s.page.kind === 'type' && s.page.id === page.id))) return
  useItems.setState({ page, selected: null })
  track('work_page_opened', { page: page.kind === 'today' ? 'today' : typeKind(page.id) })
}

export function selectItem(id: string | null): void {
  useItems.setState({ selected: id })
}

// Eintrag zeigen, etwa aus einem Link des Agenten: Seite seines Typs, rechts der Eintrag.
// Aufgaben bleiben auf „Heute“, wenn das gerade offen ist.
export function openItem(id: string): boolean {
  if (!useStore.getState().settings?.workLab) return false
  const s = useItems.getState()
  const item = s.items[id]
  useStore.getState().setView('work')
  if (!item) {
    // Noch nicht geladen: nach dem Laden öffnen
    void loadItems().then(() => {
      const it = useItems.getState().items[id]
      if (it) useItems.setState({ page: { kind: 'type', id: it.type }, selected: id })
    })
    return true
  }
  const keepToday = s.page.kind === 'today' && item.type === TASK
  useItems.setState({ page: keepToday ? s.page : { kind: 'type', id: item.type }, selected: id })
  return true
}

// Zurück zur Quelle einer Aufgabe: Mail, Chat-Nachricht oder Termin
export function openSource(src: SourceRef): void {
  track('item_source_opened', { kind: src.kind })
  if (src.kind === 'mail') return applyNavigate({ accountId: src.accountId, view: 'mail', mailId: src.id })
  if (src.kind === 'chat') return applyNavigate({ accountId: src.accountId, view: src.channel ? 'teams' : 'chat', conversationId: src.conversationId, teamId: src.teamId, messageId: src.messageId, threadId: src.threadId })
  if (src.at) useStore.getState().showInCalendar(src.at)
  else useStore.getState().setView('calendar')
}

// Dialog für einen neuen Eintrag, etwa aus einer Mail oder Nachricht
export function openNewItem(draft: ItemDraft): void {
  if (!useStore.getState().settings?.workLab) return
  if (!useItems.getState().loaded) void loadItems()
  useItems.setState({ draft })
}

export function openDatabase(id: string | 'new'): void {
  useItems.setState({ database: id })
}

// ---------- Aus Mail und Chat ----------

// Betreff ohne Re:, AW:, Fwd: und Ähnliches
export function cleanSubject(subject: string): string {
  return subject.replace(/^\s*((re|aw|wg|fw|fwd|antw|sv|vs)\s*(\[\d+\])?\s*:\s*)+/i, '').trim()
}

// Erste Zeile einer Nachricht als Titel, höchstens 120 Zeichen
// Titel aus einer Nachricht: bei langen Nachrichten der erste Satz, höchstens 120 Zeichen
export function firstLine(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line.length <= 80) return line
  const sentence = /^.{15,120}?[.?!](?=\s)/.exec(line)?.[0]
  if (sentence) return sentence
  return line.length > 120 ? `${line.slice(0, 117).trimEnd()} …` : line
}

export function taskFromMail(m: { accountId: string; id: string; conversationId?: string; subject: string; from?: MailAddress; received: number }, mailbox?: string): void {
  openNewItem({
    type: TASK,
    title: cleanSubject(m.subject),
    values: { [F.source]: [{ kind: 'mail', accountId: m.accountId, mailbox, id: m.id, conversationId: m.conversationId, subject: m.subject, from: m.from?.name || m.from?.address, at: m.received }] },
    from: 'mail'
  })
}

// Titel des Chats oder Kanals einer Nachricht, aus dem Stand der Oberfläche
export function chatContext(accountId: string, conversationId: string): { title?: string; channel?: boolean; teamId?: string; mailbox?: string } {
  const s = useStore.getState()
  const snap = s.snapshots[accountId]
  const mailbox = s.accounts.find((a) => a.id === accountId)?.upn
  const id = conversationId.split(';')[0]
  const chat = snap?.chats.find((c) => c.id === id)
  if (chat) return { title: chat.title, mailbox }
  const team = snap?.teams.find((t) => t.channels.some((c) => c.id === id))
  const channel = team?.channels.find((c) => c.id === id)
  return team && channel ? { title: `${team.displayName} › ${channel.displayName}`, channel: true, teamId: team.id, mailbox } : { mailbox }
}

// Antwort im Kanal: der Beitrag, zu dessen Thread sie gehört
function threadOf(msg: Message, channel?: boolean): string | undefined {
  return channel && msg.parentId && msg.parentId !== msg.id ? msg.parentId : undefined
}

export function taskFromMessage(accountId: string, msg: Message, chat?: { title?: string; channel?: boolean; teamId?: string; mailbox?: string }): void {
  const mailbox = chat?.mailbox
  openNewItem({
    type: TASK,
    title: firstLine(msg.text),
    values: {
      [F.source]: [
        { kind: 'chat', accountId, mailbox, conversationId: msg.conversationId, messageId: msg.id, title: chat?.title, from: msg.fromName, text: msg.text.slice(0, 280), at: msg.time, channel: chat?.channel || undefined, teamId: chat?.teamId, threadId: threadOf(msg, chat?.channel) }
      ]
    },
    from: 'chat'
  })
}

// Person zu einer Mailadresse oder Teams-ID (MRI), sonst null
export function personFor(email: string | undefined, mri?: string): Item | null {
  if (!email && !mri) return null
  const s = useItems.getState()
  return findPerson(Object.values(s.items), PERSON, { email, mri }) ?? null
}

// Person aus einem Absender oder Chat-Teilnehmer anlegen oder die vorhandene öffnen
export async function savePerson(p: { name: string; email?: string; mri?: string; upn?: string; jobTitle?: string }): Promise<void> {
  if (!useItems.getState().loaded) await loadItems()
  const known = personFor(p.email?.toLowerCase() ?? p.upn?.toLowerCase(), p.mri)
  if (known) {
    openItem(known.id)
    return
  }
  const values: Record<string, Value> = {}
  const emails = [...new Set([p.email, p.upn].filter((x): x is string => !!x && x.includes('@')).map((x) => x.toLowerCase()))]
  if (emails.length) values[F.emails] = emails
  if (p.jobTitle) values[F.position] = p.jobTitle
  if (p.mri || p.upn) values[F.microsoft] = { mri: p.mri, upn: p.upn }
  const item = await createItem({ type: PERSON, title: p.name || p.email || '', values }, 'person')
  openItem(item.id)
}
