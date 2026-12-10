// Seite einer Datenbank (Aufgaben, Projekte, Personen oder eigene): Liste, Brett nach Status oder einer
// Auswahl, Tabelle. Suche, Statusfilter, Gruppierung und Sortierung bleiben je Datenbank gespeichert.
import { Button, Dropdown, Input, Option, Tooltip } from '@fluentui/react-components'
import { Add16Regular, Add20Regular, ArrowDown12Regular, ArrowUp12Regular, Board20Regular, Search20Regular, Settings20Regular, Table20Regular, TextBulletListLtr20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useState, type DragEvent } from 'react'
import { t } from '@shared/i18n'
import { asList, statusField, type FieldDef, type Item, type LastContact, type StatusGroup, type TypeDef } from '@shared/items/model'
import { groupableFields, groupItems, matches, sortItems, type Group, type ItemSource, type Sort } from '@shared/items/query'
import { COMPANY, F, PERSON, TASK, fieldName, titleName, typeName, typeSingular } from '@shared/items/system'
import { track } from '../../analytics'
import { openDatabase, openNewItem, selectItem, updateItem, useItems, useItemSource } from '../../lib/items'
import { listTime } from '../../lib/format'
import { ItemRow, StatusButton, valueText } from './parts'
import { QuickAdd } from './QuickAdd'

type Layout = 'list' | 'board' | 'table'
type StatusFilter = 'open' | 'all' | 'done'

interface ViewPrefs {
  layout: Layout
  status: StatusFilter
  // Gruppieren in der Liste, Spalten im Brett: Feld-ID oder ''
  group: string
  sort: Sort
}

const STATUS_GROUPS: Record<StatusFilter, StatusGroup[]> = { open: ['todo', 'active'], all: [], done: ['done'] }

function defaults(type: TypeDef): ViewPrefs {
  const status = statusField(type)
  if (type.id === TASK) return { layout: 'list', status: 'open', group: '', sort: { key: F.due } }
  if (type.id === PERSON || type.id === COMPANY) return { layout: 'list', status: 'all', group: '', sort: { key: 'title' } }
  return { layout: 'list', status: status ? 'open' : 'all', group: '', sort: { key: 'updated', desc: true } }
}

function loadPrefs(type: TypeDef): ViewPrefs {
  try {
    const raw = localStorage.getItem(`work.view.${type.id}`)
    if (raw) return { ...defaults(type), ...(JSON.parse(raw) as Partial<ViewPrefs>) }
  } catch {
    /* nur eine Bequemlichkeit */
  }
  return defaults(type)
}

function savePrefs(type: TypeDef, p: ViewPrefs): void {
  try {
    localStorage.setItem(`work.view.${type.id}`, JSON.stringify(p))
  } catch {
    /* nur eine Bequemlichkeit */
  }
}

