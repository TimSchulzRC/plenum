import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type JSX, type ReactNode } from 'react'
import { Avatar, Button, Input, Menu, MenuDivider, MenuGroup, MenuGroupHeader, MenuItemRadio, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Tooltip } from '@fluentui/react-components'
import {
  ArrowMaximize20Regular,
  ArrowMinimize24Regular,
  CallEnd20Filled,
  CallEnd24Filled,
  Chat24Regular,
  ClosedCaption24Regular,
  Copy20Regular,
  Emoji24Regular,
  Grid24Regular,
  HandRight24Filled,
  HandRight24Regular,
  Mic20Regular,
  Mic24Regular,
  MicOff20Regular,
  MicOff24Regular,
  MicOff16Filled,
  MoreHorizontal24Regular,
  NotepadPerson16Regular,
  NotepadPerson24Regular,
  People20Regular,
  People24Regular,
  PersonAdd20Regular,
  Search20Regular,
  PersonBoard24Regular,
  ShareScreenStart24Regular,
  Speaker220Regular,
  Speaker224Regular,
  SpeakerMute20Regular,
  SpeakerMute24Regular,
  ShareScreenStop24Regular,
  Video20Regular,
  Video24Regular,
  VideoOff20Regular,
  VideoOff24Regular,
  Dismiss20Regular,
  HandRight16Filled,
  Mic16Regular,
  Record16Filled,
  ScaleFill24Regular,
  ScaleFit24Regular
} from '@fluentui/react-icons'
import type { CallAction, CallState, Person, TranscriptEntry } from '@shared/types'
import { mergeNotesTranscript, mergeTranscript, transcriptText } from '@shared/transcript'
import { callNoteError } from '@shared/call-notes'
import { compareText, msg, t, type Msg } from '@shared/i18n'
import { api, onEvent } from '../api'
import { clock, duration } from '../lib/format'
import { PersonAvatar } from '../components/Avatars'
import { useBridge, type BridgeStream } from './bridge'
import { StreamVideo, VideoTile, type VideoFit, type VideoTileProps } from './VideoTile'
import { PersonPopover } from './PersonCard'
import { DeviceChevron } from './Effects'
import { compactMain, OWN_SCREEN_LABEL, shownStreams, stageModel, streamSpeaking, type TileModel } from './layout'
import './call.css'
import { mod } from '../lib/platform'

type DisplaySource = { id: string; name: string; thumbnail: string; kind: 'screen' | 'window' }

// name: Reaktion, wie Teams sie verschickt
const REACTIONS: { emoji: string; label: Msg; name: 'like' | 'heart' | 'applause' | 'laugh' | 'surprised' }[] = [
  { emoji: '👍', label: msg('Gefällt mir'), name: 'like' },
  { emoji: '❤️', label: msg('Herz'), name: 'heart' },
  { emoji: '👏', label: msg('Applaus'), name: 'applause' },
  { emoji: '😆', label: msg('Lachen'), name: 'laugh' },
  { emoji: '😮', label: msg('Überrascht'), name: 'surprised' }
]

function useCallState(): CallState | null {
  const [state, setState] = useState<CallState | null>(null)
  useEffect(() => {
    void api.getCallState().then((s) => setState(s))
    return onEvent('call-state', setState)
  }, [])
  return state
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [active])
  return now
}

// Ganzes Bild zeigen oder Kachel füllen. Gilt für alle Videos und wird gespeichert.
function useVideoFit(): [VideoFit, (fit: VideoFit) => void] {
  const [fit, setFit] = useState<VideoFit>('contain')
  useEffect(() => {
    void api.getSettings().then((s) => setFit(s.callVideoFit ?? 'contain'))
    return onEvent('settings', (s) => setFit(s.callVideoFit ?? 'contain'))
  }, [])
  const change = useCallback((next: VideoFit) => {
    setFit(next)
    void api.setSettings({ callVideoFit: next })
  }, [])
  return [fit, change]
}

// Wessen Profil ein Klick auf das Namensschild zeigt. Eigene Kacheln und unbekannte Streams haben keins.
function personFor(state: CallState, label: string, kind: TileModel['kind'], streamExternal?: boolean): VideoTileProps['person'] {
  if (kind === 'self') return undefined
  const name = label.replace(/ \(Bildschirm\)$/, '')
  if (!name || name === OWN_SCREEN_LABEL || name === 'Teilnehmer') return undefined
  const p = state.participants.find((x) => x.name === name)
  if (p?.isMe) return undefined
  return { accountId: state.accountId, name, external: p?.external || streamExternal }
}

function act(action: CallAction, arg?: string): void {
  void api.callAction(action, arg)
}

type BarButtonProps = ComponentProps<'button'> & { icon: ReactNode; label: string; active?: boolean; badge?: number }

function BarButton({ icon, label, active, badge, className, ...rest }: BarButtonProps): JSX.Element {
  return (
    <button {...rest} className={`cw-bar-btn${active ? ' active' : ''} ${className ?? ''}`} aria-label={label}>
      <span className="cw-bar-icon">
        {icon}
        {badge ? <span className="cw-badge">{badge}</span> : null}
      </span>
      <span className="cw-bar-label">{label}</span>
    </button>
  )
}

// macOS gibt ohne Freigabe in den Systemeinstellungen keine Bildschirme und Fenster heraus
function NoSources(): JSX.Element {
  if (window.teams.platform !== 'darwin') return <p className="cw-muted">{t('Keine Quellen gefunden.')}</p>
  return (
    <div className="cw-picker-empty">
      <p className="cw-muted">
        {t(
          'Keine Quellen gefunden. Erlaube Plenum die Bildschirmaufnahme unter Systemeinstellungen › Datenschutz & Sicherheit › Bildschirm- & Systemaudioaufnahme (fehlt die App dort, mit „+“ hinzufügen) und starte sie danach neu.'
        )}
      </p>
      <Button size="small" onClick={() => void api.openScreenCaptureSettings()}>
        {t('Systemeinstellungen öffnen')}
      </Button>
    </div>
  )
}

