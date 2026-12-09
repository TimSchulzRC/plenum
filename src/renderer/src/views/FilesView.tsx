import { Input, Tooltip } from '@fluentui/react-components'
import {
  ArrowSync20Regular,
  ChevronDown12Regular,
  ChevronDown16Regular,
  ChevronRight12Regular,
  ChevronRight16Regular,
  Folder20Regular,
  Globe20Regular,
  History20Regular,
  PeopleSwap20Regular,
  PeopleTeam20Regular,
  Search20Regular
} from '@fluentui/react-icons'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DriveLocation, DriveSources } from '@shared/types'
import { getLocale, msg, t, type Msg } from '@shared/i18n'
import { accountTitle } from '@shared/accounts'
import { api } from '../api'
import { accountColor, ipcErrorText } from '../lib/calendar'
import { ancestorKeys, cachedPage, childFolders, driveKey, expandable, onPageStored, storePage, type Crumb } from '../lib/drive'
import { usePrimaryAccount, useStore } from '../store'
import { DriveBrowser } from '../components/DriveBrowser'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'

// Was rechts offen ist: Pfad ab dem Ort in der Seitenleiste. visit zählt jeden Klick, damit ein erneuter
// Klick auf denselben Ort zu dessen Wurzel zurückspringt und eine offene Vorschau schließt.
type Sel = { accountId: string; path: Crumb[]; visit: number }

// Unterordner im Baum: geladen, lädt oder Fehler
type Children = Crumb[] | 'loading' | { error: string }

// Der Baum lädt höchstens so viele Seiten eines Ordners (je 200 Einträge)
const TREE_PAGES = 5

const PLACES: { kind: 'my' | 'recent' | 'shared'; label: Msg; icon: JSX.Element }[] = [
  { kind: 'my', label: msg('Meine Dateien'), icon: <Folder20Regular /> },
  { kind: 'recent', label: msg('Zuletzt verwendet##Dateien'), icon: <History20Regular /> },
  { kind: 'shared', label: msg('Für mich freigegeben'), icon: <PeopleSwap20Regular /> }
]