export function TypePage({ typeId }: { typeId: string }): JSX.Element | null {
  const src = useItemSource()
  const type = useItems((s) => s.types[typeId])
  const selected = useItems((s) => s.selected)
  const readOnly = useItems((s) => s.readOnly)
  const contacts = useItems((s) => s.contacts)
  const [prefs, setPrefs] = useState<ViewPrefs>(() => (type ? loadPrefs(type) : ({} as ViewPrefs)))
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (type) setPrefs(loadPrefs(type))
    setQuery('')
    // Nur beim Wechsel der Datenbank
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typeId])
  const update = (patch: Partial<ViewPrefs>) => {
    if (!type) return
    const next = { ...prefs, ...patch }
    setPrefs(next)
    savePrefs(type, next)
    if (patch.layout) track('work_view_changed', { layout: patch.layout, type: type.system ?? 'custom' })
  }
  const status = statusField(type)
  const groupable = useMemo(() => (type ? groupableFields(type) : []), [type])
  const boardField = groupable.find((f) => f.id === prefs.group) ?? groupable.find((f) => f.kind === 'status') ?? groupable.find((f) => f.kind === 'select')
  // Das Brett nach Status zeigt alle Spalten, auch die erledigten. Der Statusfilter fällt dort weg.
  const statusBoard = prefs.layout === 'board' && boardField?.kind === 'status'
  const items = useMemo(() => {
    if (!type) return []
    const filter = { type: type.id, text: query, groups: status && !statusBoard ? STATUS_GROUPS[prefs.status] : [] }
    return sortItems(
      src,
      src.items().filter((x) => matches(src, x, filter)),
      prefs.sort
    )
  }, [src, type, query, prefs.status, prefs.sort, status, statusBoard])
  if (!type) return null
  const labels = { none: t('Ohne'), due: { overdue: t('Überfällig'), today: t('Heute'), week: t('Diese Woche'), later: t('Später'), none: t('Ohne Datum') } }
  const groups = prefs.layout === 'list' && prefs.group ? groupItems(src, type, items, prefs.group, labels) : null
  return (
    <div className="main-pane work-main">
      <div className="pane-header work-type-header">
        <div className="title">{typeName(type)}</div>
        <div className="subtitle">{items.length}</div>
        <div className="tabs">
          <LayoutTab layout="list" current={prefs.layout} label={t('Liste')} icon={<TextBulletListLtr20Regular />} onClick={() => update({ layout: 'list' })} />
          <LayoutTab layout="board" current={prefs.layout} label={t('Brett')} icon={<Board20Regular />} disabled={!boardField} onClick={() => update({ layout: 'board' })} />
          <LayoutTab layout="table" current={prefs.layout} label={t('Tabelle')} icon={<Table20Regular />} onClick={() => update({ layout: 'table' })} />
        </div>
        <div className="grow" />
        <Tooltip content={t('Felder und Optionen')} relationship="label">
          <button className="icon-btn" onClick={() => openDatabase(type.id)}>
            <Settings20Regular />
          </button>
        </Tooltip>
        {!readOnly && (
          <Button size="small" appearance="primary" icon={<Add20Regular />} onClick={() => openNewItem({ type: type.id, from: 'dialog' })}>
            {typeSingular(type)}
          </Button>
        )}
      </div>
      <div className="work-toolbar">
        <Input size="small" className="work-search" contentBefore={<Search20Regular />} placeholder={t('In {type} suchen', { type: typeName(type) })} value={query} onChange={(_e, d) => setQuery(d.value)} />
        {status && !statusBoard && (
          <Dropdown size="small" className="work-filter" value={prefs.status === 'open' ? t('Offen') : prefs.status === 'done' ? t('Erledigt') : t('Alle')} selectedOptions={[prefs.status]} onOptionSelect={(_e, d) => update({ status: d.optionValue as StatusFilter })}>
            <Option value="open">{t('Offen')}</Option>
            <Option value="done">{t('Erledigt')}</Option>
            <Option value="all">{t('Alle')}</Option>
          </Dropdown>
        )}
        {prefs.layout !== 'table' && groupable.length > 0 && (
          <Dropdown
            size="small"
            className="work-filter"
            value={prefs.layout === 'board' ? t('Spalten: {field}', { field: boardField ? fieldName(type, boardField) : '' }) : prefs.group ? t('Gruppiert: {field}', { field: fieldName(type, groupable.find((f) => f.id === prefs.group) ?? groupable[0]) }) : t('Nicht gruppiert')}
            selectedOptions={[prefs.layout === 'board' ? (boardField?.id ?? '') : prefs.group]}
            onOptionSelect={(_e, d) => update({ group: d.optionValue ?? '' })}
          >
            {prefs.layout === 'list' && <Option value="">{t('Nicht gruppiert')}</Option>}
            {groupable
              .filter((f) => prefs.layout === 'list' || f.kind === 'status' || f.kind === 'select' || (f.kind === 'relation' && !f.multiple))
              .map((f) => (
                <Option key={f.id} value={f.id}>
                  {fieldName(type, f)}
                </Option>
              ))}
          </Dropdown>
        )}
        {prefs.layout !== 'table' && <SortPicker type={type} sort={prefs.sort} onChange={(sort) => update({ sort })} />}
      </div>
      {prefs.layout === 'board' && boardField ? (
        <Board src={src} type={type} field={boardField} items={items} selected={selected} readOnly={readOnly} />
      ) : prefs.layout === 'table' ? (
        <TableView src={src} type={type} items={items} selected={selected} sort={prefs.sort} contacts={contacts} onSort={(sort) => update({ sort })} />
      ) : (
        <div className="work-scroll">
          {!readOnly && <QuickAdd typeId={type.id} />}
          {groups
            ? groups.map((g) => (
                <section key={g.key} className="work-section">
                  <div className="work-section-head">
                    <span>{g.label}</span>
                    <span className="work-count">{g.items.length}</span>
                  </div>
                  {g.items.map((x) => (
                    <ItemRow key={x.id} src={src} item={x} selected={x.id === selected} readOnly={readOnly} />
                  ))}
                </section>
              ))
            : items.map((x) => <ItemRow key={x.id} src={src} item={x} selected={x.id === selected} readOnly={readOnly} />)}
          {items.length === 0 && <div className="work-empty">{query ? t('Keine Treffer.') : t('Noch keine Einträge.')}</div>}
        </div>
      )}
    </div>
  )
}

