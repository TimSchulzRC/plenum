import type { MailImages, MailMessage, MailThread } from '@shared/types'
import { api } from '../api'
import { PrefetchCache } from './cache'

// Geöffnete und vorgeladene Mails. Der Inhalt einer gesendeten oder empfangenen Mail ändert sich
// nicht, deshalb zeigt der Leser eine gespeicherte Mail sofort. Entwürfe nie: Die kann man in
// Outlook weiter bearbeiten. Die Bilder hält der Hauptprozess (tmimg://mailcid).
const messages = new PrefetchCache<MailMessage>({ maxEntries: 40, freshMs: 30 * 60_000 })
const key = (accountId: string, id: string) => `${accountId}|${id}`

export const cachedMail = (accountId: string, id: string): MailMessage | undefined => messages.peek(key(accountId, id))

// Verlauf für die Chat-Ansicht: Anhänge je Mail und eigene Antworten. Eine Antwort kann jederzeit aus
// Outlook dazukommen: Nur das Vorladen beim Überfahren reicht fürs Öffnen, danach lädt der Lesebereich
// neu (der gespeicherte Stand steht bis dahin da).
const threads = new PrefetchCache<MailThread>({ maxEntries: 40, freshMs: 30_000 })

export const cachedThread = (accountId: string, conversationId: string): MailThread | undefined => threads.peek(key(accountId, conversationId))

// fresh: nicht aus dem Speicher, etwa gleich nach dem Senden einer Antwort
export function loadThread(accountId: string, conversationId: string, opts: { background?: boolean; fresh?: boolean } = {}): Promise<MailThread> {
  const k = key(accountId, conversationId)
  if (opts.fresh) threads.markStale(k)
  const hit = threads.peek(k)
  if (hit && threads.isFresh(k)) return Promise.resolve(hit)
  return threads.load(k, () => api.getMailThread(accountId, conversationId, opts.background))
}

// background: nur vorgeladen, die geöffnete Mail geht im Postfach vor. fresh: nicht aus dem Speicher
// und nicht hinein (Entwürfe).
export function loadMail(accountId: string, id: string, opts: { background?: boolean; fresh?: boolean } = {}): Promise<MailMessage> {
  if (opts.fresh) return api.getMail(accountId, id, opts.background)
  const k = key(accountId, id)
  const hit = messages.peek(k)
  return hit ? Promise.resolve(hit) : messages.load(k, () => api.getMail(accountId, id, opts.background))
}

// Welche Inline-Anhänge eingebettete Bilder sind, damit die Liste sie weglässt. Die Bilder selbst
// lädt das Dokument der Mail über tmimg://mailcid.
export async function loadImageIndex(m: MailMessage): Promise<MailImages> {
  if (!m.attachments.some((a) => a.isInline)) return { images: {}, cids: {} }
  return { images: {}, cids: await api.getMailImageIndex(m.accountId, m.id) }
}

// Beim Überfahren in der Liste: Mail und Bilder schon laden, hinter geöffneten Mails, in der Chat-Ansicht
// (thread) auch den Verlauf mit Anhängen und eigenen Antworten. Fehler zeigt erst das Öffnen. Entwürfe nicht.
export function prefetchMail(m: { accountId: string; id: string; isDraft: boolean; conversationId?: string }, thread = false): void {
  if (m.isDraft) return
  if (thread && m.conversationId) void loadThread(m.accountId, m.conversationId, { background: true }).catch(() => undefined)
  void loadMail(m.accountId, m.id, { background: true })
    .then((x) => {
      if (x.attachments.some((a) => a.isInline)) void api.prefetchMailImages(x.accountId, x.id)
    })
    .catch(() => undefined)
}

// Nach dem Laden der Liste die obersten Mails ohne Bilder vorladen, nacheinander und hinter allem,
// was der Nutzer öffnet
export async function prefetchTop(list: { accountId: string; id: string; isDraft: boolean }[]): Promise<void> {
  for (const m of list) {
    if (m.isDraft || messages.peek(key(m.accountId, m.id))) continue
    await loadMail(m.accountId, m.id, { background: true }).catch(() => undefined)
  }
}
