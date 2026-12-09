import { Button, Spinner, Tooltip } from '@fluentui/react-components'
import { CheckmarkCircle20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useState } from 'react'
import { mergeByTime, type FromAccount } from '@shared/accounts'
import { t } from '@shared/i18n'
import type { ActivityItem, ActivityMeeting, CalendarEvent } from '@shared/types'
import { api, onEvent } from '../api'
import { AccountGroups, AccountTag, GroupToggle, NotLoaded, useAccounts, useGrouped } from '../components/AccountGroups'
import { PersonAvatar } from '../components/Avatars'
import { ConversationView } from '../components/ConversationView'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { MeetingCard } from '../components/MeetingCard'
import { findMeetingEvent, ipcErrorText } from '../lib/calendar'
import { listTime } from '../lib/format'
import { prefetchChannel, prefetchChat, useHoverPrefetch } from '../lib/prefetch'
import { useStore } from '../store'

const ICON: Record<string, { sym: string; color: string; fg?: string }> = {
  mention: { sym: '@', color: '#c4314b' },
  reply: { sym: '↩', color: 'var(--activity-brand)', fg: 'var(--activity-brand-fg)' },
  reaction: { sym: '♥', color: '#e3008c' },
  like: { sym: '👍', color: 'var(--activity-brand)', fg: 'var(--activity-brand-fg)' },
  call: { sym: '☎', color: '#c4314b' },
  meeting: { sym: '▶', color: 'var(--activity-brand)', fg: 'var(--activity-brand-fg)' },
  membership: { sym: '+', color: '#13a10e' },
  other: { sym: '•', color: '#616161' }
}

type Loaded = { items?: ActivityItem[]; error?: string }
type Entry = FromAccount<ActivityItem>

