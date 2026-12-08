import { Input, Tooltip } from '@fluentui/react-components'
import { ArrowSync20Regular, ChevronDown16Regular, ChevronRight16Regular, Folder20Regular, Globe20Regular, History20Regular, PeopleSwap20Regular, PeopleTeam20Regular, Search20Regular } from '@fluentui/react-icons'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DriveLocation, DriveSources } from '@shared/types'
import { msg, t, type Msg } from '@shared/i18n'
import { accountTitle } from '@shared/accounts'
import { api } from '../api'
import { accountColor, ipcErrorText } from '../lib/calendar'
import { driveKey } from '../lib/drive'
import { usePrimaryAccount, useStore } from '../store'
import { DriveBrowser } from '../components/DriveBrowser'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'

type Sel = { accountId: string; loc: DriveLocation; name: string }

const PLACES: { kind: 'my' | 'recent' | 'shared'; label: Msg; icon: JSX.Element }[] = [
  { kind: 'my', label: msg('Meine Dateien'), icon: <Folder20Regular /> },
  { kind: 'recent', label: msg('Zuletzt verwendet##Dateien'), icon: <History20Regular /> },
  { kind: 'shared', label: msg('Für mich freigegeben'), icon: <PeopleSwap20Regular /> }
]

// Über den Wechsel der Ansicht hinweg: was offen war, Teams und Websites je Konto
let lastSel: Sel | null = null
const sourceCache = new Map<string, DriveSources>()
let lastCollapsed: string[] = []

