// Mitschrift eines Anrufs oder einer Besprechung (Experiment callNotesLab): Zusammenfassung von Apple
// Intelligence und das Transkript mit Sprecher und Uhrzeit. Öffnet sich aus der Anrufliste.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Spinner } from '@fluentui/react-components'
import { ArrowClockwise20Regular, Copy20Regular, Delete20Regular } from '@fluentui/react-icons'
import { useEffect, useState, type JSX } from 'react'
import { callNoteError } from '@shared/call-notes'
import { t } from '@shared/i18n'
import { transcriptText } from '@shared/transcript'
import type { CallNote, CallNoteInfo } from '@shared/types'
import { api, onEvent } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { clock, dayLabel, duration } from '../lib/format'

export function noteKindLabel(n: Pick<CallNoteInfo, 'kind' | 'direction'>): string {
  if (n.kind === 'meeting') return t('Besprechung')
  if (n.kind === 'group') return t('Gruppenanruf')
  return n.direction === 'incoming' ? t('Eingehend') : t('Ausgehend')
}

// Kurz für die Zeile in der Anrufliste
export function noteStatusLabel(n: Pick<CallNoteInfo, 'status' | 'summary' | 'lines'>): string {
  switch (n.status) {
    case 'recording':
      return t('Wird mitgeschrieben')
    case 'transcribing':
      return t('Wird ausgewertet …')
    case 'summarizing':
      return t('Wird zusammengefasst …')
    case 'failed':
      return t('Mitschrift gescheitert')
    default:
      return n.lines ? t('Mitschrift') : t('Mitschrift ohne Text')
  }
}

function range(n: Pick<CallNoteInfo, 'start' | 'end'>): string {
  const day = dayLabel(n.start)
  if (!n.end) return `${day}, ${clock(n.start)}`
  return `${day}, ${clock(n.start)}–${clock(n.end)} (${duration(Math.round((n.end - n.start) / 1000))})`
}

// Zum Kopieren, etwa in Notizen oder einen Chat mit einem Agenten
function noteText(n: CallNote): string {
  const out = [n.title, range(n)]
  if (n.participants.length) out.push(t('Dabei: {names}', { names: n.participants.join(', ') }))
  const s = n.summary
  if (s) {
    out.push('', s.overview)
    const list = (head: string, items: string[]) => items.length && out.push('', head, ...items.map((i) => `- ${i}`))
    list(t('Wichtige Punkte'), s.points)
    list(t('Entscheidungen'), s.decisions)
    list(t('Aufgaben'), s.tasks)
  }
  if (n.transcript.length) out.push('', t('Transkript'), '', transcriptText(n.transcript, clock))
  return out.join('\n')
}

