// „Aufgaben“ (⌘8, Experiment workLab): links Heute, Aufgaben, Projekte, Personen, Firmen und eigene Datenbanken,
// in der Mitte die Seite, rechts der offene Eintrag. Die Daten liegen im Hauptprozess (src/main/items).
import { Button, Spinner, Tooltip } from '@fluentui/react-components'
import { Add20Regular, Briefcase20Regular, Building20Regular, Database20Regular, People20Regular, TaskListLtr20Regular, WeatherSunny20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo } from 'react'
import { t } from '@shared/i18n'
import { todaySections } from '@shared/items/query'
import { COMPANY, PERSON, PROJECT, TASK, typeName } from '@shared/items/system'
import { statusGroup } from '@shared/items/model'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { api } from '../api'
import { loadItems, openDatabase, openNewItem, setWorkPage, useItems, useItemSource, useMe, type WorkPage } from '../lib/items'
import { TodayPage } from '../components/work/TodayPage'
import { TypePage } from '../components/work/TypePage'
import { ItemPanel } from '../components/work/ItemPanel'
import { NewItemDialog } from '../components/work/NewItemDialog'
import { DatabaseDialog } from '../components/work/DatabaseDialog'

export function WorkView(): JSX.Element {
  const loaded = useItems((s) => s.loaded)
  const error = useItems((s) => s.error)
  const page = useItems((s) => s.page)
  const selected = useItems((s) => s.selected)
  const readOnly = useItems((s) => s.readOnly)
  const pageType = useItems((s) => (s.page.kind === 'type' ? s.types[s.page.id] : undefined))

  useEffect(() => {
    if (!loaded) void loadItems()
  }, [loaded])

  // Personen- und Firmenseite: Letzten Kontakt nachsehen, wo er älter ist (der Hauptprozess drosselt)
  useEffect(() => {
    if (loaded && page.kind === 'type' && (page.id === PERSON || page.id === COMPANY)) void api.refreshLastContacts().catch(() => undefined)
  }, [loaded, page])

  // Eine gelöschte Datenbank oder ein unbekannter Typ fällt auf Heute zurück
  useEffect(() => {
    if (loaded && page.kind === 'type' && (!pageType || pageType.deletedAt)) setWorkPage({ kind: 'today' })
  }, [loaded, page, pageType])

  if (!loaded) {
    return (
      <div className="main-pane">
        <div className="empty-state">
          {error ? (
            <>
              <h2>{t('Aufgaben nicht geladen')}</h2>
              <div>{error}</div>
              <Button onClick={() => void loadItems()}>{t('Erneut versuchen')}</Button>
            </>
          ) : (
            <Spinner />
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="work">
      <Sidebar page={page} readOnly={readOnly} />
      {page.kind === 'today' ? <TodayPage /> : <TypePage typeId={page.id} />}
      {selected && <ItemPanel key={selected} id={selected} />}
      <DatabaseDialog />
    </div>
  )
}

function Sidebar({ page, readOnly }: { page: WorkPage; readOnly: boolean }): JSX.Element {
  const src = useItemSource()
  const types = useItems((s) => s.types)
  const me = useMe(src)
  const counts = useMemo(() => {
    const today = todaySections(src, me)
    const open: Record<string, number> = {}
    for (const x of src.items()) {
      if (x.deletedAt) continue
      const type = src.type(x.type)
      if (!type || type.deletedAt) continue
      if (statusGroup(type, x) !== 'done' || !type.fields.some((f) => f.kind === 'status')) open[x.type] = (open[x.type] ?? 0) + 1
    }
    return { today: today.overdue.length + today.today.length, overdue: today.overdue.length, open }
  }, [src, me])
  const custom = Object.values(types)
    .filter((x) => !x.system && !x.deletedAt)
    .sort((a, b) => a.createdAt - b.createdAt)
  const row = (p: WorkPage, label: string, icon: JSX.Element, count?: number, danger?: boolean) => {
    const active = p.kind === page.kind && (p.kind === 'today' || (page.kind === 'type' && page.id === p.id))
    return (
      <button key={p.kind === 'type' ? p.id : 'today'} className={`folder-row${active ? ' selected' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => setWorkPage(p)}>
        {icon}
        <span className="name">{label}</span>
        {!!count && <span className={`folder-count${danger ? ' danger' : ''}`}>{count}</span>}
      </button>
    )
  }
  return (
    <div className="list-pane mail-folders work-sidebar">
      <div className="list-header">
        <h1>{t('Aufgaben')}</h1>
        {!readOnly && (
          <Tooltip content={t('Neue Aufgabe')} relationship="label">
            <button className="icon-btn" onClick={() => openNewItem({ type: page.kind === 'type' ? page.id : TASK, from: 'dialog' })}>
              <Add20Regular />
            </button>
          </Tooltip>
        )}
      </div>
      <nav className="list-scroll" aria-label={t('Aufgaben')}>
        {row({ kind: 'today' }, t('Heute'), <WeatherSunny20Regular />, counts.today, counts.overdue > 0)}
        {types[TASK] && row({ kind: 'type', id: TASK }, t('Alle Aufgaben'), <TaskListLtr20Regular />, counts.open[TASK])}
        {types[PROJECT] && row({ kind: 'type', id: PROJECT }, typeName(types[PROJECT]), <Briefcase20Regular />, counts.open[PROJECT])}
        {types[PERSON] && row({ kind: 'type', id: PERSON }, typeName(types[PERSON]), <People20Regular />)}
        {types[COMPANY] && row({ kind: 'type', id: COMPANY }, typeName(types[COMPANY]), <Building20Regular />)}
        <div className="section-title static">{t('Datenbanken')}</div>
        {custom.map((x) => row({ kind: 'type', id: x.id }, typeName(x), <Database20Regular />, counts.open[x.id]))}
        {!readOnly && (
          <button className="folder-row muted" onClick={() => openDatabase('new')}>
            <Add20Regular />
            <span className="name">{t('Neue Datenbank')}</span>
          </button>
        )}
        {readOnly && <div className="folder-note">{t('Nur lesen: Die Daten stammen aus einer neueren Plenum-Version.')}</div>}
      </nav>
      <PaneResizer column={COLUMNS.mailFolders} />
    </div>
  )
}

// Dialog für neue Einträge und Hinweise, auch außerhalb von „Aufgaben“ (Aufgabe aus Mail oder Chat)
export function WorkOverlays(): JSX.Element {
  return (
    <>
      <NewItemDialog />
      <WorkNotice />
    </>
  )
}

function WorkNotice(): JSX.Element | null {
  const notice = useItems((s) => s.notice)
  if (!notice) return null
  return (
    <div className={`work-notice${notice.tone === 'error' ? ' error' : ''}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
      <span>{notice.text}</span>
      {notice.action && (
        <button
          className="work-notice-action"
          onClick={() => {
            notice.action!.run()
            useItems.setState({ notice: null })
          }}
        >
          {notice.action.label}
        </button>
      )}
    </div>
  )
}
