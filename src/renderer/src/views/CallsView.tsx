import { Input, Spinner, Tooltip } from '@fluentui/react-components'
import { Call20Regular, Video20Regular, CallInbound16Regular, CallOutbound16Regular, CallMissed16Regular, Search20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useState } from 'react'
import { mergeByTime, type FromAccount } from '@shared/accounts'
import type { CallLogEntry, Person } from '@shared/types'
import { t, uses12Hours } from '@shared/i18n'
import { api } from '../api'
import { AccountGroups, AccountTag, GroupToggle, NotLoaded, useAccounts, useGrouped } from '../components/AccountGroups'
import { PersonAvatar } from '../components/Avatars'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { ipcErrorText } from '../lib/calendar'
import { callLength, clock, dayLabel, sameDay } from '../lib/format'

type Loaded = { items?: CallLogEntry[]; error?: string }
type Entry = FromAccount<CallLogEntry>

const call = (accountId: string, mri: string, video: boolean) => void api.startCall(accountId, { mris: [mri] }, video)

// Anrufverlauf aller Konten und Gastmandanten, neueste zuerst. Zurückrufen geht über das Konto des
// Eintrags. Die Personensuche fragt alle verbundenen Konten, jeder Treffer ruft über sein Konto an.
export function CallsView(): JSX.Element {
  const { accounts, multi, color, byId } = useAccounts()
  const grouped = useGrouped('groupCallsByAccount')
  const [lists, setLists] = useState<Record<string, Loaded>>({})
  const [q, setQ] = useState('')
  const [people, setPeople] = useState<FromAccount<Person>[]>([])
  const readyKey = accounts
    .filter((a) => a.status === 'ready')
    .map((a) => a.id)
    .join(',')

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
  }, [readyKey])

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

  const entries = useMemo(() => mergeByTime(accounts.map((a) => ({ accountId: a.id, items: lists[a.id]?.items ?? [] }))), [accounts, lists])
  const tagFor = (accountId: string) => <AccountTag account={byId(accountId)} color={color(accountId)} />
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
        <div className={`calls-scroll ${grouped ? 'multi' : ''}`}>
          {grouped ? (
            <AccountGroups accounts={accounts} storageKey="calls.closed">
              {(a) => {
                const l = lists[a.id]
                const items = entries.filter((e) => e.accountId === a.id)
                return (
                  <>
                    {l?.error && <div className="group-note">{t('Anrufverlauf nicht verfügbar: {error}', { error: l.error })}</div>}
                    <CallList entries={items} />
                    {!l?.error && !items.length && a.status === 'ready' && <div className="group-note">{l ? t('Noch keine Anrufe.') : t('Wird geladen …')}</div>}
                  </>
                )
              }}
            </AccountGroups>
          ) : (
            <>
              {missing.length > 0 && !loading && <NotLoaded accounts={missing} lists={lists} what={t('Anrufverlauf nicht verfügbar')} />}
              {loading && (
                <div style={{ padding: 40, display: 'flex', justifyContent: 'center' }}>
                  <Spinner size="small" />
                </div>
              )}
              {!loading && entries.length === 0 && missing.length < accounts.length && <div className="empty-state">{t('Noch keine Anrufe.')}</div>}
              <CallList entries={entries} tag={multi ? tagFor : undefined} />
            </>
          )}
        </div>
      </div>
    </>
  )
}

// Anrufe nach Tagen wie in der Zeiterfassung: Kopf je Tag, darunter die Anrufe mit Uhrzeit von bis
function CallList({ entries, tag }: { entries: Entry[]; tag?: (accountId: string) => JSX.Element }): JSX.Element {
  return (
    <>
      {entries.map((e, i) => (
        <div key={`${e.accountId}|${e.item.id}`}>
          {(i === 0 || !sameDay(entries[i - 1].item.time, e.item.time)) && <div className="call-day">{dayLabel(e.item.time)}</div>}
          <CallRow entry={e} tag={tag?.(e.accountId)} />
        </div>
      ))}
    </>
  )
}

function CallRow({ entry, tag }: { entry: Entry; tag?: JSX.Element }): JSX.Element {
  const { accountId, item: h } = entry
  const missed = h.state === 'missed' || h.state === 'declined'
  return (
    <div className="person-row" style={{ padding: '8px 12px' }}>
      <PersonAvatar mri={h.peerMri} name={h.peerName || t('Unbekannt')} size={32} accountId={accountId} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="p-name" style={{ color: missed ? 'var(--danger-fg)' : undefined }}>
          {h.peerName || t('Unbekannt')}
        </div>
        <div className="p-sub" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {missed ? <CallMissed16Regular /> : h.direction === 'incoming' ? <CallInbound16Regular /> : <CallOutbound16Regular />}
          {missed ? t('Verpasst') : h.direction === 'incoming' ? t('Eingehend') : t('Ausgehend')}
          {h.durationSec ? ` · ${callLength(h.durationSec)}` : ''}
        </div>
      </div>
      {tag && <span className="call-acct">{tag}</span>}
      {/* Gespräch von der Annahme bis zum Auflegen; ohne Gespräch nur der Beginn. Feste Spalten, damit Beginn
          und Ende über alle Zeilen untereinander stehen. */}
      <div className={`call-when ${uses12Hours() ? 'h12' : ''}`}>
        <span>{clock(h.connectedAt && h.endedAt ? h.connectedAt : h.time)}</span>
        {h.connectedAt && h.endedAt ? (
          <>
            <span className="call-dash">–</span>
            <span className="call-end">{clock(h.endedAt)}</span>
          </>
        ) : null}
      </div>
      {h.peerMri && (
        <>
          <button className="icon-btn" title={t('Videoanruf')} onClick={() => call(accountId, h.peerMri!, true)}>
            <Video20Regular />
          </button>
          <button className="icon-btn" title={t('Audioanruf')} onClick={() => call(accountId, h.peerMri!, false)}>
            <Call20Regular />
          </button>
        </>
      )}
    </div>
  )
}
