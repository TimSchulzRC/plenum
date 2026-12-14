// Mails im Verfassen. Was im Formular steht, übersteht den Wechsel in eine andere Ansicht und einen Neustart
// (localStorage) und liegt nach einer kurzen Pause als Entwurf unter „Entwürfe“, wie bei Outlook im Web.
// Antworten kommen beim nächsten Öffnen der Mail unten wieder, Entwürfe aus dem Ordner öffnen sich zum
// Weiterschreiben. Gespeichert wird nur, was sich seit dem letzten Mal geändert hat.

import { create } from 'zustand'
import DOMPurify from 'dompurify'
import type { MailAddress, MailDraftBody, MailDraftSave, MailFile, MailMessage, MailReplyKind, MailSendStats, MailSignatures } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import type { Attendee } from '../components/AttendeesInput'
import type { SignatureChoice } from '../components/ComposeSignature'
import { ipcErrorText, parseAttendees } from './calendar'
import { replyDraft } from './mail'
import { mailHtmlForSend } from './mail-editor'
import { noteMailChange } from './mail-lists'
import { cleanSignature, signatureForSend } from './mail-html'

export type ComposeKind = 'new' | MailReplyKind

export interface ComposeFile {
  key: string
  name: string
  contentType: string
  size: number
  // Base64, bis die Datei am Entwurf hängt. Im localStorage nie.
  data?: string
}

export interface ComposeDraft {
  cid: string
  accountId: string
  kind: ComposeKind
  // Beantwortete oder weitergeleitete Mail: zum Anlegen des Entwurfs und um die Antwort beim nächsten
  // Öffnen der Mail wieder unten zu zeigen
  sourceId?: string
  // Kopf der ursprünglichen Mail für die Vorschau unter dem Formular
  quote?: { from?: MailAddress; received: number; subject: string; preview: string }
  // Entwurf unter „Entwürfe“, sobald gespeichert
  draftId?: string
  // Zitat, das Exchange beim Anlegen der Antwort geliefert hat (siehe MailDraftBody)
  template?: string
  // Entwurf, der nicht aus der App stammt: Der ganze Text samt Zitat steht im Feld
  whole?: boolean
  // Fremder Entwurf, dessen Signatur die App abgetrennt hat (splitSignature): Sie steht in sig wie beim
  // Verfassen, im Feld nur der Text darüber. tail: was unter der Signatur kam (Zitat einer Antwort).
  sigSplit?: { tail: string }
  // Stand auf dem Server nach dem letzten Speichern (ms)
  modified?: number
  to: Attendee[]
  cc: Attendee[]
  toText: string
  ccText: string
  showCc: boolean
  subject: string
  html: string
  text: string
  files: ComposeFile[]
  sig?: SignatureChoice
  // Anhänge am Entwurf: Schlüssel (Datei oder sig:<Content-ID>) → ID am Server
  uploaded: Record<string, string>
  // Was zuletzt gespeichert wurde, um nur Änderungen zu schicken
  savedBody?: string
  savedHead?: string
  // Erst wenn man etwas geändert hat, gibt es einen Entwurf
  touched: boolean
  // Verworfen: Das Formular ist zu, der Entwurf auf dem Server wird noch gelöscht
  discarded?: boolean
  status?: 'saving' | 'saved' | 'error'
  error?: string
  savedAt?: number
  updated: number
  rev: number
  // rev beim letzten vollständigen Speichern: gleich rev, wenn alles auf dem Server liegt
  savedRev?: number
  // Wird gerade gesendet: Das Formular ist gesperrt, auch nach einem Wechsel der Ansicht
  sending?: boolean
  // Gesendet, aber noch in der Wartezeit (Einstellungen › Mail): geht um at raus, bis dahin rückgängig zu
  // machen. delay: die Wartezeit in ms. error: Verschicken gescheitert, der Entwurf liegt unter „Entwürfe“.
  // gone: Den Entwurf gibt es auf dem Server nicht mehr, nur Bearbeiten hilft (legt ihn neu an).
  outbox?: { at: number; delay: number; error?: string; gone?: boolean }
}

interface Storage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORAGE_KEY = 'mail.compose'
const MAX_AGE = 30 * 86_400_000
export const SAVE_DELAY = 1500

const storage: Storage | undefined = typeof localStorage === 'undefined' ? undefined : localStorage

export function loadCompose(s: Storage | undefined, now = Date.now()): Record<string, ComposeDraft> {
  try {
    const raw: unknown = JSON.parse(s?.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(raw)) return {}
    const out: Record<string, ComposeDraft> = {}
    for (const d of raw as ComposeDraft[]) {
      if (!d || typeof d.cid !== 'string' || typeof d.accountId !== 'string' || typeof d.html !== 'string' || !d.touched) continue
      if (!(d.updated > now - MAX_AGE)) continue
      // Antwort ohne Zitat (Speicher war voll): Der nächste Text ersetzte das Zitat. Der Entwurf liegt auf dem
      // Server und öffnet sich aus „Entwürfe“ samt Zitat.
      if (d.kind !== 'new' && d.draftId && !d.whole && !d.template) continue
      // Dateien ohne Inhalt, die noch nicht am Entwurf hingen, sind verloren
      const files = (Array.isArray(d.files) ? d.files : []).filter((f) => d.uploaded?.[f.key])
      out[d.cid] = { ...d, files, uploaded: d.uploaded ?? {}, status: undefined, error: undefined, discarded: undefined, sending: undefined }
      // Beim Beenden noch in der Wartezeit: Die Mail geht raus, sobald das Konto verbunden ist (resumeOutbox)
      if (d.outbox && !(typeof d.outbox.at === 'number' && d.draftId)) delete out[d.cid].outbox
    }
    return out
  } catch {
    return {}
  }
}

