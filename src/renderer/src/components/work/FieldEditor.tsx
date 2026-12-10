// Feld eines Eintrags bearbeiten: je Feldart das passende Element. Wertbasiert, damit dasselbe Feld im
// Eintrag (sofort speichern) und im Dialog für neue Einträge (erst beim Anlegen) funktioniert.
import { Checkbox, Dropdown, Option } from '@fluentui/react-components'
import { Add16Regular, Dismiss12Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { t } from '@shared/i18n'
import { asList, asMicrosoft, asRange, asSources, optionById, type FieldDef, type Item, type LastContact, type TypeDef, type Value } from '@shared/items/model'
import { readValue } from '@shared/items/ops'
import { type ItemSource, itemLastContact, progress } from '@shared/items/query'
import { PERSON, optionName, typeSingular } from '@shared/items/system'
import { formatNumber, isEmail, parseLocalNumber, personEmails } from '@shared/items/values'
import { api } from '../../api'
import { createItem, notify } from '../../lib/items'
import { contactText, ItemChip, optionTone, SourceChip, StatusIcon, ToneBadge } from './parts'

interface Props {
  src: ItemSource
  type: TypeDef
  field: FieldDef
  value: Value | undefined
  // null leert das Feld
  onChange(v: Value | null): void
  readOnly?: boolean
  // Für berechnete Felder
  item?: Item
  contacts?: Record<string, LastContact>
  // Für Personenfelder: unbekannte Mailadressen als Person anlegen lassen (Wert bleibt die Adresse)
  allowEmail?: boolean
}

export function FieldEditor(p: Props): JSX.Element {
  const { field } = p
  switch (field.kind) {
    case 'status':
    case 'select':
      return <OptionEditor {...p} />
    case 'date':
      return <DateEditor {...p} />
    case 'range':
      return <RangeEditor {...p} />
    case 'checkbox':
      return <Checkbox checked={p.value === true} disabled={p.readOnly} onChange={(_e, d) => p.onChange(d.checked === true ? true : null)} />
    case 'relation':
      return <RelationEditor {...p} />
    case 'source':
      return <SourceEditor {...p} />
    case 'microsoft': {
      const m = asMicrosoft(p.value)
      return <span className="work-plain">{m?.upn || (m?.mri ? t('Verknüpft') : '–')}</span>
    }
    case 'computed':
      return <ComputedValue {...p} />
    case 'number':
      return <TextEditor {...p} inputMode="decimal" />
    default:
      return <TextEditor {...p} />
  }
}

// ---------- Text ----------

function textOf(field: FieldDef, v: Value | undefined): string {
  if (v == null) return ''
  if (field.kind === 'number' && typeof v === 'number') return formatNumber(v)
  return Array.isArray(v) ? asList(v).join(', ') : String(v)
}

// Speichert beim Verlassen und mit Enter, Escape verwirft
function TextEditor({ field, value, onChange, readOnly, inputMode }: Props & { inputMode?: 'decimal' }): JSX.Element {
  const shown = textOf(field, value)
  const [text, setText] = useState(shown)
  // Keine Zahl: Der Text bleibt stehen, rot, bis er stimmt oder leer ist. Der Dialog „Neu“ legt so nicht an.
  const [invalid, setInvalid] = useState(false)
  const focused = useRef(false)
  // Escape: Das Verlassen danach speichert nicht (es sähe noch den alten Text)
  const discard = useRef(false)
  useEffect(() => {
    if (focused.current) return
    setText(shown)
    setInvalid(false)
  }, [shown])
  const commit = () => {
    focused.current = false
    setInvalid(false)
    if (discard.current) {
      discard.current = false
      return
    }
    if (text.trim() === shown.trim()) return
    if (!text.trim()) return onChange(null)
    // Zahlen in der Sprache der App lesen. Was hier keine Zahl ist, geht nicht an die freiere Lesart des Hauptprozesses.
    if (field.kind === 'number') {
      const n = parseLocalNumber(text)
      if (n !== undefined) return onChange(n)
      setInvalid(true)
      return notify({ text: t('„{value}“ ist keine Zahl', { value: text.trim() }), tone: 'error' })
    }
    // Mehrere Werte durch Komma getrennt, der Hauptprozess prüft sie
    onChange(field.multiple ? text.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean) : text.trim())
  }
  const link = field.kind === 'url' && typeof value === 'string' ? value : field.kind === 'email' && !field.multiple && typeof value === 'string' ? `mailto:${value}` : undefined
  return (
    <span className="work-text-field">
      <input
        className={`work-input ${invalid ? 'invalid' : ''}`}
        aria-invalid={invalid || undefined}
        value={text}
        inputMode={inputMode}
        disabled={readOnly}
        placeholder="–"
        type={field.kind === 'email' && !field.multiple ? 'email' : 'text'}
        onFocus={() => (focused.current = true)}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
          if (e.key === 'Escape') {
            setText(shown)
            focused.current = false
            discard.current = true
            ;(e.target as HTMLInputElement).blur()
          }
        }}
      />
      {link && (
        <a
          className="work-link"
          href={link}
          onClick={(e) => {
            e.preventDefault()
            void api.openExternal(link)
          }}
        >
          {t('Öffnen')}
        </a>
      )}
    </span>
  )
}