function ScreenPicker({ sources, onDone }: { sources: DisplaySource[] | 'loading'; onDone: (id: string | null) => void }): JSX.Element {
  const loading = sources === 'loading'
  const sorted = useMemo(() => (sources === 'loading' ? [] : [...sources].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'screen' ? -1 : 1))), [sources])
  const [selected, setSelected] = useState<string | null>(sorted[0]?.id ?? null)
  const screens = sorted.filter((s) => s.kind === 'screen')
  const windows = sorted.filter((s) => s.kind === 'window')
  const grid = (list: DisplaySource[]) => (
    <div className="cw-picker-grid">
      {list.map((s) => (
        <button
          key={s.id}
          className={`cw-picker-item${selected === s.id ? ' selected' : ''}`}
          onClick={() => setSelected(s.id)}
          onDoubleClick={() => onDone(s.id)}
        >
          <img src={s.thumbnail} alt="" />
          <span>{s.name}</span>
        </button>
      ))}
    </div>
  )
  return (
    <div className="cw-modal-backdrop">
      <div className="cw-modal">
        <div className="cw-modal-head">
          <h2>{t('Inhalt freigeben')}</h2>
          <button className="cw-icon-btn" onClick={() => onDone(null)} aria-label={t('Schließen')}>
            <Dismiss20Regular />
          </button>
        </div>
        <div className="cw-modal-body">
          {screens.length > 0 && (
            <>
              <h3>{t('Bildschirme')}</h3>
              {grid(screens)}
            </>
          )}
          {windows.length > 0 && (
            <>
              <h3>{t('Fenster##Mehrzahl')}</h3>
              {grid(windows)}
            </>
          )}
          {loading && <Spinner size="small" label={t('Bildschirme und Fenster werden geladen …')} />}
          {!loading && sorted.length === 0 && <NoSources />}
        </div>
        <div className="cw-modal-foot">
          <Button appearance="secondary" onClick={() => onDone(null)}>
            {t('Abbrechen')}
          </Button>
          <Button appearance="primary" disabled={!selected} onClick={() => onDone(selected)}>
            {t('Teilen')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function Centered({ children }: { children: ReactNode }): JSX.Element {
  return <div className="cw-center">{children}</div>
}

function Prejoin({ state, self }: { state: CallState; self?: BridgeStream }): JSX.Element {
  return (
    <Centered>
      <div className="cw-prejoin">
        <h1>{state.title || t('Besprechung')}</h1>
        <p className="cw-muted">{t('Wähle deine Audio- und Videoeinstellungen.')}</p>
        <div className="cw-prejoin-preview">
          {self?.media && state.cameraOn ? (
            <StreamVideo media={self.media} fit="cover" mirror />
          ) : (
            <div className="cw-prejoin-off">
              <VideoOff24Regular />
              <span>{t('Deine Kamera ist ausgeschaltet')}</span>
            </div>
          )}
        </div>
        <div className="cw-prejoin-toggles">
          <button className={`cw-toggle${state.cameraOn ? ' on' : ''}`} onClick={() => act('toggleCamera')} disabled={state.available.toggleCamera === false}>
            {state.cameraOn ? <Video20Regular /> : <VideoOff20Regular />}
            <span>{state.cameraOn ? t('Kamera an') : t('Kamera aus')}</span>
          </button>
          <button className={`cw-toggle${!state.muted ? ' on' : ''}`} onClick={() => act('toggleMute')}>
            {state.muted ? <MicOff20Regular /> : <Mic20Regular />}
            <span>{state.muted ? t('Mikrofon aus') : t('Mikrofon an')}</span>
          </button>
        </div>
        <div className="cw-prejoin-actions">
          <Button appearance="secondary" onClick={() => act('cancelJoin')}>
            {t('Abbrechen')}
          </Button>
          <Button appearance="primary" size="large" disabled={state.available.join === false} onClick={() => act('join')}>
            {t('Jetzt teilnehmen')}
          </Button>
        </div>
      </div>
    </Centered>
  )
}

function gridColumns(n: number, width: number, height: number): number {
  if (n <= 1) return 1
  let best = 1
  let bestArea = 0
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const w = width / cols
    const h = height / rows
    const tileW = Math.min(w, (h * 16) / 9)
    const area = tileW * ((tileW * 9) / 16)
    if (area > bestArea) {
      bestArea = area
      best = cols
    }
  }
  return best
}

function useElementSize(): [(el: HTMLDivElement | null) => void, { width: number; height: number }] {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 1, height: 1 })
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return [setEl, size]
}