export function saveCompose(s: Storage | undefined, items: Record<string, ComposeDraft>): void {
  if (!s) return
  const list = Object.values(items)
    .filter((d) => d.touched && !d.discarded)
    .map((d) => ({ ...d, files: d.files.map(({ data: _data, ...f }) => f), status: undefined, error: undefined }))
  try {
    s.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    // Zu groß (lange Zitate): ohne Zitat. Solche Antworten verwirft loadCompose, ihr Entwurf liegt auf dem Server.
    // Nur bei Antworten, die ganz auf dem Server liegen: Was nur hier steht, bleibt samt Zitat.
    const slim = list.map(({ template, ...d }) => (d.savedRev === d.rev ? d : { ...d, template }))
    try {
      s.setItem(STORAGE_KEY, JSON.stringify(slim))
    } catch {
      // Immer noch zu groß: so viele wie passen, zuerst was nur hier steht, dann kleine zuerst. Ohne die, die
      // loadCompose ohnehin verwirft. Der Rest bleibt bis zum Beenden im Speicher, sein letzter Stand liegt auf dem Server.
      const fit: unknown[] = []
      const unsynced = (d: (typeof slim)[number]) => (d.savedRev === d.rev ? 1 : 0)
      const order = slim
        .filter((d) => d.kind === 'new' || !d.draftId || d.whole || ('template' in d && !!d.template))
        .sort((a, b) => unsynced(a) - unsynced(b) || JSON.stringify(a).length - JSON.stringify(b).length)
      for (const d of order) {
        try {
          s.setItem(STORAGE_KEY, JSON.stringify([...fit, d]))
          fit.push(d)
        } catch {
          /* passt nicht */
        }
      }
      // Kein alter Stand, der beim Neustart Verworfenes zurückbrächte
      if (!fit.length) {
        try {
          s.setItem(STORAGE_KEY, '[]')
        } catch {
          /* Speicher ganz voll */
        }
      }
    }
  }
}

// created: Ein Entwurf kam dazu oder ist weg, sent: der gerade verschickte (MailView nimmt ihn aus der Liste)
export const useCompose = create<{ items: Record<string, ComposeDraft>; created: { accountId: string; n: number; sent?: string } | null }>(() => ({
  items: loadCompose(storage),
  created: null
}))

export const getCompose = (cid: string): ComposeDraft | undefined => useCompose.getState().items[cid]

let persistTimer: ReturnType<typeof setTimeout> | undefined
function persistNow(): void {
  if (persistTimer !== undefined) clearTimeout(persistTimer)
  persistTimer = undefined
  saveCompose(storage, useCompose.getState().items)
}
function persist(): void {
  if (persistTimer !== undefined) clearTimeout(persistTimer)
  persistTimer = setTimeout(persistNow, 400)
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', persistNow)

function put(d: ComposeDraft): void {
  useCompose.setState((s) => ({ items: { ...s.items, [d.cid]: d } }))
  persist()
}

function patch(cid: string, p: Partial<ComposeDraft>): ComposeDraft | undefined {
  const cur = getCompose(cid)
  if (!cur) return undefined
  const next = { ...cur, ...p }
  put(next)
  return next
}

function drop(cid: string): void {
  useCompose.setState((s) => {
    const items = { ...s.items }
    delete items[cid]
    return { items }
  })
  persist()
}

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)

function blank(accountId: string, kind: ComposeKind): ComposeDraft {
  return { cid: newId(), accountId, kind, to: [], cc: [], toText: '', ccText: '', showCc: false, subject: '', html: '', text: '', files: [], uploaded: {}, touched: false, updated: Date.now(), rev: 0 }
}

// Vorgaben, etwa aus einem Entwurf des Agenten: ersetzen Empfänger und bei neuen Mails den Betreff.
// html steht im Editor, text ist derselbe Inhalt als Klartext.
export interface ComposePrefill {
  to?: string[]
  cc?: string[]
  subject?: string
  html: string
  text: string
  // Anhänge mit Inhalt (Base64), gehen beim ersten Speichern an den Entwurf
  files?: Omit<ComposeFile, 'key'>[]
}

// Neue Mail, oder Antwort mit den Empfängern und dem Betreff, die Outlook vorschlägt. me: eigene Adressen.
export function startCompose(
  o: ({ kind: 'new'; accountId: string } | { kind: MailReplyKind; accountId: string; source: MailMessage; me: string[] }) & { prefill?: ComposePrefill }
): string {
  const d = blank(o.accountId, o.kind)
  const s = o.kind !== 'new' ? o.source : undefined
  // Empfänger als Chips, mit dem Namen aus der beantworteten Mail
  const known = s ? [s.from, ...(s.replyTo ?? []), ...s.to, ...s.cc] : []
  const chips = (list: string[]): Attendee[] =>
    list.map((address) => ({ address, name: known.find((a) => a?.address.toLowerCase() === address.toLowerCase())?.name || undefined }))
  if (s && o.kind !== 'new') {
    const initial = replyDraft(s, o.kind, o.me)
    Object.assign(d, {
      sourceId: s.id,
      quote: { from: s.from, received: s.received, subject: s.subject, preview: s.preview },
      to: chips(initial.to),
      cc: chips(initial.cc),
      showCc: initial.cc.length > 0,
      subject: initial.subject
    })
  }
  const p = o.prefill
  if (p) {
    if (p.to) d.to = chips(p.to)
    if (p.cc) Object.assign(d, { cc: chips(p.cc), showCc: p.cc.length > 0 })
    if (o.kind === 'new' && p.subject) d.subject = p.subject
    // Ein vorbereiteter Text ist schon eine Änderung: gleich als Entwurf speichern
    Object.assign(d, { html: p.html, text: p.text, touched: true })
    if (p.files?.length) d.files = p.files.map((f) => ({ ...f, key: newId() }))
  }
  put(d)
  if (p) schedule(d.cid)
  return d.cid
}