function LayoutTab({ layout, current, label, icon, disabled, onClick }: { layout: Layout; current: Layout; label: string; icon: JSX.Element; disabled?: boolean; onClick: () => void }): JSX.Element {
  return (
    <button className={`tab work-tab${current === layout ? ' active' : ''}`} disabled={disabled} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  )
}

function sortFields(type: TypeDef): { key: string; label: string }[] {
  const out = [
    { key: 'updated', label: t('Zuletzt geändert') },
    { key: 'created', label: t('Angelegt') },
    { key: 'title', label: titleName(type) }
  ]
  for (const f of type.fields) if (['date', 'status', 'select', 'number', 'text', 'checkbox', 'range'].includes(f.kind) && !f.multiple) out.push({ key: f.id, label: fieldName(type, f) })
  return out
}

function SortPicker({ type, sort, onChange }: { type: TypeDef; sort: Sort; onChange: (s: Sort) => void }): JSX.Element {
  const fields = sortFields(type)
  const current = fields.find((f) => f.key === sort.key) ?? fields[0]
  return (
    <span className="work-sort">
      <Dropdown size="small" className="work-filter" value={t('Sortiert: {field}', { field: current.label })} selectedOptions={[current.key]} onOptionSelect={(_e, d) => onChange({ key: d.optionValue ?? 'updated', desc: d.optionValue === 'updated' || d.optionValue === 'created' })}>
        {fields.map((f) => (
          <Option key={f.key} value={f.key}>
            {f.label}
          </Option>
        ))}
      </Dropdown>
      <Tooltip content={sort.desc ? t('Absteigend') : t('Aufsteigend')} relationship="label">
        <button className="icon-btn small" onClick={() => onChange({ ...sort, desc: !sort.desc })}>
          {sort.desc ? <ArrowDown12Regular /> : <ArrowUp12Regular />}
        </button>
      </Tooltip>
    </span>
  )
}

// ---------- Brett ----------

