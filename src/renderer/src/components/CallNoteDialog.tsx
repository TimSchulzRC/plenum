// Mitschrift eines Anrufs oder einer Besprechung (Experiment callNotesLab): Zusammenfassung von Apple
// Intelligence und das Transkript mit Sprecher und Uhrzeit. Öffnet sich aus der Anrufliste.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Menu, MenuDivider, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner } from '@fluentui/react-components'
import { ArrowClockwise20Regular, Copy20Regular, Delete20Regular, LocalLanguage20Regular } from '@fluentui/react-icons'
import { useEffect, useState, type JSX } from 'react'
import { AUTO_LANGUAGE, CALL_NOTE_LANGUAGES, callNoteError, languageName } from '@shared/call-notes'
import { getLocale, t } from '@shared/i18n'
import { transcriptText } from '@shared/transcript'
import type { CallNote, CallNoteInfo } from '@shared/types'
import { api, onEvent } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { clock, dayLabel, duration, fmt } from '../lib/format'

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

// Sprache, in der mitgeschrieben wurde, für die Kopfzeile
function languageLine(n: CallNote): string | null {
  if (n.status !== 'done' || !n.lines) return null
  const name = languageName(n.locale, getLocale())
  return n.language === AUTO_LANGUAGE ? t('{language}, automatisch erkannt', { language: name }) : name
}

// Sprachen fürs Menü „Neu mitschreiben“: zuerst die der Erkennung, dann alle, die der Mac kann
let languageList: Promise<{ main: string[]; more: string[] }> | undefined
function loadLanguages(): Promise<{ main: string[]; more: string[] }> {
  languageList ??= api.callNotesStatus().then(
    (s) => {
      const main = s.candidates.length ? s.candidates : [...CALL_NOTE_LANGUAGES]
      const ui = getLocale()
      const more = s.languages.filter((l) => !main.includes(l)).sort((a, b) => languageName(a, ui, true).localeCompare(languageName(b, ui, true), ui))
      return { main, more }
    },
    () => {
      languageList = undefined
      return { main: [...CALL_NOTE_LANGUAGES], more: [] }
    }
  )
  return languageList
}

// Mit dem aufgehobenen Ton neu mitschreiben, automatisch oder in einer gewählten Sprache
function RedoMenu({ note, onError }: { note: CallNote; onError: (e: string) => void }): JSX.Element {
  const [list, setList] = useState<{ main: string[]; more: string[] } | null>(null)
  const ui = getLocale()
  const redo = (language: string) => void api.redoCallNote(note.id, language).catch((e: unknown) => onError(ipcErrorText(e)))
  const item = (l: string, region: boolean) => (
    <MenuItem key={l} onClick={() => redo(l)}>
      {languageName(l, ui, region)}
    </MenuItem>
  )
  return (
    <Menu onOpenChange={(_e, d) => d.open && void loadLanguages().then(setList)}>
      <MenuTrigger disableButtonEnhancement>
        <Button appearance="subtle" icon={<LocalLanguage20Regular />}>
          {t('Neu mitschreiben')}
        </Button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem onClick={() => redo(AUTO_LANGUAGE)}>{t('Sprache automatisch erkennen')}</MenuItem>
          <MenuDivider />
          {(list?.main ?? CALL_NOTE_LANGUAGES).map((l) => item(l, false))}
          {list && list.more.length > 0 && (
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <MenuItem>{t('Weitere Sprachen')}</MenuItem>
              </MenuTrigger>
              <MenuPopover className="call-note-languages">
                <MenuList>{list.more.map((l) => item(l, true))}</MenuList>
              </MenuPopover>
            </Menu>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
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
                  {languageLine(note) && <span>{t('Sprache: {language}', { language: languageLine(note)! })}</span>}
                  {note.audio && note.audioUntil && !busy && <span>{t('Ton bleibt bis {date}, so lange lässt sich neu mitschreiben.', { date: fmt(note.audioUntil, 'longDay') })}</span>}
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
                    {note.error !== 'audio-missing' && note.error !== 'audio-gone' && (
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
            {note && note.audio && (note.status === 'done' || note.status === 'failed') && <RedoMenu note={note} onError={setError} />}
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
