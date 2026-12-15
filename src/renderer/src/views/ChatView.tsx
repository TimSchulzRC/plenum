import { Dropdown, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Option, Tooltip } from '@fluentui/react-components'
import {
  ChevronDown16Regular,
  ChevronRight16Regular,
  Compose20Regular,
  Filter20Regular,
  AlertOff16Regular,
  Dismiss16Regular,
  Edit16Regular,
  LockClosed12Regular,
  Video16Filled
} from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { accountTitle, orderAccounts, primaryAccountId } from '@shared/accounts'
import { compareText, t } from '@shared/i18n'
import type { AccountInfo, Channel, ChatFolder, ChatSummary, Person, Team } from '@shared/types'
import { api } from '../api'
import { AccountHead, HEAD_HEIGHT, HEAD_STEP, useAccounts } from '../components/AccountGroups'
import { ChatAvatar, PersonAvatar, TeamAvatar } from '../components/Avatars'
import { Composer } from '../components/Composer'
import { ConversationView } from '../components/ConversationView'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { draftConversations, draftFor, useDrafts } from '../lib/drafts'
import { listTime } from '../lib/format'
import { prefetchChannel, prefetchChat, useHoverPrefetch } from '../lib/prefetch'
import { AccountScope, useCurrent, useScopedAccountId, useStore, type Selection } from '../store'
import { ChannelView } from './TeamsView'
import { isMac, mod, shortcut } from '../lib/platform'
import { nextOpenAccounts } from '../lib/account-blocks'

type Filter = 'all' | 'unread' | 'meetings' | 'chats'

export function ChatView(): JSX.Element {
  const { snapshot, selection } = useCurrent()
  const chat = snapshot?.chats.find((c) => c.id === selection.chatId)
  const team = !chat && selection.channelId ? snapshot?.teams.find((t) => t.channels.some((c) => c.id === selection.channelId)) : undefined
  const channel = team?.channels.find((c) => c.id === selection.channelId)
  return (
    <>
      <ChatList />
      {selection.newChat ? (
        <NewChat />
      ) : chat ? (
        <ConversationView key={`${snapshot?.accountId}|${chat.id}`} chat={chat} />
      ) : team && channel ? (
        <ChannelView key={`${snapshot?.accountId}|${channel.id}`} team={team} channel={channel} />
      ) : (
        <div className="main-pane">
          <div className="empty-state">
            <h2>{t('Willkommen')}</h2>
            <div>{t('Wähle links einen Chat aus oder starte einen neuen.')}</div>
          </div>
        </div>
      )}
    </>
  )
}

type Row = { type: 'chat'; chat: ChatSummary } | { type: 'channel'; team: Team; channel: Channel }

const SYSTEM_FOLDERS = new Set(['QuickViews', 'RecentChats', 'MeetingChats', 'TeamsAndChannels', 'MutedChats', 'EngageCommunities'])

function ChatList(): JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const activeId = useStore((s) => s.currentAccountId)
  const [filterOpen, setFilterOpen] = useState(false)
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [limit, setLimit] = useState(150)
  const ordered = useMemo(() => orderAccounts(accounts), [accounts])
  const multi = ordered.length > 1
  const q = text.trim().toLowerCase()

  return (
    <div className="list-pane">
      <div className="list-header">
        <h1>{t('Chat')}</h1>
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <button className={`icon-btn ${filter !== 'all' ? 'active' : ''}`} title={t('Filtern')}>
              <Filter20Regular />
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={() => setFilterOpen(true)}>{t('Nach Name filtern')}</MenuItem>
              <MenuItem onClick={() => setFilter('all')}>{t('Alle')}</MenuItem>
              <MenuItem onClick={() => setFilter('unread')}>{t('Ungelesen')}</MenuItem>
              <MenuItem onClick={() => setFilter('chats')}>{t('Chats')}</MenuItem>
              <MenuItem onClick={() => setFilter('meetings')}>{t('Besprechungen')}</MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
        <Tooltip content={t('Neuer Chat ({shortcut})', { shortcut: shortcut('N') })} relationship="label">
          <button className="icon-btn" onClick={() => startNewChat()}>
            <Compose20Regular />
          </button>
        </Tooltip>
      </div>
      {(filterOpen || filter !== 'all') && (
        <div style={{ padding: '0 16px 8px', display: 'flex', gap: 6, alignItems: 'center' }}>
          <Input
            size="small"
            autoFocus
            placeholder={t('Nach Name filtern')}
            value={text}
            onChange={(_e, d) => setText(d.value)}
            style={{ flex: 1 }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setText('')
                setFilterOpen(false)
                setFilter('all')
              }
            }}
          />
          <button
            className="icon-btn"
            onClick={() => {
              setText('')
              setFilterOpen(false)
              setFilter('all')
            }}
          >
            <Dismiss16Regular />
          </button>
        </div>
      )}
      <div
        className={`list-scroll ${multi ? 'multi' : ''}`}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 400) setLimit((l) => l + 150)
        }}
      >
        {multi ? <AccountBlocks accounts={ordered} activeId={activeId} q={q} filter={filter} limit={limit} /> : activeId && <AccountChats accountId={activeId} q={q} filter={filter} limit={limit} mode="full" />}
      </div>
      <PaneResizer column={COLUMNS.list} />
    </div>
  )
}

