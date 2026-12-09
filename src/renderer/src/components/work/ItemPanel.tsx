// Ein Eintrag rechts neben der Liste: Titel, Felder, Beschreibung als Markdown, bei Personen die letzten
// Mails, Chats und Termine, unten der Verlauf mit Herkunft jeder Änderung.
import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, Tooltip } from '@fluentui/react-components'
import { Add16Regular, ArrowUndo16Regular, Calendar16Regular, Chat16Regular, Delete20Regular, Dismiss20Regular, Mail16Regular, MoreHorizontal20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { asList, optionById, type Change, type FieldDef, type Item, type PersonActivity, type TypeDef, type Value } from '@shared/items/model'
import { readValue } from '@shared/items/ops'
import { personTasks, type ItemSource } from '@shared/items/query'
import { F, PERSON, TASK, fieldName, optionName, titleName, typeSingular } from '@shared/items/system'
import { originLabel, isAgentOrigin } from '@shared/items/origin'
import { api } from '../../api'
import { applyNavigate, useStore } from '../../store'
import { deleteItem, openNewItem, restoreItem, selectItem, updateItem, useItems, useItemSource } from '../../lib/items'
import { ipcErrorText } from '../../lib/calendar'
import { listTime, messageTime } from '../../lib/format'
import { agentMarkdownHtml } from '../AgentPanel'
import { openAgentHref } from '../../lib/agent'
import { FieldEditor } from './FieldEditor'
import { ItemRow, typeIcon } from './parts'

export function ItemPanel({ id }: { id: string }): JSX.Element | null {
  const src = useItemSource()
  const item = useItems((s) => s.items[id])
  const readOnlyAll = useItems((s) => s.readOnly)
  const contacts = useItems((s) => s.contacts)
  const type = item ? src.type(item.type) : undefined
  if (!item || !type) return null
  const readOnly = readOnlyAll || !!item.deletedAt
  const set = (field: FieldDef, v: Value | null) => void updateItem(item.id, { values: { [field.id]: v } }, { createPeople: true }).catch(() => undefined)
  // Ein leerer Microsoft-Link zeigt nichts. Die Quelle nur bei Aufgaben oder wenn es eine gibt.
  const fields = type.fields.filter((f) => !(f.kind === 'microsoft' && !item.values[f.id]) && !(f.kind === 'source' && type.id !== TASK && !item.values[f.id]))
  return (
    <aside className="work-panel" aria-label={typeSingular(type)}>
      <div className="pane-header work-panel-header">
        <span className="work-panel-kind">
          {typeIcon(type)}
          {typeSingular(type)}
        </span>
        <div className="grow" />
        {!readOnlyAll &&
          (item.deletedAt ? (
            <Button size="small" icon={<ArrowUndo16Regular />} onClick={() => void restoreItem(item.id)}>
              {t('Wiederherstellen')}
            </Button>
          ) : (
            <Menu positioning="below-end">
              <MenuTrigger disableButtonEnhancement>
                <button className="icon-btn" aria-label={t('Weitere Optionen')}>
                  <MoreHorizontal20Regular />
                </button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {type.id === PERSON && (
                    <MenuItem icon={<Add16Regular />} onClick={() => openNewItem({ type: TASK, values: { [F.waitingFor]: [item.id] }, from: 'person' })}>
                      {t('Aufgabe, die auf {name} wartet', { name: item.title })}
                    </MenuItem>
                  )}
                  <MenuItem icon={<Delete20Regular />} onClick={() => void deleteItem(item.id)}>
                    {t('Löschen')}
                  </MenuItem>
                </MenuList>
              </MenuPopover>
            </Menu>
          ))}
        <Tooltip content={t('Schließen')} relationship="label">
          <button className="icon-btn" onClick={() => selectItem(null)}>
            <Dismiss20Regular />
          </button>
        </Tooltip>
      </div>
      <div className="work-panel-scroll">
        {item.deletedAt && <div className="work-deleted">{t('Dieser Eintrag ist gelöscht. Verweise anderer Einträge bleiben erhalten.')}</div>}
        <TitleEditor key={item.id} item={item} type={type} readOnly={readOnly} />
        <div className="work-fields">
          {fields.map((f) => (
            <div key={f.id} className={`work-field kind-${f.kind}`}>
              <div className="work-field-name" title={f.description}>
                {fieldName(type, f)}
              </div>
              <div className="work-field-value">
                <FieldEditor src={src} type={type} field={f} value={readValue(src, item, f)} item={item} contacts={contacts} readOnly={readOnly} allowEmail onChange={(v) => set(f, v)} />
              </div>
            </div>
          ))}
        </div>
        <BodyEditor key={`body-${item.id}`} item={item} readOnly={readOnly} />
        {type.id === PERSON && <PersonSections src={src} person={item} />}
        <History item={item} type={type} />
      </div>
    </aside>
  )
}

function TitleEditor({ item, type, readOnly }: { item: Item; type: TypeDef; readOnly: boolean }): JSX.Element {
  const [text, setText] = useState(item.title)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(item.title)
  }, [item.title])
  const commit = () => {
    focused.current = false
    const next = text.trim()
    if (!next) return setText(item.title)
    if (next !== item.title) void updateItem(item.id, { title: next }).catch(() => setText(item.title))
  }
  return (
    <textarea
      className="work-title-input"
      rows={1}
      value={text}
      placeholder={titleName(type)}
      aria-label={titleName(type)}
      disabled={readOnly}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          ;(e.target as HTMLTextAreaElement).blur()
        }
        if (e.key === 'Escape') {
          setText(item.title)
          focused.current = false
          ;(e.target as HTMLTextAreaElement).blur()
        }
      }}
    />
  )
}