function Board({ src, type, field, items, selected, readOnly }: { src: ItemSource; type: TypeDef; field: FieldDef; items: Item[]; selected: string | null; readOnly: boolean }): JSX.Element {
  const labels = { none: t('Ohne'), due: { overdue: t('Überfällig'), today: t('Heute'), week: t('Diese Woche'), later: t('Später'), none: t('Ohne Datum') } }
  const groups = groupItems(src, type, items, field.id, labels)
  const [over, setOver] = useState<string | null>(null)
  const drop = (e: DragEvent, g: Group) => {
    e.preventDefault()
    setOver(null)
    const id = e.dataTransfer.getData('application/x-plenum-item')
    const item = id ? src.item(id) : undefined
    if (!item || g.value === undefined) return
    // Mehrfachauswahl: Die Option der Spalte, aus der die Karte kommt, weicht der neuen, die anderen bleiben
    let value = g.value
    if (field.kind === 'select' && field.multiple && g.value != null) {
      const from = e.dataTransfer.getData('application/x-plenum-from')
      value = [...new Set([...asList(item.values[field.id]).filter((o) => o !== from), ...asList(g.value)])]
    }
    void updateItem(item.id, { values: { [field.id]: value } }).catch(() => undefined)
    track('item_moved_on_board', { kind: field.kind })
  }
  return (
    <div className="work-board">
      {groups.map((g) => (
        <div
          key={g.key}
          className={`work-column${over === g.key ? ' over' : ''}`}
          onDragOver={(e) => {
            if (readOnly || g.value === undefined) return
            e.preventDefault()
            setOver(g.key)
          }}
          onDragLeave={() => setOver((o) => (o === g.key ? null : o))}
          onDrop={(e) => drop(e, g)}
        >
          <div className={`work-column-head tone-${g.tone ?? 'gray'}`}>
            <span className="dot" />
            <span className="name">{g.label}</span>
            <span className="work-count">{g.items.length}</span>
            {!readOnly && g.value !== undefined && (
              <Tooltip content={t('{type} hier anlegen', { type: typeSingular(type) })} relationship="label">
                <button
                  className="icon-btn small"
                  onClick={() => openNewItem({ type: type.id, values: g.value != null ? { [field.id]: g.value } : {}, from: 'board' })}
                >
                  <Add16Regular />
                </button>
              </Tooltip>
            )}
          </div>
          <div className="work-column-body">
            {g.items.map((x) => (
              <div
                key={x.id}
                className={`work-card${x.id === selected ? ' selected' : ''}`}
                draggable={!readOnly}
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-plenum-item', x.id)
                  e.dataTransfer.setData('application/x-plenum-from', g.key)
                  e.dataTransfer.effectAllowed = 'move'
                }}
              >
                <ItemRow src={src} item={x} selected={x.id === selected} hide={field.id === F.status ? [] : [field.id]} readOnly={readOnly} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// ---------- Tabelle ----------

function TableView({ src, type, items, selected, sort, contacts, onSort }: { src: ItemSource; type: TypeDef; items: Item[]; selected: string | null; sort: Sort; contacts: Record<string, LastContact>; onSort: (s: Sort) => void }): JSX.Element {
  const cols = type.fields.filter((f) => f.kind !== 'source' && f.kind !== 'microsoft')
  const sortable = new Set(sortFields(type).map((f) => f.key))
  const head = (key: string, label: string) => {
    const active = sort.key === key
    return (
      <th key={key} aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}>
        {sortable.has(key) ? (
          <button className="work-th" onClick={() => onSort({ key, desc: active ? !sort.desc : false })}>
            {label}
            {active && (sort.desc ? <ArrowDown12Regular /> : <ArrowUp12Regular />)}
          </button>
        ) : (
          <span className="work-th">{label}</span>
        )}
      </th>
    )
  }
  return (
    <div className="work-table-wrap">
      <table className="work-table">
        <thead>
          <tr>
            {head('title', titleName(type))}
            {cols.map((f) => head(f.id, fieldName(type, f)))}
            {head('updated', t('Geändert'))}
          </tr>
        </thead>
        <tbody>
          {items.map((x) => (
            <tr key={x.id} className={x.id === selected ? 'selected' : undefined} onClick={() => selectItem(x.id)}>
              <td className="title-cell">
                <span className="work-table-title">
                  {statusField(type) && <StatusButton type={type} item={x} />}
                  <span>{x.title || t('Ohne Namen')}</span>
                </span>
              </td>
              {cols.map((f) => (
                <td key={f.id}>{valueText(src, type, f, x, contacts)}</td>
              ))}
              <td className="muted">{listTime(x.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && <div className="work-empty">{t('Noch keine Einträge.')}</div>}
    </div>
  )
}
