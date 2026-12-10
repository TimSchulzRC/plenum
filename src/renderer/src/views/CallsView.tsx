import { Avatar, Input, Spinner, Tooltip } from '@fluentui/react-components'
import {
  Call20Regular,
  Video20Regular,
  CallInbound16Regular,
  CallOutbound16Regular,
  CallMissed16Regular,
  CalendarLtr16Regular,
  CalendarLtr20Regular,
  NotepadPerson16Regular,
  NotepadPerson20Regular,
  People16Regular,
  People20Regular,
  Search20Regular
} from '@fluentui/react-icons'
import { useEffect, useMemo, useState } from 'react'
import { mergeByTime, type FromAccount } from '@shared/accounts'
import { withNotes, type CallRowItem } from '@shared/call-notes'
import type { CallLogEntry, CallNoteInfo, Person } from '@shared/types'
import { t, uses12Hours } from '@shared/i18n'
import { api, onEvent } from '../api'
import { useStore } from '../store'
import { CallNoteDialog, noteKindLabel, noteStatusLabel } from '../components/CallNoteDialog'
import { AccountGroups, AccountTag, GroupToggle, NotLoaded, useAccounts, useGrouped } from '../components/AccountGroups'
import { PersonAvatar } from '../components/Avatars'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { ipcErrorText } from '../lib/calendar'
import { callLength, clock, dayLabel, sameDay } from '../lib/format'

type Loaded = { items?: CallLogEntry[]; error?: string }
type Entry = FromAccount<CallRowItem>

const call = (accountId: string, mri: string, video: boolean) => void api.startCall(accountId, { mris: [mri] }, video)

// Mitschriften auf dem Mac, nur mit dem Experiment callNotesLab
function useCallNotes(): CallNoteInfo[] {
  const lab = useStore((s) => !!s.settings?.callNotesLab)
  const [notes, setNotes] = useState<CallNoteInfo[]>([])
  useEffect(() => {
    if (!lab) return setNotes([])
    let alive = true
    void api
      .listCallNotes()
      .then((list) => alive && setNotes(list))
      .catch(() => undefined)
    const off = onEvent('call-notes', (list) => alive && setNotes(list))
    return () => {
      alive = false
      off()
    }
  }, [lab])
  return notes
}