// Über den Wechsel der Ansicht hinweg: was offen war, Teams und Websites je Konto
let lastSel: Sel | null = null
const sourceCache = new Map<string, DriveSources>()
// Jüngste Anfrage je Konto: nur sie darf den Cache setzen oder leeren
const sourceSeq = new Map<string, number>()
let lastCollapsed: string[] = []
let lastExpanded: string[] = []
const treeCache = new Map<string, Children>()
let visits = 0
// Steigt mit „Neu laden“: Antworten älterer Baum-Anfragen gelten dann nicht mehr
let treeGen = 0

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
  // Pfad, den die Liste gerade zeigt (auch nach Navigation in der Liste)
  const [current, setCurrent] = useState<Crumb[]>(() => sel?.path ?? [])
  const [expanded, setExpanded] = useState<string[]>(lastExpanded)
  const [children, setChildren] = useState<Record<string, Children>>(() => Object.fromEntries([...treeCache]))
  const collator = useMemo(() => new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' }), [])
  const [sources, setSources] = useState<Record<string, DriveSources | { error: string }>>(() => Object.fromEntries([...sourceCache]))
  const [collapsed, setCollapsed] = useState<string[]>(lastCollapsed)
  const [query, setQuery] = useState(sel?.path[0]?.loc.kind === 'search' ? sel.path[0].loc.query : '')
  const [reload, setReload] = useState(0)

  // Ohne Auswahl: „Meine Dateien“ des Hauptkontos, sonst des ersten verbundenen
  useEffect(() => {
    if (sel && ids.includes(sel.accountId)) return
    const first = accounts.find((a) => a.id === primaryId && a.status === 'ready') ?? accounts.find((a) => a.status === 'ready') ?? accounts[0]
    if (first) setSel({ accountId: first.id, path: [{ loc: { kind: 'my' }, name: t('Meine Dateien') }], visit: ++visits })
  }, [sel, ids, accounts, primaryId])

  const open = useCallback((accountId: string, path: Crumb[]) => {
    setSel({ accountId, path, visit: ++visits })
    setCurrent(path)
  }, [])

  useEffect(() => {
    lastSel = sel
  }, [sel])
  useEffect(() => {
    lastCollapsed = collapsed
  }, [collapsed])
  useEffect(() => {
    lastExpanded = expanded
  }, [expanded])

  const setNode = useCallback((key: string, c: Children) => {
    treeCache.set(key, c)
    setChildren((cur) => ({ ...cur, [key]: c }))
  }, [])

  // Unterordner laden: aus dem gemeinsamen Cache, sonst bis zu TREE_PAGES Seiten von Graph
  const loadChildren = useCallback(
    (accountId: string, loc: DriveLocation) => {
      const key = driveKey(accountId, loc)
      const known = treeCache.get(key)
      if (known && known !== 'loading' && !('error' in known)) return
      if (known === 'loading') return
      const page = cachedPage(key)
      if (page && !page.next) return setNode(key, childFolders(page.items, collator))
      setNode(key, 'loading')
      const gen = treeGen
      void (async () => {
        try {
          let p = await api.listDrive(accountId, loc)
          for (let i = 1; i < TREE_PAGES && p.next; i++) {
            const more = await api.listDrive(accountId, loc, p.next)
            p = { ...p, items: [...p.items, ...more.items], next: more.next }
          }
          if (gen !== treeGen) return
          // Den Baum direkt füllen: Ist die Ansicht inzwischen weg, hört niemand auf storePage
          setNode(key, childFolders(p.items, collator))
          storePage(key, p)
        } catch (e) {
          if (gen === treeGen) setNode(key, { error: ipcErrorText(e) })
        }
      })()
    },
    [collator, setNode]
  )

  // Seiten, die die Liste oder der Baum lädt, halten den Baum aktuell (neue Ordner, Neu laden)
  useEffect(
    () =>
      onPageStored((key, page) => {
        const known = treeCache.get(key)
        if (!known) return
        const fresh = childFolders(page.items, collator)
        // Eine erste Seite mit Fortsetzung ersetzt keinen längeren Stand, neue Ordner kommen aber dazu
        if (page.next && Array.isArray(known) && known.length) {
          const have = new Set(known.map((c) => driveKey('', c.loc)))
          const added = fresh.filter((c) => !have.has(driveKey('', c.loc)))
          if (added.length) setNode(key, [...known, ...added].sort((a, b) => collator.compare(a.name, b.name)))
          return
        }
        setNode(key, fresh)
      }),
    [collator, setNode]
  )

  const toggleNode = (accountId: string, loc: DriveLocation) => {
    const key = driveKey(accountId, loc)
    if (expanded.includes(key)) return setExpanded((cur) => cur.filter((k) => k !== key))
    setExpanded((cur) => [...cur, key])
    loadChildren(accountId, loc)
  }

  // Navigation in der Liste: Baum bis zum Ordner aufklappen und ihn markieren
  const selRef = useRef(sel)
  selRef.current = sel
  const onNavigate = useCallback(
    (crumbs: Crumb[]) => {
      setCurrent(crumbs)
      const accountId = selRef.current?.accountId
      if (!accountId) return
      const keys = ancestorKeys(accountId, crumbs)
      if (!keys.length) return
      setExpanded((cur) => [...cur, ...keys.filter((k) => !cur.includes(k))])
      crumbs.slice(0, -1).forEach((c) => loadChildren(accountId, c.loc))
    },
    [loadChildren]
  )

  // Teams und Websites der verbundenen Konten
  useEffect(() => {
    let alive = true
    for (const id of readyKey.split(',').filter(Boolean)) {
      if (reload === 0 && sourceCache.has(id)) continue
      const seq = (sourceSeq.get(id) ?? 0) + 1
      sourceSeq.set(id, seq)
      const latest = () => sourceSeq.get(id) === seq
      api
        .getDriveSources(id)
        .then((s) => {
          if (!latest()) return
          // Fehlschläge (etwa Graph noch nicht bereit) nicht merken: Beim nächsten Öffnen erneut laden
          if (s.error) sourceCache.delete(id)
          else sourceCache.set(id, s)
          if (alive) setSources((cur) => ({ ...cur, [id]: s }))
        })
        .catch((e) => {
          if (!latest()) return
          sourceCache.delete(id)
          if (alive) setSources((cur) => ({ ...cur, [id]: { error: ipcErrorText(e) } }))
        })
    }
    return () => {
      alive = false
    }
  }, [readyKey, reload])

  // Neu laden leert auch den Baum, aufgeklappte Ordner laden neu
  useEffect(() => {
    if (reload === 0) return
    treeGen++
    treeCache.clear()
    setChildren({})
    for (const key of lastExpanded) {
      const id = ids.find((x) => key.startsWith(`${x}|`))
      const loc = id ? locFromKey(key.slice(id.length + 1)) : null
      if (id && loc) loadChildren(id, loc)
    }
    // Nur beim Klick auf Neu laden
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload])

  const toggle = (k: string) => setCollapsed((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]))
  const here = current.length ? current[current.length - 1] : undefined
  const isSel = (accountId: string, loc: DriveLocation) => !!sel && !!here && sel.accountId === accountId && driveKey(accountId, here.loc) === driveKey(accountId, loc)

  const search = () => {
    const q = query.trim()
    if (!q || !sel) return
    open(sel.accountId, [{ loc: { kind: 'search', query: q }, name: t('Suche: „{query}“', { query: q }) }])
  }

  // Eine Zeile im Baum mit ihren aufgeklappten Unterordnern
  const node = (accountId: string, path: Crumb[], depth: number, icon: ReactNode, title?: string): ReactNode => {
    const c = path[path.length - 1]
    const key = driveKey(accountId, c.loc)
    const canOpen = expandable(c.loc)
    const isOpen = canOpen && expanded.includes(key)
    const kids = children[key]
    return (
      <div key={key} role="none">
        <TreeRow
          depth={depth}
          icon={icon}
          name={c.name}
          title={title ?? c.name}
          selected={isSel(accountId, c.loc)}
          expandable={canOpen}
          open={isOpen}
          onToggle={() => toggleNode(accountId, c.loc)}
          onOpen={() => open(accountId, path)}
        />
        {isOpen && (
          <div role="group">
            {kids === undefined || kids === 'loading' ? (
              <div className="folder-note tree-note" style={{ paddingLeft: indent(depth + 1) + 24 }}>
                {t('Lädt …')}
              </div>
            ) : 'error' in kids ? (
              <div className="folder-note tree-note" style={{ paddingLeft: indent(depth + 1) + 24 }} title={kids.error}>
                {kids.error}
              </div>
            ) : kids.length === 0 ? (
              <div className="folder-note tree-note" style={{ paddingLeft: indent(depth + 1) + 24 }}>
                {t('Keine Unterordner')}
              </div>
            ) : (
              kids.map((k) => node(accountId, [...path, k], depth + 1, <Folder20Regular />))
            )}
          </div>
        )}
      </div>
    )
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
  const root = sel?.path[0]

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
        <div className="list-scroll" role="tree" aria-label={t('Dateien')}>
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
                    {PLACES.map((p) => node(a.id, [{ loc: { kind: p.kind }, name: t(p.label) }], 0, p.icon))}
                    <SourceGroup
                      title={t('Teams')}
                      open={!collapsed.includes(`${a.id}|teams`)}
                      onToggle={() => toggle(`${a.id}|teams`)}
                      empty={a.status === 'ready' && !src ? t('Lädt …') : teams.length === 0 && !err ? t('Keine Teams') : undefined}
                    >
                      {teams.map((s) => node(a.id, [{ loc: { kind: 'group', groupId: s.id }, name: s.name }], 0, <PeopleTeam20Regular />))}
                    </SourceGroup>
                    <SourceGroup
                      title={t('Websites')}
                      open={!collapsed.includes(`${a.id}|sites`)}
                      onToggle={() => toggle(`${a.id}|sites`)}
                      empty={a.status === 'ready' && !src ? t('Lädt …') : sites.length === 0 && !err ? t('Keine Websites') : undefined}
                    >
                      {sites.map((s) => node(a.id, [{ loc: { kind: 'site', siteId: s.id }, name: s.name }], 0, <Globe20Regular />, s.webUrl ?? s.name))}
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
      {sel && root && (
        <DriveBrowser
          key={`${driveKey(sel.accountId, root.loc)}|${sel.visit}`}
          accountId={sel.accountId}
          root={root.loc}
          rootName={root.name}
          path={sel.path}
          onNavigate={onNavigate}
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

const indent = (depth: number) => 4 + depth * 16

// Zeile im Baum: Pfeil klappt auf und zu, der Name öffnet den Ort rechts. Doppelklick klappt auch.
function TreeRow({
  depth,
  icon,
  name,
  title,
  selected,
  expandable: canOpen,
  open,
  onToggle,
  onOpen
}: {
  depth: number
  icon: ReactNode
  name: string
  title: string
  selected: boolean
  expandable: boolean
  open: boolean
  onToggle: () => void
  onOpen: () => void
}): JSX.Element {
  return (
    <div className={`folder-row tree-row ${selected ? 'selected' : ''}`} style={{ paddingLeft: indent(depth) }} role="treeitem" aria-expanded={canOpen ? open : undefined} aria-selected={selected}>
      {canOpen ? (
        <button className="tree-twisty" aria-label={open ? t('Zuklappen') : t('Aufklappen')} onClick={onToggle}>
          {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
        </button>
      ) : (
        <span className="tree-twisty" />
      )}
      <button className="tree-label" title={title} onClick={onOpen} onDoubleClick={canOpen ? onToggle : undefined}>
        {icon}
        <span className="name">{name}</span>
      </button>
    </div>
  )
}

// Ort aus dem Teil eines driveKey nach dem Konto, für die Orte im Baum
function locFromKey(rest: string): DriveLocation | null {
  const [kind, a, b] = rest.split('|')
  if (kind === 'my') return { kind: 'my' }
  if (kind === 'group' && a) return { kind: 'group', groupId: a }
  if (kind === 'site' && a) return { kind: 'site', siteId: a }
  if (kind === 'folder' && a && b) return { kind: 'folder', driveId: a, itemId: b }
  return null
}
