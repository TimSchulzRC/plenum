import { create } from 'zustand'

// Mail, die der Mail-Bereich öffnen soll, etwa nach einem Klick auf ihre Mitteilung. MailView holt sie
// ab, sobald er zu sehen ist, und setzt sie zurück.
export const useMailOpenRequest = create<{ request: { accountId: string; id: string } | null }>(() => ({ request: null }))

export function requestMailOpen(accountId: string, id: string): void {
  useMailOpenRequest.setState({ request: { accountId, id } })
}
