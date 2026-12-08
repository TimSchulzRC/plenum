// Seitenleiste im Kalender nach dem Vorbild von Apple Kalender: je Konto die Kalender mit einem
// Häkchen in ihrer Farbe, darunter eine Monatsübersicht zum Springen in eine andere Woche.
import { Tooltip } from '@fluentui/react-components'
import { ChevronLeft16Regular, ChevronRight16Regular, People16Regular } from '@fluentui/react-icons'
import { addDays, addMonths, getISOWeek, isSameDay, isSameMonth, startOfMonth } from 'date-fns'
import { useEffect, useState, type CSSProperties } from 'react'
import type { AccountInfo, CalendarInfo } from '@shared/types'
import { accountTitle } from '@shared/accounts'
import { t } from '@shared/i18n'
import { fmt } from '../lib/format'
import { monthGrid } from '../lib/calendar'

export interface CalendarList {
  list?: CalendarInfo[]
  error?: string
}

export function CalendarSidebar({
  accounts,
  lists,
  shown,
  colorOf,
  onToggle,
  from,
  days,
  onPick
}: {
  accounts: AccountInfo[]
  lists: Record<string, CalendarList>
  shown: (account: AccountInfo, calendar: CalendarInfo) => boolean
  colorOf: (accountId: string, calendar?: CalendarInfo) => string
  onToggle: (account: AccountInfo, calendar: CalendarInfo) => void
  // Erster gezeigter Tag und Zahl der Tage, die Monatsübersicht hebt sie hervor
  from: Date
  days: number
  onPick: (day: Date) => void
}): JSX.Element {
  return (
    <aside className="list-pane cal-side" aria-label={t('Kalender der Konten')}>
      <div className="list-header">
        <h1>{t('Kalender')}</h1>
      </div>
      <div className="list-scroll cal-side-list">
        {accounts.map((a) => {
          const l = lists[a.id]
          const { name, sub } = accountTitle(a)
          return (
            <div key={a.id} className="cal-side-group">
              <div className="cal-side-head" title={[name, sub].filter(Boolean).join(' · ')}>
                {name}
              </div>
              {!l && <div className="folder-note">{t('Lädt …')}</div>}
              {l?.error && !l.list && (
                <div className="folder-note" title={l.error}>
                  {t('Kalender nicht geladen')}
                </div>
              )}
              {l?.list?.map((c) => {
                const on = shown(a, c)
                return (
                  <label key={c.id} className="cal-check" style={{ ['--cal' as string]: colorOf(a.id, c) } as CSSProperties}>
                    <input type="checkbox" checked={on} onChange={() => onToggle(a, c)} />
                    <span className="name">{c.name || t('Kalender')}</span>
                    {c.owner && (
                      <Tooltip content={t('Geteilt von {name}', { name: c.owner })} relationship="label">
                        <People16Regular className="cal-shared" />
                      </Tooltip>
                    )}
                  </label>
                )
              })}
            </div>
          )
        })}
      </div>
      <MiniMonth from={from} days={days} onPick={onPick} />
    </aside>
  )
}

// Monat mit Kalenderwochen. Ein Klick auf einen Tag zeigt dessen Woche.
function MiniMonth({ from, days, onPick }: { from: Date; days: number; onPick: (day: Date) => void }): JSX.Element {
  const [month, setMonth] = useState(() => startOfMonth(from))
  // Blättert die Ansicht in einen anderen Monat, geht die Übersicht mit
  useEffect(() => setMonth(startOfMonth(from)), [from])
  const cells = monthGrid(month)
  const today = new Date()
  const last = addDays(from, days - 1)
  const inRange = (d: Date) => d >= from && d <= last
  return (
    <div className="cal-mini">
      <div className="cal-mini-head">
        <button className="icon-btn" onClick={() => setMonth(addMonths(month, -1))} title={t('Vorheriger Monat')}>
          <ChevronLeft16Regular />
        </button>
        <span className="cal-mini-title">{fmt(month.getTime(), 'monthYear')}</span>
        <button className="icon-btn" onClick={() => setMonth(addMonths(month, 1))} title={t('Nächster Monat')}>
          <ChevronRight16Regular />
        </button>
      </div>
      <div className="cal-mini-grid" role="grid">
        <span className="wk" />
        {cells.slice(0, 7).map((d) => (
          <span key={d.getTime()} className="wd">
            {fmt(d.getTime(), 'weekdayNarrow')}
          </span>
        ))}
        {Array.from({ length: 6 }, (_, row) => {
          const week = cells.slice(row * 7, row * 7 + 7)
          return [
            <span key={`w${row}`} className="wk">
              {getISOWeek(week[0])}
            </span>,
            ...week.map((d) => (
              <button
                key={d.getTime()}
                className={['day', isSameMonth(d, month) ? '' : 'other', isSameDay(d, today) ? 'today' : '', inRange(d) ? 'shown' : ''].join(' ')}
                onClick={() => onPick(d)}
                aria-label={fmt(d.getTime(), 'longDayYear')}
              >
                {fmt(d.getTime(), 'day')}
              </button>
            ))
          ]
        })}
      </div>
    </div>
  )
}
