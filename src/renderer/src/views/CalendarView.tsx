import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, Spinner, SplitButton, ToggleButton, type MenuButtonProps } from '@fluentui/react-components'
import {
  Add20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  Video20Regular,
  Chat20Regular,
  Location16Regular,
  Person16Regular,
  CalendarToday20Regular,
  CalendarLtr16Regular,
  CheckmarkCircle16Filled,
  DismissCircle16Filled,
  QuestionCircle16Filled,
  Circle16Regular,
  People16Regular
} from '@fluentui/react-icons'
import { addDays, startOfWeek, isSameDay } from 'date-fns'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import type { AccountInfo, AttendeeResponse, CalendarEvent, EventAttendees } from '@shared/types'
import { t, tn, type Msg } from '@shared/i18n'
import { countResponses, eventAttendees } from '@shared/attendees'
import { api } from '../api'
import { clock, fmt } from '../lib/format'
import { accountTitle } from '@shared/accounts'
import { accountColor, allDayOn, dragRange, eventBox, shownSpan, findMeetingChat, ipcErrorText, joinSources, meetingLink, mergeCalendars, splitLinks, wallHours, type MergedEvent } from '../lib/calendar'
import { mailAccounts, useMailAccounts, usePrimaryAccount, useStore } from '../store'
import { NewEventDialog, type EventDraft } from '../components/NewEventDialog'
import { MailAvatar } from '../components/Avatars'

const HOUR = 48
const HIDDEN_KEY = 'calendar.hiddenAccounts'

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