export function CallNoteDialog({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
  const [note, setNote] = useState<CallNote | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () =>
      void api
        .getCallNote(id)
        .then((n) => alive && setNote(n))
        .catch((e: unknown) => alive && setError(ipcErrorText(e)))
    load()
    // Während der Mac noch mitschreibt, ändert sich der Stand
    const off = onEvent('call-notes', (list) => {
      if (list.some((n) => n.id === id)) load()
      else if (alive) setNote(null)
    })
    return () => {
      alive = false
      off()
    }
  }, [id])

  const busy = note?.status === 'recording' || note?.status === 'transcribing' || note?.status === 'summarizing'
  const s = note?.summary
  const summaryMissing = note?.status === 'done' && !s && note.lines > 0
  let last: string | undefined

  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && onClose()}>
      <DialogSurface className="call-note-surface">
        <DialogBody>
          <DialogTitle>{note?.title || t('Mitschrift')}</DialogTitle>
          <DialogContent className="call-note">
            {error ? (
              <div className="new-event-error">{t('Mitschrift nicht abrufbar: {error}', { error })}</div>
            ) : note === undefined ? (
              <Spinner size="small" label={t('Wird geladen …')} />
            ) : note === null ? (
              <p>{t('Diese Mitschrift gibt es nicht mehr.')}</p>
            ) : (
              <>
                <div className="call-note-meta">
                  <span>
                    {noteKindLabel(note)} · {range(note)}
                  </span>
                  {note.participants.length > 0 && <span>{t('Dabei: {names}', { names: note.participants.join(', ') })}</span>}
                </div>
                {busy && (
                  <div className="call-note-status">
                    <Spinner size="tiny" />
                    {note.status === 'recording'
                      ? t('Der Anruf läuft noch. Danach schreibt der Mac mit und fasst zusammen.')
                      : note.status === 'transcribing'
                        ? t('Der Mac schreibt mit, was gesagt wurde. Das dauert ein paar Sekunden je Minute.')
                        : t('Apple Intelligence fasst zusammen …')}
                  </div>
                )}
                {note.status === 'failed' && (
                  <div className="call-note-status error">
                    {t(callNoteError(note.error))}
                    {note.error !== 'audio-missing' && (
                      <Button size="small" icon={<ArrowClockwise20Regular />} onClick={() => void api.retryCallNote(note.id)}>
                        {t('Erneut versuchen')}
                      </Button>
                    )}
                  </div>
                )}
                {summaryMissing && (
                  <div className="call-note-status error">
                    {t(callNoteError(note.error))}
                    <Button size="small" icon={<ArrowClockwise20Regular />} onClick={() => void api.retryCallNote(note.id)}>
                      {t('Erneut zusammenfassen')}
                    </Button>
                  </div>
                )}
                {s && (
                  <section className="call-note-summary">
                    <h3>{t('Zusammenfassung')}</h3>
                    {s.overview && <p>{s.overview}</p>}
                    {[
                      { head: t('Wichtige Punkte'), items: s.points },
                      { head: t('Entscheidungen'), items: s.decisions },
                      { head: t('Aufgaben'), items: s.tasks }
                    ]
                      .filter((x) => x.items.length)
                      .map((x) => (
                        <div key={x.head}>
                          <h4>{x.head}</h4>
                          <ul>
                            {x.items.map((i, n) => (
                              <li key={n}>{i}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                  </section>
                )}
                {note.status === 'done' && !note.lines && <p className="call-note-empty">{t('In der Aufnahme war nichts zu verstehen.')}</p>}
                {note.transcript.length > 0 && (
                  <section className="call-note-transcript">
                    <h3>{t('Transkript')}</h3>
                    {note.transcript.map((e) => {
                      const head = e.speaker !== last
                      last = e.speaker
                      return (
                        <div key={e.id} className={`call-note-line${head ? ' head' : ''}`}>
                          {head && (
                            <div className="call-note-who">
                              <b>{e.speaker ?? t('Unbekannt')}</b>
                              {e.at && <span>{clock(e.at)}</span>}
                            </div>
                          )}
                          <div>{e.text}</div>
                        </div>
                      )
                    })}
                  </section>
                )}
              </>
            )}
          </DialogContent>
          <DialogActions position="start">
            {note && note.status !== 'recording' && (
              <Button
                appearance="subtle"
                icon={<Delete20Regular />}
                onClick={() => {
                  if (!confirmDelete) return setConfirmDelete(true)
                  void api.deleteCallNote(note.id).then(onClose, (e: unknown) => setError(ipcErrorText(e)))
                }}
              >
                {confirmDelete ? t('Wirklich löschen?') : t('Löschen')}
              </Button>
            )}
          </DialogActions>
          <DialogActions position="end">
            {note && (note.summary || note.transcript.length > 0) && (
              <Button
                icon={<Copy20Regular />}
                onClick={() =>
                  void navigator.clipboard.writeText(noteText(note)).then(() => {
                    setCopied(true)
                    setTimeout(() => setCopied(false), 2000)
                  })
                }
              >
                {copied ? t('Kopiert') : t('Kopieren')}
              </Button>
            )}
            <Button appearance="primary" onClick={onClose}>
              {t('Schließen')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
