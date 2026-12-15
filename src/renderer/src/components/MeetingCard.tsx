import { Button, Spinner } from '@fluentui/react-components'
import { CalendarArrowRight20Regular, CalendarCancel16Regular, Clock16Regular, Location16Regular, Person16Regular, Video20Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { accountTitle, isMicrosoft } from '@shared/accounts'
import { t } from '@shared/i18n'
import { REPLY_RESPONSE, replySources } from '@shared/rsvp'
import type { AccountInfo, CalendarEvent, EventReply } from '@shared/types'
import { api } from '../api'
import { meetingLink } from '../lib/calendar'
import { clock, fmt } from '../lib/format'
import { useStore } from '../store'
import { EventReplyBox } from './EventReply'

// Besprechung zu einer Aktivität oder Einladungs-Mail: Zeit, Ort, Organisator, Antwort wie im Kalender,
// Teilnehmen und der Weg in den Kalender. Ohne event (nicht gefunden) nur, was der Hinweis selbst weiß.
export function MeetingCard({
  account,
  event,
  fallback,
  loading,
  failed,
  cancelled,
  title
}: {
  // Konto, in dessen Kalender der Termin steht
  account?: AccountInfo
  event?: CalendarEvent
  fallback?: { subject: string; start: number; end?: number }
  loading?: boolean
  failed?: boolean
  cancelled?: boolean
  // Betreff als Überschrift zeigen (in der Mail steht er schon darüber)
  title?: boolean
}): JSX.Element | null {
  // Nach einer Antwort gilt sie, bis ein neuer Termin kommt
  const [reply, setReply] = useState<EventReply>()
  useEffect(() => setReply(undefined), [event?.id])
  const ev = event && reply ? { ...event, myResponse: REPLY_RESPONSE[reply] } : event
  const subject = ev?.subject ?? fallback?.subject
  const start = ev?.start ?? fallback?.start
  const end = ev?.end ?? fallback?.end
  if (start === undefined) return loading ? <Spinner size="tiny" /> : null
  const isCancelled = cancelled || !!ev?.isCancelled
  const joinUrl = ev?.joinUrl || meetingLink(ev?.location)
  const sources =
    ev && account
      ? replySources(
          [{ accountId: account.id, event: ev }],
          () => isMicrosoft(account),
          () => ({ address: account.upn, name: account.displayName })
        )
      : []
  const when = ev?.isAllDay ? fmt(start, 'longDay') : `${fmt(start, 'longDay')} · ${clock(start)}${end ? ` – ${clock(end)}` : ''}`
  return (
    <div className="meeting-card">
      {title && subject && <div className="meeting-card-title">{subject}</div>}
      <div className="meeting-card-row">
        <Clock16Regular />
        <span>{when}</span>
      </div>
      {ev?.location && (
        <div className="meeting-card-row">
          <Location16Regular />
          <span>{ev.location}</span>
        </div>
      )}
      {ev?.organizer && (
        <div className="meeting-card-row">
          <Person16Regular />
          <span title={ev.organizerEmail}>{t('Organisiert von {name}', { name: ev.organizer })}</span>
        </div>
      )}
      {isCancelled ? (
        <div className="meeting-card-row meeting-card-cancelled">
          <CalendarCancel16Regular />
          <span>{t('Die Besprechung wurde abgesagt.')}</span>
        </div>
      ) : ev ? (
        sources.length > 0 && <EventReplyBox key={ev.id} sources={sources} name={(id) => (account?.id === id ? accountTitle(account).name : id)} onReplied={(_a, _e, r) => setReply(r)} />
      ) : loading ? (
        <Spinner size="tiny" style={{ justifyContent: 'flex-start' }} />
      ) : (
        <div className="meeting-card-note">{failed ? t('Der Termin zu dieser Einladung ließ sich nicht laden.') : t('Der Termin steht nicht (mehr) in deinem Kalender.')}</div>
      )}
      <div className="meeting-card-actions">
        {joinUrl && !isCancelled && account && (
          <Button size="small" appearance="primary" icon={<Video20Regular />} onClick={() => void api.joinMeeting(account.id, joinUrl, { video: true, audio: true })}>
            {t('Teilnehmen')}
          </Button>
        )}
        <Button size="small" icon={<CalendarArrowRight20Regular />} onClick={() => useStore.getState().showInCalendar(start)}>
          {t('Im Kalender anzeigen')}
        </Button>
      </div>
    </div>
  )
}
