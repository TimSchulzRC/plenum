import { Spinner, Tooltip } from '@fluentui/react-components'
import { ChevronDown16Regular, ChevronRight16Regular, Dismiss20Regular, LockClosed12Regular, Sparkle20Regular } from '@fluentui/react-icons'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { t, tn } from '@shared/i18n'
import type { Channel, ChannelThread, Message, Person, Team } from '@shared/types'
import { api, onEvent } from '../api'
import { AccountChip, PersonAvatar, TeamAvatar } from '../components/Avatars'
import { Composer, type ComposerHandle } from '../components/Composer'
import { DriveBrowser } from '../components/DriveBrowser'
import { MessageItem, startsGroup } from '../components/MessageItem'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { draftKey } from '../lib/drafts'
import { askAgentAbout, setAgentFocus, useAgentLab } from '../lib/agent'
import type { AgentRef } from '@shared/agent'
import { matchMentions } from '../lib/mentions'
import { flashMessage, messageRow, useFocusMessage } from '../lib/focus-message'
import { useStickToBottom } from '../lib/stick-to-bottom'
import { dayLabel, listTime, sameDay } from '../lib/format'
import { cacheKey, channelCache, fetchChannel, fetchReplies, prefetchChannel, replyCache, prefetchReplies, useHoverPrefetch } from '../lib/prefetch'
import { AccountGroups, useAccounts } from '../components/AccountGroups'
import { conversationVisible, personName, setConversationFocus, useCurrent, useStore, type Selection } from '../store'

// Teams aller Konten und Gastmandanten, je Konto ein Block wie in der Chatliste. Rechts der Kanal im
// Konto seines Teams.
export function TeamsView(): JSX.Element {
  const { snapshot, selection } = useCurrent()
  const team = snapshot?.teams.find((t) => t.id === selection.teamId)
  const channel = team?.channels.find((c) => c.id === selection.channelId)
  return (
    <>
      <TeamsList />
      {team && channel ? (
        <ChannelView key={`${snapshot?.accountId}|${channel.id}`} team={team} channel={channel} />
      ) : (
        <div className="main-pane">
          <div className="empty-state">
            <h2>{t('Teams')}</h2>
            <div>{t('Wähle links einen Kanal aus.')}</div>
          </div>
        </div>
      )}
    </>
  )
}

function TeamsList(): JSX.Element {
  const { accounts, multi } = useAccounts()
  const single = accounts[0]
  return (
    <div className="list-pane">
      <div className="list-header">
        <h1>{t('Teams')}</h1>
      </div>
      <div className={`list-scroll ${multi ? 'multi' : ''}`}>
        {multi ? (
          <AccountGroups accounts={accounts} storageKey="teams-closed-accounts" count={(a) => a.teamsUnread}>
            {(a) => <AccountTeams accountId={a.id} />}
          </AccountGroups>
        ) : (
          single && <AccountTeams accountId={single.id} />
        )}
      </div>
      <PaneResizer column={COLUMNS.list} />
    </div>
  )
}