// Beschreibung: gelesen als Markdown, ein Klick öffnet den Text zum Bearbeiten
function BodyEditor({ item, readOnly }: { item: Item; readOnly: boolean }): JSX.Element {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(item.body)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!editing) setText(item.body)
  }, [item.body, editing])
  useEffect(() => {
    if (!editing || !ref.current) return
    ref.current.focus()
    ref.current.style.height = 'auto'
    ref.current.style.height = `${ref.current.scrollHeight + 2}px`
  }, [editing])
  const html = useMemo(() => (item.body.trim() ? agentMarkdownHtml(item.body) : ''), [item.body])
  const commit = () => {
    setEditing(false)
    if (text !== item.body) void updateItem(item.id, { body: text }).catch(() => setText(item.body))
  }
  return (
    <div className="work-body">
      <div className="work-section-title">{t('Beschreibung')}</div>
      {editing ? (
        <textarea
          ref={ref}
          className="work-body-input"
          value={text}
          placeholder={t('Notizen, Links, Checklisten in Markdown …')}
          onChange={(e) => {
            setText(e.target.value)
            e.target.style.height = 'auto'
            e.target.style.height = `${e.target.scrollHeight + 2}px`
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setText(item.body)
              setEditing(false)
            }
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) commit()
          }}
        />
      ) : html ? (
        <div
          className="agent-answer work-body-view"
          role={readOnly ? undefined : 'button'}
          tabIndex={readOnly ? undefined : 0}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a')
            if (a) {
              e.preventDefault()
              const href = a.getAttribute('href') ?? ''
              if (!openAgentHref(href) && /^(https?|mailto):/i.test(href)) void api.openExternal(href)
              return
            }
            if (!readOnly) setEditing(true)
          }}
          onKeyDown={(e) => !readOnly && e.key === 'Enter' && setEditing(true)}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <button className="work-body-empty" disabled={readOnly} onClick={() => setEditing(true)}>
          {t('Beschreibung hinzufügen …')}
        </button>
      )}
    </div>
  )
}

// ---------- Personen ----------