const EXPANDED_KEY = 'chatlist.expanded'

function loadExpanded(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

// Ein Block je Konto bzw. Mandant. Zugeklappt zeigt er nur den Kopf mit der Zahl der ungelesenen Einträge.
// Ein Klick auf einen Kopf zeigt nur dieses Konto, mit ⌘ (Strg) klappt er es zusätzlich auf (nextOpenAccounts).
// Die Köpfe stapeln sich oben und unten am Rand, so bleiben alle Konten mit ihren Zahlen sichtbar.
function AccountBlocks({ accounts, activeId, q, filter, limit }: { accounts: AccountInfo[]; activeId?: string; q: string; filter: Filter; limit: number }): JSX.Element {
  const [expanded, setExpanded] = useState<Record<string, boolean>>(loadExpanded)
  const bodies = useRef<Record<string, HTMLDivElement | null>>({})
  const isOpen = (id: string) => expanded[id] ?? id === (activeId ?? accounts[0]?.id)
  const toggle = (id: string, index: number, additive: boolean) => {
    const next = nextOpenAccounts(accounts.map((a) => a.id), isOpen, id, additive)
    const open = next[id]
    setExpanded(next)
    try {
      localStorage.setItem(EXPANDED_KEY, JSON.stringify(next))
    } catch {
      /* nur Komfort */
    }
    if (!open) return
    // Aufgeklappten Block nach oben holen, auch wenn sein Kopf gerade unten klebt
    requestAnimationFrame(() => {
      const body = bodies.current[id]
      const scroller = body?.parentElement
      if (body && scroller) scroller.scrollTop = body.offsetTop - index * HEAD_STEP - HEAD_HEIGHT
    })
  }
  return (
    <>
      {accounts.map((a, i) => {
        const open = isOpen(a.id)
        return (
          <AccountScope.Provider key={a.id} value={a.id}>
            <AccountChats
              accountId={a.id}
              q={q}
              filter={filter}
              limit={limit}
              mode={open ? 'full' : 'collapsed'}
              bodyRef={(el) => void (bodies.current[a.id] = el)}
              head={(unread) => (
                <AccountHead account={a} unread={unread} open={open} style={{ top: i * HEAD_STEP, bottom: (accounts.length - 1 - i) * HEAD_STEP, zIndex: 2 + i }} hint={t('{shortcut}-Klick: zusätzlich aufklappen', { shortcut: isMac ? '⌘' : t('Strg') })} onToggle={(e) => toggle(a.id, i, mod(e))} />
              )}
            />
          </AccountScope.Provider>
        )
      })}
    </>
  )
}

const isUnreadRow = (r: Row) => (r.type === 'chat' ? r.chat.unread && !r.chat.muted && !r.chat.hidden : r.channel.unread)

function AccountChats({
  accountId,
  q,
  filter,
  limit,
  mode,
  head,
  bodyRef
}: {
  accountId: string
  q: string
  filter: Filter
  limit: number
  mode: 'full' | 'collapsed'
  // Bei mehreren Konten: Kopf des Blocks, bekommt die Zahl der ungelesenen Einträge
  head?: (unread: number) => JSX.Element
  bodyRef?: (el: HTMLDivElement | null) => void
}): JSX.Element | null {
  const snapshot = useStore((s) => s.snapshots[accountId])
  const selection = useStore((s) => s.selection[accountId]) ?? NO_SELECTION
  const active = useStore((s) => s.currentAccountId === accountId)
  const multi = useStore((s) => s.accounts.length > 1)
  const compact = useStore((s) => !s.settings?.chatPreviews)
  const groupMeetings = useStore((s) => s.settings?.groupMeetingChats !== false)
  const drafted = useDrafts((s) => draftConversations(s.drafts, accountId))
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [openTeams, setOpenTeams] = useState<Record<string, boolean>>({})

  const channelIndex = useMemo(() => {
    const m = new Map<string, { team: Team; channel: Channel }>()
    for (const t of snapshot?.teams ?? []) for (const c of t.channels) m.set(c.id, { team: t, channel: c })
    return m
  }, [snapshot?.teams])

  const matches = (r: Row): boolean => {
    if (r.type === 'channel') {
      if (filter === 'meetings') return false
      if (q && !r.channel.displayName.toLowerCase().includes(q) && !r.team.displayName.toLowerCase().includes(q)) return false
      return filter !== 'unread' || r.channel.unread
    }
    const c = r.chat
    if (q && !c.title.toLowerCase().includes(q)) return false
    if (filter === 'unread') return c.unread
    if (filter === 'meetings') return c.kind === 'meeting'
    if (filter === 'chats') return c.kind !== 'meeting'
    return true
  }

  const sections = useMemo(() => {
    const out: { key: string; title: string; rows: Row[]; teams?: boolean; folder?: ChatFolder }[] = []
    if (!snapshot) return out
    const chats = new Map(snapshot.chats.map((c) => [c.id, c]))
    const used = new Set<string>()
    const rowFor = (id: string): Row | null => {
      const c = chats.get(id)
      if (c) return { type: 'chat', chat: c }
      const ch = channelIndex.get(id)
      if (ch) return { type: 'channel', ...ch }
      return null
    }
    const folders = snapshot.folders ?? []
    const custom = folders.filter((f) => f.type === 'Favorites' || !SYSTEM_FOLDERS.has(f.type))
    for (const f of custom) {
      let rows = f.items.map(rowFor).filter((r): r is Row => !!r)
      if (/MostRecent/i.test(f.sort)) rows = rows.sort((a, b) => lastOf(b) - lastOf(a))
      else if (/Alphabet/i.test(f.sort)) rows = rows.sort((a, b) => compareText(nameOf(a), nameOf(b)))
      for (const id of f.items) used.add(id)
      out.push({ key: f.id, title: f.type === 'Favorites' ? t('Favoriten') : f.name, rows, folder: f })
    }
    if (folders.length === 0) {
      const pinned = snapshot.chats.filter((c) => c.pinned)
      pinned.forEach((c) => used.add(c.id))
      if (pinned.length) out.push({ key: 'pinned', title: t('Angeheftet'), rows: pinned.map((c) => ({ type: 'chat', chat: c })) })
    }
    const rest = snapshot.chats.filter((c) => !used.has(c.id) && c.kind !== 'channel' && c.kind !== 'system' && (!c.hidden || c.id === selection.chatId))
    // Chats zu Terminen bekommen einen eigenen Abschnitt, damit sie die Chats mit Personen nicht verdrängen
    // (abschaltbar in Einstellungen › Darstellung)
    const row = (c: ChatSummary): Row => ({ type: 'chat', chat: c })
    const inMeetings = (c: ChatSummary) => groupMeetings && c.kind === 'meeting'
    out.push({ key: 'recent', title: t('Chats'), rows: rest.filter((c) => !inMeetings(c)).map(row) })
    out.push({ key: 'meetings', title: t('Meeting-Chats'), rows: rest.filter(inMeetings).map(row) })
    out.push({ key: 'teams', title: t('Teams und Kanäle'), rows: [], teams: true })
    return out
  }, [snapshot, channelIndex, selection.chatId, groupMeetings])

  // Auswahl auf den ersten Eintrag setzen, wenn noch keiner gewählt ist
  useEffect(() => {
    // Bei mehreren Konten nichts vorauswählen: Ein automatisch gewählter Chat wäre einer, den niemand geöffnet hat
    if (!active || multi || selection.chatId || selection.channelId || selection.newChat) return
    const first = sections.flatMap((s) => s.rows)[0]
    if (first?.type === 'chat') useStore.getState().select({ chatId: first.chat.id })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.accountId, sections.length, active, multi])

  const isSelected = (r: Row) =>
    active && !selection.newChat && (r.type === 'chat' ? r.chat.id === selection.chatId : r.channel.id === selection.channelId && !selection.chatId)

  const selectRow = (r: Row) => {
    const sel: Selection = r.type === 'chat' ? { chatId: r.chat.id, channelId: undefined, teamId: undefined, newChat: false } : { chatId: undefined, teamId: r.team.id, channelId: r.channel.id, newChat: false }
    useStore.getState().open(accountId, sel)
  }

  const favorites = snapshot?.folders?.find((f) => f.type === 'Favorites')
  const [drag, setDrag] = useState<{ id: string; from?: string } | null>(null)
  const [dropAt, setDropAt] = useState<{ folderId: string; index: number } | null>(null)

  // Ordner sofort lokal anpassen, damit die Liste ohne Verzögerung umspringt
  const patchFolders = (fn: (folders: ChatFolder[]) => ChatFolder[]) => {
    if (!snapshot) return
    useStore.setState((st) => {
      const snap = st.snapshots[accountId]
      if (!snap) return {}
      return { snapshots: { ...st.snapshots, [accountId]: { ...snap, folders: fn(snap.folders.map((f) => ({ ...f, items: [...f.items] }))) } } }
    })
  }
  const run = (p: Promise<unknown>) => p.catch((e: Error) => alert(t('Teams hat die Änderung abgelehnt: {error}', { error: e.message })))

  const moveInFolder = (folder: ChatFolder, id: string, index: number) => {
    const order = folder.items.filter((x) => x !== id)
    const at = Math.max(0, Math.min(index, order.length))
    order.splice(at, 0, id)
    patchFolders((fs) => fs.map((f) => (f.id === folder.id ? { ...f, items: order } : f)))
    void run(api.reorderFolder(accountId, folder.id, order))
  }
  const addToFolder = (folder: ChatFolder, id: string, index: number) => {
    patchFolders((fs) => fs.map((f) => (f.id === folder.id ? { ...f, items: [...f.items.slice(0, index), id, ...f.items.slice(index)] } : f)))
    void run(api.addToFolder(accountId, folder.id, id, index))
  }
  const removeFromFolder = (folder: ChatFolder, id: string) => {
    patchFolders((fs) => fs.map((f) => (f.id === folder.id ? { ...f, items: f.items.filter((x) => x !== id) } : f)))
    void run(api.removeFromFolder(accountId, folder.id, id))
  }

  // Stummschaltung sofort lokal zeigen, die Bestätigung kommt mit dem nächsten Snapshot
  const setMuted = (chat: ChatSummary, muted: boolean) => {
    const patch = (value: boolean) =>
      useStore.setState((st) => {
        const snap = st.snapshots[accountId]
        if (!snap) return {}
        return { snapshots: { ...st.snapshots, [accountId]: { ...snap, chats: snap.chats.map((c) => (c.id === chat.id ? { ...c, muted: value } : c)) } } }
      })
    patch(muted)
    void run(
      api.setChatMuted(accountId, chat.id, muted).catch((e) => {
        patch(!muted)
        throw e
      })
    )
  }

  const rowId = (r: Row) => (r.type === 'chat' ? r.chat.id : r.channel.id)

  const renderRow = (r: Row, sec: { folder?: ChatFolder; key: string }) => {
    const id = rowId(r)
    const folder = sec.folder
    const ordered = !!folder && /UserDefined/i.test(folder.sort)
    const idx = folder ? folder.items.indexOf(id) : -1
    const inFav = !!favorites?.items.includes(id)
    const row =
      r.type === 'chat' ? (
        <ChatRow chat={r.chat} compact={compact} selected={isSelected(r)} onSelect={() => selectRow(r)} />
      ) : (
        <ChannelRow team={r.team} channel={r.channel} showTeam selected={isSelected(r)} onSelect={() => selectRow(r)} />
      )
    const showLineBefore = dropAt && folder && dropAt.folderId === folder.id && dropAt.index === idx
    const showLineAfter = dropAt && folder && dropAt.folderId === folder.id && dropAt.index === idx + 1 && idx === folder.items.length - 1
    return (
      <Menu key={id} openOnContext positioning="below-start">
        <MenuTrigger disableButtonEnhancement>
          <div
            draggable
            className={`drag-row ${drag?.id === id ? 'dragging' : ''}`}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', id)
              setDrag({ id, from: folder?.id })
            }}
            onDragEnd={() => {
              setDrag(null)
              setDropAt(null)
            }}
            onDragOver={(e) => {
              if (!drag || !folder || !ordered) return
              e.preventDefault()
              const rect = e.currentTarget.getBoundingClientRect()
              const after = e.clientY > rect.top + rect.height / 2
              const index = idx + (after ? 1 : 0)
              if (dropAt?.folderId !== folder.id || dropAt.index !== index) setDropAt({ folderId: folder.id, index })
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (!drag || !folder || !dropAt) return
              if (drag.from === folder.id) {
                const cur = folder.items.indexOf(drag.id)
                moveInFolder(folder, drag.id, dropAt.index > cur ? dropAt.index - 1 : dropAt.index)
              } else if (!folder.items.includes(drag.id)) addToFolder(folder, drag.id, dropAt.index)
              setDrag(null)
              setDropAt(null)
            }}
          >
            {showLineBefore && <div className="drop-line" />}
            {row}
            {showLineAfter && <div className="drop-line" />}
          </div>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {r.type === 'chat' && r.chat.unread && r.chat.lastMessage && (
              <MenuItem onClick={() => void api.markRead(accountId, r.chat.id, r.chat.lastMessage!.id)}>{t('Als gelesen markieren')}</MenuItem>
            )}
            {r.type === 'chat' && r.chat.kind !== 'self' && (
              <MenuItem onClick={() => setMuted(r.chat, !r.chat.muted)}>{r.chat.muted ? t('Stummschaltung aufheben') : t('Stummschalten')}</MenuItem>
            )}
            {favorites && !inFav && <MenuItem onClick={() => addToFolder(favorites, id, favorites.items.length)}>{t('Zu Favoriten hinzufügen')}</MenuItem>}
            {favorites && inFav && <MenuItem onClick={() => removeFromFolder(favorites, id)}>{t('Aus Favoriten entfernen')}</MenuItem>}
            {folder && ordered && idx > 0 && <MenuItem onClick={() => moveInFolder(folder, id, idx - 1)}>{t('Nach oben')}</MenuItem>}
            {folder && ordered && idx >= 0 && idx < folder.items.length - 1 && <MenuItem onClick={() => moveInFolder(folder, id, idx + 1)}>{t('Nach unten')}</MenuItem>}
            {folder && folder.type !== 'Favorites' && <MenuItem onClick={() => removeFromFolder(folder, id)}>{t('Aus Abschnitt „{name}“ entfernen', { name: folder.name })}</MenuItem>}
          </MenuList>
        </MenuPopover>
      </Menu>
    )
  }

  const teamsSection = () => {
    if (filter === 'meetings' || filter === 'chats') return null
    const teams = (snapshot?.teams ?? []).filter(
      (t) =>
        !t.isArchived &&
        (filter !== 'unread' || t.channels.some((c) => c.unread)) &&
        (!q || t.displayName.toLowerCase().includes(q) || t.channels.some((c) => c.displayName.toLowerCase().includes(q)))
    )
    return teams
      .sort((a, b) => compareText(a.displayName, b.displayName))
      .map((tm) => {
        const open = openTeams[tm.id] ?? (q.length > 0 || (active && tm.channels.some((c) => c.id === selection.channelId)))
        const channels = tm.channels.filter((c) => (filter === 'unread' ? c.unread : true) && (!q || c.displayName.toLowerCase().includes(q) || tm.displayName.toLowerCase().includes(q)))
        return (
          <div key={tm.id}>
            <div className={`list-item compact ${tm.unread ? 'unread' : ''}`} onClick={() => setOpenTeams({ ...openTeams, [tm.id]: !open })}>
              <span style={{ width: 16, display: 'inline-flex', color: 'var(--fg-3)' }}>{open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}</span>
              <TeamAvatar team={tm} size={24} />
              <div className="body">
                <div className="row1">
                  <span className="name">{tm.displayName}</span>
                  {/* Zugeklappt: Entwurf in einem der Kanäle */}
                  {!open && tm.channels.some((c) => drafted.split('\n').includes(c.id)) && <Edit16Regular className="draft-icon" aria-label={t('Entwurf')} />}
                </div>
              </div>
            </div>
            {open &&
              channels.map((c) => (
                <ChannelRow key={c.id} team={tm} channel={c} indent selected={active && c.id === selection.channelId && !selection.chatId} onSelect={() => selectRow({ type: 'channel', team: tm, channel: c })} />
              ))}
          </div>
        )
      })
  }

  // Alle Einträge eines Blocks, die ein Kriterium erfüllen, ohne doppelte, neueste zuerst.
  // Kanäle kommen aus allen Teams, nicht nur aus Ordnern.
  const collect = (keep: (r: Row) => boolean, withChannels: boolean): Row[] => {
    const seen = new Set<string>()
    const rows: Row[] = []
    const add = (r: Row) => {
      const id = rowId(r)
      if (seen.has(id) || !keep(r)) return
      seen.add(id)
      rows.push(r)
    }
    for (const sec of sections) sec.rows.forEach(add)
    if (withChannels) for (const t of snapshot?.teams ?? []) if (!t.isArchived) for (const c of t.channels) add({ type: 'channel', team: t, channel: c })
    return rows.sort((a, b) => lastOf(b) - lastOf(a))
  }
  // Die Filter Chats und Besprechungen blenden Kanäle aus Teams aus
  const filterShowsChannels = filter !== 'meetings' && filter !== 'chats'

  // Zahl im Kopf: ungelesene Einträge des Kontos unter dem gewählten Filter
  const unreadCount = head && snapshot ? collect((r) => isUnreadRow(r) && matches(r), filterShowsChannels).length : 0

  let body: JSX.Element | null
  if (mode === 'collapsed') {
    body = null
  } else if (!snapshot) {
    body = <div style={{ padding: multi ? '6px 12px 10px' : 20, color: 'var(--fg-3)' }}>{t('Chats werden geladen …')}</div>
  } else {
    body = (
      <>
        {sections.map((sec) => {
          const rows = sec.rows.filter(matches)
          if (!sec.teams && rows.length === 0) return null
          // Mandanten ohne Teams (häufig bei Gastzugängen) brauchen keinen leeren Abschnitt
          if (sec.teams && !snapshot.teams.some((t) => !t.isArchived)) return null
          const isCollapsed = collapsed[sec.key]
          return (
            <div key={sec.key}>
              <button className="section-title" onClick={() => setCollapsed({ ...collapsed, [sec.key]: !isCollapsed })}>
                {isCollapsed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
                {sec.title}
              </button>
              {!isCollapsed && (sec.teams ? teamsSection() : rows.slice(0, sec.key === 'recent' || sec.key === 'meetings' ? limit : undefined).map((r) => renderRow(r, sec)))}
              {!isCollapsed && sec.folder && /UserDefined/i.test(sec.folder.sort) && drag && !sec.folder.items.includes(drag.id) && (
                <div
                  className="drop-zone"
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDropAt({ folderId: sec.folder!.id, index: sec.folder!.items.length })
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    addToFolder(sec.folder!, drag.id, sec.folder!.items.length)
                    setDrag(null)
                    setDropAt(null)
                  }}
                >
                  {t('Hierher ziehen, um zu „{name}“ hinzuzufügen', { name: sec.title })}
                </div>
              )}
            </div>
          )
        })}
      </>
    )
  }

  if (!head) return body
  return (
    <>
      {head(unreadCount)}
      <div ref={bodyRef}>{body}</div>
    </>
  )
}