// Anrufverlauf aller Konten und Gastmandanten, neueste zuerst. Zurückrufen geht über das Konto des
// Eintrags. Die Personensuche fragt alle verbundenen Konten, jeder Treffer ruft über sein Konto an.
export function CallsView(): JSX.Element {
  const { accounts, multi, color, byId } = useAccounts()
  const grouped = useGrouped('groupCallsByAccount')
  const [lists, setLists] = useState<Record<string, Loaded>>({})
  const [q, setQ] = useState('')
  const [people, setPeople] = useState<FromAccount<Person>[]>([])
  const notes = useCallNotes()
  const [openNote, setOpenNote] = useState<string | null>(null)
  const readyKey = accounts
    .filter((a) => a.status === 'ready')
    .map((a) => a.id)
    .join(',')
  // Teams führt einen Anruf erst einige Sekunden nach dem Auflegen im Verlauf: 5 und 20 s danach neu laden, auch wenn
  // die Seite erst nach dem Auflegen aufging. Seine Mitschrift rückt dann an ihn.
  const endedAt = useStore((s) => s.callEndedAt)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!endedAt) return
    const timers = [5_000, 20_000]
      .map((after) => endedAt + after - Date.now())
      .filter((ms) => ms > 0)
      .map((ms) => setTimeout(() => setReload((x) => x + 1), ms))
    return () => timers.forEach(clearTimeout)
  }, [endedAt])

  useEffect(() => {
    let alive = true
    for (const id of readyKey.split(',').filter(Boolean)) {
      api
        .getCallHistory(id)
        .then((items) => alive && setLists((l) => ({ ...l, [id]: { items } })))
        .catch((e: unknown) => alive && setLists((l) => ({ ...l, [id]: { ...l[id], error: ipcErrorText(e) } })))
    }
    return () => {
      alive = false
    }
  }, [readyKey, reload])

  useEffect(() => {
    const ids = readyKey.split(',').filter(Boolean)
    if (q.trim().length < 2 || !ids.length) return setPeople([])
    let alive = true
    const timer = setTimeout(
      () =>
        void Promise.all(
          ids.map((id) =>
            api
              .searchPeople(id, q)
              .then((r) => r.map((item) => ({ accountId: id, item })))
              .catch(() => [] as FromAccount<Person>[])
          )
        ).then((r) => alive && setPeople(r.flat())),
      220
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, readyKey])

  // Verlauf aus Teams, dazu die Mitschriften: an ihrem Anruf oder als eigene Zeile (Besprechungen). Mitschriften
  // entfernter Konten bleiben stehen, bis man sie löscht.
  const entries = useMemo(() => {
    const removed = [...new Set(notes.map((n) => n.accountId))].filter((id) => !accounts.some((a) => a.id === id))
    return mergeByTime([
      ...accounts.map((a) => ({ accountId: a.id, items: withNotes(lists[a.id]?.items ?? [], notes.filter((n) => n.accountId === a.id)) })),
      ...removed.map((id) => ({ accountId: id, items: withNotes([], notes.filter((n) => n.accountId === id)) }))
    ])
  }, [accounts, lists, notes])
  const tagFor = (accountId: string) =>
    byId(accountId) ? (
      <AccountTag account={byId(accountId)} color={color(accountId)} />
    ) : (
      <span className="acct-tag">
        <span className="acct-tag-name">{t('Entferntes Konto')}</span>
      </span>
    )
  const removedEntries = entries.filter((e) => !byId(e.accountId))
  const loading = !!readyKey && !accounts.some((a) => lists[a.id]?.items || lists[a.id]?.error)
  // Konten ohne aktuelle Liste: noch nicht verbunden oder Abruf gescheitert (die alte Liste bleibt dann stehen)
  const missing = accounts.filter((a) => lists[a.id]?.error || (!lists[a.id]?.items && a.status !== 'ready'))

  return (
    <>
      <div className="list-pane">
        <div className="list-header">
          <h1>{t('Anrufe')}</h1>
        </div>
        <div style={{ padding: '0 16px 8px' }}>
          <Input contentBefore={<Search20Regular />} placeholder={t('Name eingeben')} value={q} onChange={(_e, d) => setQ(d.value)} style={{ width: '100%' }} />
        </div>
        <div className="list-scroll">
          {people.map(({ accountId, item: p }) => (
            <div key={`${accountId}|${p.mri}`} className="person-row">
              <PersonAvatar mri={p.mri} name={p.displayName} size={32} accountId={accountId} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="p-name">{p.displayName}</div>
                <div className="p-sub">
                  {multi && tagFor(accountId)}
                  {multi && p.jobTitle && <span className="a-sep">·</span>}
                  {p.jobTitle}
                </div>
              </div>
              <Tooltip content={t('Videoanruf')} relationship="label">
                <button className="icon-btn" onClick={() => call(accountId, p.mri, true)}>
                  <Video20Regular />
                </button>
              </Tooltip>
              <Tooltip content={t('Audioanruf')} relationship="label">
                <button className="icon-btn" onClick={() => call(accountId, p.mri, false)}>
                  <Call20Regular />
                </button>
              </Tooltip>
            </div>
          ))}
          {q.trim().length < 2 && <div style={{ padding: '8px 12px', color: 'var(--fg-3)', fontSize: 13 }}>{t('Suche eine Person, um sie anzurufen.')}</div>}
        </div>
        <PaneResizer column={COLUMNS.list} />
      </div>
      <div className="main-pane">
        <div className="pane-header">
          <div className="title grow">{t('Verlauf')}</div>
          <GroupToggle setting="groupCallsByAccount" />
        </div>
        <div className={`calls-scroll ${grouped ? 'multi' : ''} ${uses12Hours() ? 'h12' : ''}`}>
          {grouped ? (
            <>
              <AccountGroups accounts={accounts} storageKey="calls.closed">
                {(a) => {
                  const l = lists[a.id]
                  const items = entries.filter((e) => e.accountId === a.id)
                  return (
                    <>
                      {l?.error && <div className="group-note">{t('Anrufverlauf nicht verfügbar: {error}', { error: l.error })}</div>}
                      <CallList entries={items} onNote={setOpenNote} />
                      {!l?.error && !items.length && a.status === 'ready' && <div className="group-note">{l ? t('Noch keine Anrufe.') : t('Wird geladen …')}</div>}
                    </>
                  )
                }}
              </AccountGroups>
              {removedEntries.length > 0 && (
                <>
                  <div className="call-removed">{t('Entfernte Konten')}</div>
                  <CallList entries={removedEntries} onNote={setOpenNote} />
                </>
              )}
            </>
          ) : (
            <>
              {missing.length > 0 && !loading && <NotLoaded accounts={missing} lists={lists} what={t('Anrufverlauf nicht verfügbar')} />}
              {loading && (
                <div style={{ padding: 40, display: 'flex', justifyContent: 'center' }}>
                  <Spinner size="small" />
                </div>
              )}
              {!loading && entries.length === 0 && missing.length < accounts.length && <div className="empty-state">{t('Noch keine Anrufe.')}</div>}
              <CallList entries={entries} tag={(id) => (multi || !byId(id) ? tagFor(id) : undefined)} onNote={setOpenNote} />
            </>
          )}
        </div>
      </div>
      {openNote && <CallNoteDialog id={openNote} onClose={() => setOpenNote(null)} />}
    </>
  )
}