function PersonSections({ src, person }: { src: ItemSource; person: Item }): JSX.Element {
  const { waiting } = useMemo(() => personTasks(src, person.id), [src, person.id])
  const [activity, setActivity] = useState<PersonActivity | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const emails = asList(person.values[F.emails]).join(',')
  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    api
      .personActivity(person.id)
      .then((a) => alive && setActivity(a))
      .catch((e) => alive && setError(ipcErrorText(e)))
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [person.id, emails])
  const accounts = useStore((s) => s.accounts)
  const now = Date.now()
  const upcoming = activity?.events.filter((e) => e.start > now).reverse() ?? []
  const past = activity?.events.filter((e) => e.start <= now) ?? []
  return (
    <>
      {waiting.length > 0 && (
        <div className="work-person-section">
          <div className="work-section-title">{t('Du wartest auf {name}', { name: person.title })}</div>
          {waiting.map((x) => (
            <ItemRow key={x.id} src={src} item={x} hide={[F.assignee]} />
          ))}
        </div>
      )}
      <div className="work-person-section">
        <div className="work-section-title">
          {t('Mails, Chats und Termine')}
          {loading && <Spinner size="extra-tiny" />}
        </div>
        {!emails && !loading && <div className="work-plain muted">{t('Mit einer Mailadresse zeigt Plenum hier die letzten Mails, Chats und Termine mit dieser Person.')}</div>}
        {error && <div className="work-plain muted">{error}</div>}
        {activity && (
          <div className="work-activity">
            {upcoming.slice(0, 3).map((e) => (
              <button key={`e-${e.id}`} className="work-activity-row" onClick={() => useStore.getState().showInCalendar(e.start)}>
                <Calendar16Regular />
                <span className="name">{e.subject}</span>
                <span className="when upcoming">{messageTime(e.start)}</span>
              </button>
            ))}
            {activity.mails.slice(0, 5).map((m) => (
              <button key={`m-${m.id}`} className="work-activity-row" onClick={() => applyNavigate({ accountId: m.accountId, view: 'mail', mailId: m.id })}>
                <Mail16Regular />
                <span className="name">{m.subject || t('(Kein Betreff)')}</span>
                <span className="when">{listTime(m.at)}</span>
              </button>
            ))}
            {activity.chats.slice(0, 4).map((c) => (
              <button key={`c-${c.conversationId}`} className="work-activity-row" title={c.last} onClick={() => applyNavigate({ accountId: c.accountId, view: 'chat', conversationId: c.conversationId })}>
                <Chat16Regular />
                <span className="name">{c.title}</span>
                <span className="when">{listTime(c.at)}</span>
              </button>
            ))}
            {past.slice(0, 3).map((e) => (
              <button key={`p-${e.id}`} className="work-activity-row" onClick={() => useStore.getState().showInCalendar(e.start)}>
                <Calendar16Regular />
                <span className="name">{e.subject}</span>
                <span className="when">{listTime(e.start)}</span>
              </button>
            ))}
            {!activity.mails.length && !activity.chats.length && !activity.events.length && !!emails && <div className="work-plain muted">{t('Nichts gefunden.')}</div>}
            {activity.errors?.length ? <div className="work-plain muted">{t('Nicht alle Konten waren erreichbar.')}</div> : null}
            {accounts.length > 1 && <div className="work-plain muted small">{t('Aus allen Konten')}</div>}
          </div>
        )}
      </div>
    </>
  )
}

// ---------- Verlauf ----------

function History({ item, type }: { item: Item; type: TypeDef }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [changes, setChanges] = useState<Change[] | null>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    api
      .itemHistory(item.id)
      .then((c) => alive && setChanges(c))
      .catch(() => alive && setChanges([]))
    return () => {
      alive = false
    }
  }, [open, item.id, item.updatedAt, item.deletedAt])
  return (
    <div className="work-history">
      <button className="work-section-title clickable" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('Verlauf')}
        <span className="work-history-last">
          {t('Geändert {when} · {who}', { when: listTime(item.updatedAt), who: originLabel(item.updatedBy) })}
        </span>
      </button>
      {open && (
        <ol className="work-history-list">
          {(changes ?? []).slice().reverse().map((c) => (
            <li key={c.seq} className={isAgentOrigin(c.by) ? 'agent' : undefined}>
              <span className="who">{originLabel(c.by)}</span> <span className="what">{changeText(type, c)}</span> <span className="when">{messageTime(c.at)}</span>
            </li>
          ))}
          {changes && changes.length === 0 && <li className="muted">{t('Keine Änderungen gespeichert.')}</li>}
        </ol>
      )}
    </div>
  )
}

function changeText(type: TypeDef, c: Change): string {
  if (c.op === 'item.create') return t('hat den Eintrag angelegt')
  if (c.op === 'item.delete') return t('hat den Eintrag gelöscht')
  if (c.op === 'item.restore') return t('hat den Eintrag wiederhergestellt')
  const parts = Object.entries(c.diff ?? {}).map(([key, [, after]]) => {
    if (key === 'title') return titleName(type)
    if (key === 'body') return t('Beschreibung')
    const f = type.fields.find((x) => x.id === key)
    if (!f) return key
    if ((f.kind === 'status' || f.kind === 'select') && typeof after === 'string') {
      const o = optionById(f, after)
      return o ? `${fieldName(type, f)} → ${optionName(type, f, o)}` : fieldName(type, f)
    }
    return fieldName(type, f)
  })
  return parts.length ? t('hat {fields} geändert', { fields: parts.join(', ') }) : t('hat den Eintrag geändert')
}
