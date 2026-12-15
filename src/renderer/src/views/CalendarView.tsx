import { Button, Checkbox, Menu, MenuButton, MenuItem, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, Radio, RadioGroup, Spinner, SplitButton, ToggleButton, Tooltip, type MenuButtonProps } from '@fluentui/react-components'
import {
  Add20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  Video20Regular,
  Chat20Regular,
  Location16Regular,
  Person16Regular,
  CalendarToday20Regular,
  PanelLeft20Regular,
  CalendarLtr16Regular,
  CheckmarkCircle16Filled,
  DismissCircle16Filled,
  QuestionCircle16Filled,
  Circle16Regular,
  People16Regular,
  CircleHint12Regular,
  CircleHint16Regular,
  CheckmarkCircle12Filled,
  QuestionCircle12Filled,
  DismissCircle12Filled,
  PersonCircle16Regular,
  Delete20Regular
} from '@fluentui/react-icons'
import { addDays, startOfWeek, isSameDay } from 'date-fns'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import type { AccountInfo, AttendeeResponse, CalendarEvent, CalendarInfo, EventAttendees, EventReply } from '@shared/types'
import { t, tn, type Msg } from '@shared/i18n'
import { countResponses, eventAttendees, ownResponse, type OwnResponse } from '@shared/attendees'
import { REPLY_RESPONSE, replySources } from '@shared/rsvp'
import { api } from '../api'
import { clock, fmt } from '../lib/format'
import { accountTitle, isMicrosoft } from '@shared/accounts'
import {
  accountColor,
  allDayOn,
  calendarKey,
  calendarShown,
  deleteNote,
  dragRange,
  eventBox,
  shownSpan,
  findMeetingChat,
  ipcErrorText,
  joinSources,
  meetingLink,
  mergeCalendars,
  sameMeetingId,
  splitLinks,
  wallHours,
  writableCalendars,
  type CalendarChoice,
  type MergedEvent
} from '../lib/calendar'
import { calendarAccounts, useCalendarAccounts, usePrimaryAccount, useStore } from '../store'
import { NewEventDialog, type EventDraft } from '../components/NewEventDialog'
import { MailAvatar } from '../components/Avatars'
import { CalendarSidebar, type CalendarList } from '../components/CalendarSidebar'
import { EventReplyBox } from '../components/EventReply'

const HOUR = 48
// Alter Schalter je Konto, nur noch gelesen: Ein ausgeblendetes Konto startet ohne Kalender
const HIDDEN_KEY = 'calendar.hiddenAccounts'
const CHOICE_KEY = 'calendar.shownCalendars'
const SIDEBAR_KEY = 'calendar.sidebar'

type Merged = MergedEvent<CalendarEvent>
type Result = { events?: CalendarEvent[]; error?: string }

function loadHidden(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function loadChoice(): CalendarChoice {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CHOICE_KEY) ?? '{}')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter(([, on]) => typeof on === 'boolean')) as CalendarChoice
  } catch {
    return {}
  }
}

function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

