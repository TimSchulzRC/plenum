import { create } from 'zustand'
import type { MailSummary } from '@shared/types'

// Mail, die der Mail-Bereich öffnen soll, etwa nach einem Klick auf ihre Mitteilung. MailView holt sie
// ab, sobald er zu sehen ist, und setzt sie zurück.
export const useMailOpenRequest = create<{ request: { accountId: string; id: string } | null }>(() => ({ request: null }))

export function requestMailOpen(accountId: string, id: string): void {
  useMailOpenRequest.setState({ request: { accountId, id } })
}

// Suche, die der Mail-Bereich zeigen soll (aus der globalen Suche). label ersetzt die Überschrift, etwa
// „E-Mails mit Anna“. open: diese Mail gleich öffnen.
export type MailSearchRequest = {
  query: string
  label?: string
  open?: Pick<MailSummary, 'accountId' | 'id' | 'isRead' | 'isDraft' | 'conversationId'>
}
export const useMailSearchRequest = create<{ request: MailSearchRequest | null }>(() => ({ request: null }))

export function requestMailSearch(request: MailSearchRequest): void {
  useMailSearchRequest.setState({ request })
}

// Formular, das der Mail-Bereich öffnen soll (cid aus lib/mail-compose), etwa nach „Rückgängig“ im
// Postausgang. Antworten stehen unter der beantworteten Mail.
export const useComposeOpenRequest = create<{ request: { cid: string } | null }>(() => ({ request: null }))

export function requestComposeOpen(cid: string): void {
  useComposeOpenRequest.setState({ request: { cid } })
}
