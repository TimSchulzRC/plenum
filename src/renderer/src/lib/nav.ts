// Alle Konten stehen nebeneinander in den Listen. Was rechts offen ist, gehört zum Konto der Auswahl.
// Es folgt dem Klick und ist kein sichtbarer Zustand. Das Hauptkonto ist eine eigene Einstellung
// (shared/accounts primaryAccountId).
import type { NavigateRequest, Team } from '@shared/types'

// agent: eigene Seite des Agenten, nur mit dem Experiment agentLab. work: Aufgaben, Projekte und Personen,
// nur mit dem Experiment workLab.
export type View = 'activity' | 'chat' | 'teams' | 'mail' | 'calendar' | 'calls' | 'files' | 'agent' | 'work'

export interface Selection {
  chatId?: string
  newChat?: boolean
  teamId?: string
  channelId?: string
  activityId?: string
  // Einmal zu dieser Nachricht springen (Mitteilung, Aktivität, Quelle einer Aufgabe). Bei einer
  // Antwort im Kanal geht der Thread focusThreadId auf, falls die Antwort nicht in der Vorschau steht.
  focusMessageId?: string
  focusThreadId?: string
}

export interface NavEntry {
  accountId?: string
  view: View
  sel: Selection
}

export interface NavState {
  currentAccountId?: string
  view: View
  // Letzte Auswahl je Konto
  selection: Record<string, Selection>
  back: NavEntry[]
  forward: NavEntry[]
}

const HISTORY = 50

export function currentEntry(s: NavState): NavEntry {
  return { accountId: s.currentAccountId, view: s.view, sel: s.currentAccountId ? (s.selection[s.currentAccountId] ?? {}) : {} }
}

// Etwas in einem Konto öffnen: Das Konto wird das der Auswahl, der Schritt landet im Verlauf
export function openIn(s: NavState, accountId: string, sel: Selection, view?: View): Partial<NavState> {
  return {
    currentAccountId: accountId,
    // Der Sprung zu einer Nachricht gilt nur für das Öffnen, das ihn mitbringt
    selection: { ...s.selection, [accountId]: { ...withoutFocus(s.selection[accountId] ?? {}), ...sel } },
    view: view ?? s.view,
    back: [...s.back.slice(-HISTORY), currentEntry(s)],
    forward: []
  }
}

export function withoutFocus(sel: Selection): Selection {
  const out = { ...sel }
  delete out.focusMessageId
  delete out.focusThreadId
  return out
}

export function goBack(s: NavState): Partial<NavState> | null {
  const prev = s.back[s.back.length - 1]
  if (!prev) return null
  return { back: s.back.slice(0, -1), forward: [...s.forward, currentEntry(s)], ...restore(s, prev) }
}

export function goForward(s: NavState): Partial<NavState> | null {
  const next = s.forward[s.forward.length - 1]
  if (!next) return null
  return { forward: s.forward.slice(0, -1), back: [...s.back, currentEntry(s)], ...restore(s, next) }
}

function restore(s: NavState, e: NavEntry): Partial<NavState> {
  return {
    view: e.view,
    currentAccountId: e.accountId ?? s.currentAccountId,
    selection: e.accountId ? { ...s.selection, [e.accountId]: e.sel } : s.selection
  }
}

// Nach einer Änderung der Kontenliste: Das Konto der Auswahl bleibt, solange es da ist, sonst das Hauptkonto
export function keepCurrent(current: string | undefined, accounts: { id: string }[], primary: string | undefined): string | undefined {
  return current && accounts.some((a) => a.id === current) ? current : primary
}

export type NavigateAction =
  | { kind: 'settings' }
  | { kind: 'view'; view: View }
  | { kind: 'open'; accountId: string; sel: Selection; view: View }
  | { kind: 'mail'; accountId: string; mailId: string }

// Klick auf eine Mitteilung, „Chat öffnen“ im Anruf und Menüpunkte des Hauptprozesses. Mit einer
// Unterhaltung öffnet sie im Konto, aus dem die Anfrage kommt, ganz gleich, welches gerade ausgewählt ist.
export function navigateAction(n: NavigateRequest, accounts: { id: string }[], teams: Team[] | undefined): NavigateAction {
  if (n.view === 'settings') return { kind: 'settings' }
  if (n.view === 'mail') return n.mailId && accounts.some((a) => a.id === n.accountId) ? { kind: 'mail', accountId: n.accountId, mailId: n.mailId } : { kind: 'view', view: 'mail' }
  if (!n.conversationId || !accounts.some((a) => a.id === n.accountId)) return { kind: 'view', view: n.view }
  const team = teams?.find((t) => t.channels.some((c) => c.id === n.conversationId))
  if (n.view === 'teams' || team) {
    return {
      kind: 'open',
      accountId: n.accountId,
      sel: { chatId: undefined, newChat: false, teamId: team?.id ?? n.teamId, channelId: n.conversationId, focusMessageId: n.messageId, focusThreadId: n.threadId },
      view: 'chat'
    }
  }
  return { kind: 'open', accountId: n.accountId, sel: { chatId: n.conversationId, channelId: undefined, newChat: false, focusMessageId: n.messageId }, view: 'chat' }
}