// Eingaben übernehmen. Ab der ersten Änderung gibt es einen Entwurf, gespeichert nach SAVE_DELAY Ruhe.
export function updateCompose(cid: string, p: Partial<Pick<ComposeDraft, 'to' | 'cc' | 'toText' | 'ccText' | 'showCc' | 'subject' | 'html' | 'text' | 'files' | 'sig'>>, touch = true): void {
  const cur = getCompose(cid)
  // Während des Sendens ginge eine Änderung nicht mehr mit
  if (!cur || cur.discarded || cur.sending || cur.outbox) return
  patch(cid, { ...p, touched: cur.touched || touch, updated: Date.now(), rev: cur.rev + 1 })
  if (cur.touched || touch) schedule(cid)
}

// ---------- Speichern ----------

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const chains = new Map<string, Promise<void>>()

function clearTimer(cid: string): void {
  const timer = timers.get(cid)
  if (timer !== undefined) clearTimeout(timer)
  timers.delete(cid)
}

function schedule(cid: string): void {
  clearTimer(cid)
  timers.set(
    cid,
    setTimeout(() => {
      timers.delete(cid)
      // Fehler stehen am Entwurf (status), der nächste Versuch kommt mit der nächsten Änderung
      void saveDraft(cid).catch(() => undefined)
    }, SAVE_DELAY)
  )
}

// Nacheinander je Entwurf, sonst entstünde er doppelt
function queue(cid: string, fn: () => Promise<void>): Promise<void> {
  const next = (chains.get(cid) ?? Promise.resolve()).catch(() => undefined).then(fn)
  chains.set(cid, next)
  void next
    .catch(() => undefined)
    .finally(() => {
      if (chains.get(cid) === next) chains.delete(cid)
    })
  return next
}

// Wartet, bis laufende Speichervorgänge fertig sind
export const settled = (cid: string): Promise<void> => (chains.get(cid) ?? Promise.resolve()).catch(() => undefined)

export function saveDraft(cid: string): Promise<void> {
  clearTimer(cid)
  return queue(cid, () => saveOnce(cid))
}

// Signatur wie beim Verfassen: eigene Mails und fremde Entwürfe, deren Signatur die App abgetrennt hat
export const hasSignature = (d: Pick<ComposeDraft, 'whole' | 'sigSplit'>): boolean => !d.whole || !!d.sigSplit

// Was unter dem Text als Signatur steht: nur die dieses Kontos
function signatureHtml(d: ComposeDraft): string {
  return hasSignature(d) && d.sig?.name && d.sig.accountId === d.accountId ? cleanSignature({ html: d.sig.html, text: '' }) : ''
}

// Ganzer Text eines fremden Entwurfs: so wie im Feld, ohne Skripte
export const wholeForSave = (html: string): string => DOMPurify.sanitize(html)

export function draftBody(d: ComposeDraft): { body: MailDraftBody; sigFiles: MailFile[]; signature: boolean } {
  if (d.whole && !d.sigSplit) return { body: { whole: wholeForSave(d.html) }, sigFiles: [], signature: false }
  const sig = signatureHtml(d)
  const sent = sig ? signatureForSend(sig) : undefined
  // Text eines Entwurfs vom Server ist schon aufbereitet, ein zweiter Durchlauf von mailHtmlForSend verändert
  // ihn (Einzug eines Zitatblocks). Wie im Ganz-Modus nur bereinigt.
  const html = d.html ? (d.sigSplit ? wholeForSave(d.html) : mailHtmlForSend(d.html)) : ''
  // Was im fremden Entwurf unter der Signatur stand, kommt wieder darunter, wie das Zitat einer Antwort
  const tail = d.sigSplit?.tail ? { template: `<html><body>${wholeForSave(d.sigSplit.tail)}</body></html>` } : {}
  return { body: { html: html || undefined, text: d.text, signature: sent?.html, ...tail }, sigFiles: sent?.files ?? [], signature: !!sent }
}

export function recipients(d: Pick<ComposeDraft, 'to' | 'cc' | 'toText' | 'ccText'>): { to: string[]; cc: string[] } {
  const list = (chips: Attendee[], text: string) => {
    const addrs = chips.map((a) => a.address)
    return [...addrs, ...parseAttendees(text).valid.filter((v) => !addrs.some((c) => c.toLowerCase() === v.toLowerCase()))]
  }
  return { to: list(d.to, d.toText), cc: list(d.cc, d.ccText) }
}

