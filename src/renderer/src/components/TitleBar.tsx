import { Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Tooltip } from '@fluentui/react-components'
import { ArrowLeft20Regular, ArrowRight20Regular, Search20Regular, MoreHorizontal20Regular, Settings20Regular, ArrowSync20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { orderAccounts, primaryAccountId } from '@shared/accounts'
import { interleave, searchChannels, searchChats } from '@shared/search'
import type { Person } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import { AccountScope, useStore } from '../store'
import { AccountTag, useAccounts } from './AccountGroups'
import { ChatAvatar, PersonAvatar, TeamAvatar } from './Avatars'
import { ProfileMenu } from './ProfileMenu'

export function TitleBar(): JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const back = useStore((s) => s.back.length)
  const fwd = useStore((s) => s.forward.length)

  return (
    <div className="titlebar">
      <div className="nav-arrows">
        <button className="icon-btn" disabled={!back} onClick={() => useStore.getState().goBack()} title={t('Zurück')}>
          <ArrowLeft20Regular />
        </button>
        <button className="icon-btn" disabled={!fwd} onClick={() => useStore.getState().goForward()} title={t('Vorwärts')}>
          <ArrowRight20Regular />
        </button>
      </div>
      <div className="search">
        <GlobalSearch />
      </div>
      <div className="right">
        <Menu positioning="below-end">
          <MenuTrigger disableButtonEnhancement>
            <button className="icon-btn" title={t('Einstellungen und mehr')}>
              <MoreHorizontal20Regular />
            </button>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<Settings20Regular />} onClick={() => useStore.getState().openSettings()}>
                {t('Einstellungen')}
              </MenuItem>
              {accounts.length > 0 && (
                <MenuItem icon={<ArrowSync20Regular />} onClick={() => accounts.forEach((a) => void api.refresh(a.id))}>
                  {accounts.length > 1 ? t('Daten aller Konten neu laden') : t('Daten neu laden')}
                </MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
        <ProfileMenu />
      </div>
    </div>
  )
}

export function statusText(s: string): string {
  switch (s) {
    case 'ready':
      return t('Verbunden')
    case 'login-required':
      return t('Anmeldung erforderlich')
    case 'connecting':
      return t('Verbindung wird hergestellt …')
    case 'starting':
      return t('Wird gestartet …')
    case 'error':
      return t('Fehler')
    default:
      return s
  }
}

type PersonHit = { accountId: string; item: Person }

// Sucht in allen Konten und Gastmandanten. Treffer öffnen im Konto, aus dem sie stammen.
function GlobalSearch(): JSX.Element {
  const { accounts, multi, color, byId } = useAccounts()
  const snapshots = useStore((s) => s.snapshots)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState<PersonHit[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  // Personen zuerst im Hauptkonto suchen, dann in der Reihenfolge der Chatliste
  const searchable = useMemo(() => {
    const ready = accounts.filter((a) => a.status === 'ready')
    const primary = primaryAccountId(accounts, useStore.getState().settings?.primaryAccountId)
    return [...ready.filter((a) => a.id === primary), ...ready.filter((a) => a.id !== primary)].map((a) => a.id)
  }, [accounts])
  const searchKey = searchable.join(',')

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.metaKey && (e.key === 'e' || e.key === 'f') && !e.shiftKey) {
        e.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  useEffect(() => {
    const ids = searchKey.split(',').filter(Boolean)
    if (!ids.length || q.trim().length < 2) {
      setPeople([])
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      // Ein Konto, das nicht antwortet, hält die anderen nicht auf
      void Promise.all(ids.map((id) => api.searchPeople(id, q).then((items) => ({ accountId: id, items }), () => ({ accountId: id, items: [] as Person[] })))).then(
        (lists) => alive && setPeople(interleave(lists))
      )
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, searchKey])

  const sources = useMemo(() => orderAccounts(accounts).flatMap((a) => (snapshots[a.id] ? [{ accountId: a.id, chats: snapshots[a.id].chats, teams: snapshots[a.id].teams }] : [])), [accounts, snapshots])
  const chats = useMemo(() => searchChats(sources, q), [q, sources])
  const channels = useMemo(() => searchChannels(sources, q), [q, sources])

  const close = () => {
    setOpen(false)
    setQ('')
    inputRef.current?.blur()
  }

  const openPerson = async (p: PersonHit) => {
    close()
    const id = await api.createChat(p.accountId, [p.item.mri])
    useStore.getState().open(p.accountId, { chatId: id, newChat: false, channelId: undefined }, 'chat')
  }
  const openChat = (accountId: string, chatId: string) => {
    useStore.getState().open(accountId, { chatId, newChat: false, channelId: undefined }, 'chat')
    close()
  }
  const tag = (accountId: string) => (multi ? <AccountTag account={byId(accountId)} color={color(accountId)} /> : null)

  return (
    <div style={{ position: 'relative', width: '100%', display: 'flex', justifyContent: 'center' }}>
      <div className="search-box">
        <Search20Regular />
        <input
          ref={inputRef}
          placeholder={t('Suchen (⌘E)')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 200)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
            if (e.key === 'Enter') {
              if (chats[0]) openChat(chats[0].accountId, chats[0].item.id)
              else if (people[0]) void openPerson(people[0])
            }
          }}
        />
      </div>
      {open && q.trim().length > 0 && (chats.length > 0 || people.length > 0 || channels.length > 0) && (
        <div className="search-results" onMouseDown={(e) => e.preventDefault()}>
          {chats.length > 0 && <div className="group-title">{t('Chats')}</div>}
          {chats.map(({ accountId, item: c }) => (
            <AccountScope.Provider key={`${accountId}|${c.id}`} value={accountId}>
              <div className="person-row" onClick={() => openChat(accountId, c.id)}>
                <ChatAvatar chat={c} size={28} />
                <div className="p-name grow">{c.title}</div>
                {tag(accountId)}
              </div>
            </AccountScope.Provider>
          ))}
          {channels.length > 0 && <div className="group-title">{t('Kanäle')}</div>}
          {channels.map(({ accountId, item: { team, channel } }) => (
            <AccountScope.Provider key={`${accountId}|${channel.id}`} value={accountId}>
              <div
                className="person-row"
                onClick={() => {
                  useStore.getState().open(accountId, { chatId: undefined, newChat: false, teamId: team.id, channelId: channel.id }, 'chat')
                  close()
                }}
              >
                <TeamAvatar team={team} size={28} />
                <div className="grow">
                  <div className="p-name">{channel.displayName}</div>
                  <div className="p-sub">{team.displayName}</div>
                </div>
                {tag(accountId)}
              </div>
            </AccountScope.Provider>
          ))}
          {people.length > 0 && <div className="group-title">{t('Personen')}</div>}
          {people.map((p) => (
            <div key={`${p.accountId}|${p.item.mri}`} className="person-row" onClick={() => void openPerson(p)}>
              <PersonAvatar mri={p.item.mri} name={p.item.displayName} size={28} accountId={p.accountId} />
              <div className="grow">
                <div className="p-name">{p.item.displayName}</div>
                <div className="p-sub">{[p.item.jobTitle, p.item.email].filter(Boolean).join(' · ')}</div>
              </div>
              {tag(p.accountId)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function Tip({ content, children }: { content: string; children: JSX.Element }): JSX.Element {
  return (
    <Tooltip content={content} relationship="label" withArrow>
      {children}
    </Tooltip>
  )
}