// Dateien aller Konten in OneDrive und SharePoint. Links je Konto die festen Orte, Teams und
// SharePoint-Websites, rechts die Liste. Gastmandanten fehlen: Ihr Graph-Token gehört zum Heimatmandanten.
export function FilesView(): JSX.Element {
  const all = useStore((s) => s.accounts)
  const accounts = useMemo(() => all.filter((a) => !a.parentId), [all])
  const ids = useMemo(() => accounts.map((a) => a.id), [accounts])
  const multi = accounts.length > 1
  const primaryId = usePrimaryAccount()?.id
  const color = useCallback((id: string) => accountColor(ids, id), [ids])
  const readyKey = accounts.filter((a) => a.status === 'ready').map((a) => a.id).join(',')

  const [sel, setSel] = useState<Sel | null>(() => (lastSel && ids.includes(lastSel.accountId) ? lastSel : null))
  const [sources, setSources] = useState<Record<string, DriveSources | { error: string }>>(() => Object.fromEntries([...sourceCache]))
  const [collapsed, setCollapsed] = useState<string[]>(lastCollapsed)
  const [query, setQuery] = useState(sel?.loc.kind === 'search' ? sel.loc.query : '')
  const [reload, setReload] = useState(0)

  // Ohne Auswahl: „Meine Dateien“ des Hauptkontos, sonst des ersten verbundenen
  useEffect(() => {
    if (sel && ids.includes(sel.accountId)) return
    const first = accounts.find((a) => a.id === primaryId && a.status === 'ready') ?? accounts.find((a) => a.status === 'ready') ?? accounts[0]
    if (first) setSel({ accountId: first.id, loc: { kind: 'my' }, name: t('Meine Dateien') })
  }, [sel, ids, accounts, primaryId])

  useEffect(() => {
    lastSel = sel
  }, [sel])
  useEffect(() => {
    lastCollapsed = collapsed
  }, [collapsed])

  // Teams und Websites der verbundenen Konten
  useEffect(() => {
    let alive = true
    for (const id of readyKey.split(',').filter(Boolean)) {
      if (reload === 0 && sourceCache.has(id)) continue
      api
        .getDriveSources(id)
        .then((s) => {
          sourceCache.set(id, s)
          if (alive) setSources((cur) => ({ ...cur, [id]: s }))
        })
        .catch((e) => alive && setSources((cur) => ({ ...cur, [id]: { error: ipcErrorText(e) } })))
    }
    return () => {
      alive = false
    }
  }, [readyKey, reload])

  const toggle = (k: string) => setCollapsed((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]))
  const isSel = (accountId: string, loc: DriveLocation) => !!sel && sel.accountId === accountId && driveKey(accountId, sel.loc) === driveKey(accountId, loc)

  const search = () => {
    const q = query.trim()
    if (!q || !sel) return
    setSel({ accountId: sel.accountId, loc: { kind: 'search', query: q }, name: t('Suche: „{query}“', { query: q }) })
  }

  if (!accounts.length) {
    return (
      <div className="main-pane">
        <div className="empty-state">
          <h2>{t('Keine Dateien')}</h2>
          <div>{t('Gastzugänge haben kein eigenes OneDrive.')}</div>
        </div>
      </div>
    )
  }

  const selAccount = sel ? accounts.find((a) => a.id === sel.accountId) : undefined

  return (
    <div className="files">
      <div className="list-pane mail-folders">
        <div className="list-header">
          <h1>{t('Dateien')}</h1>
          <Tooltip content={t('Teams und Websites neu laden')} relationship="label">
            <button className="icon-btn" onClick={() => setReload((n) => n + 1)}>
              <ArrowSync20Regular />
            </button>
          </Tooltip>
        </div>
        <div className="files-search">
          <Input
            size="small"
            contentBefore={<Search20Regular />}
            placeholder={multi && selAccount ? t('In {account} suchen', { account: accountTitle(selAccount).name }) : t('Dateien suchen')}
            value={query}
            onChange={(_e, d) => setQuery(d.value)}
            onKeyDown={(e) => e.key === 'Enter' && search()}
            style={{ width: '100%' }}
          />
        </div>
        <div className="list-scroll">
          {accounts.map((a) => {
            const src = sources[a.id]
            const isCollapsed = collapsed.includes(a.id)
            const teams = src && 'teams' in src ? src.teams : []
            const sites = src && 'sites' in src ? src.sites : []
            const err = src?.error
            return (
              <div key={a.id}>
                {multi && (
                  <button className="section-title" title={a.upn} onClick={() => toggle(a.id)}>
                    {isCollapsed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
                    <span className="acct-dot" style={{ background: color(a.id) }} />
                    <span>{accountTitle(a).name}</span>
                  </button>
                )}
                {!isCollapsed && (
                  <>
                    {a.status !== 'ready' && <div className="folder-note">{t('Nicht verbunden')}</div>}
                    {PLACES.map((p) => (
                      <button
                        key={p.kind}
                        className={`folder-row ${isSel(a.id, { kind: p.kind }) ? 'selected' : ''}`}
                        onClick={() => setSel({ accountId: a.id, loc: { kind: p.kind }, name: t(p.label) })}
                      >
                        {p.icon}
                        <span className="name">{t(p.label)}</span>
                      </button>
                    ))}
                    <SourceGroup
                      title={t('Teams')}
                      open={!collapsed.includes(`${a.id}|teams`)}
                      onToggle={() => toggle(`${a.id}|teams`)}
                      empty={a.status === 'ready' && !src ? t('Lädt …') : teams.length === 0 && !err ? t('Keine Teams') : undefined}
                    >
                      {teams.map((s) => {
                        const loc: DriveLocation = { kind: 'group', groupId: s.id }
                        return (
                          <button key={s.id} className={`folder-row ${isSel(a.id, loc) ? 'selected' : ''}`} title={s.name} onClick={() => setSel({ accountId: a.id, loc, name: s.name })}>
                            <PeopleTeam20Regular />
                            <span className="name">{s.name}</span>
                          </button>
                        )
                      })}
                    </SourceGroup>
                    <SourceGroup
                      title={t('Websites')}
                      open={!collapsed.includes(`${a.id}|sites`)}
                      onToggle={() => toggle(`${a.id}|sites`)}
                      empty={a.status === 'ready' && !src ? t('Lädt …') : sites.length === 0 && !err ? t('Keine Websites') : undefined}
                    >
                      {sites.map((s) => {
                        const loc: DriveLocation = { kind: 'site', siteId: s.id }
                        return (
                          <button key={s.id} className={`folder-row ${isSel(a.id, loc) ? 'selected' : ''}`} title={s.webUrl ?? s.name} onClick={() => setSel({ accountId: a.id, loc, name: s.name })}>
                            <Globe20Regular />
                            <span className="name">{s.name}</span>
                          </button>
                        )
                      })}
                    </SourceGroup>
                    {err && (
                      <div className="folder-note" title={err}>
                        {err}
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </div>
        <PaneResizer column={COLUMNS.mailFolders} />
      </div>
      {sel && (
        <DriveBrowser
          key={driveKey(sel.accountId, sel.loc)}
          accountId={sel.accountId}
          root={sel.loc}
          rootName={sel.name}
          aside={
            multi && selAccount ? (
              <span className="mail-acct" title={selAccount.upn}>
                <span className="acct-dot" style={{ background: color(selAccount.id) }} />
                {accountTitle(selAccount).name}
              </span>
            ) : undefined
          }
        />
      )}
    </div>
  )
}

function SourceGroup({ title, open, onToggle, empty, children }: { title: string; open: boolean; onToggle: () => void; empty?: string; children: React.ReactNode }): JSX.Element {
  return (
    <>
      <button className="files-group" onClick={onToggle} aria-expanded={open}>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
        <span>{title}</span>
      </button>
      {open && (empty ? <div className="folder-note">{empty}</div> : children)}
    </>
  )
}