function AccountTeams({ accountId }: { accountId: string }): JSX.Element {
  const snapshot = useStore((s) => s.snapshots[accountId])
  const selection = useStore((s) => (s.currentAccountId === accountId ? s.selection[accountId] : undefined)) ?? NO_SELECTION
  const multi = useStore((s) => s.accounts.length > 1)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const teams = (snapshot?.teams ?? []).filter((t) => !t.isArchived)
  const archived = (snapshot?.teams ?? []).filter((t) => t.isArchived)

  useEffect(() => {
    if (selection.teamId) setOpen((o) => ({ ...o, [selection.teamId!]: true }))
  }, [selection.teamId])

  const renderTeam = (t: Team) => {
    const isOpen = open[t.id] ?? t.id === selection.teamId
    return (
      <div key={t.id}>
        <div className="team-row" onClick={() => setOpen({ ...open, [t.id]: !isOpen })}>
          {isOpen ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
          <TeamAvatar team={t} size={28} />
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: t.unread ? 700 : 600 }}>{t.displayName}</span>
        </div>
        {isOpen &&
          t.channels
            .filter((c) => c.isFavorite || c.id === selection.channelId || c.isGeneral)
            .map((c) => (
              <TeamChannelRow key={c.id} accountId={accountId} team={t} channel={c} selected={c.id === selection.channelId} />
            ))}
        {isOpen && t.channels.some((c) => !c.isFavorite && !c.isGeneral && c.id !== selection.channelId) && (
          <HiddenChannels accountId={accountId} team={t} selected={selection.channelId} />
        )}
      </div>
    )
  }

  const note = multi ? 'group-note' : undefined
  const pad = multi ? undefined : { padding: 20, color: 'var(--fg-3)', fontSize: 13 }
  return (
    <>
      {!snapshot && (
        <div className={note} style={pad}>
          {t('Teams werden geladen …')}
        </div>
      )}
      {snapshot && teams.length === 0 && (
        <div className={note} style={pad}>
          {t('Du bist in keinem Team.')}
        </div>
      )}
      {teams.map(renderTeam)}
      {archived.length > 0 && <div className="section-title">{t('Archiviert')}</div>}
      {archived.map(renderTeam)}
    </>
  )
}

const NO_SELECTION: Selection = {}

function HiddenChannels({ accountId, team, selected }: { accountId: string; team: Team; selected?: string }): JSX.Element {
  const [show, setShow] = useState(false)
  const hidden = team.channels.filter((c) => !c.isFavorite && !c.isGeneral && c.id !== selected)
  if (!show)
    return (
      <div className="channel-row" style={{ color: 'var(--fg-3)', fontSize: 13 }} onClick={() => setShow(true)}>
        {tn(hidden.length, '{n} ausgeblendeter Kanal', '{n} ausgeblendete Kanäle')}
      </div>
    )
  return (
    <>
      {hidden.map((c) => (
        <TeamChannelRow key={c.id} accountId={accountId} team={team} channel={c} dim />
      ))}
    </>
  )
}