// ---------- Optionen ----------

function OptionEditor({ type, field, value, onChange, readOnly }: Props): JSX.Element {
  const selected = asList(value)
  const opts = field.options ?? []
  const label = (id: string) => {
    const o = optionById(field, id)
    return o ? optionName(type, field, o) : ''
  }
  const current = selected.map(label).filter(Boolean).join(', ')
  const NONE = '__none'
  return (
    <Dropdown
      className="work-dropdown"
      size="small"
      appearance="underline"
      multiselect={!!field.multiple}
      disabled={readOnly}
      value={current}
      placeholder="–"
      selectedOptions={selected}
      onOptionSelect={(_e, d) => {
        if (field.multiple) return onChange(d.selectedOptions.filter((x) => x !== NONE).length ? d.selectedOptions.filter((x) => x !== NONE) : null)
        if (!d.optionValue || d.optionValue === NONE) return onChange(null)
        onChange(d.optionValue)
      }}
    >
      {field.kind === 'select' && !field.multiple && (
        <Option value={NONE} text="–">
          –
        </Option>
      )}
      {opts.map((o) => (
        <Option key={o.id} value={o.id} text={optionName(type, field, o)}>
          {field.kind === 'status' ? (
            <span className={`work-option group-${o.group}`}>
              <StatusIcon group={o.group ?? 'todo'} dropped={o.group === 'done' && o.id !== opts.find((x) => x.group === 'done')?.id} />
              {optionName(type, field, o)}
            </span>
          ) : (
            <ToneBadge tone={optionTone(o)}>{optionName(type, field, o)}</ToneBadge>
          )}
        </Option>
      ))}
    </Dropdown>
  )
}

// ---------- Datum ----------