// Ein Kalender für alle Konten. Jedes Konto hat eine Farbe, Termine, zu denen mehrere Konten
// eingeladen sind, stehen nur einmal da. Neue Termine landen im gewählten Konto.
export function CalendarView(): JSX.Element {
  // Gastmandanten haben im fremden Mandanten kein Postfach und damit keinen Kalender. Besprechungen
  // dort landen im Kalender des Kontos, zu dem der Gastzugang gehört.
  // iCloud-Konten zeigen ihren Kalender mit, neue Termine gehen nur in Microsoft-Konten
  const accounts = useMailAccounts()
  const writable = useMemo(() => accounts.filter((a) => a.kind !== 'icloud'), [accounts])
  // Ist gerade ein Gastmandant aktiv, zählt sein Konto
  // Hauptkonto: Standard für neue Termine und bevorzugt beim Beitreten
  const primaryId = usePrimaryAccount()?.id
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date(), { weekStartsOn: 1 }))
  const [workWeek, setWorkWeek] = useState(true)
  const [results, setResults] = useState<Record<string, Result>>({})
  const [hidden, setHidden] = useState<string[]>(loadHidden)
  const [open, setOpen] = useState<{ m: Merged; el: HTMLElement } | null>(null)
  const [draft, setDraft] = useState<EventDraft | null>(null)
  // Gezogener Zeitraum: Tag und Stunden ab Mitternacht. Bleibt stehen, solange der Dialog dazu offen ist.
  const [sel, setSel] = useState<{ day: number; from: number; to: number } | null>(null)
  const drag = useRef<{ day: number; from: number; y: number; moved: boolean } | null>(null)
  const [reload, setReload] = useState(0)
  const [now, setNow] = useState(Date.now())
  const wrap = useRef<HTMLDivElement>(null)
  const days = workWeek ? 5 : 7
  const dayList = useMemo(() => Array.from({ length: days }, (_, i) => addDays(anchor, i)), [anchor, days])

  const ids = useMemo(() => accounts.map((a) => a.id), [accounts])
  const multi = accounts.length > 1
  const color = (id: string) => accountColor(ids, id)
  const byId = (id: string) => accounts.find((a) => a.id === id)
  // Neu laden, wenn ein Konto dazukommt oder fertig verbunden ist
  const statusKey = accounts.map((a) => `${a.id}:${a.status}`).join(',')

  // Neue Woche: alte Termine weg. Bei Statuswechseln bleiben sie stehen, bis die neuen da sind.
  useEffect(() => setResults({}), [anchor])

  useEffect(() => {
    let alive = true
    const load = () => {
      for (const a of mailAccounts()) {
        api
          .getCalendar(a.id, anchor.getTime(), addDays(anchor, 7).getTime())
          .then((events) => alive && setResults((r) => ({ ...r, [a.id]: { events } })))
          .catch((e) => alive && setResults((r) => ({ ...r, [a.id]: { ...r[a.id], error: ipcErrorText(e) } })))
      }
    }
    load()
    const timer = setInterval(() => {
      setNow(Date.now())
      load()
    }, 60_000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [statusKey, anchor, reload])

  useEffect(() => {
    if (wrap.current) wrap.current.scrollTop = HOUR * 7.5
  }, [])

  const toggle = (id: string) => {
    const next = hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id]
    setHidden(next)
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next))
    } catch {
      /* ignore */
    }
  }

  const visible = accounts.filter((a) => !multi || !hidden.includes(a.id))
  const visibleKey = visible.map((a) => a.id).join(',')
  const merged = useMemo(
    () => mergeCalendars(visibleKey.split(',').filter(Boolean).map((id) => ({ accountId: id, events: results[id]?.events ?? [] }))),
    [results, visibleKey]
  )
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

  // Konto für Teilnehmen und Chat: das aktive, wenn es eingeladen ist, sonst das erste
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

  const defaultAccount = () => {
    const ready = writable.filter((a) => a.status === 'ready')
    return (ready.find((a) => a.id === primaryId) ?? ready[0] ?? writable.find((a) => a.id === primaryId) ?? writable[0])?.id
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
    if (e.button !== 0 || !writable.length) return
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
    if (!writable.length) return
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('cal-slot')) return
    const rect = e.currentTarget.getBoundingClientRect()
    const half = Math.max(0, Math.min(47, Math.floor(((e.clientY - rect.top) / HOUR) * 2)))
    const d = new Date(day)
    d.setHours(Math.floor(half / 2), (half % 2) * 30, 0, 0)
    newEvent(d.getTime())
  }

  const eventStyle = (m: Merged): CSSProperties => ({ ['--acct' as string]: color(preferred(m).accountId) })

  const dots = (m: Merged) =>
    multi && (
      <span className="acct-dots" aria-hidden>
        {m.sources.map((s) => (
          <span key={s.accountId} style={{ background: color(s.accountId) }} />
        ))}
      </span>
    )

  return (
    <div className="calendar">
      <div className="cal-toolbar">
        <h1>{t('Kalender')}</h1>
        <Button size="small" icon={<CalendarToday20Regular />} onClick={() => setAnchor(startOfWeek(new Date(), { weekStartsOn: 1 }))}>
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
        <Button size="small" appearance="primary" icon={<Add20Regular />} disabled={!writable.length} onClick={() => newEvent()}>
          {t('Neuer Termin')}
        </Button>
      </div>
      {multi && (
        <div className="cal-accounts" role="group" aria-label={t('Kalender der Konten')}>
          {accounts.map((a) => {
            const on = !hidden.includes(a.id)
            const r = results[a.id]
            return (
              <button
                key={a.id}
                className={`cal-acct ${on ? 'on' : ''}`}
                style={{ ['--acct' as string]: color(a.id) } as CSSProperties}
                aria-pressed={on}
                title={r?.error ? `${a.upn ?? a.label}: ${r.error}` : on ? t('{name} ausblenden', { name: a.upn ?? a.label }) : t('{name} einblenden', { name: a.upn ?? a.label })}
                onClick={() => toggle(a.id)}
              >
                <span className="dot" />
                {accountTitle(a).name}
                {on && r?.error && !r.events && <span className="warn">!</span>}
              </button>
            )
          })}
        </div>
      )}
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
                      <div key={m.key} className={`ev ${multi ? 'acct' : ''}`} style={eventStyle(m)} title={m.event.subject} onClick={(e) => setOpen({ m, el: e.currentTarget })}>
                        {dots(m)}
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
                      return (
                        <div
                          key={m.key}
                          className={`cal-event ${short ? 'short' : ''} ${multi ? 'acct' : ''} ${ev.isCancelled ? 'cancelled' : ''} ${ev.showAs === 'free' || ev.showAs === 'Free' ? 'free' : ''}`}
                          style={{ ...eventStyle(m), top, height, left: `calc(${(col / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 6px)`, right: 'auto' }}
                          title={short ? `${ev.subject ?? ''}\n${clock(ev.start)} – ${clock(ev.end)}` : undefined}
                          onClick={(e) => setOpen({ m, el: e.currentTarget })}
                        >
                          {dots(m)}
                          <div className="ev-title">{ev.subject}</div>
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
            <EventDetails key={open.m.key} m={open.m} multi={multi} byId={byId} color={color} accountId={preferred(open.m).accountId} />
            <div style={{ display: 'flex', gap: 8 }}>
              {joinUrlFor(open.m, preferred(open.m).accountId) && <JoinButton m={open.m} active={primaryId} byId={byId} onJoin={(id) => join(open.m, id)} />}
              <ChatButton m={open.m} preferred={preferred(open.m).accountId} onOpen={openChat} />
            </div>
          </PopoverSurface>
        </Popover>
      )}
      {draft && (
        <NewEventDialog
          draft={draft}
          accounts={writable}
          color={color}
          onClose={() => {
            setDraft(null)
            setSel(null)
          }}
          onCreated={(created) => {
            setDraft(null)
            setSel(null)
            const show = hidden.filter((h) => !created.includes(h))
            if (show.length !== hidden.length) {
              setHidden(show)
              try {
                localStorage.setItem(HIDDEN_KEY, JSON.stringify(show))
              } catch {
                /* ignore */
              }
            }
            setReload((n) => n + 1)
          }}
        />
      )}
    </div>
  )
}