function TeamChannelRow({ accountId, team, channel, selected, dim }: { accountId: string; team: Team; channel: Channel; selected?: boolean; dim?: boolean }): JSX.Element {
  const hover = useHoverPrefetch(() => prefetchChannel(accountId, team.id, channel.id))
  return (
    <div
      className={`channel-row ${selected ? 'selected' : ''} ${channel.unread ? 'unread' : ''}`}
      onClick={() => useStore.getState().open(accountId, { teamId: team.id, channelId: channel.id })}
      {...hover}
    >
      <span style={dim ? { flex: 1, opacity: 0.8 } : { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{channel.displayName}</span>
      {channel.membershipType === 'private' && <LockClosed12Regular />}
    </div>
  )
}

export function ChannelView({ team, channel }: { team: Team; channel: Channel }): JSX.Element {
  const accountId = useStore((s) => s.currentAccountId ?? '')
  const snapshot = useStore((s) => s.snapshots[accountId])
  const me = snapshot?.me
  const [threads, setThreads] = useState<ChannelThread[]>(() => channelCache.peek(cacheKey(accountId, channel.id)) ?? [])
  const [loading, setLoading] = useState(() => !channelCache.peek(cacheKey(accountId, channel.id)))
  const [error, setError] = useState<string>()
  // Wie in Teams öffnet ein Beitrag seinen Thread rechts neben dem Kanal
  const [openId, setOpenId] = useState<string>()
  // Reiter „Beiträge“ oder „Dateien“. Die Beiträge bleiben beim Wechsel geladen.
  const [tab, setTab] = useState<'posts' | 'files'>('posts')
  // Gelesen markieren und Mitteilungen zurückhalten nur, solange die Beiträge zu sehen sind
  const postsShown = useRef(true)
  postsShown.current = tab === 'posts'
  const guest = useStore((s) => !!s.accounts.find((a) => a.id === accountId)?.parentId)
  const threadComposer = useRef<ComposerHandle>(null)
  const names = useCallback((m: string) => personName(snapshot, m), [snapshot])
  // Wie ein Chat: Beiträge nach ihrer Zeit, neue Antworten schieben einen Beitrag nicht nach unten
  const posts = useMemo(() => [...threads].sort((a, b) => a.root.time - b.root.time), [threads])
  // Der offene Kanal geht als Bezug an den Agenten
  const agentRef = useMemo<AgentRef>(() => ({ kind: 'chat', accountId, id: channel.id, title: channel.displayName, subtitle: team.displayName }), [accountId, channel.id, channel.displayName, team.displayName])
  useEffect(() => setAgentFocus(agentRef), [agentRef])
  useEffect(() => () => setAgentFocus(null), [])
  const agentLab = useAgentLab()
  const open = openId ? threads.find((t) => t.id === openId) : undefined
  const { scroller, stick, onScroll } = useStickToBottom(posts)
  // Sprung zu einem Beitrag oder einer Antwort (Mitteilung, Aktivität, Quelle einer Aufgabe)
  const focusId = useStore((s) => s.selection[accountId]?.focusMessageId)
  const focusThread = useStore((s) => s.selection[accountId]?.focusThreadId)
  // Antwort, zu der der offene Thread springt
  const [replyFocus, setReplyFocus] = useState<string>()
  // Die Liste kam einmal frisch vom Server, nicht nur aus dem Zwischenspeicher
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async () => {
    try {
      // Teilt sich eine laufende Vorab-Anfrage vom Hover
      const t = await fetchChannel(accountId, team.id, channel.id)
      setThreads(t)
      setError(undefined)
      const last = t[t.length - 1]
      const lastMsg = last ? (last.replies[last.replies.length - 1] ?? last.root) : undefined
      if (lastMsg && conversationVisible() && postsShown.current) void api.markRead(accountId, channel.id, lastMsg.id).catch(() => undefined)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
      setLoaded(true)
    }
  }, [accountId, team.id, channel.id])

  // Mitglieder schon beim Öffnen laden, damit das erste @ sie sofort zeigt
  useEffect(() => {
    void api.getChannelMembers(accountId, team.id, channel.id).catch(() => undefined)
  }, [accountId, team.id, channel.id])
  const mentionSearch = useCallback((q: string) => searchMentions(accountId, team.id, channel.id, q), [accountId, team.id, channel.id])

  useEffect(() => {
    setLoading(!channelCache.peek(cacheKey(accountId, channel.id)))
    stick.current = true
    void load()
    const off = onEvent('conversation-updated', (e) => {
      if (e.accountId === accountId && e.conversationIds.includes(channel.id)) void load()
    })
    const t = setInterval(() => void load(), 45_000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [accountId, channel.id, load])

  // Den Beitrag zeigen, bei einer Antwort seinen Thread öffnen. Steht der Beitrag nicht in der Liste aus
  // dem Zwischenspeicher, entscheidet die frische Liste. Ältere Beiträge lädt der Kanal nicht nach.
  // Muss nach dem Effekt darüber stehen, der das Kleben am Ende einschaltet, sonst gewinnt der.
  useEffect(() => {
    if (!focusId) return
    const thread =
      threads.find((x) => x.id === focusId || x.root.id === focusId) ??
      threads.find((x) => x.replies.some((r) => r.id === focusId)) ??
      (focusThread ? threads.find((x) => x.id === focusThread) : undefined)
    if (!thread && !loaded) return
    if (thread && tab !== 'posts') return setTab('posts')
    useStore.getState().clearFocus(accountId)
    if (!thread) return
    stick.current = false
    const row = messageRow(scroller.current, thread.root.id)
    const isRoot = thread.root.id === focusId
    if (row && isRoot) flashMessage(row, false)
    else row?.scrollIntoView({ block: 'center' })
    if (!isRoot) {
      setReplyFocus(focusId)
      setOpenId(thread.id)
    }
  }, [focusId, focusThread, threads, loaded, tab, accountId, stick, scroller])

  useEffect(() => {
    if (tab !== 'posts') return
    setConversationFocus({ accountId, conversationId: channel.id })
    return () => setConversationFocus({})
  }, [tab, accountId, channel.id])

  const openThread = (id: string) => {
    setOpenId(id)
    setTimeout(() => threadComposer.current?.focus(), 50)
  }

  const rows: JSX.Element[] = []
  let prev: ChannelThread | undefined
  for (const t of posts) {
    if (!prev || !sameDay(prev.root.time, t.root.time)) rows.push(<div key={`d-${t.id}`} className="day-sep">{dayLabel(t.root.time)}</div>)
    rows.push(
      <ChannelPost
        key={t.id}
        thread={t}
        accountId={accountId}
        channelId={channel.id}
        myMri={me?.mri}
        myName={me?.displayName}
        names={names}
        open={t.id === openId}
        onOpen={() => openThread(t.id)}
        onChanged={() => void load()}
      />
    )
    prev = t
  }

  return (
    <>
      <div className="main-pane channel">
        <div className="pane-header">
          <TeamAvatar team={team} size={32} />
          <div className="grow" style={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div className="title">{channel.displayName}</div>
              <div className="subtitle">{team.displayName}</div>
            </div>
            <div className="tabs" role="tablist">
              <button
                role="tab"
                aria-selected={tab === 'posts'}
                className={`tab ${tab === 'posts' ? 'active' : ''}`}
                onClick={() => {
                  stick.current = true
                  postsShown.current = true
                  setTab('posts')
                  // Was im Reiter „Dateien“ ankam, jetzt als gelesen markieren
                  void load()
                }}
              >
                {t('Beiträge')}
              </button>
              <button role="tab" aria-selected={tab === 'files'} className={`tab ${tab === 'files' ? 'active' : ''}`} onClick={() => setTab('files')}>
                {t('Dateien')}
              </button>
            </div>
            <AccountChip />
          </div>
          {agentLab && (
            <Tooltip content={t('Agent zu diesem Kanal fragen')} relationship="label">
              <button className="icon-btn" onClick={() => askAgentAbout(agentRef)}>
                <Sparkle20Regular />
              </button>
            </Tooltip>
          )}
        </div>
        {tab === 'files' &&
          (guest ? (
            <div className="empty-state">{t('Dateien aus Gastmandanten zeigt Plenum noch nicht.')}</div>
          ) : (
            <DriveBrowser accountId={accountId} root={{ kind: 'channel', channelId: channel.id }} rootName={channel.displayName} />
          ))}
        <div className="messages" ref={scroller} onScroll={onScroll} style={tab === 'posts' ? undefined : { display: 'none' }}>
          <div className="messages-inner">
            {loading && threads.length === 0 && (
              <div style={{ padding: 40, display: 'flex', justifyContent: 'center' }}>
                <Spinner size="small" />
              </div>
            )}
            {error && threads.length === 0 && <div className="empty-state">{t('Beiträge konnten nicht geladen werden: {error}', { error })}</div>}
            {!loading && !error && threads.length === 0 && <div className="empty-state">{t('Noch keine Beiträge in diesem Kanal.')}</div>}
            {rows}
          </div>
        </div>
        <div style={{ display: tab === 'posts' ? 'contents' : 'none' }}>
          <Composer
            withSubject
            placeholder={t('Nachricht in {channel}', { channel: channel.displayName })}
            draftKey={draftKey(accountId, channel.id)}
            mentionSearch={mentionSearch}
            gifSearch={(q) => api.searchGifs(accountId, q)}
            onSend={async (p) => {
              await api.sendMessage(accountId, channel.id, p.html, { subject: p.subject, importance: p.importance, files: p.files })
              stick.current = true
              setTimeout(() => void load(), 800)
            }}
          />
        </div>
      </div>
      {tab === 'posts' && open && (
        <ThreadPane
          key={open.id}
          thread={open}
          accountId={accountId}
          channelId={channel.id}
          myMri={me?.mri}
          myName={me?.displayName}
          names={names}
          composer={threadComposer}
          mentionSearch={mentionSearch}
          focusId={replyFocus}
          onFocused={() => setReplyFocus(undefined)}
          onClose={() => setOpenId(undefined)}
          onChanged={() => void load()}
        />
      )}
    </>
  )
}

interface ThreadProps {
  thread: ChannelThread
  accountId: string
  channelId: string
  myMri?: string
  myName?: string
  names: (m: string) => string
  onChanged: () => void
}

// Beitrag im Kanal: Nachricht wie im Chat, darunter wer geantwortet hat, wie oft und wann zuletzt
function ChannelPost({ thread, accountId, channelId, myMri, myName, names, open, onOpen, onChanged }: ThreadProps & { open: boolean; onOpen: () => void }): JSX.Element {
  const hover = useHoverPrefetch(() => prefetchReplies(accountId, channelId, thread.id))
  const count = Math.max(thread.replyCount, thread.replies.length)
  const lastReply = thread.replies[thread.replies.length - 1]?.time ?? thread.lastActivity
  // Die letzten drei, die geantwortet haben, die jüngste Antwort zuerst
  const people = [...new Set([...thread.replies].reverse().map((m) => m.from))].slice(0, 3)
  const byMri = new Map(thread.replies.map((m) => [m.from, m.fromName]))
  return (
    <div className={`channel-post ${open ? 'open' : ''} ${thread.root.isMine ? 'mine' : ''}`}>
      <MessageItem msg={thread.root} accountId={accountId} myMri={myMri} myName={myName} showHeader names={names} onThread={onOpen} onChanged={onChanged} />
      {count > 0 && (
        <div className="thread-summary-row">
          <button className="thread-summary" onClick={onOpen} {...hover}>
            {people.length > 0 && (
              <span className="thread-avatars">
                {people.map((m) => (
                  <PersonAvatar key={m} mri={m} name={byMri.get(m) || names(m)} size={20} showPresence={false} />
                ))}
              </span>
            )}
            <span className="thread-count">{tn(count, '{n} Antwort', '{n} Antworten')}</span>
            <span>{t('Letzte Antwort {time}', { time: listTime(lastReply) })}</span>
          </button>
        </div>
      )}
    </div>
  )
}

function ThreadPane({
  thread,
  accountId,
  channelId,
  myMri,
  myName,
  names,
  composer,
  mentionSearch,
  focusId,
  onFocused,
  onClose,
  onChanged
}: ThreadProps & {
  composer: RefObject<ComposerHandle | null>
  mentionSearch: (q: string) => Promise<Person[]>
  // Zu dieser Antwort springen, danach onFocused
  focusId?: string
  onFocused: () => void
  onClose: () => void
}): JSX.Element {
  const key = cacheKey(accountId, `${channelId};${thread.id}`)
  // Alle Antworten vom Server. Die Vorschau im Beitrag enthält nur die letzten.
  const [fetched, setFetched] = useState<Message[] | undefined>(() => replyCache.peek(key))
  // Selbst gesendete Antworten, bis sie vom Server kommen
  const [sent, setSent] = useState<Message[]>([])
  const first = useRef(true)
  // Die Antworten kamen einmal frisch vom Server
  const [loaded, setLoaded] = useState(false)

  // Beim Öffnen und bei jedem neuen Stand des Kanals neu laden, damit Antworten,
  // Reaktionen und Änderungen auch außerhalb der Vorschau ankommen
  useEffect(() => {
    let alive = true
    if (!first.current) replyCache.markStale(key)
    first.current = false
    fetchReplies(accountId, channelId, thread.id)
      .then((r) => alive && setFetched(r))
      .catch(() => alive && setFetched((f) => f ?? []))
      .finally(() => alive && setLoaded(true))
    return () => {
      alive = false
    }
  }, [accountId, channelId, thread, key])

  const replies = useMemo(() => {
    const byId = new Map<string, Message>()
    for (const m of [...sent, ...thread.replies, ...(fetched ?? [])]) if (m.id !== thread.id) byId.set(m.id, m)
    return [...byId.values()].sort((a, b) => a.time - b.time)
  }, [sent, thread.replies, thread.id, fetched])
  const count = Math.max(thread.replyCount, replies.length)
  const root = thread.root
  const { scroller, stick, onScroll } = useStickToBottom(replies)
  useFocusMessage({ focusId, scroller, stick, content: replies, ready: loaded, done: onFocused })

  const rows: JSX.Element[] = []
  let prev: Message | undefined
  for (const m of replies) {
    rows.push(<MessageItem key={m.id} msg={m} accountId={accountId} myMri={myMri} myName={myName} showHeader={startsGroup(prev, m)} names={names} onChanged={onChanged} />)
    prev = m
  }

  return (
    <div className="thread-pane">
      <div className="pane-header">
        <div className="grow thread-title">
          <span>{t('Thread')}</span>
          <ChevronRight16Regular />
          <b>{root.subject || root.text || t('Beitrag')}</b>
        </div>
        <Tooltip content={t('Thread schließen')} relationship="label">
          <button className="icon-btn" onClick={onClose}>
            <Dismiss20Regular />
          </button>
        </Tooltip>
      </div>
      <div className="messages" ref={scroller} onScroll={onScroll}>
        <div className="messages-inner">
          <MessageItem msg={root} accountId={accountId} myMri={myMri} myName={myName} showHeader names={names} onChanged={onChanged} />
          {count > 0 && (
            <div className="thread-divider">{tn(count, '{n} Antwort', '{n} Antworten')}</div>
          )}
          {!fetched && count > replies.length && (
            <div style={{ padding: 12, display: 'flex', justifyContent: 'center' }}>
              <Spinner size="tiny" />
            </div>
          )}
          {rows}
        </div>
      </div>
      <Composer
        ref={composer}
        placeholder={t('Im Thread antworten')}
        draftKey={draftKey(accountId, `${channelId};${thread.id}`)}
        mentionSearch={mentionSearch}
        gifSearch={(q) => api.searchGifs(accountId, q)}
        onSend={async (p) => {
          const msg = await api.sendMessage(accountId, channelId, p.html, { replyToId: thread.id, importance: p.importance, files: p.files })
          stick.current = true
          setSent((s) => [...s, msg])
          setTimeout(onChanged, 1000)
        }}
      />
    </div>
  )
}

// Erwähnen im Kanal: zuerst die Mitglieder des Kanals bzw. Teams, wie im Gruppenchat schon beim
// bloßen @. Ab zwei Buchstaben kommt dazu, wen das Verzeichnis findet, falls die Mitglieder nicht
// schon die acht Zeilen füllen. Der Hauptprozess merkt sich die Mitglieder, darum hier keine eigene Ablage.
async function searchMentions(accountId: string, teamId: string, channelId: string, q: string): Promise<Person[]> {
  const query = q.trim()
  // Beides gleichzeitig, damit eine langsame Mitgliederliste die Suche nicht aufhält
  const all = api.getChannelMembers(accountId, teamId, channelId).catch(() => [] as Person[])
  const directory = query.length < 2 ? Promise.resolve([] as Person[]) : api.searchPeople(accountId, query).catch(() => [] as Person[])
  const members = matchMentions(await all, query)
  if (members.length >= 8) return members
  const seen = new Set(members.map((p) => p.mri))
  return [...members, ...(await directory).filter((p) => !seen.has(p.mri))]
}
