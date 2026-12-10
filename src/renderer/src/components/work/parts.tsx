// Kleine Bausteine für Aufgaben, Projekte, Personen und Firmen: Status zum Abhaken, Zeile einer Liste,
// Chips für verknüpfte Einträge und Quellen, Texte für Werte.
import { Tooltip } from '@fluentui/react-components'
import {
  Briefcase16Regular,
  Building16Regular,
  Calendar16Regular,
  Chat16Regular,
  CheckmarkCircle20Filled,
  Circle20Regular,
  CircleHalfFill20Regular,
  Database16Regular,
  Dismiss12Regular,
  Flag16Filled,
  Hourglass16Regular,
  Mail16Regular,
  Person16Regular,
  SubtractCircle20Regular,
  TaskListSquareLtr16Regular
} from '@fluentui/react-icons'
import type { MouseEvent, ReactNode } from 'react'
import { t } from '@shared/i18n'
import {
  asList,
  asRange,
  asSources,
  firstOption,
  optionById,
  statusField,
  type FieldDef,
  type Item,
  type LastContact,
  type OptionDef,
  type SourceRef,
  type StatusGroup,
  type TypeDef,
  type Value
} from '@shared/items/model'
import { readValue } from '@shared/items/ops'
import { dueOf, itemLastContact, progress, type ItemSource } from '@shared/items/query'
import { COMPANY, F, PERSON, PROJECT, TASK, optionName } from '@shared/items/system'
import { dayLabel, formatDay, formatNumber, todayIso } from '@shared/items/values'
import { openSource, selectItem, updateItem, useItems } from '../../lib/items'
import { track } from '../../analytics'
import { initials, listTime } from '../../lib/format'
import './work.css'

// ---------- Texte ----------

export function dayText(iso: string, now = Date.now()): string {
  return dayLabel(iso, now, { today: t('Heute'), tomorrow: t('Morgen'), yesterday: t('Gestern') })
}

export function rangeText(v: Value | undefined): string {
  const r = asRange(v)
  if (!r.start && !r.end) return ''
  if (r.start && r.end) return `${formatDay(r.start)} – ${formatDay(r.end)}`
  return r.start ? t('ab {date}', { date: formatDay(r.start) }) : t('bis {date}', { date: formatDay(r.end!) })
}

export function contactText(c: LastContact | undefined): string {
  if (!c || !c.at) return ''
  const via = c.kind === 'mail' ? t('Mail') : c.kind === 'chat' ? t('Chat') : t('Termin')
  return `${listTime(c.at)} · ${via}`
}

export function optionTone(o: OptionDef | undefined): string {
  if (!o) return 'gray'
  return o.tone ?? (o.group === 'active' ? 'blue' : o.group === 'done' ? 'green' : 'gray')
}

// Wert als Text für Tabelle und Chips
export function valueText(src: ItemSource, type: TypeDef, field: FieldDef, item: Item, contacts: Record<string, LastContact>): string {
  if (field.kind === 'computed') {
    if (field.computed?.fn === 'progress') {
      const p = progress(src, type, item, field)
      return p.total ? `${p.done}/${p.total}` : ''
    }
    if (field.computed?.fn === 'lastContact') return contactText(itemLastContact(src, item, (id) => contacts[id]))
    return ''
  }
  const v = readValue(src, item, field)
  if (v == null) return ''
  switch (field.kind) {
    case 'status':
    case 'select':
      return asList(v)
        .map((id) => {
          const o = optionById(field, id)
          return o ? optionName(type, field, o) : ''
        })
        .filter(Boolean)
        .join(', ')
    case 'date':
      return typeof v === 'string' ? dayText(v) : ''
    case 'range':
      return rangeText(v)
    case 'number':
      return typeof v === 'number' ? formatNumber(v) : ''
    case 'checkbox':
      return v === true ? '✓' : ''
    case 'relation':
      return asList(v)
        .map((id) => src.item(id)?.title)
        .filter(Boolean)
        .join(', ')
    case 'source':
      return asSources(v)
        .map((s) => sourceTitle(s))
        .join(', ')
    case 'microsoft':
      return ''
    default:
      return Array.isArray(v) ? asList(v).join(', ') : String(v)
  }
}

export function sourceTitle(s: SourceRef): string {
  if (s.kind === 'mail') return s.subject || t('(Kein Betreff)')
  if (s.kind === 'chat') return s.title || s.from || t('Chat')
  return s.subject || t('Termin')
}

// ---------- Status ----------