function DateEditor({ value, onChange, readOnly }: Props): JSX.Element {
  const v = typeof value === 'string' ? value : ''
  return (
    <span className="work-date">
      <input className="work-input" type="date" value={v} disabled={readOnly} onChange={(e) => onChange(e.target.value || null)} />
      {v && !readOnly && (
        <button className="work-clear" aria-label={t('Leeren')} onClick={() => onChange(null)}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  )
}

function RangeEditor({ value, onChange, readOnly }: Props): JSX.Element {
  const r = asRange(value)
  const set = (patch: { start?: string; end?: string }) => {
    const next = { ...r, ...patch }
    if (!next.start) delete next.start
    if (!next.end) delete next.end
    onChange(next.start || next.end ? next : null)
  }
  return (
    <span className="work-date">
      <input className="work-input" type="date" value={r.start ?? ''} disabled={readOnly} onChange={(e) => set({ start: e.target.value })} aria-label={t('Beginn')} />
      <span className="work-range-sep">–</span>
      <input className="work-input" type="date" value={r.end ?? ''} disabled={readOnly} onChange={(e) => set({ end: e.target.value })} aria-label={t('Ende')} />
    </span>
  )
}

// ---------- Relationen ----------

// Verknüpfte Einträge als Chips, darunter Suchen und Hinzufügen. Ein Name ohne Treffer legt den Eintrag
// im Ziel an, bei Personen auch eine Mailadresse.
function RelationEditor({ src, field, value, onChange, readOnly, allowEmail }: Props): JSX.Element {
  const ids = asList(value)
  const target = field.target ? src.type(field.target) : undefined
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const candidates = useMemo(() => {
    if (!target) return []
    const q = query.trim().toLowerCase()
    return src
      .items()
      .filter((x) => x.type === target.id && !x.deletedAt && !ids.includes(x.id))
      .filter((x) => !q || x.title.toLowerCase().includes(q) || (target.id === PERSON && personEmails(x).some((e) => e.includes(q))))
      .sort((a, b) => (a.title.toLowerCase().startsWith(q) ? 0 : 1) - (b.title.toLowerCase().startsWith(q) ? 0 : 1) || b.updatedAt - a.updatedAt)
      .slice(0, 8)
  }, [src, target, query, ids])
  const exact = candidates.some((x) => x.title.toLowerCase() === query.trim().toLowerCase())
  const canCreate = !!query.trim() && !exact && !!target
  const options = [...candidates.map((x) => ({ kind: 'item' as const, item: x })), ...(canCreate ? [{ kind: 'create' as const }] : [])]

  const add = (id: string | string[]) => {
    const next = field.multiple ? [...ids, ...(Array.isArray(id) ? id : [id])] : Array.isArray(id) ? id[0] : id
    onChange(next)
    setQuery('')
    setActive(0)
  }
  const create = async () => {
    const raw = query.trim()
    if (!raw || !target) return
    // Personen mit Mailadresse legt der Hauptprozess an und verknüpft sie in einem Schritt
    if (target.id === PERSON && isEmail(raw.replace(/^.*<|>$/g, '')) && allowEmail) return add(raw)
    const item = await createItem({ type: target.id, title: raw }, 'relation')
    add(item.id)
  }
  const pick = (i: number) => {
    const o = options[i]
    if (!o) return
    if (o.kind === 'item') add(o.item.id)
    else void create()
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(options.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(active)
    } else if (e.key === 'Escape') {
      setQuery('')
      setOpen(false)
      inputRef.current?.blur()
    } else if (e.key === 'Backspace' && !query && ids.length) {
      const rest = ids.slice(0, -1)
      onChange(field.multiple ? rest : null)
    }
  }
  return (
    <div className="work-relation">
      {ids.map((id) => {
        const it = src.item(id)
        // Ein Verweis auf etwas Gelöschtes bleibt erhalten, ist aber durchgestrichen
        if (!it) return null
        return <ItemChip key={id} item={it} type={target} onRemove={readOnly ? undefined : () => onChange(field.multiple ? ids.filter((x) => x !== id) : null)} />
      })}
      {!readOnly && (field.multiple || ids.length === 0) && (
        <span className="work-relation-add">
          <input
            ref={inputRef}
            className="work-input"
            value={query}
            placeholder={target ? t('{type} hinzufügen …', { type: typeSingular(target) }) : ''}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
              setActive(0)
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={onKey}
            role="combobox"
            aria-expanded={open && options.length > 0}
          />
          {open && options.length > 0 && (
            <div className="work-suggest" role="listbox">
              {options.map((o, i) =>
                o.kind === 'item' ? (
                  <button key={o.item.id} role="option" aria-selected={i === active} className={`work-suggest-row${i === active ? ' active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
                    {o.item.title}
                    {target?.id === PERSON && personEmails(o.item)[0] && <span className="work-suggest-sub">{personEmails(o.item)[0]}</span>}
                  </button>
                ) : (
                  <button key="create" role="option" aria-selected={i === active} className={`work-suggest-row create${i === active ? ' active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
                    <Add16Regular />
                    {t('„{name}“ als {type} anlegen', { name: query.trim(), type: typeSingular(target) })}
                  </button>
                )
              )}
            </div>
          )}
        </span>
      )}
      {readOnly && ids.length === 0 && <span className="work-plain">–</span>}
    </div>
  )
}

// ---------- Quellen ----------

function SourceEditor({ value, onChange, readOnly }: Props): JSX.Element {
  const list = asSources(value)
  if (!list.length) return <span className="work-plain muted">{t('Aufgaben aus einer Mail oder Nachricht zeigen hier, woher sie kommen.')}</span>
  return (
    <div className="work-relation">
      {list.map((s, i) => (
        <SourceChip key={`${s.kind}-${i}`} source={s} onRemove={readOnly ? undefined : () => onChange(list.length > 1 ? list.filter((_, j) => j !== i) : null)} />
      ))}
    </div>
  )
}

// ---------- Berechnet ----------

function ComputedValue({ src, type, field, item, contacts }: Props): JSX.Element {
  if (!item) return <span className="work-plain">–</span>
  if (field.computed?.fn === 'progress') {
    const p = progress(src, type, item, field)
    if (!p.total) return <span className="work-plain muted">{t('Noch keine Aufgaben')}</span>
    const pct = Math.round((p.done / p.total) * 100)
    return (
      <span className="work-progress-line">
        <span className="work-progress">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span>{t('{done} von {total} erledigt', { done: p.done, total: p.total })}</span>
      </span>
    )
  }
  if (field.computed?.fn === 'lastContact') {
    const c = itemLastContact(src, item, (id) => contacts?.[id])
    // Firma: rechnet über ihre Personen
    const via = field.computed.field ? type.fields.find((f) => f.id === field.computed!.field) : undefined
    if (via && !asList(readValue(src, item, via)).length) return <span className="work-plain muted">{t('Noch keine Personen')}</span>
    if (!c) return <span className="work-plain muted">{t('Noch nicht nachgesehen')}</span>
    if (!c.at) return <span className="work-plain muted">{t('Kein Kontakt gefunden')}</span>
    return (
      <span className="work-plain" title={c.title}>
        {contactText(c)}
        {c.title ? ` · ${c.title}` : ''}
      </span>
    )
  }
  return <span className="work-plain">–</span>
}