// Ohne Microsoft-Konto gibt es die Seite Anrufe nicht. Mitschriften, die noch auf dem Mac liegen (etwa nach dem
// Entfernen des letzten Kontos), stehen dann im Willkommensbildschirm und lassen sich dort öffnen und löschen.
export function LeftoverNotes(): JSX.Element | null {
  const notes = useCallNotes()
  const [openNote, setOpenNote] = useState<string | null>(null)
  const entries = useMemo(
    () => mergeByTime([...new Set(notes.map((n) => n.accountId))].map((id) => ({ accountId: id, items: withNotes([], notes.filter((n) => n.accountId === id)) }))),
    [notes]
  )
  if (!entries.length) return null
  return (
    <div className="leftover-notes">
      <div className="call-removed">{t('Mitschriften auf diesem Mac')}</div>
      <div className={`calls-scroll ${uses12Hours() ? 'h12' : ''}`}>
        <CallList entries={entries} onNote={setOpenNote} />
      </div>
      {openNote && <CallNoteDialog id={openNote} onClose={() => setOpenNote(null)} />}
    </div>
  )
}

// Anrufe nach Tagen wie in der Zeiterfassung: Kopf je Tag, darunter die Anrufe mit Uhrzeit von bis
function CallList({ entries, tag, onNote }: { entries: Entry[]; tag?: (accountId: string) => JSX.Element | undefined; onNote: (id: string) => void }): JSX.Element {
  return (
    <>
      {entries.map((e, i) => (
        <div key={rowKey(e)}>
          {(i === 0 || !sameDay(entries[i - 1].item.time, e.item.time)) && <div className="call-day">{dayLabel(e.item.time)}</div>}
          <CallRow entry={e} tag={tag?.(e.accountId)} onNote={onNote} />
        </div>
      ))}
    </>
  )
}

const rowKey = (e: Entry) => `${e.accountId}|${e.item.call?.id ?? `note-${e.item.note?.id}`}`

// Uhrzeit von bis in festen Spalten, damit Beginn und Ende über alle Zeilen untereinander stehen
function When({ from, to }: { from: number; to?: number }): JSX.Element {
  return (
    <div className={`call-when ${uses12Hours() ? 'h12' : ''}`}>
      <span>{clock(from)}</span>
      {to ? (
        <>
          <span className="call-dash">–</span>
          <span className="call-end">{clock(to)}</span>
        </>
      ) : null}
    </div>
  )
}

function NoteBadge({ note, onOpen }: { note: CallNoteInfo; onOpen: (id: string) => void }): JSX.Element {
  return (
    <button
      className={`call-note-badge ${note.status}`}
      onClick={(e) => {
        e.stopPropagation()
        onOpen(note.id)
      }}
    >
      {note.status === 'transcribing' || note.status === 'summarizing' ? <Spinner size="extra-tiny" /> : <NotepadPerson16Regular />}
      <span>{noteStatusLabel(note)}</span>
    </button>
  )
}

