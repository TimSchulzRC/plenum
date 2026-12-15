import { createContext, useContext, useMemo } from 'react'
import { create } from 'zustand'
import type { AccountInfo, AccountPart, AccountSnapshot, AppSettings, CallState, NavigateRequest, Presence, SettingsPage, UpdateState } from '@shared/types'
import { api, onEvent } from './api'
import { accountUses, primaryAccountId } from '@shared/accounts'
import type { PlenumAccountState } from '@shared/sync/state'
import { groupedByAccount } from '@shared/analytics'
import { t } from '@shared/i18n'
import { track } from './analytics'
import { currentEntry, goBack, goForward, keepCurrent, navigateAction, openIn, type NavState, type Selection, type View } from './lib/nav'
import { requestMailOpen } from './lib/mail-open'

export type { Selection, View }

interface MainState extends NavState {
  accounts: AccountInfo[]
  // Konten ohne Teams (kind 'icloud' oder 'google'): nur in Mail und Kalender, nicht in Chats, Aktivität und Anrufen
  otherAccounts: AccountInfo[]
  snapshots: Record<string, AccountSnapshot>
  callState: CallState | null
  // Ende des letzten eigenen Anrufs (ms seit 1970): Der Anrufverlauf lädt kurz danach neu
  callEndedAt: number | null
  settings?: AppSettings
  // Offener Bereich des Einstellungsfensters, null: Fenster zu
  settingsPage: SettingsPage | null
  update: UpdateState | null
  // Optionales Plenum-Konto für den Abgleich mit dem Plenum-Server
  plenum: PlenumAccountState
  typing: Record<string, { name: string; until: number }>
  // Zeitpunkt, den der Kalender beim nächsten Öffnen zeigt (showInCalendar), danach wieder leer
  calendarAt?: number
  setView(v: View): void
  // Auswahl im Konto der aktuellen Auswahl ändern
  select(sel: Selection, view?: View): void
  // Etwas in einem bestimmten Konto öffnen: Konto und Auswahl in einem Schritt
  open(accountId: string, sel: Selection, view?: View): void
  // Kalender in der Woche dieses Zeitpunkts öffnen
  showInCalendar(at: number): void
  goBack(): void
  goForward(): void
  // Ohne Bereich öffnet der zuletzt gezeigte
  openSettings(page?: SettingsPage): void
  closeSettings(): void
}

let lastSettingsPage: SettingsPage = 'accounts'

export const useStore = create<MainState>((set, get) => ({
  accounts: [],
  otherAccounts: [],
  snapshots: {},
  view: 'chat',
  selection: {},
  callState: null,
  callEndedAt: null,
  settingsPage: null,
  update: null,
  plenum: { status: 'unavailable' },
  typing: {},
  back: [],
  forward: [],
  // Ansicht wechseln schließt das Einstellungsfenster. select und open nicht: Die Chatliste
  // wählt beim Laden selbst einen Chat aus, das soll offene Einstellungen nicht zuklappen.
  setView: (v) => {
    const s = get()
    if (s.view === v) return set({ settingsPage: null })
    set({ view: v, settingsPage: null, back: [...s.back.slice(-50), currentEntry(s)], forward: [] })
  },
  select: (sel, view) => {
    const s = get()
    if (s.currentAccountId) set(openIn(s, s.currentAccountId, sel, view))
  },
  open: (accountId, sel, view) => {
    const s = get()
    set(openIn(s, accountId, sel, view))
    if (!s.snapshots[accountId]) loadSnapshot(accountId)
  },
  showInCalendar: (at) => {
    set({ calendarAt: at })
    get().setView('calendar')
  },
  goBack: () => {
    const next = goBack(get())
    if (next) set({ ...next, settingsPage: null })
  },
  goForward: () => {
    const next = goForward(get())
    if (next) set({ ...next, settingsPage: null })
  },
  openSettings: (page) => {
    lastSettingsPage = page ?? lastSettingsPage
    set({ settingsPage: lastSettingsPage })
  },
  closeSettings: () => set({ settingsPage: null })
}))

// Die Unterhaltung hinter dem Einstellungsfenster gilt als nicht sichtbar: Sie markiert nichts
// als gelesen, und ihre Mitteilungen kommen wieder.
let focusContext: { accountId?: string; conversationId?: string } = {}
export function setConversationFocus(ctx: { accountId?: string; conversationId?: string }): void {
  focusContext = ctx
  if (!useStore.getState().settingsPage) window.teams.setFocusContext(ctx)
}

export function conversationVisible(): boolean {
  return document.hasFocus() && !useStore.getState().settingsPage
}

function loadSnapshot(id: string): void {
  void api.getSnapshot(id).then((snap) => snap && useStore.setState((st) => ({ snapshots: { ...st.snapshots, [id]: snap } })))
}