const NO_SELECTION: Selection = {}

function lastOf(r: Row): number {
  return r.type === 'chat' ? r.chat.lastMessage?.time ?? r.chat.lastActivity : r.channel.lastActivity ?? 0
}
function nameOf(r: Row): string {
  return r.type === 'chat' ? r.chat.title : r.channel.displayName
}

function ChatRow({ chat, selected, compact, onSelect }: { chat: ChatSummary; selected: boolean; compact: boolean; onSelect: () => void }): JSX.Element {
  const accountId = useScopedAccountId()
  const inCall = useStore(
    (s) => !!s.callState && s.callState.accountId === accountId && s.callState.title !== '' && (s.callState.conversationId === chat.id || (chat.kind === 'meeting' && s.callState.title === chat.title))
  )
  const hover = useHoverPrefetch(() => !selected && prefetchChat(accountId, chat))
  // Im offenen Chat steht der Entwurf ohnehin im Eingabefeld
  const draft = useDrafts((s) => (selected ? undefined : draftFor(s.drafts, accountId, chat.id)?.text))
  const lm = chat.lastMessage
  let preview = lm?.text ?? ''
  if (lm && preview) {
    if (lm.isMine) preview = t('Du: {text}', { text: preview })
    else if (chat.kind !== 'oneOnOne' && lm.fromName) preview = `${lm.fromName.split(/[\s,]+/)[0]}: ${preview}`
  }
  return (
    <div className={`list-item ${compact ? 'compact' : ''} ${selected ? 'selected' : ''} ${chat.unread && !chat.muted ? 'unread' : ''}`} onClick={onSelect} {...hover}>
      <span style={{ width: compact ? 16 : 0 }} />
      <ChatAvatar chat={chat} size={compact ? 24 : 32} />
      <div className="body">
        <div className="row1">
          <span className="name">{chat.title}</span>
          {chat.muted && <AlertOff16Regular style={{ color: 'var(--fg-4)', flexShrink: 0 }} />}
          {inCall && <Video16Filled style={{ color: 'var(--brand-fg)', flexShrink: 0 }} />}
          {compact && draft !== undefined && <Edit16Regular className="draft-icon" aria-label={t('Entwurf')} />}
          {!compact && <span className="time">{listTime(lm?.time ?? chat.lastActivity)}</span>}
        </div>
        {!compact && (
          <div className="preview">
            {draft !== undefined ? (
              <>
                <span className="draft-label">{t('Entwurf:')}</span> {draft}
              </>
            ) : (
              preview || (chat.kind === 'meeting' ? t('Besprechung') : '\u00a0')
            )}
          </div>
        )}
      </div>
      {chat.unread && !chat.muted && <span className="dot" />}
    </div>
  )
}

