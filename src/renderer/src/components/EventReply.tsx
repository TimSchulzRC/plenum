import { Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Switch, Tooltip } from '@fluentui/react-components'
import { CheckmarkCircle20Filled, ChevronDown16Regular, DismissCircle20Filled, QuestionCircle20Filled } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import type { CalendarEvent, EventReply } from '@shared/types'
import type { ReplyState } from '@shared/rsvp'
import { t, type Msg } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'

const BUTTONS: { reply: EventReply; label: Msg; icon: JSX.Element }[] = [
  { reply: 'accept', label: 'Zusagen', icon: <CheckmarkCircle20Filled className="resp-accepted" /> },
  { reply: 'tentative', label: 'Mit Vorbehalt zusagen', icon: <QuestionCircle20Filled className="resp-tentative" /> },
  { reply: 'decline', label: 'Ablehnen', icon: <DismissCircle20Filled className="resp-declined" /> }
]

type Source = { accountId: string; event: CalendarEvent; state: ReplyState }

// Antwort auf eine Einladung wie in Outlook: Nachricht an den Organisator, Schalter, ob er überhaupt eine
// Mail bekommt, und drei Knöpfe, die sofort antworten. Die bisherige Antwort ist gedrückt und lässt sich
// jederzeit ändern. Bei einer Serie gilt die Antwort wahlweise nur für diesen Termin oder für alle.
// sources: die Kopien, mit denen man antworten kann (replySources), die bevorzugte zuerst.
export function EventReplyBox({
  sources,
  name,
  onReplied
}: {
  sources: Source[]
  name: (accountId: string) => string
  onReplied: (accountId: string, eventId: string, reply: EventReply) => void
}): JSX.Element {
  const [accountId, setAccountId] = useState(sources[0].accountId)
  const source = sources.find((s) => s.accountId === accountId) ?? sources[0]
  const [notify, setNotify] = useState(true)
  const [comment, setComment] = useState('')
  const [series, setSeries] = useState(false)
  // Serie je Konto, null für einzelne Termine oder wenn sie sich nicht abfragen ließ
  const [seriesIds, setSeriesIds] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState<EventReply | null>(null)
  const [error, setError] = useState<string>()

  useEffect(() => {
    const { accountId: id, event } = source
    if (id in seriesIds) return
    api.getEventSeriesId(id, event.id).then(
      (sid) => setSeriesIds((x) => ({ ...x, [id]: sid })),
      () => setSeriesIds((x) => ({ ...x, [id]: null }))
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.accountId, source.event.id])

  const seriesId = seriesIds[source.accountId] ?? undefined
  const current = source.state

  const send = async (reply: EventReply) => {
    setBusy(reply)
    setError(undefined)
    try {
      const eventId = series && seriesId ? seriesId : source.event.id
      await api.respondToEvent(source.accountId, eventId, { reply, sendResponse: notify, ...(notify && comment.trim() ? { comment: comment.trim() } : {}) })
      setComment('')
      onReplied(source.accountId, source.event.id, reply)
    } catch (e) {
      setError(ipcErrorText(e))
    } finally {
      setBusy(null)
    }
  }

  const scope = (all: boolean) => (all ? t('Antwort für die ganze Serie') : t('Antwort für diesen Termin'))

  return (
    <div className="ev-reply">
      <div className="ev-reply-head">
        {seriesId ? (
          <Menu positioning="below-start">
            <MenuTrigger disableButtonEnhancement>
              <button className="ev-reply-pick">
                {scope(series)}
                <ChevronDown16Regular />
              </button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem onClick={() => setSeries(false)}>{scope(false)}</MenuItem>
                <MenuItem onClick={() => setSeries(true)}>{scope(true)}</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        ) : (
          <span className="ev-reply-title">{t('Antworten##Einladung')}</span>
        )}
        <Switch className="ev-reply-notify" label={t('Mail an Organisator')} labelPosition="before" checked={notify} onChange={(_e, d) => setNotify(d.checked)} />
      </div>
      {sources.length > 1 && (
        <Menu positioning="below-start">
          <MenuTrigger disableButtonEnhancement>
            <button className="ev-reply-pick ev-reply-as">
              {t('Als {name}', { name: name(source.accountId) })}
              <ChevronDown16Regular />
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              {sources.map((s) => (
                <MenuItem key={s.accountId} onClick={() => setAccountId(s.accountId)}>
                  {name(s.accountId)}
                </MenuItem>
              ))}
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
      <div className={`ev-reply-box ${notify ? '' : 'off'}`}>
        <textarea
          value={notify ? comment : ''}
          onChange={(e) => setComment(e.target.value)}
          placeholder={notify ? t('Optionale Nachricht an den Organisator') : t('Der Organisator bekommt keine Mail')}
          aria-label={t('Optionale Nachricht an den Organisator')}
          disabled={!notify || !!busy}
          rows={3}
        />
        <div className="ev-reply-actions">
          {BUTTONS.map((b) => (
            <Tooltip key={b.reply} content={t(b.label)} relationship="label">
              <button className={`ev-reply-btn ${current === b.reply ? 'on' : ''}`} aria-pressed={current === b.reply} disabled={!!busy} onClick={() => void send(b.reply)}>
                {busy === b.reply ? <Spinner size="extra-tiny" /> : b.icon}
              </button>
            </Tooltip>
          ))}
        </div>
      </div>
      {error && (
        <div className="ev-reply-error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