// Welche Anhänge hochzuladen und welche am Entwurf zu löschen sind
export function attachmentPlan(d: Pick<ComposeDraft, 'files' | 'uploaded'>, sigFiles: MailFile[]): { add: MailDraftSave['add']; remove: string[] } {
  const want: { key: string; name: string; contentType: string; data?: string; contentId?: string }[] = [
    ...d.files,
    ...sigFiles.map((f) => ({ ...f, key: `sig:${f.contentId}` }))
  ]
  const add = want.flatMap((w) =>
    !d.uploaded[w.key] && w.data ? [{ key: w.key, name: w.name, contentType: w.contentType, data: w.data, ...(w.contentId ? { contentId: w.contentId } : {}) }] : []
  )
  const keys = new Set(want.map((w) => w.key))
  const remove = Object.entries(d.uploaded)
    .filter(([k]) => !keys.has(k))
    .map(([, id]) => id)
  return { add, remove }
}

function head(d: ComposeDraft): { to: string[]; cc: string[]; subject?: string } {
  // Bei Antworten setzt Exchange den Betreff, das Feld ist dort fest
  return { ...recipients(d), ...(d.kind === 'new' ? { subject: d.subject } : {}) }
}

async function saveOnce(cid: string, force = false): Promise<void> {
  const d = getCompose(cid)
  if (!d || d.discarded || !(d.touched || force)) return
  const { body, sigFiles } = draftBody(d)
  const bodyKey = JSON.stringify(body)
  const h = head(d)
  const headKey = JSON.stringify(h)
  const plan = attachmentPlan(d, sigFiles)
  const first = !d.draftId
  if (!first && bodyKey === d.savedBody && headKey === d.savedHead && !plan.add.length && !plan.remove.length) {
    if (d.status === 'error') patch(cid, { status: 'saved', error: undefined })
    return
  }
  const rev = d.rev
  patch(cid, { status: 'saving' })
  const save: MailDraftSave = {
    ...(d.draftId ? { id: d.draftId } : {}),
    kind: d.kind,
    ...(first && d.sourceId ? { source: d.sourceId } : {}),
    ...h,
    ...(first || bodyKey !== d.savedBody ? { body: d.template && !('whole' in body) ? { ...body, template: d.template } : body } : {}),
    add: plan.add,
    remove: plan.remove
  }
  try {
    const r = await api.saveMailDraft(d.accountId, save)
    const cur = getCompose(cid)
    if (!cur) return
    const uploaded = { ...cur.uploaded, ...r.added }
    if (!r.error) for (const [k, id] of Object.entries(uploaded)) if (plan.remove.includes(id)) delete uploaded[k]
    patch(cid, {
      draftId: r.id,
      template: cur.template ?? r.template,
      modified: r.modified ?? cur.modified,
      uploaded,
      ...(r.error ? {} : { savedBody: bodyKey, savedHead: headKey, savedRev: rev }),
      status: r.error ? 'error' : 'saved',
      error: r.error,
      savedAt: Date.now()
    })
    if (first) useCompose.setState((s) => ({ created: { accountId: d.accountId, n: (s.created?.n ?? 0) + 1 } }))
    // Verworfen, während das Anlegen lief: den neuen Entwurf gleich wieder weg
    if (cur.discarded) return
    if (cur.rev !== rev) schedule(cid)
  } catch (e) {
    patch(cid, { status: 'error', error: ipcErrorText(e) })
    throw e
  }
}

// Formular geschlossen, ohne zu senden oder zu verwerfen (andere Mail, andere Ansicht): Geändertes gleich
// speichern, ein unberührtes Formular fällt weg
export function releaseCompose(cid: string): void {
  const d = getCompose(cid)
  if (!d || d.outbox) return
  if (!d.touched) {
    clearTimer(cid)
    drop(cid)
    return
  }
  void saveDraft(cid).catch(() => undefined)
}

// Verwerfen: Formular zu und den Entwurf in „Gelöschte Elemente“, wie Outlook
export async function discardCompose(cid: string): Promise<void> {
  const d = getCompose(cid)
  if (!d) return
  clearTimer(cid)
  patch(cid, { discarded: true })
  await settled(cid)
  const cur = getCompose(cid)
  drop(cid)
  if (cur?.draftId) {
    await api.deleteMail(cur.accountId, cur.draftId).catch(() => undefined)
    useCompose.setState((s) => ({ created: { accountId: cur.accountId, n: (s.created?.n ?? 0) + 1 } }))
  }
}

// Anderes Konto für eine neue Mail: Der Entwurf zieht um. Den im alten Postfach erst löschen, wenn der neue
// vollständig steht. Dateien, deren Inhalt nach einem Neustart nur noch dort liegt, kommen nicht mit, der alte
// Entwurf bleibt dann unter „Entwürfe“.
export async function changeComposeAccount(cid: string, accountId: string): Promise<void> {
  const d = getCompose(cid)
  if (!d || d.accountId === accountId || d.sending) return
  clearTimer(cid)
  await settled(cid)
  const cur = getCompose(cid)
  // Senden kam während des Wartens dazu: Die Mail geht aus dem bisherigen Konto
  if (!cur || cur.sending) return
  const keepOld = cur.files.some((f) => !f.data)
  const old = cur.draftId && !keepOld ? { accountId: cur.accountId, id: cur.draftId } : undefined
  const files = cur.files.filter((f) => f.data)
  patch(cid, { accountId, draftId: undefined, template: undefined, modified: undefined, uploaded: {}, files, savedBody: undefined, savedHead: undefined, sig: undefined, rev: cur.rev + 1 })
  if (!cur.touched) return
  try {
    await saveDraft(cid)
  } catch {
    return
  }
  const now = getCompose(cid)
  if (old && now?.draftId && now.status === 'saved') void api.deleteMail(old.accountId, old.id).catch(() => undefined)
}