function ChannelRow({ team, channel, selected, onSelect, showTeam, indent }: { team: Team; channel: Channel; selected: boolean; onSelect: () => void; showTeam?: boolean; indent?: boolean }): JSX.Element {
  const accountId = useScopedAccountId()
  const hover = useHoverPrefetch(() => !selected && prefetchChannel(accountId, team.id, channel.id))
  const hasDraft = useDrafts((s) => !selected && !!draftFor(s.drafts, accountId, channel.id, true))
  return (
    <div className={`list-item compact ${selected ? 'selected' : ''} ${channel.unread ? 'unread' : ''}`} onClick={onSelect} title={`${team.displayName} › ${channel.displayName}`} {...hover}>
      <span style={{ width: indent ? 44 : 16 }} />
      {showTeam && <TeamAvatar team={team} size={24} />}
      <div className="body">
        <div className="row1">
          <span className="name" style={{ flex: '0 1 auto' }}>{channel.displayName}</span>
          {channel.membershipType === 'private' && <LockClosed12Regular style={{ color: 'var(--fg-3)', flexShrink: 0 }} />}
          {hasDraft && <Edit16Regular className="draft-icon" aria-label={t('Entwurf')} />}
        </div>
      </div>
      {channel.unread && <span className="dot" />}
    </div>
  )
}