// Mitschrift ohne Eintrag im Verlauf von Teams: Besprechungen, sonst Anrufe, die Teams (noch) nicht zeigt
function NoteRow({ accountId, note, tag, onNote }: { accountId: string; note: CallNoteInfo; tag?: JSX.Element; onNote: (id: string) => void }): JSX.Element {
  return (
    <div className="person-row call-row" style={{ padding: '8px 12px' }} onClick={() => onNote(note.id)}>
      {note.kind === 'call' && note.peerMri ? (
        <PersonAvatar mri={note.peerMri} name={note.title} size={32} accountId={accountId} />
      ) : (
        <Avatar size={32} icon={note.kind === 'meeting' ? <CalendarLtr20Regular /> : <People20Regular />} aria-hidden />
      )}
      <div className="call-info">
        <div className="p-name">{note.title}</div>
        <div className="p-sub call-sub">
          <span className="call-sub-text">
            {note.kind === 'meeting' ? <CalendarLtr16Regular /> : note.kind === 'group' ? <People16Regular /> : note.direction === 'incoming' ? <CallInbound16Regular /> : <CallOutbound16Regular />}
            {noteKindLabel(note)}
            {note.end ? ` · ${callLength(Math.round((note.end - note.start) / 1000))}` : ''}
          </span>
          <NoteBadge note={note} onOpen={onNote} />
          {tag && <span className="call-acct-inline">{tag}</span>}
        </div>
      </div>
      <div className="call-meta">
        {tag && <span className="call-acct">{tag}</span>}
        <When from={note.start} to={note.end} />
        <div className="call-actions">
          <Tooltip content={t('Mitschrift öffnen')} relationship="label">
            <button
              className="icon-btn"
              onClick={(e) => {
                e.stopPropagation()
                onNote(note.id)
              }}
            >
              <NotepadPerson20Regular />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}

function CallRow({ entry, tag, onNote }: { entry: Entry; tag?: JSX.Element; onNote: (id: string) => void }): JSX.Element {
  const { accountId, item } = entry
  const h = item.call
  const note = item.note
  if (!h) return <NoteRow accountId={accountId} note={note!} tag={tag} onNote={onNote} />
  const missed = h.state === 'missed' || h.state === 'declined'
  return (
    <div className="person-row call-row" style={{ padding: '8px 12px' }} onClick={note ? () => onNote(note.id) : undefined}>
      <PersonAvatar mri={h.peerMri} name={h.peerName || t('Unbekannt')} size={32} accountId={accountId} />
      <div className="call-info">
        <div className="p-name" style={{ color: missed ? 'var(--danger-fg)' : undefined }}>
          {h.peerName || t('Unbekannt')}
        </div>
        <div className="p-sub call-sub">
          <span className="call-sub-text">
            {missed ? <CallMissed16Regular /> : h.direction === 'incoming' ? <CallInbound16Regular /> : <CallOutbound16Regular />}
            {missed ? t('Verpasst') : h.direction === 'incoming' ? t('Eingehend') : t('Ausgehend')}
            {h.durationSec ? ` · ${callLength(h.durationSec)}` : ''}
          </span>
          {note && <NoteBadge note={note} onOpen={onNote} />}
          {tag && <span className="call-acct-inline">{tag}</span>}
        </div>
      </div>
      <div className="call-meta">
        {tag && <span className="call-acct">{tag}</span>}
        {/* Gespräch von der Annahme bis zum Auflegen; ohne Gespräch nur der Beginn */}
        <When from={h.connectedAt && h.endedAt ? h.connectedAt : h.time} to={h.connectedAt && h.endedAt ? h.endedAt : undefined} />
        {/* Gleich breit in allen Zeilen, damit die Zeitspalten untereinander stehen */}
        <div className="call-actions">
          {h.peerMri && (
            <>
              <button
                className="icon-btn"
                title={t('Videoanruf')}
                onClick={(e) => {
                  e.stopPropagation()
                  call(accountId, h.peerMri!, true)
                }}
              >
                <Video20Regular />
              </button>
              <button
                className="icon-btn"
                title={t('Audioanruf')}
                onClick={(e) => {
                  e.stopPropagation()
                  call(accountId, h.peerMri!, false)
                }}
              >
                <Call20Regular />
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