// Aktivität aller Konten und Gastmandanten in einer Liste, neueste zuerst. Mit mehreren Konten trägt
// jeder Eintrag sein Konto, auf Wunsch steht jedes Konto in einem eigenen Block.
export function ActivityView(): JSX.Element {
  const { accounts, multi, color, byId } = useAccounts()
  const grouped = useGrouped('groupActivityByAccount')
  const activeId = useStore((s) => s.currentAccountId)
  const activityId = useStore((s) => (s.currentAccountId ? s.selection[s.currentAccountId]?.activityId : undefined))
  const [lists, setLists] = useState<Record<string, Loaded>>({})
  const readyKey = accounts
    .filter((a) => a.status === 'ready')
    .map((a) => a.id)
    .join(',')
  const show = (id: string, items: ActivityItem[]) => setLists((l) => ({ ...l, [id]: { items } }))

  useEffect(() => {
    const ids = readyKey.split(',').filter(Boolean)
    let alive = true
    const load = (id: string) =>
      api
        .getActivity(id)
        .then((items) => alive && show(id, items))
        .catch((e: unknown) => alive && setLists((l) => ({ ...l, [id]: { ...l[id], error: ipcErrorText(e) } })))
    for (const id of ids) void load(id)
    const off = onEvent('activity-updated', (e) => ids.includes(e.accountId) && void load(e.accountId))
    return () => {
      alive = false
      off()
    }
  }, [readyKey])

  const entries = useMemo(() => mergeByTime(accounts.map((a) => ({ accountId: a.id, items: lists[a.id]?.items ?? [] }))), [accounts, lists])
  const selected = activityId ? entries.find((e) => e.accountId === activeId && e.item.id === activityId) : undefined
  const conv = selected?.item.conversationId
  const snapshot = useStore((s) => (selected ? s.snapshots[selected.accountId] : undefined))
  const chat = conv ? snapshot?.chats.find((c) => c.id === conv) : undefined
  const channelTeam = conv ? snapshot?.teams.find((t) => t.channels.some((c) => c.id === conv)) : undefined

  const unread = accounts.filter((a) => lists[a.id]?.items?.some((i) => !i.read))
  const markAllRead = () => unread.forEach((a) => void api.markActivityRead(a.id).then((items) => show(a.id, items)).catch(() => undefined))

  // Öffnet den Eintrag im Konto, zu dem er gehört. Kanäle öffnen in der Chat-Ansicht.
  // Gelesen ist ein Eintrag erst, wenn man ihn öffnet (wie in Teams), nicht schon beim Ansehen der Liste.
  const open = (e: Entry) => {
    if (!e.item.read) void api.markActivityItemRead(e.accountId, e.item.id).then((items) => show(e.accountId, items)).catch(() => undefined)
    const id = e.item.conversationId
    const team = id ? useStore.getState().snapshots[e.accountId]?.teams.find((t) => t.channels.some((c) => c.id === id)) : undefined
    if (team) {
      useStore.getState().open(e.accountId, { activityId: e.item.id, chatId: undefined, newChat: false, teamId: team.id, channelId: id, focusMessageId: e.item.messageId }, 'chat')
    } else useStore.getState().open(e.accountId, { activityId: e.item.id })
  }

  const row = (e: Entry, tag: boolean) => (
    <ActivityRow
      key={`${e.accountId}|${e.item.id}`}
      entry={e}
      selected={e === selected}
      tag={tag ? <AccountTag account={byId(e.accountId)} color={color(e.accountId)} /> : undefined}
      onSelect={() => open(e)}
    />
  )

  const loading = !!readyKey && !accounts.some((a) => lists[a.id]?.items || lists[a.id]?.error)
  // Konten ohne aktuelle Liste: noch nicht verbunden oder Abruf gescheitert (die alte Liste bleibt dann stehen).
  // Gruppiert steht das im Kopf bzw. im Block.
  const missing = accounts.filter((a) => lists[a.id]?.error || (!lists[a.id]?.items && a.status !== 'ready'))

  return (
    <>
      <div className="list-pane">
        <div className="list-header">
          <h1>{t('Aktivität')}</h1>
          {unread.length > 0 && (
            <Tooltip content={t('Alle als gelesen markieren')} relationship="label">
              <Button appearance="subtle" icon={<CheckmarkCircle20Regular />} onClick={markAllRead} />
            </Tooltip>
          )}
          <GroupToggle setting="groupActivityByAccount" />
        </div>
        <div className={`list-scroll ${grouped ? 'multi' : ''}`}>
          {grouped ? (
            <AccountGroups accounts={accounts} storageKey="activity.closed" count={(a) => a.activityUnread}>
              {(a) => {
                const l = lists[a.id]
                const items = entries.filter((e) => e.accountId === a.id)
                return (
                  <>
                    {l?.error && <div className="group-note">{t('Nicht geladen: {error}', { error: l.error })}</div>}
                    {items.map((e) => row(e, false))}
                    {!l?.error && !items.length && a.status === 'ready' && <div className="group-note">{l ? t('Keine neuen Aktivitäten.') : t('Wird geladen …')}</div>}
                  </>
                )
              }}
            </AccountGroups>
          ) : (
            <>
              {missing.length > 0 && !loading && <NotLoaded accounts={missing} lists={lists} what={t('Aktivitäten nicht geladen')} />}
              {loading && (
                <div style={{ padding: 30, display: 'flex', justifyContent: 'center' }}>
                  <Spinner size="small" />
                </div>
              )}
              {!loading && entries.length === 0 && missing.length < accounts.length && <div className="group-note">{t('Keine neuen Aktivitäten.')}</div>}
              {entries.map((e) => row(e, multi))}
            </>
          )}
        </div>
        <PaneResizer column={COLUMNS.list} />
      </div>
      {chat && selected ? (
        <ConversationView key={`${selected.accountId}|${chat.id}`} chat={chat} />
      ) : selected?.item.meeting ? (
        <MeetingActivity key={`${selected.accountId}|${selected.item.id}`} entry={selected} meeting={selected.item.meeting} />
      ) : (
        <div className="main-pane">
          <div className="empty-state">
            {selected && channelTeam ? <div>{t('Wird im Kanal geöffnet …')}</div> : selected ? <div>{selected.item.preview}</div> : <div>{t('Wähle eine Aktivität aus.')}</div>}
          </div>
        </div>
      )}
    </>
  )
}