export function StatusIcon({ group, dropped }: { group: StatusGroup; dropped?: boolean }): JSX.Element {
  if (group === 'done') return dropped ? <SubtractCircle20Regular /> : <CheckmarkCircle20Filled />
  if (group === 'active') return <CircleHalfFill20Regular />
  return <Circle20Regular />
}

// Abhaken: offen ↔ erledigt. In Arbeit zählt als offen. Verworfenes holt ein Klick zurück.
export function StatusButton({ type, item, readOnly }: { type: TypeDef; item: Item; readOnly?: boolean }): JSX.Element | null {
  const field = statusField(type)
  if (!field) return null
  const opt = optionById(field, item.values[field.id])
  const group = opt?.group ?? 'todo'
  const doneOpt = firstOption(type, 'done')
  const dropped = group === 'done' && opt?.id !== doneOpt?.id
  const next = group === 'done' ? firstOption(type, 'todo') : doneOpt
  const label = opt ? optionName(type, field, opt) : ''
  const onClick = (e: MouseEvent) => {
    e.stopPropagation()
    if (!next || readOnly) return
    void updateItem(item.id, { values: { [field.id]: next.id } })
    if (next.group === 'done') track('item_completed', { type: type.system ?? 'custom' })
  }
  return (
    <Tooltip content={group === 'done' ? t('{status} – wieder öffnen', { status: label }) : t('{status} – als erledigt markieren', { status: label })} relationship="label">
      <button className={`work-status group-${group}${dropped ? ' dropped' : ''}`} onClick={onClick} disabled={readOnly}>
        <StatusIcon group={group} dropped={dropped} />
      </button>
    </Tooltip>
  )
}

// ---------- Chips ----------

export function typeIcon(type: TypeDef | undefined): JSX.Element {
  if (type?.id === TASK) return <TaskListSquareLtr16Regular />
  if (type?.id === PROJECT) return <Briefcase16Regular />
  if (type?.id === PERSON) return <Person16Regular />
  if (type?.id === COMPANY) return <Building16Regular />
  return <Database16Regular />
}

export function Initials({ name, size = 20 }: { name: string; size?: number }): JSX.Element {
  const text = initials(name || '?')
  return (
    <span className="work-initials" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden>
      {text}
    </span>
  )
}