// Neuer Chat beginnt im Hauptkonto. Das Konto lässt sich im Kopf wählen, dann wandert der neue Chat
// in dieses Konto: Personen und der fertige Chat gehören dorthin.
export function startNewChat(): void {
  const s = useStore.getState()
  const primary = primaryAccountId(s.accounts, s.settings?.primaryAccountId)
  if (primary) s.open(primary, { newChat: true, chatId: undefined, channelId: undefined }, 'chat')
}

function NewChat(): JSX.Element {
  const { account, snapshot } = useCurrent()
  const [picked, setPicked] = useState<Person[]>([])
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Person[]>([])
  const [active, setActive] = useState(0)
  const [topic, setTopic] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!account || q.trim().length < 2) {
      setResults([])
      return
    }
    // Eine Antwort, die erst nach der nächsten Eingabe oder Auswahl ankommt, verwerfen.
    // Sonst taucht eine gerade gewählte Person wieder in der Liste auf.
    let alive = true
    const t = setTimeout(
      () =>
        void api
          .searchPeople(account.id, q)
          .then((r) => {
            if (!alive) return
            setResults(r.filter((p) => !picked.some((x) => x.mri === p.mri)))
            setActive(0)
          })
          .catch(() => undefined),
      220
    )
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q, account, picked])

  const pick = (p: Person) => {
    setPicked([...picked, p])
    setQ('')
    setResults([])
    setActive(0)
    inputRef.current?.focus()
  }

  // Vorhandenen Chat mit genau diesen Personen anzeigen
  const existing = useMemo(() => {
    if (picked.length !== 1 || !snapshot) return undefined
    return snapshot.chats.find((c) => c.kind === 'oneOnOne' && c.members[0] === picked[0].mri)
  }, [picked, snapshot])

  if (existing) {
    return (
      <div className="main-pane" style={{ position: 'relative' }}>
        <ToBar account={account} picked={picked} setPicked={setPicked} q={q} setQ={setQ} inputRef={inputRef} results={results} active={active} setActive={setActive} pick={pick} />
        <ConversationView key={`${account?.id}|${existing.id}`} chat={existing} />
      </div>
    )
  }

  return (
    <div className="main-pane" style={{ position: 'relative' }}>
      <ToBar account={account} picked={picked} setPicked={setPicked} q={q} setQ={setQ} inputRef={inputRef} results={results} active={active} setActive={setActive} pick={pick} />
      {picked.length > 1 && (
        <div style={{ padding: '8px 20px', borderBottom: '1px solid var(--border)' }}>
          <Input placeholder={t('Gruppenname (optional)')} value={topic} onChange={(_e, d) => setTopic(d.value)} style={{ width: 360 }} />
        </div>
      )}
      <div className="empty-state">
        {picked.length === 0 ? <div>{t('Gib oben Namen oder E-Mail-Adressen ein, um einen neuen Chat zu beginnen.')}</div> : <div>{t('Neue Unterhaltung mit {names}', { names: picked.map((p) => p.displayName).join(', ') })}</div>}
      </div>
      <Composer
        disabled={!account || picked.length === 0}
        placeholder={t('Neue Nachricht eingeben')}
        gifSearch={account ? (q) => api.searchGifs(account.id, q) : undefined}
        onSend={async (p) => {
          if (!account) return
          const id = await api.createChat(account.id, picked.map((x) => x.mri), picked.length > 1 && topic.trim() ? topic.trim() : undefined)
          await api.sendMessage(account.id, id, p.html, { importance: p.importance, files: p.files })
          useStore.getState().select({ chatId: id, newChat: false }, 'chat')
          void api.refresh(account.id)
        }}
      />
    </div>
  )
}