function EventDetails({
  m,
  multi,
  byId,
  color,
  accountId
}: {
  m: Merged
  multi: boolean
  byId: (id: string) => AccountInfo | undefined
  color: (id: string) => string
  accountId: string
}): JSX.Element {
  const ev = m.event
  const details = useEventDetails(m, accountId)
  // Einladungstext aus der Kopie des bevorzugten Kontos, sonst aus einer anderen
  const body = details.loaded[accountId]?.body ?? Object.values(details.loaded).find((r) => r.body)?.body
  return (
    <>
      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 6 }}>{ev.subject}</div>
      <div style={{ fontSize: 13, color: 'var(--fg-2)', marginBottom: 8 }}>
        {ev.isAllDay ? fmt(ev.start, 'longDay') : `${fmt(ev.start, 'longDay')} · ${clock(ev.start)} – ${clock(ev.end)}`}
      </div>
      {ev.location && (
        <div style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 4 }}>
          <Location16Regular style={{ flexShrink: 0, marginTop: 2 }} />
          <LinkedText className="ev-location" text={ev.location} />
        </div>
      )}
      <Attendees m={m} details={details} accountId={accountId} addressOf={(id) => byId(id)?.upn} />
      {multi && (
        <div style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'flex-start', marginBottom: 4 }}>
          <CalendarLtr16Regular style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            {m.sources.map((s) => (
              <div key={s.accountId} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className="acct-dot" style={{ background: color(s.accountId) }} />
                {name(byId(s.accountId))}
              </div>
            ))}
          </div>
        </div>
      )}
      {body && <LinkedText className="ev-body" text={body} />}
      <div style={{ height: 6 }} />
    </>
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

// Beim Öffnen je Konto nachladen: Kopien ohne Teilnehmerliste (auch wenn eine andere eine hat: Die des
// Organisators kennt die Antworten) und die des bevorzugten Kontos für den Einladungstext.
function useEventDetails(m: Merged, accountId: string): { loaded: Record<string, EventAttendees>; pending: boolean } {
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
function Attendees({ m, details: { loaded, pending }, accountId, addressOf }: { m: Merged; details: ReturnType<typeof useEventDetails>; accountId: string; addressOf: (id: string) => string | undefined }): JSX.Element | null {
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
  // Ein iCloud-Kalender nimmt über das Hauptkonto teil, zur Wahl stehen nur Microsoft-Konten
  const all = joinSources(m.sources)
  const own = all.filter((s) => byId(s.accountId)?.kind !== 'icloud')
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