// Ein Kalender für alle Konten. Die Seitenleiste wählt je Konto die Kalender, jeder hat seine Farbe
// (ohne eigene die des Kontos). Termine, zu denen mehrere Konten eingeladen sind, stehen nur einmal da.
// Neue Termine landen im Standardkalender des gewählten Kontos oder in dem, den man im Dialog wählt.
export function CalendarView(): JSX.Element {
  // Gastmandanten haben im fremden Mandanten kein Postfach und damit keinen Kalender. Besprechungen
  // dort landen im Kalender des Kontos, zu dem der Gastzugang gehört.
  // iCloud- und Google-Konten zeigen ihren Kalender mit und nehmen neue Termine auf, nur ohne Einladungen.
  // Konten mit ausgeschaltetem Kalender (Einstellungen › Konten) fehlen.
  const accounts = useCalendarAccounts()
  // Hauptkonto: Standard für neue Termine und bevorzugt beim Beitreten
  const primaryId = usePrimaryAccount()?.id
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }))
  // Woche zeigen, die diesen Tag enthält. Dieselbe Woche bleibt dasselbe Objekt, sonst wären die
  // Termine weg, ohne dass neu geladen wird.
  const showWeek = (day: Date) => {
    const week = startOfWeek(day, { weekStartsOn: 1 })
    setAnchor((a) => (a.getTime() === week.getTime() ? a : week))
  }
  const [workWeek, setWorkWeek] = useState(true)
  const [results, setResults] = useState<Record<string, Result>>({})
  const [hidden] = useState<string[]>(loadHidden)
  const [choice, setChoice] = useState<CalendarChoice>(loadChoice)
  const [lists, setLists] = useState<Record<string, CalendarList>>({})
  const [sidebar, setSidebar] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) !== 'false'
    } catch {
      return true
    }
  })
  const [open, setOpen] = useState<{ m: Merged; el: HTMLElement } | null>(null)
  const [draft, setDraft] = useState<EventDraft | null>(null)
  // Gezogener Zeitraum: Tag und Stunden ab Mitternacht. Bleibt stehen, solange der Dialog dazu offen ist.
  const [sel, setSel] = useState<{ day: number; from: number; to: number } | null>(null)
  const drag = useRef<{ day: number; from: number; y: number; moved: boolean } | null>(null)
  const [reload, setReload] = useState(0)
  // Eigene Antworten der letzten zwei Minuten je Konto|Termin. Graph nimmt sie mit 202 an und schreibt
  // sie später, ein Abruf direkt danach kann noch die alte Antwort liefern.
  const [replies, setReplies] = useState<Record<string, { myResponse: string; at: number }>>({})
  const [now, setNow] = useState(Date.now())
  const wrap = useRef<HTMLDivElement>(null)
  const days = workWeek ? 5 : 7
  const dayList = useMemo(() => Array.from({ length: days }, (_, i) => addDays(anchor, i)), [anchor, days])

  const ids = useMemo(() => accounts.map((a) => a.id), [accounts])
  const multi = accounts.length > 1
  const color = (id: string) => accountColor(ids, id)
  const byId = (id: string) => accounts.find((a) => a.id === id)
  const calendarOf = (accountId: string, calendarId = 'default') => lists[accountId]?.list?.find((c) => c.id === calendarId)
  // Farbe des Kalenders, ohne eigene die des Kontos
  const calColor = (accountId: string, calendar?: CalendarInfo) => calendar?.color ?? color(accountId)
  const eventColor = (accountId: string, ev: CalendarEvent) => calColor(accountId, calendarOf(accountId, ev.calendarId))
  // Neu laden, wenn ein Konto dazukommt oder fertig verbunden ist
  const statusKey = accounts.map((a) => `${a.id}:${a.status}`).join(',')

  // Kalenderliste je Konto, jede Minute mit den Terminen. Der Hauptprozess merkt sie sich zehn Minuten.
  useEffect(() => {
    let alive = true
    const load = () => {
      for (const a of calendarAccounts()) {
        api
          .getCalendars(a.id)
          .then((list) => alive && setLists((l) => (sameList(l[a.id]?.list, list) ? l : { ...l, [a.id]: { list } })))
          .catch((e) => alive && setLists((l) => ({ ...l, [a.id]: { ...l[a.id], error: ipcErrorText(e) } })))
      }
    }
    load()
    const timer = setInterval(load, 60_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [statusKey])

  const shown = (a: AccountInfo, c: CalendarInfo) => calendarShown(choice, hidden, a, c)
  // Gewählte Kalender je Konto, undefined solange die Liste fehlt
  const wanted = useMemo(() => {
    const out: Record<string, string[] | undefined> = {}
    for (const a of accounts) out[a.id] = lists[a.id]?.list?.filter((c) => calendarShown(choice, hidden, a, c)).map((c) => c.id)
    return out
  }, [accounts, lists, choice, hidden])
  const wantKey = accounts.map((a) => `${a.id}:${wanted[a.id]?.join('+') ?? (lists[a.id]?.error ? '!' : '?')}`).join(',')
  const wantedRef = useRef(wanted)
  wantedRef.current = wanted

  // Neue Woche: alte Termine weg. Bei Statuswechseln bleiben sie stehen, bis die neuen da sind.
  useEffect(() => setResults({}), [anchor])

  // Termine der gewählten Kalender. Kommt ein Kalender dazu, lädt nur sein Konto neu, ein abgewählter
  // verschwindet ohne Abruf. Eine ältere Antwort überschreibt nie eine neuere (seq je Konto).
  const fetched = useRef<Record<string, { base: string; ids: string[] }>>({})
  const seq = useRef<Record<string, number>>({})
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    const base = `${anchor.getTime()}|${reload}|${statusKey}`
    const load = (force: boolean) => {
      for (const a of calendarAccounts()) {
        const want = wantedRef.current[a.id]
        const listError = lists[a.id]?.error && !lists[a.id]?.list
        if (!want && !listError) continue
        const last = fetched.current[a.id]
        if (!force && last?.base === base && (want ?? []).every((id) => last.ids.includes(id))) continue
        fetched.current[a.id] = { base, ids: want ?? [] }
        const n = (seq.current[a.id] = (seq.current[a.id] ?? 0) + 1)
        const apply = (r: Result) => mounted.current && seq.current[a.id] === n && setResults((x) => ({ ...x, [a.id]: r }))
        if (!want) {
          apply({ error: lists[a.id]?.error })
          continue
        }
        if (!want.length) {
          apply({ events: [] })
          continue
        }
        api
          .getCalendar(a.id, anchor.getTime(), addDays(anchor, 7).getTime(), want)
          .then((events) => apply({ events }))
          .catch((e) => mounted.current && seq.current[a.id] === n && setResults((x) => ({ ...x, [a.id]: { ...x[a.id], error: ipcErrorText(e) } })))
      }
    }
    load(false)
    const timer = setInterval(() => {
      setNow(Date.now())
      load(true)
    }, 60_000)
    return () => clearInterval(timer)
    // lists nur über wantKey: Eine neu geladene, gleiche Liste soll nichts neu abrufen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusKey, anchor, reload, wantKey])

  useEffect(() => {
    if (wrap.current) wrap.current.scrollTop = HOUR * 7.5
  }, [])

  // Aus Aktivität oder Mail: Woche des Termins zeigen, am Wochenende die ganze Woche
  const calendarAt = useStore((s) => s.calendarAt)
  useEffect(() => {
    if (calendarAt === undefined) return
    useStore.setState({ calendarAt: undefined })
    const d = new Date(calendarAt)
    showWeek(d)
    if (d.getDay() === 0 || d.getDay() === 6) setWorkWeek(false)
    if (wrap.current) wrap.current.scrollTop = HOUR * Math.max(0, wallHours(calendarAt) - 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarAt])

  const setShown = (changes: { accountId: string; calendarId: string; on: boolean }[]) => {
    const next = { ...choice }
    for (const c of changes) next[calendarKey(c.accountId, c.calendarId)] = c.on
    setChoice(next)
    store(CHOICE_KEY, next)
  }
  const toggle = (a: AccountInfo, c: CalendarInfo) => setShown([{ accountId: a.id, calendarId: c.id, on: !shown(a, c) }])
  const showCalendars = (targets: { accountId: string; calendarId?: string }[]) => {
    const show: { accountId: string; calendarId: string; on: boolean }[] = []
    for (const target of targets) {
      const a = byId(target.accountId)
      const list = lists[target.accountId]?.list
      const cal = (target.calendarId ? list?.find((c) => c.id === target.calendarId) : list?.find((c) => c.isDefault)) ?? (a?.kind ? undefined : { id: 'default', isDefault: true, name: '' })
      if (a && cal && !shown(a, cal)) show.push({ accountId: a.id, calendarId: cal.id, on: true })
    }
    if (show.length) setShown(show)
  }

  // Termin in einen anderen Kalender seines Kontos. Graph und Outlook können das nicht, nur iCloud (CalDAV MOVE)
  // und Google (events.move).
  const moveTargets = (s: Merged['sources'][number]): CalendarInfo[] | undefined => {
    const a = byId(s.accountId)
    if (!a?.kind || a.status !== 'ready' || s.event.isCancelled) return undefined
    const current = calendarOf(s.accountId, s.event.calendarId)
    const cals = writableCalendars(a, lists[s.accountId]?.list)
    return current && !current.readOnly && cals.length > 1 ? cals : undefined
  }
  const moveEvent = async (s: Merged['sources'][number], calendarId: string) => {
    await api.moveEvent(s.accountId, s.event.id, calendarId)
    showCalendars([{ accountId: s.accountId, calendarId }])
    setOpen(null)
    setReload((n) => n + 1)
  }

  const toggleSidebar = () => {
    setSidebar(!sidebar)
    store(SIDEBAR_KEY, !sidebar)
  }

  // Konten mit mindestens einem gewählten Kalender, solange die Liste fehlt, zählen sie mit
  const visible = accounts.filter((a) => wanted[a.id]?.length !== 0)
  // Mehr als ein Kalender zu sehen: Termine in der Farbe ihres Kalenders
  const colored = multi || accounts.reduce((n, a) => n + (wanted[a.id]?.length ?? 0), 0) > 1
  const merged = useMemo(
    () =>
      mergeCalendars(
        accounts
          .filter((a) => wanted[a.id]?.length)
          .map((a) => {
            const on = new Set(wanted[a.id])
            const now = Date.now()
            const own = (e: CalendarEvent) => {
              const r = replies[`${a.id}|${e.id}`]
              return r && now - r.at < 120_000 ? { ...e, myResponse: r.myResponse } : e
            }
            return { accountId: a.id, events: (results[a.id]?.events ?? []).filter((e) => on.has(e.calendarId ?? 'default')).map(own) }
          })
      ),
    [results, accounts, wanted, replies]
  )
  // Der offene Termin folgt neuen Daten, etwa der eigenen Antwort. Fehlt er danach, ist er weg
  // (abgelehnt, Woche gewechselt, Kalender abgewählt), dann schließt das Fenster.
  useEffect(() => {
    setOpen((o) => {
      if (!o) return o
      const m = merged.find((x) => x.key === o.m.key)
      return !m ? null : m === o.m ? o : { ...o, m }
    })
  }, [merged])
  const loading = visible.some((a) => !results[a.id])
  const failed = visible.filter((a) => results[a.id]?.error && !results[a.id]?.events)
  const allFailed = visible.length > 0 && failed.length === visible.length

  const cols = `56px repeat(${days}, 1fr)`
  const allDay = merged.filter((m) => m.event.isAllDay)
  const timed = merged.filter((m) => !m.event.isAllDay)

  const layout = (day: Date) => {
    const evs = timed
      .filter((m) => isSameDay(new Date(m.event.start), day))
      .map((m) => ({ m, span: shownSpan(m.event, day) }))
      .sort((a, b) => a.span.start - b.span.start)
    // Überlappungen nebeneinander anordnen, so wie die Termine gezeichnet sind
    const placed: { m: Merged; span: { start: number; end: number }; col: number; cols: number }[] = []
    let group: typeof placed = []
    let groupEnd = 0
    const flush = () => {
      const n = Math.max(1, ...group.map((g) => g.col + 1))
      for (const g of group) g.cols = n
      group = []
    }
    for (const { m, span } of evs) {
      if (span.start >= groupEnd) flush()
      const used = new Set(group.filter((g) => g.span.end > span.start).map((g) => g.col))
      let col = 0
      while (used.has(col)) col++
      const p = { m, span, col, cols: 1 }
      group.push(p)
      placed.push(p)
      groupEnd = Math.max(groupEnd, span.end)
    }
    flush()
    return placed
  }

  // Konto für Teilnehmen und Chat: das Hauptkonto, wenn es eingeladen ist, sonst das erste
  const preferred = (m: Merged) => m.sources.find((s) => s.accountId === primaryId) ?? m.sources[0]

  const openChat = (target: { accountId: string; chatId: string }) => {
    // Konto und Chat in einem Schritt, damit „Zurück“ direkt in den Kalender führt
    useStore.getState().open(target.accountId, { chatId: target.chatId, newChat: false }, 'chat')
    setOpen(null)
  }

  // Hat die Kopie eines Kontos keinen Link, gilt der einer anderen Kopie derselben Besprechung.
  // Ohne Teams-Link zählt ein Besprechungslink im Ort (Zoom, Meet, Webex …), den joinMeeting extern öffnet.
  const joinUrlFor = (m: Merged, accountId: string) =>
    m.sources.find((s) => s.accountId === accountId)?.event.joinUrl ||
    m.sources.find((s) => s.event.joinUrl)?.event.joinUrl ||
    m.sources.map((s) => meetingLink(s.event.location)).find(Boolean)

  const join = (m: Merged, accountId: string) => {
    const url = joinUrlFor(m, accountId)
    if (url) void api.joinMeeting(accountId, url, { video: true, audio: true })
    setOpen(null)
  }

  // Nach einer Antwort gleich die neue zeigen (replies), der Kalender lädt danach neu. Antwortet man für eine
  // ganze Serie, kommen die übrigen Termine mit dem Neuladen.
  const replied = (accountId: string, eventId: string, reply: EventReply) => {
    setReplies((x) => ({ ...x, [`${accountId}|${eventId}`]: { myResponse: REPLY_RESPONSE[reply], at: Date.now() } }))
    setReload((n) => n + 1)
  }
  const replyable = (m: Merged) =>
    replySources(
      m.sources,
      (id) => isMicrosoft(byId(id)),
      (id) => ({ address: byId(id)?.upn, name: byId(id)?.displayName }),
      preferred(m).accountId
    )

  // Löschen geht in Microsoft-Kalendern des Kontos selbst, nicht in iCloud, Google, geteilten oder schreibgeschützten Kalendern
  const deletable = (m: Merged) =>
    m.sources.filter((s) => {
      const cal = calendarOf(s.accountId, s.event.calendarId)
      return isMicrosoft(byId(s.accountId)) && !cal?.owner && !cal?.readOnly
    })

  // Gelöschte Kopien gleich aus der Ansicht nehmen, der nächste Abruf bestätigt es
  const removeEvents = (done: { accountId: string; id: string }[], closePopover: boolean) => {
    setResults((x) => {
      const next = { ...x }
      for (const d of done) {
        const r = next[d.accountId]
        if (r?.events) next[d.accountId] = { ...r, events: r.events.filter((e) => e.id !== d.id) }
      }
      return next
    })
    if (closePopover) setOpen(null)
    setReload((n) => n + 1)
  }

  const defaultAccount = () => {
    const ready = accounts.filter((a) => a.status === 'ready')
    return (ready.find((a) => a.id === primaryId) ?? ready[0] ?? accounts.find((a) => a.id === primaryId) ?? accounts[0])?.id
  }

  const newEvent = (start?: number, end?: number) => {
    const s = start ?? nextHalfHour()
    // Der Dialog hat ein Datum für Beginn und Ende, das Ende reicht höchstens bis Mitternacht
    const midnight = new Date(s).setHours(24, 0, 0, 0)
    setDraft({ accountId: defaultAccount() ?? '', start: s, end: Math.min(end ?? s + 30 * 60_000, midnight) })
  }

  // Ziehen in einer freien Stelle: Zeitraum in Viertelstunden wählen, beim Loslassen öffnet der Dialog.
  // Ein Klick ohne Ziehen tut nichts, damit der Doppelklick weiter funktioniert.
  const hoursAt = (el: HTMLElement, clientY: number) => (clientY - el.getBoundingClientRect().top) / HOUR
  const dragStart = (day: Date, e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !accounts.length) return
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('cal-slot')) return
    drag.current = { day: day.getTime(), from: hoursAt(e.currentTarget, e.clientY), y: e.clientY, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const dragMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.abs(e.clientY - d.y) < 4) return
    d.moved = true
    setSel({ day: d.day, from: d.from, to: hoursAt(e.currentTarget, e.clientY) })
  }
  const dragEnd = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    const r = dragRange(new Date(d.day), d.from, hoursAt(e.currentTarget, e.clientY))
    newEvent(r.start, r.end)
  }
  const dragCancel = () => {
    drag.current = null
    setSel(null)
  }

  // Doppelklick in eine freie Stelle: Termin ab der angeklickten halben Stunde
  const slotDoubleClick = (day: Date, e: MouseEvent<HTMLDivElement>) => {
    if (!accounts.length) return
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('cal-slot')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const half = Math.max(0, Math.min(47, Math.floor(((e.clientY - rect.top) / HOUR) * 2)))
    const d = new Date(day)
    d.setHours(Math.floor(half / 2), (half % 2) * 30, 0, 0)
    newEvent(d.getTime())
  }

  // Deine Antwort auf den Termin. Bist du mit mehreren Konten eingeladen, zählt die Einladung im
  // bevorzugten Konto, ein Blocker (von dir organisiert) nur, wenn es keine Einladung gibt. Termine in
  // geteilten Kalendern zeigen keine Antwort, myResponse ist dort die der Person, der er gehört.
  const own = (m: Merged): OwnResponse | undefined => {
    if (m.event.isCancelled) return undefined
    const first = preferred(m)
    const all = m.sources
      .filter((s) => !s.event.isCancelled && !calendarOf(s.accountId, s.event.calendarId)?.owner)
      .sort((a, b) => Number(b === first) - Number(a === first))
      .map((s) => {
        const a = byId(s.accountId)
        return ownResponse(s.event, { address: a?.upn, name: a?.displayName })
      })
    return all.find((r) => r && r !== 'organizer') ?? all.find(Boolean)
  }
  const ownClass = (r?: OwnResponse) => (r === 'pending' || r === 'tentative' || r === 'declined' ? `own-${r}` : '')

  // Farbe am Termin, sobald mehrere Kalender zu sehen sind oder sein Kalender eine eigene hat
  const tinted = (m: Merged) => colored || !!calendarOf(preferred(m).accountId, preferred(m).event.calendarId)?.color
  const eventStyle = (m: Merged): CSSProperties => ({ ['--acct' as string]: eventColor(preferred(m).accountId, preferred(m).event) })

  const dots = (m: Merged) =>
    colored && (
      <span className="acct-dots" aria-hidden>
        {m.sources.map((s) => (
          <span key={s.accountId} style={{ background: eventColor(s.accountId, s.event) }} />
        ))}
      </span>
    )

  return (
    <div className="cal-wrap">
      {sidebar && (
        <CalendarSidebar
          accounts={accounts}
          lists={lists}
          shown={shown}
          colorOf={calColor}
          onToggle={toggle}
          from={anchor}
          days={days}
          onPick={showWeek}
        />
      )}
    <div className="calendar">
      <div className="cal-toolbar">
        <Tooltip content={sidebar ? t('Kalenderliste ausblenden') : t('Kalenderliste einblenden')} relationship="label">
          <button className="icon-btn" onClick={toggleSidebar} aria-pressed={sidebar}>
            <PanelLeft20Regular />
          </button>
        </Tooltip>
        {!sidebar && <h1>{t('Kalender')}</h1>}
        <Button size="small" icon={<CalendarToday20Regular />} onClick={() => showWeek(new Date())}>
          {t('Heute')}
        </Button>
        <button className="icon-btn" onClick={() => setAnchor(addDays(anchor, -7))} title={t('Vorherige Woche')}>
          <ChevronLeft20Regular />
        </button>
        <button className="icon-btn" onClick={() => setAnchor(addDays(anchor, 7))} title={t('Nächste Woche')}>
          <ChevronRight20Regular />
        </button>
        <span className="cal-range">
          {fmt(dayList[0].getTime(), 'dayMonthLong')} – {fmt(dayList[days - 1].getTime(), 'dayMonthLongYear')}
        </span>
        <div style={{ flex: 1 }} />
        <ToggleButton size="small" checked={workWeek} onClick={() => setWorkWeek(!workWeek)}>
          {t('Arbeitswoche')}
        </ToggleButton>
        <Button size="small" appearance="primary" icon={<Add20Regular />} disabled={!accounts.length} onClick={() => newEvent()}>
          {t('Neuer Termin')}
        </Button>
      </div>
      {allFailed ? (
        <div className="empty-state">
          <h2>{t('Kalender nicht verfügbar')}</h2>
          {failed.map((a) => (
            <div key={a.id} style={{ maxWidth: 520 }}>
              {multi ? `${accountTitle(a).name}: ` : ''}
              {results[a.id]?.error}
            </div>
          ))}
          {failed.map((a) => (
            <Button key={a.id} onClick={() => void api.reloadAccount(a.id)}>
              {multi ? t('Neu verbinden ({name})', { name: accountTitle(a).name }) : t('Neu verbinden')}
            </Button>
          ))}
        </div>
      ) : (
        <>
          {failed.length > 0 && (
            <div className="banner cal-banner">
              <span className="grow">{t('Nicht geladen: {list}. Die übrigen Konten sind zu sehen.', { list: failed.map((a) => accountTitle(a).name).join(', ') })}</span>
              <Button size="small" onClick={() => setReload((n) => n + 1)}>
                {t('Erneut versuchen')}
              </Button>
            </div>
          )}
          <div className="cal-head" style={{ gridTemplateColumns: cols }}>
            <div />
            {dayList.map((d) => (
              <div key={d.getTime()} className={isSameDay(d, new Date()) ? 'today' : ''}>
                <div className="day-num">{fmt(d.getTime(), 'day')}</div>
                <div>{fmt(d.getTime(), 'weekday')}</div>
              </div>
            ))}
          </div>
          {allDay.length > 0 && (
            <div className="allday" style={{ gridTemplateColumns: cols }}>
              <div style={{ fontSize: 11, color: 'var(--fg-3)', padding: 4 }}>{t('Ganztägig')}</div>
              {dayList.map((d) => (
                <div key={d.getTime()}>
                  {allDay
                    .filter((m) => allDayOn(m.event, d))
                    .map((m) => (
                      <div
                        key={m.key}
                        className={`ev ${tinted(m) ? 'acct' : ''} ${ownClass(own(m))}`}
                        style={eventStyle(m)}
                        title={[m.event.subject, ownHint(own(m))].filter(Boolean).join('\n')}
                        onClick={(e) => setOpen({ m, el: e.currentTarget })}
                      >
                        {dots(m)}
                        <OwnMark r={own(m)} />
                        {m.event.subject}
                      </div>
                    ))}
                </div>
              ))}
            </div>
          )}
          <div className="cal-grid-wrap" ref={wrap}>
            {loading && merged.length === 0 && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', justifyContent: 'center', paddingTop: 60, zIndex: 5 }}>
                <Spinner size="small" />
              </div>
            )}
            <div className="cal-body" style={{ gridTemplateColumns: cols }}>
              <div className="cal-hours">
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h} className="cal-hour">
                    {h === 0 ? '' : fmt(new Date(2000, 0, 1, h).getTime(), 'hour')}
                  </div>
                ))}
              </div>
              {dayList.map((d) => {
                return (
                  <div
                    key={d.getTime()}
                    className="cal-day"
                    onDoubleClick={(e) => slotDoubleClick(d, e)}
                    onPointerDown={(e) => dragStart(d, e)}
                    onPointerMove={dragMove}
                    onPointerUp={dragEnd}
                    onPointerCancel={dragCancel}
                  >
                    {Array.from({ length: 24 }, (_, h) => (
                      <div key={h} className="cal-slot" />
                    ))}
                    {sel?.day === d.getTime() && <Selection day={d} from={sel.from} to={sel.to} />}
                    {isSameDay(d, new Date(now)) && <div className="cal-now" style={{ top: wallHours(now) * HOUR }} />}
                    {layout(d).map(({ m, col, cols: n }) => {
                      const ev = m.event
                      const { top, height } = eventBox(ev, d, HOUR)
                      // Unter einer halben Stunde passt nur eine Zeile, Titel und Zeit stehen dann im Tooltip
                      const short = ev.end - ev.start < 30 * 60_000
                      const r = own(m)
                      return (
                        <div
                          key={m.key}
                          className={`cal-event ${short ? 'short' : ''} ${tinted(m) ? 'acct' : ''} ${ev.isCancelled ? 'cancelled' : ''} ${ev.showAs === 'free' || ev.showAs === 'Free' ? 'free' : ''} ${ownClass(r)}`}
                          style={{ ...eventStyle(m), top, height, left: `calc(${(col / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 6px)`, right: 'auto' }}
                          title={short ? [`${ev.subject ?? ''}`, `${clock(ev.start)} – ${clock(ev.end)}`, ownHint(r)].filter(Boolean).join('\n') : ownHint(r)}
                          onClick={(e) => setOpen({ m, el: e.currentTarget })}
                        >
                          {dots(m)}
                          <div className="ev-title">
                            <OwnMark r={r} />
                            {ev.subject}
                          </div>
                          {height > 36 && (
                            <div style={{ color: 'var(--fg-3)' }}>
                              {clock(ev.start)} – {clock(ev.end)}
                              {ev.location ? ` · ${ev.location}` : ''}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>
        </>
      )}
      {open && (
        <Popover open onOpenChange={(_e, d) => !d.open && setOpen(null)} positioning={{ target: open.el, position: 'after' }} withArrow>
          <PopoverSurface style={{ width: 360 }}>
            <EventPopover key={open.m.key} m={open.m} accountId={preferred(open.m).accountId}>
              {(details) => (
                <>
                  <EventDetails
                    m={open.m}
                    details={details}
                    multi={colored}
                    where={(s) => [calendarOf(s.accountId, s.event.calendarId)?.name, multi && name(byId(s.accountId))].filter(Boolean).join(' · ') || name(byId(s.accountId))}
                    color={(s) => eventColor(s.accountId, s.event)}
                    moveTargets={moveTargets}
                    onMove={moveEvent}
                    calColor={(s, c) => calColor(s.accountId, c)}
                    accountName={(s) => (multi ? name(byId(s.accountId)) : undefined)}
                    addressOf={(id) => byId(id)?.upn}
                    accountId={preferred(open.m).accountId}
                    // Aus dem aktuellen Stand, damit eine neue Antwort nach dem Neuladen auch hier steht
                    own={own(merged.find((x) => x.key === open.m.key) ?? open.m)}
                  />
                  <EventActions
                    m={open.m}
                    details={details}
                    deletable={deletable(open.m)}
                    byId={byId}
                    onDeleted={removeEvents}
                    join={joinUrlFor(open.m, preferred(open.m).accountId) && <JoinButton m={open.m} active={primaryId} byId={byId} onJoin={(id) => join(open.m, id)} />}
                    chat={<ChatButton m={open.m} preferred={preferred(open.m).accountId} onOpen={openChat} />}
                    reply={replyable(open.m).length > 0 && <EventReplyBox key={open.m.key} sources={replyable(open.m)} name={(id) => name(byId(id))} onReplied={replied} />}
                  />
                </>
              )}
            </EventPopover>
          </PopoverSurface>
        </Popover>
      )}
      {draft && (
        <NewEventDialog
          draft={draft}
          accounts={accounts}
          calendars={Object.fromEntries(accounts.map((a) => [a.id, lists[a.id]?.list]))}
          color={calColor}
          onClose={() => {
            setDraft(null)
            setSel(null)
          }}
          onCreated={(created) => {
            setDraft(null)
            setSel(null)
            // Den Kalender des neuen Termins einblenden, falls er abgewählt war. Eine Einladung landet im
            // Standardkalender des eingeladenen Kontos.
            showCalendars(created)
            setReload((n) => n + 1)
          }}
        />
      )}
    </div>
    </div>
  )
}

const sameList = (a: CalendarInfo[] | undefined, b: CalendarInfo[]) => !!a && JSON.stringify(a) === JSON.stringify(b)

type Source = Merged['sources'][number]

function EventDetails({
  m,
  details,
  multi,
  where,
  color,
  moveTargets,
  onMove,
  calColor,
  accountName,
  addressOf,
  accountId,
  own
}: {
  m: Merged
  details: EventDetailsState
  multi: boolean
  // Kalender und Konto einer Kopie, mit ihrer Farbe
  where: (s: Source) => string
  color: (s: Source) => string
  // Kalender, in die die Kopie wandern kann, undefined: nicht verschiebbar
  moveTargets: (s: Source) => CalendarInfo[] | undefined
  onMove: (s: Source, calendarId: string) => Promise<void>
  calColor: (s: Source, c?: CalendarInfo) => string
  accountName: (s: Source) => string | undefined
  addressOf: (id: string) => string | undefined
  accountId: string
  own?: OwnResponse
}): JSX.Element {
  const ev = m.event
  // Einladungstext aus der Kopie des bevorzugten Kontos, sonst aus einer anderen
  const body = details.loaded[accountId]?.body ?? Object.values(details.loaded).find((r) => r.body)?.body
  return (
    <>
      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 6 }}>{ev.subject}</div>
      <div style={{ fontSize: 13, color: 'var(--fg-2)', marginBottom: 8 }}>
        {ev.isAllDay ? fmt(ev.start, 'longDay') : `${fmt(ev.start, 'longDay')} · ${clock(ev.start)} – ${clock(ev.end)}`}
      </div>
      {own && (
        <div className={`ev-own ev-own-${own}`}>
          {OWN[own].icon}
          <span>{t(OWN[own].label)}</span>
        </div>
      )}
      {ev.location && (
        <div style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 4 }}>
          <Location16Regular style={{ flexShrink: 0, marginTop: 2 }} />
          <LinkedText className="ev-location" text={ev.location} />
        </div>
      )}
      <Attendees m={m} details={details} accountId={accountId} addressOf={addressOf} />
      {(multi || m.sources.some((s) => moveTargets(s))) && (
        <div style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 4 }}>
          <CalendarLtr16Regular style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            {m.sources.map((s) => {
              const targets = moveTargets(s)
              return targets ? (
                <MoveCalendar key={s.accountId} s={s} targets={targets} color={(c) => calColor(s, c)} account={accountName(s)} onMove={onMove} />
              ) : (
                <div key={s.accountId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className="acct-dot" style={{ background: color(s) }} />
                  {where(s)}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {body && <LinkedText className="ev-body" text={body} />}
      <div style={{ height: 6 }} />
    </>
  )
}

// Kalender eines iCloud-Termins wechseln. Die Datei wandert auf dem Server, bei einer Serie alle Termine.
function MoveCalendar({
  s,
  targets,
  color,
  account,
  onMove
}: {
  s: Source
  targets: CalendarInfo[]
  color: (c?: CalendarInfo) => string
  account?: string
  onMove: (s: Source, calendarId: string) => Promise<void>
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const current = targets.find((c) => c.id === s.event.calendarId)
  const move = (calendarId: string) => {
    if (calendarId === s.event.calendarId) return
    setBusy(true)
    setError(undefined)
    onMove(s, calendarId).catch((e) => {
      setError(ipcErrorText(e))
      setBusy(false)
    })
  }
  // Ein Menü statt einer Auswahlliste: Das Popover fokussiert das erste Element, Pfeiltasten in einer
  // Auswahlliste verschöben den Termin sofort. Im Menü zählt erst Klick oder Eingabetaste.
  return (
    <div className="ev-move">
      <div className="ev-move-row">
        <Menu positioning="below-start" checkedValues={{ calendar: s.event.calendarId ? [s.event.calendarId] : [] }} onCheckedValueChange={(_e, d) => d.checkedItems[0] && move(d.checkedItems[0])}>
          <MenuTrigger disableButtonEnhancement>
            <MenuButton
              size="small"
              appearance="subtle"
              className="ev-move-button"
              disabled={busy}
              aria-label={account ? t('Kalender in {name}: {calendar}', { name: account, calendar: current?.name ?? '' }) : t('Kalender: {calendar}', { calendar: current?.name ?? '' })}
              title={t('In einen anderen Kalender verschieben. Bei einer Serie wandern alle Termine mit.')}
            >
              <span className="acct-dot" style={{ background: color(current) }} />
              {current?.name}
            </MenuButton>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {targets.map((c) => (
                <MenuItemRadio key={c.id} name="calendar" value={c.id} icon={<span className="acct-dot" style={{ background: color(c) }} />}>
                  {c.name}
                </MenuItemRadio>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
        {account && <span className="ev-move-account">{account}</span>}
        {busy && <Spinner size="extra-tiny" aria-label={t('Wird verschoben …')} />}
      </div>
      {error && <div className="new-event-error">{error}</div>}
    </div>
  )
}

// Text mit anklickbaren Links, die im Browser aufgehen
function LinkedText({ text, className }: { text: string; className: string }): JSX.Element {
  return (
    <span className={`linked ${className}`}>
      {splitLinks(text).map(({ text, url }, i) =>
        url ? (
          <a
            key={i}
            href={url}
            onClick={(e) => {
              e.preventDefault()
              void api.openExternal(url)
            }}
          >
            {text}
          </a>
        ) : (
          text
        )
      )}
    </span>
  )
}

const RESPONSES: Record<AttendeeResponse, { label: Msg; icon: JSX.Element }> = {
  accepted: { label: 'Zugesagt', icon: <CheckmarkCircle16Filled className="resp-accepted" /> },
  tentative: { label: 'Mit Vorbehalt', icon: <QuestionCircle16Filled className="resp-tentative" /> },
  declined: { label: 'Abgelehnt##Termin', icon: <DismissCircle16Filled className="resp-declined" /> },
  none: { label: 'Keine Antwort', icon: <Circle16Regular className="resp-none" /> }
}

// Deine Antwort im Popover, ausgeschrieben
const OWN: Record<OwnResponse, { label: Msg; icon: JSX.Element }> = {
  accepted: { label: 'Du hast zugesagt', icon: <CheckmarkCircle16Filled className="resp-accepted" /> },
  tentative: { label: 'Du hast mit Vorbehalt zugesagt', icon: <QuestionCircle16Filled className="resp-tentative" /> },
  declined: { label: 'Du hast abgesagt', icon: <DismissCircle16Filled className="resp-declined" /> },
  pending: { label: 'Du hast noch nicht geantwortet', icon: <CircleHint16Regular className="resp-pending" /> },
  organizer: { label: 'Du organisierst diesen Termin', icon: <PersonCircle16Regular className="resp-none" /> }
}

const ownHint = (r?: OwnResponse) => (r && r !== 'organizer' ? t(OWN[r].label) : undefined)

// Zeichen vor dem Titel im Raster, nur bei Einladungen. Eigene Termine bleiben ohne Zeichen.
function OwnMark({ r }: { r?: OwnResponse }): JSX.Element | null {
  if (r === 'accepted') return <CheckmarkCircle12Filled className="own-mark resp-accepted" aria-label={t(OWN.accepted.label)} />
  if (r === 'pending') return <CircleHint12Regular className="own-mark resp-pending" aria-label={t(OWN.pending.label)} />
  if (r === 'tentative') return <QuestionCircle12Filled className="own-mark resp-tentative" aria-label={t(OWN.tentative.label)} />
  if (r === 'declined') return <DismissCircle12Filled className="own-mark resp-declined" aria-label={t(OWN.declined.label)} />
  return null
}

// Beim Öffnen je Konto nachladen: Kopien ohne Teilnehmerliste (auch wenn eine andere eine hat: Die des
// Organisators kennt die Antworten) und die des bevorzugten Kontos für den Einladungstext.
type EventDetailsState = { loaded: Record<string, EventAttendees>; pending: boolean }

// Lädt die Details einmal für Anzeige und Löschen-Hinweis
function EventPopover({ m, accountId, children }: { m: Merged; accountId: string; children: (details: EventDetailsState) => JSX.Element }): JSX.Element {
  return children(useEventDetails(m, accountId))
}

function useEventDetails(m: Merged, accountId: string): EventDetailsState {
  const wanted = m.sources.filter((s) => !s.event.attendees || s.accountId === accountId)
  const [loaded, setLoaded] = useState<Record<string, EventAttendees>>({})
  const [pending, setPending] = useState(wanted.length > 0)
  useEffect(() => {
    if (!wanted.length) return
    let alive = true
    void Promise.allSettled(
      wanted.map((s) => api.getEventAttendees(s.accountId, s.event.id).then((r) => alive && setLoaded((x) => ({ ...x, [s.accountId]: r }))))
    ).then(() => alive && setPending(false))
    return () => {
      alive = false
    }
    // Neu laden nur für einen anderen Termin (key am Aufrufer), nicht bei jeder neuen Liste aus dem Kalender
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m.key])
  return { loaded, pending }
}

// Organisator und Eingeladene mit ihrer Antwort. Die Liste aus mt-v2.1 hat keine Teilnehmer, dann
// lädt der Termin sie beim Öffnen je Konto nach (useEventDetails). Ohne Teilnehmer steht nur der Organisator da.
function Attendees({ m, details: { loaded, pending }, accountId, addressOf }: { m: Merged; details: EventDetailsState; accountId: string; addressOf: (id: string) => string | undefined }): JSX.Element | null {
  const sources = m.sources.map((s) => {
    const r = loaded[s.accountId]
    return r && !s.event.attendees ? { ...s, event: { ...s.event, attendees: r.attendees, organizerEmail: s.event.organizerEmail ?? r.organizerEmail } } : s
  })
  const ev = m.event
  const found = eventAttendees(sources, addressOf)
  if (!found) {
    if (!ev.organizer) return pending ? <Spinner size="extra-tiny" style={{ justifyContent: 'flex-start', marginBottom: 4 }} /> : null
    return (
      <div style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
        <Person16Regular /> {ev.organizer}
        {pending && <Spinner size="extra-tiny" aria-label={t('Teilnehmer werden geladen')} />}
      </div>
    )
  }
  const list = found.attendees
  // Organisator aus derselben Kopie wie die Liste, nicht aus einem Blocker
  const organizer = found.source.event.organizer
  const organizerEmail = found.source.event.organizerEmail
  const n = countResponses(list)
  const summary = [
    n.accepted && t('{n} zugesagt', { n: n.accepted }),
    n.tentative && t('{n} mit Vorbehalt', { n: n.tentative }),
    n.declined && t('{n} abgelehnt', { n: n.declined }),
    n.none && t('{n} ohne Antwort', { n: n.none })
  ].filter(Boolean)
  return (
    <div className="ev-people">
      <div className="ev-people-head">
        <People16Regular />
        <span>
          {tn(list.length, '{n} Person eingeladen', '{n} Personen eingeladen')}
          {summary.length > 0 && <span className="ev-people-sum"> · {summary.join(', ')}</span>}
        </span>
      </div>
      <ul className="ev-people-list">
        {(organizer || organizerEmail) && (
          <li title={organizerEmail}>
            <MailAvatar accountId={accountId} address={{ name: organizer, address: organizerEmail ?? '' }} size={20} />
            <span className="ev-person">{organizer || organizerEmail}</span>
            <span className="ev-person-note">{t('Organisator')}</span>
          </li>
        )}
        {list.map((a, i) => {
          const r = RESPONSES[a.response]
          return (
            <li key={`${a.email ?? a.name}|${i}`} title={a.email}>
              <MailAvatar accountId={accountId} address={{ name: a.name, address: a.email ?? '' }} size={20} />
              <span className="ev-person">{a.name || a.email}</span>
              {a.type === 'optional' && <span className="ev-person-note">{t('Optional')}</span>}
              <span className="ev-resp" role="img" aria-label={t(r.label)} title={t(r.label)}>
                {r.icon}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

const DELETE_NOTES: Record<NonNullable<ReturnType<typeof deleteNote>>, Msg> = {
  cancel: 'Die Eingeladenen bekommen eine Absage.',
  'maybe-cancel': 'Hat er Eingeladene, bekommen sie eine Absage.',
  silent: 'Der Organisator bekommt keine Nachricht.'
}

// Teilnehmen, Chat und Löschen. Löschen fragt erst nach. Steht der Termin in mehreren eigenen Kalendern,
// wählt man sie per Häkchen. Vorgewählt sind der angezeigte Termin und Kopien derselben Besprechung,
// nicht solche, die nur Titel und Zeit teilen. Gehört er zu einer Serie, wählt man wie in Outlook, ob nur
// dieser Termin oder die ganze Serie gelöscht wird (dann die Serie selbst, mit allen Terminen).
function EventActions({
  m,
  details,
  deletable: all,
  byId,
  onDeleted,
  join,
  chat,
  reply
}: {
  m: Merged
  details: EventDetailsState
  deletable: Merged['sources']
  byId: (id: string) => AccountInfo | undefined
  onDeleted: (done: { accountId: string; id: string }[], closePopover: boolean) => void
  join: ReactNode
  chat: ReactNode
  // Antwortbereich unter den Knöpfen, ausgeblendet, solange die Rückfrage zum Löschen offen ist
  reply: ReactNode
}): JSX.Element {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Schon gelöschte Kopien, falls eine andere scheiterte und man es noch einmal versucht
  const [gone, setGone] = useState<string[]>([])
  const deletable = all.filter((s) => !gone.includes(s.accountId))
  const [picked, setPicked] = useState(() => all.filter((s) => s.event === m.event || sameMeetingId(s.event, m.event)).map((s) => s.accountId))
  const chosen = deletable.length > 1 ? deletable.filter((s) => picked.includes(s.accountId)) : deletable
  // Serie je Kopie (Konto und Termin): fehlt, solange die Abfrage läuft, null bei einem einzelnen Termin oder
  // wenn sie scheiterte. Abgefragt wird, solange die Rückfrage offen ist, auch für Kopien, die ein Neuladen
  // erst danach bringt. Die ganze Serie steht nur zur Wahl, wenn jede gewählte Kopie eine hat.
  const [seriesIds, setSeriesIds] = useState<Record<string, string | null>>({})
  const asked = useRef(new Set<string>())
  const [series, setSeries] = useState(false)
  const key = (s: Merged['sources'][number]) => `${s.accountId}|${s.event.id}`
  const keys = confirm ? all.map(key).join('\n') : ''
  useEffect(() => {
    for (const s of confirm ? all : []) {
      const k = key(s)
      if (asked.current.has(k)) continue
      asked.current.add(k)
      api.getEventSeriesId(s.accountId, s.event.id).then(
        (sid) => setSeriesIds((x) => ({ ...x, [k]: sid })),
        () => setSeriesIds((x) => ({ ...x, [k]: null }))
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys])
  const lookingUp = chosen.some((s) => !(key(s) in seriesIds))
  const seriesOf = (s: Merged['sources'][number]) => seriesIds[key(s)] ?? undefined
  const seriesChoice = chosen.length > 0 && chosen.every((s) => seriesOf(s))
  // Jedes Mal mit „Nur diesen Termin“ beginnen, auch nach Abbrechen
  const ask = () => {
    setSeries(false)
    setConfirm(true)
  }
  if (!confirm || !deletable.length) {
    return (
      <>
        <div className="ev-actions">
          {join}
          {chat}
          {deletable.length > 0 && (
            <Tooltip content={t('Termin löschen')} relationship="label">
              <Button className="ev-delete" appearance="subtle" icon={<Delete20Regular />} onClick={ask} />
            </Tooltip>
          )}
        </div>
        {reply}
      </>
    )
  }
  const note = deleteNote(
    chosen.map((s) => {
      const a = byId(s.accountId)
      const r = ownResponse(s.event, { address: a?.upn, name: a?.displayName })
      return {
        organizer: r === 'organizer' ? true : r ? false : undefined,
        attendees: (s.event.attendees ?? details.loaded[s.accountId]?.attendees)?.length,
        cancelled: s.event.isCancelled
      }
    })
  )
  // Was die Rückfrage gerade zeigt: Verschwindet die Wahl (Häkchen bei einer Kopie ohne Serie), gilt nur der Termin
  const allOfSeries = series && seriesChoice
  const remove = async () => {
    setBusy(true)
    setError(undefined)
    const done: { accountId: string; id: string }[] = []
    const errors: string[] = []
    // Nacheinander: Exchange drosselt gleichzeitige Anfragen je Postfach
    for (const s of chosen) {
      const sid = allOfSeries ? seriesOf(s) : undefined
      try {
        await api.deleteEvent(s.accountId, sid ?? s.event.id, !!sid)
        done.push({ accountId: s.accountId, id: s.event.id })
      } catch (e) {
        errors.push(chosen.length > 1 ? `${name(byId(s.accountId))}: ${ipcErrorText(e)}` : ipcErrorText(e))
      }
    }
    setBusy(false)
    setGone((g) => [...g, ...done.map((d) => d.accountId)])
    if (errors.length) setError(errors.join('\n'))
    if (done.length) onDeleted(done, !errors.length)
  }
  const title = allOfSeries ? t('Serie löschen?') : t('Termin löschen?')
  return (
    <div className="ev-confirm" role="alertdialog" aria-label={title}>
      <div className="ev-confirm-title">{title}</div>
      {seriesChoice && (
        <RadioGroup className="ev-confirm-scope" value={series ? 'series' : 'one'} disabled={busy} onChange={(_e, d) => setSeries(d.value === 'series')}>
          <Radio value="one" label={t('Nur diesen Termin')} />
          <Radio value="series" label={t('Die ganze Serie')} />
        </RadioGroup>
      )}
      {deletable.length > 1 && (
        <div className="ev-confirm-cals">
          {deletable.map((s) => (
            <Checkbox
              key={s.accountId}
              label={name(byId(s.accountId))}
              checked={picked.includes(s.accountId)}
              disabled={busy}
              onChange={(_e, d) => setPicked((p) => (d.checked ? [...p, s.accountId] : p.filter((id) => id !== s.accountId)))}
            />
          ))}
        </div>
      )}
      {note && <div>{t(DELETE_NOTES[note])}</div>}
      {allOfSeries && <div>{t('Auch vergangene Termine der Serie verschwinden.')}</div>}
      {error && <div className="ev-confirm-error">{error}</div>}
      <div className="ev-actions">
        <Button appearance="primary" className="ev-confirm-delete" disabled={busy || lookingUp || !chosen.length} icon={busy || lookingUp ? <Spinner size="tiny" /> : <Delete20Regular />} onClick={() => void remove()}>
          {t('Löschen')}
        </Button>
        <Button disabled={busy} onClick={() => setConfirm(false)}>
          {t('Abbrechen')}
        </Button>
      </div>
    </div>
  )
}

// Besprechungschat: im bevorzugten Konto, sonst in einem anderen eingeladenen, sonst in deren Gastmandanten.
// Hört auf die Snapshots, damit der Knopf erscheint, sobald ein Chat nachgeladen ist.
function ChatButton({ m, preferred, onOpen }: { m: Merged; preferred: string; onOpen: (target: { accountId: string; chatId: string }) => void }): JSX.Element | null {
  const snapshots = useStore((s) => s.snapshots)
  const accounts = useStore((s) => s.accounts)
  const target = findMeetingChat(
    m.sources,
    preferred,
    (id) => accounts.filter((a) => a.parentId === id).map((a) => a.id),
    (id) => snapshots[id]?.chats
  )
  if (!target) return null
  return (
    <Button icon={<Chat20Regular />} onClick={() => onOpen(target)}>
      Chat
    </Button>
  )
}

// Mit mehreren eingeladenen Konten lässt sich wählen, mit welchem man teilnimmt. Konten mit nur einem
// Blocker sind nicht eingeladen und fehlen hier.
function JoinButton({
  m,
  active,
  byId,
  onJoin
}: {
  m: Merged
  active?: string | null
  byId: (id: string) => AccountInfo | undefined
  onJoin: (accountId: string) => void
}): JSX.Element {
  // Ein iCloud- oder Google-Kalender nimmt über das Hauptkonto teil, zur Wahl stehen nur Microsoft-Konten
  const all = joinSources(m.sources)
  const own = all.filter((s) => isMicrosoft(byId(s.accountId)))
  const sources = own.length ? own : all.slice(0, 1)
  const main = sources.find((s) => s.accountId === active) ?? sources[0]
  if (sources.length < 2) {
    return (
      <Button appearance="primary" icon={<Video20Regular />} onClick={() => onJoin(main.accountId)}>
        {t('Teilnehmen')}
      </Button>
    )
  }
  return (
    <Menu positioning="below-start">
      <MenuTrigger disableButtonEnhancement>
        {(triggerProps: MenuButtonProps) => (
          <SplitButton appearance="primary" icon={<Video20Regular />} menuButton={triggerProps} primaryActionButton={{ onClick: () => onJoin(main.accountId) }}>
            {t('Teilnehmen')}
          </SplitButton>
        )}
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {sources.map((s) => (
            <MenuItem key={s.accountId} onClick={() => onJoin(s.accountId)}>
              {t('Mit {name} teilnehmen', { name: name(byId(s.accountId)) })}
            </MenuItem>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}

const name = (a?: AccountInfo) => (a ? accountTitle(a).name : t('Konto'))

// Markierung beim Ziehen, eingerastet wie der Termin, den der Dialog vorschlägt
function Selection({ day, from, to }: { day: Date; from: number; to: number }): JSX.Element {
  const r = dragRange(day, from, to)
  const top = wallHours(r.start) * HOUR
  const bottom = r.end >= addDays(day, 1).getTime() ? 24 * HOUR : wallHours(r.end) * HOUR
  return (
    <div className="cal-select" style={{ top, height: bottom - top }}>
      {clock(r.start)} – {clock(r.end)}
    </div>
  )
}

function nextHalfHour(): number {
  const d = new Date()
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60)
  return d.getTime()
}