function ToBar(props: {
  account?: AccountInfo
  picked: Person[]
  setPicked: (p: Person[]) => void
  q: string
  setQ: (s: string) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  results: Person[]
  active: number
  setActive: (n: number) => void
  pick: (p: Person) => void
}): JSX.Element {
  const { account, picked, setPicked, q, setQ, inputRef, results, active, setActive, pick } = props
  return (
    <div className="pane-header" style={{ height: 'auto', minHeight: 56, flexWrap: 'wrap', paddingTop: 8, paddingBottom: 8, position: 'relative' }}>
      <ChatAccountPicker account={account} onChange={() => setPicked([])} />
      <span style={{ color: 'var(--fg-3)' }}>{t('An:')}</span>
      {picked.map((p) => (
        <span key={p.mri} className="chip">
          {p.displayName}
          <button onClick={() => setPicked(picked.filter((x) => x.mri !== p.mri))}>
            <Dismiss16Regular />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={picked.length ? '' : t('Namen, E-Mail-Adresse oder Gruppe eingeben')}
        style={{ flex: 1, minWidth: 200, border: 0, outline: 'none', background: 'transparent', font: 'inherit', color: 'var(--fg)' }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive(Math.min(active + 1, results.length - 1))
          if (e.key === 'ArrowUp') setActive(Math.max(active - 1, 0))
          if (e.key === 'Enter' && results[active]) pick(results[active])
          if (e.key === 'Backspace' && !q && picked.length) setPicked(picked.slice(0, -1))
        }}
      />
      {results.length > 0 && (
        <div className="search-results" style={{ top: '100%', left: 60, transform: 'none', width: 420 }}>
          {results.map((p, i) => (
            <div key={p.mri} className={`person-row ${i === active ? 'active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
              <PersonAvatar mri={p.mri} name={p.displayName} size={28} />
              <div>
                <div className="p-name">{p.displayName}</div>
                <div className="p-sub">{[p.jobTitle, p.email].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Konto des neuen Chats, nur bei mehreren Konten. Personen sind je Konto andere (Gäste haben eine
// eigene ID im Mandanten), deshalb leert ein Wechsel die Auswahl.
function ChatAccountPicker({ account, onChange }: { account?: AccountInfo; onChange: () => void }): JSX.Element | null {
  const { accounts, multi, color } = useAccounts()
  if (!multi || !account) return null
  return (
    <>
      <span style={{ color: 'var(--fg-3)' }}>{t('Konto:')}</span>
      <Dropdown
        className="newchat-account"
        appearance="filled-lighter"
        size="small"
        value={accountTitle(account).name}
        selectedOptions={[account.id]}
        onOptionSelect={(_e, d) => {
          if (!d.optionValue || d.optionValue === account.id) return
          onChange()
          useStore.getState().open(d.optionValue, { newChat: true, chatId: undefined, channelId: undefined }, 'chat')
        }}
        button={{ children: <ChatAccount a={account} color={color(account.id)} /> }}
        listbox={{ className: 'newchat-account-list' }}
      >
        {accounts.map((a) => (
          <Option key={a.id} value={a.id} text={accountTitle(a).name} disabled={a.status !== 'ready'}>
            <ChatAccount a={a} color={color(a.id)} />
          </Option>
        ))}
      </Dropdown>
      <span className="newchat-sep" />
    </>
  )
}

function ChatAccount({ a, color }: { a: AccountInfo; color: string }): JSX.Element {
  const { name, sub } = accountTitle(a)
  return (
    <span className="newchat-acct">
      <span className="acct-dot" style={{ background: color }} />
      <span className="newchat-acct-name">{name}</span>
      {sub && <span className="newchat-acct-sub">{sub}</span>}
    </span>
  )
}