// Senden: letzter Stand in den Entwurf, dann den Entwurf verschicken. Scheitert es, bleibt er unter „Entwürfe“.
// Mit delay (ms) wartet die Mail so lange im Postausgang der App, wie in Apple Mail: Bis dahin holt
// undoSend sie zurück ins Formular. onSent kommt, sobald sie wirklich raus ist (auch sofort, ohne delay).
export async function sendCompose(cid: string, delay = 0, onSent?: () => void): Promise<void> {
  clearTimer(cid)
  // In der Warteschlange bis zum Ende: Ein Kontowechsel oder Verwerfen kommt erst danach dran
  patch(cid, { sending: true })
  await queue(cid, async () => {
    await saveOnce(cid, true)
    const d = getCompose(cid)
    if (!d) return
    if (d.status === 'error' || !d.draftId) throw new Error(d.error ?? t('Kein Entwurf angelegt'))
    if (delay > 0) {
      if (onSent) sentCallbacks.set(cid, onSent)
      // touched: Auch eine unveränderte Antwort übersteht so einen Neustart in der Wartezeit
      patch(cid, { sending: false, touched: true, outbox: { at: Date.now() + delay, delay } })
      armSend(cid)
      return
    }
    await deliverNow(d)
    onSent?.()
  }).catch((e) => {
    patch(cid, { sending: false })
    throw e
  })
}

const SENT_GRACE = 30_000

async function deliverNow(d: ComposeDraft): Promise<void> {
  const { to, cc } = recipients(d)
  const stats: MailSendStats = {
    kind: d.kind,
    recipients: to.length + cc.length,
    attachments: d.files.length,
    signature: !!signatureHtml(d),
    delay: Math.round((d.outbox?.delay ?? 0) / 1000)
  }
  await api.sendMailDraft(d.accountId, d.draftId!, stats)
  // Exchange verschiebt die Mail erst Sekunden später nach „Gesendete Elemente“, bis dahin liefert der Ordner
  // „Entwürfe“ sie noch. Antworten aus den nächsten 30 s zeigen sie daher nicht mehr.
  setTimeout(noteMailChange(d.accountId, d.draftId!, { deleted: true }, true), SENT_GRACE)
  drop(d.cid)
  useCompose.setState((s) => ({ created: { accountId: d.accountId, n: (s.created?.n ?? 0) + 1, sent: d.draftId } }))
}

// ---------- Postausgang: gesendet, aber noch in der Wartezeit ----------

const sendTimers = new Map<string, ReturnType<typeof setTimeout>>()
// Was nach dem Verschicken passieren soll (Antwort im Verlauf zeigen). Nur bis zum Neustart.
const sentCallbacks = new Map<string, () => void>()

function clearSendTimer(cid: string): void {
  const timer = sendTimers.get(cid)
  if (timer !== undefined) clearTimeout(timer)
  sendTimers.delete(cid)
}

function armSend(cid: string): void {
  const d = getCompose(cid)
  clearSendTimer(cid)
  if (!d?.outbox || d.outbox.error) return
  sendTimers.set(
    cid,
    setTimeout(() => {
      sendTimers.delete(cid)
      void deliver(cid)
    }, Math.max(0, d.outbox.at - Date.now()))
  )
}

// Mails in der Wartezeit, die älteste zuerst
export function outboxItems(items: Record<string, ComposeDraft>): ComposeDraft[] {
  return Object.values(items)
    .filter((d) => d.outbox && !d.discarded)
    .sort((a, b) => a.outbox!.at - b.outbox!.at)
}

// Entwürfe, die gerade rausgehen oder im Postausgang warten, als „konto|id“: Unter „Entwürfe“ stehen sie nicht
// mehr, Rückgängig oder ein Fehler beim sofortigen Senden holt sie zurück. Ein Text, damit Tippen nichts neu zeichnet.
export function outgoingDrafts(items: Record<string, ComposeDraft>): string {
  return Object.values(items)
    .filter((d) => d.draftId && (d.outbox || d.sending) && !d.discarded)
    .map((d) => `${d.accountId}|${d.draftId}`)
    .join(' ')
}

// Ist die Wartezeit um, geht die Mail raus. Undo und Verschicken laufen in derselben Warteschlange wie das
// Speichern: Was zuerst drankommt, gilt.
function deliver(cid: string): Promise<void> {
  const start = getCompose(cid)
  if (!start?.outbox || start.outbox.error || start.discarded) return Promise.resolve()
  // Gleich gesperrt: Ab jetzt kommt Rückgängig zu spät, auch wenn vorher noch gespeichert wird
  patch(cid, { sending: true })
  return queue(cid, async () => {
    const d = getCompose(cid)
    if (!d?.outbox || d.outbox.error || d.discarded || !d.draftId) {
      if (d) patch(cid, { sending: false })
      return
    }
    try {
      await deliverNow(d)
    } catch (e) {
      // Bleibt im Postausgang mit dem Fehler, auch wenn der Entwurf weg ist (anderswo gelöscht oder schon
      // verschickt): Still verschwinden darf eine Mail, die man für gesendet hält, nie.
      const gone = isGone(e)
      patch(cid, { sending: false, outbox: { ...d.outbox, error: gone ? t('Der Entwurf ist weg. Sieh unter „Gesendete Elemente“ nach, bevor du sie noch einmal sendest.') : ipcErrorText(e), ...(gone ? { gone } : {}) } })
      return
    }
    const cb = sentCallbacks.get(cid)
    sentCallbacks.delete(cid)
    cb?.()
  }).catch(() => undefined)
}