function Stage({
  state,
  streams,
  view,
  pinned,
  setPinned,
  fit
}: {
  state: CallState
  streams: BridgeStream[]
  view: 'gallery' | 'speaker'
  pinned: string | null
  setPinned: (id: string | null) => void
  fit: VideoFit
}): JSX.Element {
  const [stageRef, size] = useElementSize()
  const { self, tiles, main, strip } = stageModel(state, streams, view, pinned)

  const tileView = (tile: TileModel, small = false) => (
    <VideoTile
      key={tile.key}
      media={tile.stream?.media ?? null}
      label={tile.label}
      kind={tile.kind}
      streamId={tile.stream?.streamId}
      small={small}
      fit={fit}
      person={personFor(state, tile.label, tile.kind, tile.stream?.external)}
      muted={tile.participant?.muted}
      speaking={tile.speaking}
      handRaised={tile.participant?.handRaised}
      pinned={!!tile.stream && pinned === tile.stream.streamId}
      onPin={tile.stream ? () => setPinned(pinned === tile.stream!.streamId ? null : tile.stream!.streamId) : undefined}
    />
  )

  const selfTile = (
    <div className="cw-self">
      <VideoTile
        media={state.cameraOn ? self?.media ?? null : null}
        label="Du"
        kind="self"
        streamId={self?.streamId}
        small
        fit={fit}
        muted={state.muted}
        speaking={!!state.participants.find((p) => p.isMe)?.speaking}
        hideActions={!self}
      />
    </div>
  )

  if (main) {
    return (
      <div className="cw-stage cw-stage-focus">
        <div className="cw-focus-main">
          <VideoTile
            media={main.media}
            label={main.label}
            kind={main.kind}
            streamId={main.streamId}
            fit={fit}
            person={personFor(state, main.label, main.kind, main.external)}
            speaking={streamSpeaking(main, state.participants)}
            pinned={pinned === main.streamId}
            onPin={() => setPinned(pinned === main.streamId ? null : main.streamId)}
          />
        </div>
        {strip.length > 0 && <div className="cw-filmstrip">{strip.map((tile) => tileView(tile, true))}</div>}
        {selfTile}
      </div>
    )
  }

  if (tiles.length === 0) {
    return (
      <div className="cw-stage" ref={stageRef}>
        <Centered>
          <div className="cw-alone">
            <Avatar name={state.title || t('Besprechung')} size={96} color="colorful" />
            <h2>{state.title || t('Besprechung')}</h2>
            <p className="cw-muted">{t('Warten auf andere Teilnehmer …')}</p>
          </div>
        </Centered>
        {selfTile}
      </div>
    )
  }

  const cols = gridColumns(tiles.length, size.width, size.height)
  return (
    <div className="cw-stage" ref={stageRef}>
      <div className="cw-grid" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${Math.ceil(tiles.length / cols)}, minmax(0, 1fr))` }}>
        {tiles.map((tile) => tileView(tile))}
      </div>
      {selfTile}
    </div>
  )
}

// Personensuche im Personen-Bereich: Treffer anklicken holt die Person über Teams in den Anruf
function AddPeople({ state, onAdded }: { state: CallState; onAdded: (text: string) => void }): JSX.Element {
  const [q, setQ] = useState('')
  // Treffer gelten für genau diese Eingabe, sonst stünde beim Tippen kurz „Keine Treffer“ da
  const [result, setResult] = useState<{ q: string; people: Person[] } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (q.trim().length < 2) return
    let alive = true
    const timer = setTimeout(() => {
      api
        .searchPeople(state.accountId, q)
        .then((r) => alive && setResult({ q, people: r.filter((p) => p.type !== 'bot').slice(0, 8) }))
        .catch(() => alive && setResult({ q, people: [] }))
    }, 220)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, state.accountId])

  // Nur Treffer zur aktuellen Eingabe anklickbar, sonst riefe ein Klick beim Tippen die vorige Person an
  const found = result?.q === q ? result.people : []

  const add = async (p: Person) => {
    setBusy(p.mri)
    setError(null)
    try {
      const res = await api.addCallParticipant({ mri: p.mri, displayName: p.displayName, email: p.email, upn: p.upn })
      if (res.ok) onAdded(t('{name} wird in den Anruf eingeladen.', { name: p.displayName }))
      else setError(res.error ?? t('Die Person konnte nicht hinzugefügt werden.'))
    } catch {
      setError(t('Die Person konnte nicht hinzugefügt werden.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="cw-add">
      <Input
        autoFocus
        contentBefore={<Search20Regular />}
        placeholder={t('Name oder E-Mail-Adresse')}
        value={q}
        disabled={!!busy}
        onChange={(_e, d) => setQ(d.value)}
        style={{ width: '100%' }}
      />
      {error && <p className="cw-add-error">{error}</p>}
      {found.map((p) => (
        <button key={p.mri} className="cw-person" disabled={!!busy} onClick={() => void add(p)} title={t('In den Anruf holen')}>
          <PersonAvatar mri={p.mri} name={p.displayName} size={32} accountId={state.accountId} showPresence={false} />
          <span className="cw-person-name">
            {p.displayName}
            {p.jobTitle && <span className="cw-person-sub">{p.jobTitle}</span>}
          </span>
          {busy === p.mri && <Spinner size="tiny" />}
        </button>
      ))}
      {result?.q === q && q.trim().length >= 2 && !found.length && <p className="cw-muted">{t('Niemand gefunden.')}</p>}
    </div>
  )
}

// Live-Transkript: was schon da ist, dann jede Änderung. Eine leere Liste heißt: neuer Anruf.
// Zwei getrennte Quellen: Teams (Aufnahme-Bot, alle sehen es) und die Mitschrift auf dem Mac (nur hier).
type TranscriptSource = 'teams' | 'mac'

const TRANSCRIPT_SOURCES = {
  teams: { load: () => api.getCallTranscript(), event: 'call-transcript', merge: mergeTranscript },
  mac: { load: () => api.getCallNotesTranscript(), event: 'call-notes-transcript', merge: mergeNotesTranscript }
} as const

function useTranscript(source: TranscriptSource): TranscriptEntry[] {
  const [entries, setEntries] = useState<TranscriptEntry[]>([])
  useEffect(() => {
    const { load, event, merge } = TRANSCRIPT_SOURCES[source]
    // Anderer Reiter: nichts von der vorigen Quelle mitnehmen
    setEntries([])
    let alive = true
    void load().then((list) => alive && setEntries((cur) => merge(list, cur)))
    const off = onEvent(event, (changed) => setEntries((cur) => (changed.length ? merge(cur, changed) : [])))
    return () => {
      alive = false
      off()
    }
  }, [source])
  return entries
}

// Steuerung über der Liste: Teams-Transkription starten und beenden
function TeamsTranscriptActions({ state }: { state: CallState }): JSX.Element {
  const pending = state.transcriptPending
  return (
    <div className="cw-transcript-actions">
      {pending ? (
        <Spinner size="tiny" labelPosition="after" label={pending === 'start' ? t('Transkription wird gestartet …') : t('Transkription wird beendet …')} />
      ) : state.transcribing ? (
        <Button size="small" appearance="secondary" disabled={!state.available.stopTranscript} onClick={() => act('stopTranscript')}>
          {t('Transkription beenden')}
        </Button>
      ) : (
        <Button size="small" appearance="primary" disabled={!state.available.startTranscript} onClick={() => act('startTranscript')}>
          {t('Transkription starten')}
        </Button>
      )}
    </div>
  )
}

// Gründe, aus denen auch die Mitschrift nach dem Anruf scheitert: dann dieser Grund. Sonst (Absturz,
// Zeitüberschreitung) fehlt nur der Text im Anruf.
const LIVE_FAILS_LATER = new Set(['unsupported', 'speech-unavailable', 'locale-unsupported'])

// Mitschrift auf dem Mac starten und beenden, dazu der Zustand der Spracherkennung im Anruf
function MacTranscriptActions({ state }: { state: CallState }): JSX.Element {
  const live = state.notesLive
  const loading = state.notes && (live?.state === 'starting' || live?.state === 'download')
  return (
    <div className="cw-transcript-actions">
      {state.notes ? (
        <Button size="small" appearance="secondary" disabled={!state.available.stopNotes} onClick={() => act('stopNotes')}>
          {t('Mitschrift beenden')}
        </Button>
      ) : (
        <Button size="small" appearance="primary" disabled={!state.available.startNotes} onClick={() => act('startNotes')}>
          {t('Auf dem Mac mitschreiben')}
        </Button>
      )}
      {loading && (
        <Spinner
          className="cw-transcript-status"
          size="tiny"
          labelPosition="after"
          label={live?.state === 'download' ? t('macOS lädt das Sprachmodell …') : t('Spracherkennung startet …')}
        />
      )}
      {live?.state === 'failed' && (
        <p className="cw-transcript-status cw-transcript-error">
          {LIVE_FAILS_LATER.has(live.error ?? '') ? t(callNoteError(live.error)) : t('Der Text im Anruf ist ausgefallen. Die Aufnahme läuft weiter, die Mitschrift kommt nach dem Anruf.')}
        </p>
      )}
    </div>
  )
}

function TranscriptPanel({
  state,
  source,
  onSource,
  onClose,
  onNotice
}: {
  state: CallState
  source: TranscriptSource
  onSource: (s: TranscriptSource) => void
  onClose: () => void
  onNotice: (text: string) => void
}): JSX.Element {
  const body = useRef<HTMLDivElement>(null)
  // Unten bleiben, solange man nicht selbst nach oben gescrollt hat
  const atBottom = useRef(true)
  const entries = useTranscript(source)
  // Die Mitschrift auf dem Mac gibt es nur mit dem Experiment
  const mac = state.notes !== undefined

  useLayoutEffect(() => {
    const el = body.current
    if (el && atBottom.current) el.scrollTop = el.scrollHeight
  }, [entries])

  useLayoutEffect(() => {
    atBottom.current = true
  }, [source])

  let empty: string
  if (source === 'mac')
    empty = state.notes
      ? t('Plenum schreibt auf diesem Mac mit. Sobald jemand spricht, erscheint der Text hier. Die anderen sehen davon nichts.')
      : t('Plenum schreibt den Anruf auf diesem Mac mit, ohne dass die anderen es sehen. Nach dem Anruf fasst Apple Intelligence ihn zusammen.')
  else
    empty = state.transcribing
      ? t('Die Transkription läuft. Sobald jemand spricht, erscheint der Text hier.')
      : t('Teams schreibt mit, wer was sagt. Alle Teilnehmer sehen, dass transkribiert wird, und Teams legt das Transkript nach dem Meeting im Besprechungschat ab.')

  let last: string | undefined
  return (
    <aside className="cw-panel">
      <div className="cw-panel-head">
        <h2>{t('Transkript')}</h2>
        {entries.length > 0 && (
          <Tooltip content={t('Transkript kopieren')} relationship="label">
            <button className="cw-icon-btn" onClick={() => void navigator.clipboard.writeText(transcriptText(entries, clock)).then(() => onNotice(t('Transkript kopiert.')))}>
              <Copy20Regular />
            </button>
          </Tooltip>
        )}
        <button className="cw-icon-btn" onClick={onClose} aria-label={t('Schließen')}>
          <Dismiss20Regular />
        </button>
      </div>
      {mac && (
        <div className="cw-seg" role="tablist" aria-label={t('Transkript')}>
          {(['teams', 'mac'] as const).map((s) => (
            <button key={s} role="tab" aria-selected={source === s} className={source === s ? 'active' : undefined} onClick={() => onSource(s)}>
              {s === 'teams' ? 'Teams' : t('Auf dem Mac')}
              {(s === 'teams' ? state.transcribing : state.notes) && <span className="cw-seg-dot" aria-hidden />}
            </button>
          ))}
        </div>
      )}
      {source === 'mac' && mac ? <MacTranscriptActions state={state} /> : <TeamsTranscriptActions state={state} />}
      <div
        className="cw-panel-body cw-transcript"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        {entries.length === 0 && <p className="cw-muted">{empty}</p>}
        {entries.map((e) => {
          if (e.event) {
            last = undefined
            return (
              <div key={e.id} className="cw-transcript-event">
                {e.text}
              </div>
            )
          }
          const head = e.speaker !== last
          last = e.speaker
          return (
            <div key={e.id} className={`cw-transcript-line${head ? ' head' : ''}`}>
              {head && (
                <div className="cw-transcript-who">
                  <b>{e.speaker ?? t('Unbekannt')}</b>
                  {e.at && <span>{clock(e.at)}</span>}
                </div>
              )}
              {/* Vorläufig: Speech kann den Text noch ändern */}
              <div className={e.volatile ? 'cw-transcript-volatile' : undefined}>{e.text}</div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function PeoplePanel({ state, onClose, onNotice }: { state: CallState; onClose: () => void; onNotice: (text: string) => void }): JSX.Element {
  const list = [...state.participants].sort((a, b) => Number(!!b.handRaised) - Number(!!a.handRaised) || compareText(a.name, b.name))
  const lobby = state.lobby ?? []
  const [adding, setAdding] = useState(false)
  const canAdd = state.phase === 'in-call'
  const canAdmit = !!state.available.admit
  const canMute = !!state.available.muteParticipant
  return (
    <aside className="cw-panel">
      <div className="cw-panel-head">
        <h2>{t('Personen ({n})', { n: list.length })}</h2>
        <Tooltip content={t('Personen hinzufügen')} relationship="label">
          <button className={`cw-icon-btn${adding ? ' active' : ''}`} disabled={!canAdd} onClick={() => setAdding((v) => !v)}>
            <PersonAdd20Regular />
          </button>
        </Tooltip>
        <button className="cw-icon-btn" onClick={onClose} aria-label={t('Schließen')}>
          <Dismiss20Regular />
        </button>
      </div>
      <div className="cw-panel-body">
        {adding && canAdd && (
          <AddPeople
            state={state}
            onAdded={(text) => {
              setAdding(false)
              onNotice(text)
            }}
          />
        )}
        {lobby.length > 0 && (
          <section className="cw-lobby">
            <div className="cw-section-head">
              <span>{t('Im Wartebereich ({n})', { n: lobby.length })}</span>
              {canAdmit && lobby.length > 1 && (
                <Button size="small" appearance="subtle" onClick={() => act('admit', 'all')}>
                  {t('Alle einlassen')}
                </Button>
              )}
            </div>
            {lobby.map((p) => (
              <div key={p.id} className="cw-person">
                <Avatar name={p.name} size={32} color="colorful" />
                <span className="cw-person-name">{p.name}</span>
                {canAdmit && (
                  <Button size="small" appearance="primary" onClick={() => act('admit', p.id)}>
                    {t('Einlassen')}
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}
        {canMute && list.some((p) => !p.isMe && !p.muted) && (
          <div className="cw-section-head">
            <span>{t('In der Besprechung')}</span>
            <Button size="small" appearance="subtle" onClick={() => act('muteParticipant', 'all')}>
              {t('Alle stummschalten')}
            </Button>
          </div>
        )}
        {list.length === 0 && <p className="cw-muted">{t('Die Teilnehmerliste ist noch nicht verfügbar.')}</p>}
        {list.map((p) => {
          const row = (
            <>
              <span className={`cw-person-avatar${p.speaking ? ' speaking' : ''}`}>
                <Avatar name={p.name} size={32} color="colorful" />
              </span>
              <span className="cw-person-name">{p.isMe ? t('{name} (du)', { name: p.name }) : p.name}</span>
              {p.external && <span className="cw-person-tag">{t('Extern')}</span>}
              {p.handRaised && <HandRight16Filled className="cw-hand" />}
              {p.muted && <MicOff16Filled className="cw-muted" />}
            </>
          )
          // Die Personensuche findet das eigene Konto nicht, daher keine Karte für sich selbst
          if (p.isMe) return <div key={p.id} className="cw-person">{row}</div>
          return (
            <div key={p.id} className="cw-person-row">
              <PersonPopover accountId={state.accountId} name={p.name} external={p.external} positioning="before-top">
                <button className="cw-person" title={t('Profil anzeigen')}>
                  {row}
                </button>
              </PersonPopover>
              {canMute && !p.muted && (
                <Tooltip content={t('Stummschalten')} relationship="label">
                  <button className="cw-icon-btn cw-person-action" onClick={() => act('muteParticipant', p.id)}>
                    <Mic16Regular />
                  </button>
                </Tooltip>
              )}
            </div>
          )
        })}
      </div>
    </aside>
  )
}

// Wie Teams: Solange jemand im Wartebereich wartet, bleibt ein Hinweis mit Einlassen stehen, auch beim Teilen.
// Schließen blendet ihn aus, bis sich der Wartebereich ändert.
function LobbyBanner({ lobby, onShow, onDismiss }: { lobby: { id: string; name: string }[]; onShow: () => void; onDismiss: () => void }): JSX.Element {
  const one = lobby.length === 1
  return (
    <div className="cw-share-banner cw-lobby-banner" role="alert">
      <People20Regular />
      <span>{one ? t('{name} wartet im Wartebereich.', { name: lobby[0].name }) : t('{n} Personen warten im Wartebereich.', { n: lobby.length })}</span>
      <Button size="small" appearance="subtle" onClick={onShow}>
        {t('Wartebereich anzeigen')}
      </Button>
      <Button size="small" appearance="primary" onClick={() => act('admit', one ? lobby[0].id : 'all')}>
        {one ? t('Einlassen') : t('Alle einlassen')}
      </Button>
      <button className="cw-icon-btn" onClick={onDismiss} aria-label={t('Schließen')}>
        <Dismiss20Regular />
      </button>
    </div>
  )
}

function CompactView({ state, streams, fit }: { state: CallState | null; streams: BridgeStream[]; fit: VideoFit }): JSX.Element {
  const main = compactMain(streams)
  const now = useNow(!!state?.startedAt)
  // Ohne Video zeigt die Kompaktansicht, wer gerade spricht
  const talker = state?.participants.find((p) => !p.isMe && p.speaking)
  return (
    <div className="cw-compact">
      {main ? (
        <VideoTile media={main.media} label={main.label} kind={main.kind} fit={fit} speaking={!!state && streamSpeaking(main, state.participants)} hideActions />
      ) : (
        <div className="cw-compact-empty">
          <span className={`cw-person-avatar${talker ? ' speaking' : ''}`}>
            <Avatar name={talker?.name ?? (state?.title || t('Besprechung'))} size={56} color="colorful" />
          </span>
        </div>
      )}
      <div className="cw-compact-top">
        <span className="cw-compact-title">{state?.title || t('Besprechung')}</span>
        {state?.startedAt ? <span className="cw-timer">{duration(Math.max(0, (now - state.startedAt) / 1000))}</span> : null}
      </div>
      {state?.available.admit && state.phase === 'in-call' && !!state.lobby?.length && (
        <div className="cw-compact-lobby">
          <span>{t('Im Wartebereich ({n})', { n: state.lobby.length })}</span>
          <Button size="small" appearance="primary" onClick={() => act('admit', state.lobby!.length === 1 ? state.lobby![0].id : 'all')}>
            {state.lobby.length === 1 ? t('Einlassen') : t('Alle einlassen')}
          </Button>
        </div>
      )}
      <div className="cw-compact-controls">
        <button className={`cw-round${state?.muted ? ' off' : ''}`} onClick={() => act('toggleMute')} aria-label={t('Mikrofon##Anruf')}>
          {state?.muted ? <MicOff20Regular /> : <Mic20Regular />}
        </button>
        <button className={`cw-round${state?.cameraOn ? '' : ' off'}`} onClick={() => act('toggleCamera')} aria-label={t('Kamera')}>
          {state?.cameraOn ? <Video20Regular /> : <VideoOff20Regular />}
        </button>
        <button className={`cw-round${state?.soundMuted ? ' off' : ''}`} onClick={() => state && void api.setCallSound({ muted: !state.soundMuted })} aria-label={t('Ton##Anruf')}>
          {state?.soundMuted ? <SpeakerMute20Regular /> : <Speaker220Regular />}
        </button>
        <button className="cw-round danger" onClick={() => act('hangup')} aria-label={t('Verlassen')}>
          <CallEnd20Filled />
        </button>
        <button className="cw-round" onClick={() => void api.setCallCompact(false)} aria-label={t('Vergrößern')}>
          <ArrowMaximize20Regular />
        </button>
      </div>
    </div>
  )
}

export default function CallApp(): JSX.Element {
  const state = useCallState()
  const { streams, setActive } = useBridge('all')
  const [compact, setCompact] = useState(false)
  const [view, setView] = useState<'gallery' | 'speaker'>('gallery')
  const [pinned, setPinned] = useState<string | null>(null)
  const [showPeople, setShowPeople] = useState(false)
  const [showTranscript, setShowTranscript] = useState(false)
  // Gewählter Reiter im Transkript. Ohne Wahl: die Mitschrift auf dem Mac, wenn nur sie läuft.
  const [transcriptSource, setTranscriptSource] = useState<TranscriptSource | null>(null)
  const shownSource: TranscriptSource = state?.notes === undefined ? 'teams' : (transcriptSource ?? (state.notes && !state.transcribing ? 'mac' : 'teams'))
  const [sources, setSources] = useState<DisplaySource[] | 'loading' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fit, setFit] = useVideoFit()
  const now = useNow(!!state?.startedAt)

  const shown = shownStreams(state, streams, view, pinned, compact)
  const shownKey = shown.slice().sort().join('|')
  useEffect(() => {
    setActive(shownKey ? shownKey.split('|') : [])
  }, [shownKey, setActive])

  useEffect(() => {
    const offCompact = (window.teams.on as unknown as (e: string, cb: (p: unknown) => void) => () => void)('call-compact', (p) => setCompact(!!p))
    // Die Liste gehört zur Ladeanzeige davor. Nach "Abbrechen" kommt sie nicht mehr an.
    const offSources = onEvent('display-sources', (list) => setSources((cur) => (cur === 'loading' ? list : cur)))
    const offLoading = onEvent('display-sources-loading', () => setSources('loading'))
    const offNotice = onEvent('call-notice', (text) => setNotice(text))
    return () => {
      offCompact()
      offSources()
      offLoading()
      offNotice()
    }
  }, [])

  const lobby = state?.lobby
  const canAdmit = !!state?.available.admit
  // Geschlossener Hinweis auf den Wartebereich: wer gerade wartet. Ändert sich das, erscheint er wieder.
  const lobbyKey = (lobby ?? []).map((p) => p.id).sort().join('|')
  const [dismissedLobby, setDismissedLobby] = useState('')
  useEffect(() => {
    if (lobbyKey !== dismissedLobby) setDismissedLobby('')
  }, [lobbyKey, dismissedLobby])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    document.title = state?.title ? t('{title} | Besprechung', { title: state.title }) : t('Besprechung')
  }, [state?.title])

  // Angeheftete Streams, die verschwinden, wieder lösen
  useEffect(() => {
    if (pinned && !streams.some((s) => s.streamId === pinned)) setPinned(null)
  }, [pinned, streams])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!mod(e) || !e.shiftKey) return
      const k = e.key.toLowerCase()
      if (k === 'm') act('toggleMute')
      else if (k === 'o') act('toggleCamera')
      else if (k === 'h') act('hangup')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pickSource = useCallback((id: string | null) => {
    setSources(null)
    void api.pickDisplaySource(id)
  }, [])

  if (compact) return <CompactView state={state} streams={streams} fit={fit} />

  const can = (a: CallAction): boolean => !!state && state.available?.[a] !== false
  const inCall = state?.phase === 'in-call'
  const ownShare = state?.sharing

  let body: JSX.Element
  if (state?.phase === 'connecting' && state.error) {
    body = (
      <Centered>
        <div className="cw-alone">
          <h2>{state.error}</h2>
          <Button appearance="secondary" onClick={() => act('hangup')}>
            {t('Schließen')}
          </Button>
        </div>
      </Centered>
    )
  } else if (!state || state.phase === 'connecting' || state.phase === 'idle') {
    body = (
      <Centered>
        <Spinner size="large" label={state?.title || t('Verbindung wird hergestellt …')} labelPosition="below" />
      </Centered>
    )
  } else if (state.phase === 'prejoin') {
    body = <Prejoin state={state} self={streams.find((s) => s.kind === 'self')} />
  } else if (state.phase === 'lobby') {
    body = (
      <Centered>
        <div className="cw-alone">
          <Spinner size="large" />
          <h2>{t('Du wartest im Wartebereich …')}</h2>
          <p className="cw-muted">{t('Jemand in der Besprechung lässt dich gleich herein.')}</p>
        </div>
      </Centered>
    )
  } else if (state.phase === 'ended') {
    body = (
      <Centered>
        <div className="cw-alone">
          <h2>{state.endText || t('Anruf beendet')}</h2>
        </div>
      </Centered>
    )
  } else {
    body = <Stage state={state} streams={streams} view={view} pinned={pinned} setPinned={setPinned} fit={fit} />
  }

  return (
    <div className="cw-root">
      <header className="cw-bar">
        <div className="cw-bar-title">
          <span className="cw-title-text">{state?.title || t('Besprechung')}</span>
          {state?.startedAt ? <span className="cw-timer">{duration(Math.max(0, (now - state.startedAt) / 1000))}</span> : null}
          {(state?.recording || state?.transcribing) && (
            <Tooltip content={state.recording ? t('Dieser Anruf wird aufgezeichnet.') : t('Dieser Anruf wird transkribiert.')} relationship="label">
              <span className="cw-rec">
                <Record16Filled />
                {state.recording ? t('Aufnahme') : t('Transkription')}
              </span>
            </Tooltip>
          )}
          {state?.notes && (
            <Tooltip content={t('Plenum schreibt diesen Anruf auf diesem Mac mit. Die anderen sehen davon nichts.')} relationship="description">
              {/* Öffnet den Text der Mitschrift */}
              <button
                className="cw-rec cw-notes"
                disabled={!inCall}
                onClick={() => {
                  setShowPeople(false)
                  setTranscriptSource('mac')
                  setShowTranscript(true)
                }}
              >
                <NotepadPerson16Regular />
                {t('Mitschrift')}
              </button>
            </Tooltip>
          )}
        </div>
        <div className="cw-bar-group">
          <BarButton icon={<Chat24Regular />} label={t('Chat')} disabled={!state?.conversationId} onClick={() => void api.openCallChat()} />
          <BarButton
            icon={<People24Regular />}
            label={t('Personen')}
            active={showPeople}
            badge={(state?.participants.length ?? 0) + (canAdmit ? (lobby?.length ?? 0) : 0) || undefined}
            disabled={!state}
            onClick={() => {
              setShowTranscript(false)
              setShowPeople((v) => !v)
            }}
          />
          <BarButton
            icon={state?.handRaised ? <HandRight24Filled /> : <HandRight24Regular />}
            label={state?.handRaised ? t('Hand senken') : t('Hand heben')}
            active={state?.handRaised}
            disabled={!inCall || !can('raiseHand')}
            onClick={() => act('raiseHand')}
          />
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              <BarButton icon={<Emoji24Regular />} label={t('Reagieren')} disabled={!inCall || !can('react')} />
            </MenuTrigger>
            <MenuPopover>
              <div className="cw-reactions">
                {REACTIONS.map((r) => (
                  <Tooltip key={r.emoji} content={t(r.label)} relationship="label">
                    <button className="cw-reaction" onClick={() => act('react', r.name)}>
                      {r.emoji}
                    </button>
                  </Tooltip>
                ))}
              </div>
            </MenuPopover>
          </Menu>
          <Menu
            positioning="below-end"
            checkedValues={{ view: [view], fit: [fit] }}
            onCheckedValueChange={(_e, d) => {
              const v = d.checkedItems[0]
              if (d.name === 'view' && (v === 'gallery' || v === 'speaker')) setView(v)
              if (d.name === 'fit' && (v === 'contain' || v === 'cover')) setFit(v)
            }}
          >
            <MenuTrigger disableButtonEnhancement>
              <BarButton icon={view === 'gallery' ? <Grid24Regular /> : <PersonBoard24Regular />} label={t('Ansicht')} disabled={!inCall} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuGroup>
                  <MenuGroupHeader>{t('Anordnung')}</MenuGroupHeader>
                  <MenuItemRadio name="view" value="gallery" icon={<Grid24Regular />}>
                    {t('Galerie')}
                  </MenuItemRadio>
                  <MenuItemRadio name="view" value="speaker" icon={<PersonBoard24Regular />}>
                    {t('Sprecher')}
                  </MenuItemRadio>
                </MenuGroup>
                <MenuDivider />
                <MenuGroup>
                  <MenuGroupHeader>{t('Videobild')}</MenuGroupHeader>
                  <MenuItemRadio name="fit" value="contain" icon={<ScaleFit24Regular />}>
                    {t('Ganzes Bild zeigen')}
                  </MenuItemRadio>
                  <MenuItemRadio name="fit" value="cover" icon={<ScaleFill24Regular />}>
                    {t('Kachel füllen')}
                  </MenuItemRadio>
                </MenuGroup>
              </MenuList>
            </MenuPopover>
          </Menu>
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              <BarButton icon={<MoreHorizontal24Regular />} label={t('Mehr')} />
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                {/* Im Menü wie bei Teams: Ein eigener Knopf ließe in der üblichen Fensterbreite keinen Platz für den Titel */}
                <MenuItem
                  icon={<ClosedCaption24Regular />}
                  disabled={!inCall}
                  onClick={() => {
                    setShowPeople(false)
                    setShowTranscript((v) => !v)
                  }}
                >
                  {showTranscript ? t('Transkript ausblenden') : t('Transkript anzeigen')}
                </MenuItem>
                {state?.notes !== undefined && (
                  <MenuItem
                    icon={<NotepadPerson24Regular />}
                    disabled={state.notes ? !can('stopNotes') : !can('startNotes')}
                    onClick={() => act(state.notes ? 'stopNotes' : 'startNotes')}
                  >
                    {state.notes ? t('Mitschrift beenden') : t('Auf dem Mac mitschreiben')}
                  </MenuItem>
                )}
                <MenuItem icon={<ArrowMinimize24Regular />} onClick={() => void api.setCallCompact(true)}>
                  {t('Kompaktansicht')}
                </MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
        <div className="cw-bar-sep" />
        <div className="cw-bar-group">
          <BarButton
            icon={state?.cameraOn ? <Video24Regular /> : <VideoOff24Regular />}
            label={t('Kamera')}
            className={state?.cameraOn ? '' : 'off'}
            disabled={!state || !can('toggleCamera')}
            onClick={() => act('toggleCamera')}
          />
          <DeviceChevron kind="video" disabled={!state || state.phase === 'connecting'} />
          <BarButton
            icon={state?.muted ? <MicOff24Regular /> : <Mic24Regular />}
            label={t('Mikrofon##Anruf')}
            className={state?.muted ? 'off' : ''}
            disabled={!state}
            onClick={() => act('toggleMute')}
          />
          <DeviceChevron kind="mic" disabled={!state || state.phase === 'connecting'} />
          <BarButton
            icon={state?.soundMuted ? <SpeakerMute24Regular /> : <Speaker224Regular />}
            label={t('Ton##Anruf')}
            className={state?.soundMuted ? 'off' : ''}
            disabled={!state}
            onClick={() => state && void api.setCallSound({ muted: !state.soundMuted })}
          />
          <DeviceChevron kind="speaker" volume={state?.volume} disabled={!state || state.phase === 'connecting'} />
          <BarButton
            icon={ownShare ? <ShareScreenStop24Regular /> : <ShareScreenStart24Regular />}
            label={ownShare ? t('Beenden##Freigabe') : t('Teilen')}
            active={ownShare}
            disabled={!inCall || (ownShare ? !can('stopShare') : !can('share'))}
            onClick={() => act(ownShare ? 'stopShare' : 'share')}
          />
        </div>
        <button className="cw-leave" onClick={() => act('hangup')} disabled={state?.phase === 'prejoin'}>
          <CallEnd24Filled />
          <span>{t('Verlassen')}</span>
        </button>
      </header>
      {state?.consent && (
        <div className="cw-share-banner cw-consent" role="alertdialog" aria-label={t('Zustimmung zur Aufzeichnung')}>
          <Record16Filled />
          <span>
            {state.consent === 'denied'
              ? t('Du hast der Aufzeichnung nicht zugestimmt. Mikrofon und Kamera bleiben aus.')
              : t('Diese Besprechung wird aufgezeichnet oder transkribiert. Stimmst du zu, dass dein Audio und Video verwendet werden? Bis dahin bleiben Mikrofon und Kamera aus.')}
          </span>
          {state.consent === 'needed' && (
            <Button size="small" appearance="subtle" onClick={() => act('consent', 'no')}>
              {t('Ablehnen')}
            </Button>
          )}
          <Button size="small" appearance="primary" onClick={() => act('consent', 'yes')}>
            {t('Zustimmen')}
          </Button>
        </div>
      )}
      {canAdmit && inCall && !!lobby?.length && lobbyKey !== dismissedLobby && (
        <LobbyBanner
          lobby={lobby}
          onDismiss={() => setDismissedLobby(lobbyKey)}
          onShow={() => {
            setShowTranscript(false)
            setShowPeople(true)
          }}
        />
      )}
      {notice && !ownShare && (
        <div className="cw-share-banner" role="status">
          <span>{notice}</span>
          <Button size="small" appearance="subtle" onClick={() => setNotice(null)}>
            OK
          </Button>
        </div>
      )}
      {ownShare && inCall && (
        <div className="cw-share-banner">
          <ShareScreenStart24Regular />
          <span>{t('Du gibst deinen Bildschirm frei.')}</span>
          <Button size="small" appearance="primary" onClick={() => act('stopShare')}>
            {t('Freigabe beenden')}
          </Button>
        </div>
      )}
      <main className="cw-main">
        {body}
        {showPeople && state && <PeoplePanel state={state} onClose={() => setShowPeople(false)} onNotice={setNotice} />}
        {showTranscript && state && inCall && (
          <TranscriptPanel state={state} source={shownSource} onSource={setTranscriptSource} onClose={() => setShowTranscript(false)} onNotice={setNotice} />
        )}
      </main>
      {sources && <ScreenPicker key={sources === 'loading' ? 'loading' : 'list'} sources={sources} onDone={pickSource} />}
    </div>
  )
}