export function ItemChip({ item, type, onRemove }: { item: Item; type?: TypeDef; onRemove?: () => void }): JSX.Element {
  return (
    <span className={`work-chip${item.deletedAt ? ' deleted' : ''}`} title={item.title}>
      <button className="work-chip-label" onClick={() => selectItem(item.id)}>
        {type?.id === PERSON ? <Initials name={item.title} size={16} /> : typeIcon(type)}
        <span>{item.title || t('Ohne Namen')}</span>
      </button>
      {onRemove && (
        <button className="work-chip-x" aria-label={t('Entfernen')} onClick={onRemove}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  )
}

export function SourceChip({ source, onRemove }: { source: SourceRef; onRemove?: () => void }): JSX.Element {
  const Icon = source.kind === 'mail' ? Mail16Regular : source.kind === 'chat' ? Chat16Regular : Calendar16Regular
  // Im Einzelchat ist der Titel schon der Name des Absenders
  const from = source.kind !== 'event' && source.from !== sourceTitle(source) ? source.from : undefined
  const sub = [from, source.at ? listTime(source.at) : undefined].filter(Boolean).join(' · ')
  return (
    <span className="work-chip source" title={[sourceTitle(source), sub, source.kind === 'chat' ? source.text : undefined].filter(Boolean).join('\n')}>
      <button className="work-chip-label" onClick={() => openSource(source)}>
        <Icon />
        <span>{sourceTitle(source)}</span>
        {sub && <span className="work-chip-sub">{sub}</span>}
      </button>
      {onRemove && (
        <button className="work-chip-x" aria-label={t('Entfernen')} onClick={onRemove}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  )
}

export function ToneBadge({ tone, children }: { tone: string; children: ReactNode }): JSX.Element {
  return <span className={`work-badge tone-${tone}`}>{children}</span>
}

// ---------- Zeile ----------

// Zeile in Listen und auf „Heute“: Status, Titel, darunter Fälligkeit, Priorität, Projekt, Zuständige, Quelle
export function ItemRow({ src, item, selected, hide = [], readOnly }: { src: ItemSource; item: Item; selected?: boolean; hide?: string[]; readOnly?: boolean }): JSX.Element {
  const type = src.type(item.type)
  const contacts = useItems((s) => s.contacts)
  if (!type) return <></>
  const sf = statusField(type)
  const group = sf ? (optionById(sf, item.values[sf.id])?.group ?? 'todo') : 'todo'
  const due = dueOf(type, item)
  const today = todayIso()
  const overdue = !!due && due < today && group !== 'done'
  const prio = type.fields.find((f) => f.id === F.priority && f.kind === 'select')
  const prioOpt = prio ? optionById(prio, item.values[prio.id]) : undefined
  const project = type.id === TASK && !hide.includes(F.project) ? src.item(asList(item.values[F.project])[0] ?? '') : undefined
  const assignee = type.id === TASK && !hide.includes(F.assignee) ? src.item(asList(item.values[F.assignee])[0] ?? '') : undefined
  const waiting = type.id === TASK ? asList(item.values[F.waitingFor]).map((id) => src.item(id)).filter((x): x is Item => !!x && !x.deletedAt) : []
  const sources = asSources(item.values[F.source])
  const extra: JSX.Element[] = []
  if (due && !hide.includes('due')) extra.push(<span key="due" className={`work-meta-due${overdue ? ' overdue' : due === today ? ' today' : ''}`}>{dayText(due)}</span>)
  if (prioOpt && (prioOpt.id === 'urgent' || prioOpt.id === 'high'))
    extra.push(
      <span key="prio" className={`work-meta-prio tone-${optionTone(prioOpt)}`}>
        <Flag16Filled />
        {optionName(type, prio!, prioOpt)}
      </span>
    )
  if (project && !project.deletedAt)
    extra.push(
      <span key="project" className="work-meta-ref">
        <Briefcase16Regular />
        {project.title}
      </span>
    )
  if (waiting.length)
    extra.push(
      <span key="waiting" className="work-meta-ref">
        <Hourglass16Regular />
        {waiting.map((w) => w.title).join(', ')}
      </span>
    )
  if (type.id === PERSON) {
    const company = hide.includes(F.company) ? undefined : src.item(asList(item.values[F.company])[0] ?? '')
    const org = [item.values[F.position], company && !company.deletedAt ? company.title : undefined].filter((x) => typeof x === 'string' && x).join(' · ')
    if (org) extra.push(<span key="org">{org}</span>)
    const c = contactText(contacts[item.id])
    if (c) extra.push(<span key="contact">{t('Letzter Kontakt: {when}', { when: c })}</span>)
  }
  if (type.id === COMPANY) {
    const rel = type.fields.find((f) => f.id === F.relationship && f.kind === 'select')
    const ids = asList(item.values[F.relationship])
    // In der Reihenfolge der Optionen, nicht der Eingabe
    for (const o of rel?.options?.filter((x) => ids.includes(x.id)) ?? [])
      extra.push(
        <ToneBadge key={`rel-${o.id}`} tone={optionTone(o)}>
          {optionName(type, rel!, o)}
        </ToneBadge>
      )
    const c = contactText(itemLastContact(src, item, (id) => contacts[id]))
    if (c) extra.push(<span key="contact">{t('Letzter Kontakt: {when}', { when: c })}</span>)
  }
  if (type.id === PROJECT) {
    const pf = type.fields.find((f) => f.computed?.fn === 'progress')
    const p = pf ? progress(src, type, item, pf) : undefined
    if (p?.total)
      extra.push(
        <span key="progress" className="work-meta-progress">
          <span className="work-progress small">
            <span style={{ width: `${Math.round((p.done / p.total) * 100)}%` }} />
          </span>
          {p.done}/{p.total}
        </span>
      )
  }
  if (sources.length)
    extra.push(
      <span key="source" className="work-meta-ref" title={sources.map(sourceTitle).join('\n')}>
        {sources[0].kind === 'mail' ? <Mail16Regular /> : sources[0].kind === 'chat' ? <Chat16Regular /> : <Calendar16Regular />}
        {sources.length > 1 ? sources.length : ''}
      </span>
    )
  return (
    <div
      className={`work-item${selected ? ' selected' : ''}${group === 'done' ? ' done' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => selectItem(item.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          selectItem(item.id)
        }
      }}
    >
      {sf ? <StatusButton type={type} item={item} readOnly={readOnly} /> : type.id === PERSON ? <Initials name={item.title} size={24} /> : <span className="work-item-icon">{typeIcon(type)}</span>}
      <div className="work-item-body">
        <div className="work-item-title">{item.title || t('Ohne Namen')}</div>
        {extra.length > 0 && <div className="work-item-meta">{extra}</div>}
      </div>
      {assignee && !assignee.deletedAt && (
        <Tooltip content={assignee.title} relationship="label">
          <span>
            <Initials name={assignee.title} size={22} />
          </span>
        </Tooltip>
      )}
    </div>
  )
}