// Sofort verschicken, ohne die Wartezeit abzuwarten, auch nach einem Fehler
export function sendNow(cid: string): void {
  const d = getCompose(cid)
  if (!d?.outbox || d.sending || d.outbox.gone) return
  clearSendTimer(cid)
  if (d.outbox.error) patch(cid, { outbox: { ...d.outbox, error: undefined } })
  void deliver(cid)
}

// Senden rückgängig: Die Mail kommt als Entwurf zurück ins Formular. false, wenn sie schon rausgeht.
export function undoSend(cid: string): boolean {
  const d = getCompose(cid)
  if (!d?.outbox || d.sending) return false
  clearSendTimer(cid)
  sentCallbacks.delete(cid)
  // Entwurf auf dem Server weg: Das Formular hängt nicht mehr an ihm, Senden legt einen neuen an. Wie beim
  // Kontowechsel kommen nur Dateien mit, deren Inhalt noch hier liegt. Ob die Mail doch schon raus ist
  // (App beim Verschicken beendet), sieht man unter „Gesendete Elemente“, bevor man noch einmal sendet.
  const detach = d.outbox.gone
    ? { draftId: undefined, modified: undefined, uploaded: {}, files: d.files.filter((f) => f.data), savedBody: undefined, savedHead: undefined, savedRev: undefined }
    : {}
  patch(cid, { ...detach, outbox: undefined, updated: Date.now(), rev: d.rev + 1 })
  return true
}

// Nach einem Neustart oder einer neuen Oberfläche: Wartezeiten weiterlaufen lassen, sobald das Konto verbunden
// ist. Was beim Beenden schon fällig war, geht gleich raus.
export function resumeOutbox(ready: (accountId: string) => boolean): void {
  for (const d of outboxItems(useCompose.getState().items)) {
    if (d.sending || d.outbox!.error || sendTimers.has(d.cid) || chains.has(d.cid) || !ready(d.accountId)) continue
    armSend(d.cid)
  }
}

// Die Oberfläche darf nicht weg, solange eine Mail wartet: Ihr Zeitgeber läuft hier
export const outboxEmpty = (): boolean => outboxItems(useCompose.getState().items).length === 0

// ---------- Wieder öffnen ----------

const isGone = (e: unknown) => /\b404\b|ErrorItemNotFound|not found/i.test(String((e as Error)?.message ?? e))

// Ist der gespeicherte Stand noch der auf dem Server? Sonst hat jemand den Entwurf anderswo geändert,
// gesendet oder gelöscht. 'offline': Server nicht erreichbar, der eigene Stand gilt.
async function serverState(d: ComposeDraft): Promise<{ state: 'same' | 'changed' | 'gone' | 'offline'; message?: MailMessage }> {
  if (!d.draftId) return { state: 'same' }
  try {
    const m = await api.getMail(d.accountId, d.draftId)
    if (!m.isDraft) return { state: 'gone' }
    return { state: m.modified && d.modified && m.modified !== d.modified ? 'changed' : 'same', message: m }
  } catch (e) {
    return { state: isGone(e) ? 'gone' : 'offline' }
  }
}

// Angefangene Antworten und Weiterleitungen dieser Mail, die neueste zuerst. Wie in Outlook kann es
// mehrere geben, jede ist ein eigener Entwurf.
export function repliesTo(items: Record<string, ComposeDraft>, accountId: string, sourceId: string): ComposeDraft[] {
  return Object.values(items)
    .filter((d) => d.accountId === accountId && d.sourceId === sourceId && d.kind !== 'new' && !d.whole && d.touched && !d.discarded && !d.outbox)
    .sort((a, b) => b.updated - a.updated)
}

// Antworten auf diese Mail, die noch offen sind, die neueste zuerst. Hat jemand einen Entwurf inzwischen
// anderswo gesendet, gelöscht oder geändert, gilt der eigene Stand nicht mehr und fällt weg.
export async function resumeReplies(accountId: string, sourceId: string): Promise<string[]> {
  const list = repliesTo(useCompose.getState().items, accountId, sourceId)
  const kept = await Promise.all(
    list.map(async (d) => {
      await settled(d.cid)
      const cur = getCompose(d.cid)
      if (!cur || cur.discarded) return undefined
      const { state } = await serverState(cur)
      if (state === 'same' || state === 'offline') return cur.cid
      // Während der Prüfung weitergeschrieben (Zeile schon angeklickt): Das Getippte bleibt
      if ((getCompose(cur.cid)?.rev ?? cur.rev) !== cur.rev) return cur.cid
      drop(cur.cid)
      return undefined
    })
  )
  return kept.filter((cid): cid is string => !!cid)
}

// Eingefügter Text aus dem Feld eines Entwurfs, der nicht aus der App stammt: ohne Stile, die die ganze
// App umfärben würden
export function editorHtml(m: Pick<MailMessage, 'body' | 'bodyType'>): string {
  if (m.bodyType === 'text') return m.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')
  return DOMPurify.sanitize(m.body, { FORBID_TAGS: ['style', 'link', 'meta', 'title', 'base'] })
}