// Konten mit Postfach und Kalender: Microsoft-Konten ohne Gastmandanten, dann iCloud und Google. Ohne die
// Konten, deren Mail bzw. Kalender in Einstellungen › Konten aus ist.
type PartState = Pick<MainState, 'accounts' | 'otherAccounts' | 'settings'>
export function partAccounts(s: PartState, part: AccountPart): AccountInfo[] {
  return [...s.accounts.filter((a) => !a.parentId), ...s.otherAccounts].filter((a) => accountUses(s.settings, a.id, part))
}

function usePartAccounts(part: AccountPart): AccountInfo[] {
  const accounts = useStore((s) => s.accounts)
  const others = useStore((s) => s.otherAccounts)
  const parts = useStore((s) => s.settings?.accountParts)
  return useMemo(() => partAccounts({ accounts, otherAccounts: others, settings: parts ? ({ accountParts: parts } as AppSettings) : undefined }, part), [accounts, others, parts, part])
}

export const useMailAccounts = (): AccountInfo[] => usePartAccounts('mail')
export const useCalendarAccounts = (): AccountInfo[] => usePartAccounts('calendar')
export const mailAccounts = (): AccountInfo[] => partAccounts(useStore.getState(), 'mail')
export const calendarAccounts = (): AccountInfo[] => partAccounts(useStore.getState(), 'calendar')

// Hauptkonto aus den Einstellungen, ersatzweise das erste Konto
export function usePrimaryAccount(): AccountInfo | undefined {
  return useStore((s) => {
    const id = primaryAccountId(s.accounts, s.settings?.primaryAccountId)
    return s.accounts.find((a) => a.id === id)
  })
}

// Konto der aktuellen Auswahl mit seinem Stand und seiner Auswahl
export function useCurrent(): { account?: AccountInfo; snapshot?: AccountSnapshot; selection: Selection } {
  const accounts = useStore((s) => s.accounts)
  const id = useStore((s) => s.currentAccountId)
  const snapshot = useStore((s) => (id ? s.snapshots[id] : undefined))
  const selection = useStore((s) => (id ? s.selection[id] : undefined))
  return { account: accounts.find((a) => a.id === id), snapshot, selection: selection ?? {} }
}

// Konto, zu dem ein Listeneintrag gehört. Die Chatliste zeigt alle Konten untereinander,
// Avatare und Vorladen brauchen deshalb das Konto des Eintrags, nicht das der Auswahl.
export const AccountScope = createContext<string | undefined>(undefined)

export function useScopedAccountId(): string {
  const scoped = useContext(AccountScope)
  const current = useStore((s) => s.currentAccountId)
  return scoped ?? current ?? ''
}

export function usePresence(mri?: string): Presence | undefined {
  const id = useScopedAccountId()
  return useStore((s) => (mri && id ? s.snapshots[id]?.presence[mri] : undefined))
}

export function personName(snapshot: AccountSnapshot | undefined, mri: string, fallback = ''): string {
  return snapshot?.people[mri]?.displayName || fallback || t('Unbekannt')
}

// Welche Ansichten und Unterhaltungen geöffnet werden. Nur die Art, nie Namen oder IDs.
function trackNavigation(): void {
  let lastScreen: string | undefined
  let lastConversation: string | undefined
  useStore.subscribe((s, prev) => {
    if (!s.settings) return
    const screen = s.settingsPage ? `settings:${s.settingsPage}` : s.accounts.length === 0 ? 'welcome' : s.view
    if (screen !== lastScreen) {
      lastScreen = screen
      track(
        '$screen',
        s.settingsPage
          ? { $screen_name: 'settings', settings_page: s.settingsPage }
          : { $screen_name: screen, grouped_by_account: groupedByAccount(screen, s.settings, s.accounts.length) }
      )
    }
    const id = s.currentAccountId
    const sel = id ? s.selection[id] : undefined
    // Wechsel des Kontos im neuen Chat zählt nicht als weiterer neuer Chat
    const prevSel = prev.currentAccountId ? prev.selection[prev.currentAccountId] : undefined
    if (sel?.newChat && !prevSel?.newChat) track('new_chat_opened')
    const conv = sel?.channelId ?? sel?.chatId
    if (conv && conv !== lastConversation) {
      const kind = sel?.channelId ? 'channel' : (id && s.snapshots[id]?.chats.find((c) => c.id === conv)?.kind) || 'unknown'
      track('conversation_opened', { kind, view: s.view })
    }
    lastConversation = conv
  })
}

// Bedingungen, unter denen das Hauptfenster seine Oberfläche freigeben darf (Composer: keine Anhänge im Speicher)
export const releaseGuards: (() => boolean)[] = []

// Konten und Snapshots sind geladen, die gemerkte Ansicht ist wiederhergestellt. Was davor kommt (Entwürfe aus
// dem Hauptprozess), wartet, sonst überschriebe die gemerkte Ansicht es oder das Konto fehlte noch.
let started = false
const afterStartQueue: (() => void)[] = []
export function afterStart(fn: () => void): void {
  if (started) fn()
  else afterStartQueue.push(fn)
}