// Hinweis auf eine Einladung, Änderung oder Absage: den Termin dazu im Kalender suchen, damit sich
// darauf antworten lässt. Gastmandanten haben keinen Kalender, dann der des Kontos dazu.
function MeetingActivity({ entry, meeting }: { entry: Entry; meeting: ActivityMeeting }): JSX.Element {
  const account = useStore((s) => s.accounts.find((a) => a.id === entry.accountId))
  const parent = useStore((s) => (account?.parentId ? s.accounts.find((a) => a.id === account.parentId) : undefined))
  const calendarAccount = parent ?? account
  const calId = calendarAccount?.id ?? entry.accountId
  const [event, setEvent] = useState<CalendarEvent>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    api
      .getCalendar(calId, meeting.start - 60_000, (meeting.end ?? meeting.start) + 60_000)
      .then((events) => alive && setEvent(findMeetingEvent(events, meeting)))
      .catch(() => alive && setFailed(true))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
    // Neu suchen nur für einen anderen Termin, nicht bei jeder neuen Liste aus dem Feed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calId, meeting.start, meeting.end, meeting.subject])
  const it = entry.item
  return (
    <div className="main-pane">
      <div className="meeting-activity">
        <div className="meeting-activity-head">
          <PersonAvatar mri={it.actor} name={it.actorName || '?'} size={32} showPresence={false} accountId={entry.accountId} />
          <span>
            {it.actorName} {it.title}
          </span>
        </div>
        <MeetingCard account={calendarAccount} event={event} fallback={meeting} loading={loading} failed={failed} cancelled={meeting.cancelled} title />
      </div>
    </div>
  )
}

function ActivityRow({ entry, selected, tag, onSelect }: { entry: Entry; selected: boolean; tag?: JSX.Element; onSelect: () => void }): JSX.Element {
  const { accountId, item: it } = entry
  // Unterhaltung vorladen, auf die die Aktivität zeigt
  const hover = useHoverPrefetch(() => {
    const id = it.conversationId
    const snapshot = useStore.getState().snapshots[accountId]
    if (!snapshot || !id) return
    const chat = snapshot.chats.find((c) => c.id === id)
    if (chat) return prefetchChat(accountId, chat)
    const team = snapshot.teams.find((t) => t.channels.some((c) => c.id === id))
    if (team) prefetchChannel(accountId, team.id, id)
  })
  const ic = ICON[it.type] ?? ICON.other
  return (
    <div className={`activity-item ${selected ? 'selected' : ''} ${it.read ? '' : 'unread'}`} onClick={onSelect} {...hover}>
      <PersonAvatar mri={it.actor} name={it.actorName || '?'} size={40} showPresence={false} accountId={accountId} />
      <span className="activity-icon" style={{ background: ic.color, color: ic.fg }}>
        {ic.sym}
      </span>
      <div className="a-body">
        <div style={{ display: 'flex', gap: 6 }}>
          <div className="a-title" style={{ flex: 1 }}>
            {it.actorName} {it.title}
          </div>
          <span className="a-time">{listTime(it.time)}</span>
          {!it.read && <span className="a-dot" role="img" aria-label={t('Ungelesen')} />}
        </div>
        {(tag || it.location) && (
          <div className="a-loc">
            {tag}
            {tag && it.location && <span className="a-sep">·</span>}
            {it.location}
          </div>
        )}
        <div className="a-prev">{it.preview}</div>
      </div>
    </div>
  )
}