// Signatur, die die App in einen Entwurf geschrieben hat (draftBodyHtml im Hauptprozess). Nur vor dem Zitat:
// Darin kann eine ältere Mail mit Signatur stehen. before: Text darüber ohne die Leerzeile, die beim Speichern
// davor kommt, tail: was darunter steht (Zitat einer Antwort), sig: die Signatur selbst.
export function splitSignature(html: string): { before: string; sig: string; tail: string } | undefined {
  const doc = document.implementation.createHTMLDocument('')
  doc.body.innerHTML = html
  const el = doc.body.querySelector('.plenum-signature')
  if (!el) return undefined
  const quote = doc.body.querySelector('#appendonsend, #divRplyFwdMsg, #x_appendonsend, #x_divRplyFwdMsg')
  if (quote && quote.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) return undefined
  const part = (fill: (r: Range) => void) => {
    const r = doc.createRange()
    fill(r)
    const box = doc.createElement('div')
    box.append(r.cloneContents())
    return box
  }
  const before = part((r) => {
    r.setStart(doc.body, 0)
    r.setEndBefore(el)
  })
  // Leere Elemente am Ende, die der Schnitt hinterlässt, und die eine Leerzeile vor der Signatur
  const blank = (n: ChildNode | null) => n instanceof Element && !n.textContent?.trim() && !n.querySelector('img')
  let last = before.lastChild
  while (last && (blank(last) || (last.nodeType === Node.TEXT_NODE && !last.textContent?.trim()))) {
    const prev = last.previousSibling
    // Nur genau eine Leerzeile weg, mehr hat man selbst getippt. Was der Schnitt leer zurücklässt (Hüllen ohne Inhalt), ganz.
    const spacer = last instanceof Element && last.innerHTML.replace(/\s/g, '') === '<br>'
    last.remove()
    if (spacer) break
    last = prev
  }
  const tail = part((r) => {
    r.setStartAfter(el)
    r.setEnd(doc.body, doc.body.childNodes.length)
  })
  return { before: before.innerHTML.trim(), sig: el.innerHTML, tail: tail.textContent?.trim() || tail.querySelector('img, hr, table') ? tail.innerHTML.trim() : '' }
}