let initialized = false
export function initStore(): void {
  if (initialized) return
  initialized = true
  trackNavigation()
  useStore.subscribe((s, prev) => {
    if (!s.settingsPage !== !prev.settingsPage) window.teams.setFocusContext(s.settingsPage ? {} : focusContext)
  })
  // Der Hauptprozess gibt ein verstecktes Hauptfenster nach einer Weile frei (src/main/main-window.ts).
  // Er merkt sich, was offen war, und die neue Oberfläche macht dort weiter.
  useStore.subscribe((s, prev) => {
    if (s.view === prev.view && s.selection === prev.selection && s.currentAccountId === prev.currentAccountId) return
    void api.saveNavState({ view: s.view, currentAccountId: s.currentAccountId, selection: s.selection })
  })
  // Nicht freigeben, solange etwas Ungesichertes offen ist: neue Mail, Dialog (Termin, Einstellungen),
  // Anhänge eines Chat-Entwurfs (liegen nur im Speicher)
  Object.assign(window, {
    plenumCanRelease: () => releaseGuards.every((ok) => ok()) && !document.querySelector('.compose-title, [role="dialog"], [role="alertdialog"]')
  })
  // Navigation (Klick auf eine Mitteilung) erst, wenn Konten und Snapshots da sind: Ob eine Unterhaltung ein
  // Kanal ist, steht nur im Snapshot
  let navReady = false
  let queued: NavigateRequest | undefined
  onEvent('navigate', (n) => (navReady ? applyNavigate(n) : (queued = n)))
  void Promise.all([api.listAccounts(), api.getSettings(), api.getCallState(), api.restoreMainState(), api.listOtherAccounts()]).then(async ([accounts, settings, call, restored, otherAccounts]) => {
    const primary = primaryAccountId(accounts, settings.primaryAccountId)
    const nav = restored.nav
    useStore.setState({
      accounts,
      otherAccounts,
      settings,
      callState: call,
      currentAccountId: nav ? keepCurrent(nav.currentAccountId, accounts, primary) : primary,
      ...(nav ? { view: nav.view, selection: nav.selection } : {})
    })
    await Promise.all(
      accounts.map((a) =>
        api
          .getSnapshot(a.id)
          .then((snap) => {
            if (snap && snap.chats.length + snap.teams.length > 0) useStore.setState((s) => ({ snapshots: { ...s.snapshots, [a.id]: snap } }))
          })
          .catch(() => undefined)
      )
    )
    navReady = true
    for (const n of [restored.navigate, queued]) if (n) applyNavigate(n)
    queued = undefined
    started = true
    for (const fn of afterStartQueue.splice(0)) fn()
  })
  onEvent('accounts', (accounts) => {
    useStore.setState((s) => {
      return { accounts, currentAccountId: keepCurrent(s.currentAccountId, accounts, primaryAccountId(accounts, s.settings?.primaryAccountId)) }
    })
  })
  onEvent('other-accounts', (otherAccounts) => useStore.setState({ otherAccounts }))
  onEvent('snapshot', (snap) => useStore.setState((s) => ({ snapshots: { ...s.snapshots, [snap.accountId]: snap } })))
  onEvent('presence', ({ accountId, presence }) =>
    useStore.setState((s) => {
      const snap = s.snapshots[accountId]
      if (!snap) return {}
      return { snapshots: { ...s.snapshots, [accountId]: { ...snap, presence: { ...snap.presence, ...presence } } } }
    })
  )
  void api.getUpdateState().then((update) => useStore.setState({ update }))
  onEvent('update-state', (update) => useStore.setState({ update }))
  void api.getPlenumAccount().then((plenum) => useStore.setState({ plenum }))
  onEvent('plenum-account', (plenum) => useStore.setState({ plenum }))
  onEvent('settings', (settings) => useStore.setState({ settings }))
  onEvent('call-state', (callState) => useStore.setState((s) => ({ callState, callEndedAt: s.callState && !callState ? Date.now() : s.callEndedAt })))
  onEvent('typing', (t) => {
    const key = `${t.accountId}|${t.conversationId}`
    useStore.setState((s) => ({ typing: { ...s.typing, [key]: { name: t.name, until: Date.now() + 6000 } } }))
  })
}

export function applyNavigate(n: NavigateRequest): void {
  const s = useStore.getState()
  // Klick auf eine Mitteilung: die Unterhaltung zeigen, nicht das Einstellungsfenster davor
  if (n.view !== 'settings') s.closeSettings()
  const action = navigateAction(n, s.accounts, s.snapshots[n.accountId]?.teams)
  if (action.kind === 'settings') {
    // ⌘ , bei offener Bildansicht oder offenem Dialog: nicht dahinter öffnen, die liegen höher
    if (document.querySelector('.image-viewer, [role="dialog"][aria-modal="true"]:not(.settings-dialog)')) return
    return s.openSettings(n.settingsPage)
  }
  if (action.kind === 'open') return s.open(action.accountId, action.sel, action.view)
  if (action.kind === 'mail') {
    requestMailOpen(action.accountId, action.mailId)
    return s.setView('mail')
  }
  s.setView(action.view)
}