// Klartext zum Vergleich: Exchange und Outlook ändern Leerraum und Markup, der Text bleibt
const sigText = (html: string): string => {
  const doc = document.implementation.createHTMLDocument('')
  doc.body.innerHTML = html
  return (doc.body.textContent ?? '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()
}

// cid:-Verweise einer Signatur, wie signatureForSend sie vergibt
const sigCids = (html: string): string[] => [...html.matchAll(/src="cid:([^"]+)"/g)].map((x) => x[1])

// Abgetrennte Signatur eines Entwurfs: die Outlook-Signatur mit demselben Text, bei gleichem Text die mit denselben
// Bildern. Ihre Bilder kommen aus Outlook, die schon am Entwurf hängenden gelten als hochgeladen. images: Anhang →
// Content-ID (getMailImageIndex). Ohne eindeutigen Treffer oder ohne jedes Bild der Signatur am Entwurf (von Hand
// geändert, Hochladen gescheitert) bleibt der Entwurf ganz im Feld.
function draftSignature(m: MailMessage, sigs: MailSignatures | undefined, images: Record<string, string> | undefined): Pick<ComposeDraft, 'html' | 'sig' | 'sigSplit' | 'uploaded'> | undefined {
  const html = editorHtml(m)
  const split = sigs?.list.length && images ? splitSignature(html) : undefined
  if (!split) return undefined
  const text = sigText(split.sig)
  const cids = sigCids(split.sig)
  const same = text ? sigs!.list.filter((s) => sigText(cleanSignature(s)) === text) : []
  const sent = (s: (typeof same)[number]) => sigCids(signatureForSend(cleanSignature({ html: cleanSignature(s), text: '' })).html)
  const match = same.length > 1 ? same.filter((s) => sent(s).join() === cids.join()) : same
  if (match.length !== 1) return undefined
  // Ein Bild, auf das auch das Zitat verweist (Antwort auf eine eigene Mail), ginge mit der Signatur verloren
  const outside = `${split.before} ${split.tail}`.toLowerCase()
  if (cids.some((cid) => outside.includes(`cid:${cid.toLowerCase()}`))) return undefined
  const uploaded: Record<string, string> = {}
  for (const cid of cids) {
    const id = Object.keys(images!).find((a) => images![a] === cid)
    if (!id) return undefined
    uploaded[`sig:${cid}`] = id
  }
  return {
    html: split.before,
    sigSplit: { tail: split.tail },
    sig: { accountId: m.accountId, name: match[0].name, html: cleanSignature(match[0]), edited: false, chosen: true },
    uploaded
  }
}

// sigs: Signaturen des Kontos aus Outlook, um die im Entwurf zu erkennen, images: Anhang → Content-ID
export function fromServer(m: MailMessage, sigs?: MailSignatures, images?: Record<string, string>): ComposeDraft {
  const chips = (list: MailAddress[]): Attendee[] => list.filter((a) => a.address).map((a) => ({ address: a.address, name: a.name }))
  const files = m.attachments.filter((a) => !a.isInline).map((a) => ({ key: `srv:${a.id}`, name: a.name, contentType: a.contentType ?? 'application/octet-stream', size: a.size }))
  const d: ComposeDraft = {
    ...blank(m.accountId, 'new'),
    draftId: m.id,
    whole: true,
    modified: m.modified,
    to: chips(m.to),
    cc: chips(m.cc),
    showCc: m.cc.length > 0,
    subject: m.subject === t('(Kein Betreff)') ? '' : m.subject,
    html: editorHtml(m),
    files,
    uploaded: Object.fromEntries(files.map((f) => [f.key, f.key.slice(4)])),
    touched: true
  }
  const own = draftSignature(m, sigs, images)
  if (own) Object.assign(d, own, { uploaded: { ...d.uploaded, ...own.uploaded } })
  // So wie er ist, gilt er als gespeichert: Erst eine Änderung schreibt ihn neu. Hat sich das Logo der Signatur
  // in Outlook geändert, kommen neue Bilder an den Entwurf, dann muss auch der Text mit ihren cid: neu hin.
  const { body, sigFiles } = draftBody(d)
  const plan = attachmentPlan(d, sigFiles)
  d.savedBody = plan.add.length || plan.remove.length ? undefined : JSON.stringify(body)
  d.savedHead = JSON.stringify(head(d))
  d.savedRev = d.rev
  return d
}

// Entwurf aus dem Ordner „Entwürfe“ zum Weiterschreiben: der eigene Stand, wenn er noch der auf dem
// Server ist, sonst der Entwurf, wie er auf dem Server liegt
export async function openServerDraft(accountId: string, draftId: string, sigs?: () => Promise<MailSignatures | undefined>): Promise<string> {
  const own = Object.values(useCompose.getState().items).find((d) => d.accountId === accountId && d.draftId === draftId && !d.discarded)
  // Wartet noch im Postausgang: Öffnen holt die Mail zurück, wie „Rückgängig“
  if (own?.outbox && !undoSend(own.cid)) throw new Error(t('Die Mail wird gerade gesendet'))
  if (own) {
    await settled(own.cid)
    const cur = getCompose(own.cid)
    if (cur && !cur.discarded) {
      const { state, message } = await serverState(cur)
      if (state === 'same' || state === 'offline') return cur.cid
      drop(cur.cid)
      if (state === 'changed' && message) return adopt(message, ...(await splitInfo(message, sigs?.())))
      throw new Error(t('Den Entwurf gibt es nicht mehr'))
    }
  }
  // Signaturen schon mit dem Entwurf laden, warten aber nur, wenn eine eigene darin stehen kann
  const mail = api.getMail(accountId, draftId)
  const loading = sigs?.()
  const m = await mail
  return adopt(m, ...(await splitInfo(m, loading)))
}

// Was fromServer zum Abtrennen der Signatur braucht, nur wenn der Entwurf eine eigene enthalten kann
async function splitInfo(m: MailMessage, sigs: Promise<MailSignatures | undefined> | undefined): Promise<[MailSignatures?, Record<string, string>?]> {
  if (m.bodyType === 'text' || !m.body.includes('plenum-signature')) return []
  // Bilder am Entwurf nur, wenn die Signatur welche hat: Der Index lädt alle eingebetteten, auch die im Zitat
  const split = splitSignature(editorHtml(m))
  if (!split) return []
  if (!sigCids(split.sig).length) return [await sigs, {}]
  return Promise.all([sigs, api.getMailImageIndex(m.accountId, m.id).catch(() => undefined)])
}

// Entwurf vom Server als Formular. Zweimal schnell geöffnet: ein Stand je Entwurf.
function adopt(m: MailMessage, sigs?: MailSignatures, images?: Record<string, string>): string {
  const again = Object.values(useCompose.getState().items).find((x) => x.accountId === m.accountId && x.draftId === m.id && !x.discarded)
  if (again) return again.cid
  const d = fromServer(m, sigs, images)
  put(d)
  return d.cid
}

// Entwurf in der Liste gelöscht oder archiviert: Die Antwort dazu kommt nicht wieder
export function forgetDraft(accountId: string, draftId: string): void {
  for (const d of Object.values(useCompose.getState().items)) {
    if (d.accountId !== accountId || d.draftId !== draftId) continue
    clearTimer(d.cid)
    clearSendTimer(d.cid)
    sentCallbacks.delete(d.cid)
    drop(d.cid)
  }
}

// Beim Start der Mail-Ansicht: Was noch nicht auf dem Server liegt (App vor dem Speichern beendet), nachholen.
// Hat jemand den Entwurf inzwischen anderswo geändert, gilt dessen Stand.
export function savePending(ready: (accountId: string) => boolean): void {
  for (const d of Object.values(useCompose.getState().items)) {
    if (!d.touched || d.discarded || d.outbox || !ready(d.accountId) || chains.has(d.cid) || timers.has(d.cid)) continue
    const { body, sigFiles } = draftBody(d)
    const plan = attachmentPlan(d, sigFiles)
    const dirty = !d.draftId || JSON.stringify(body) !== d.savedBody || JSON.stringify(head(d)) !== d.savedHead || plan.add.length > 0 || plan.remove.length > 0
    if (!dirty) continue
    void queue(d.cid, async () => {
      const { state } = await serverState(d)
      if (state === 'changed' || state === 'gone') return drop(d.cid)
      if (state === 'same') await saveOnce(d.cid)
    }).catch(() => undefined)
  }
}
