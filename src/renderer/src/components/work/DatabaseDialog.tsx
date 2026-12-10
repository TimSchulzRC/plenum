// Felder einer Datenbank: eigene Felder anlegen, umbenennen und löschen, Optionen von Status und Auswahl
// pflegen. Bei Aufgaben, Projekten und Personen bleiben die Kernfelder, eigene kommen dazu. Dazu neue
// Datenbanken anlegen, umbenennen und löschen.
import { Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Option, Tooltip } from '@fluentui/react-components'
import { Add16Regular, Delete16Regular, Dismiss12Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { msg, t, type Msg } from '@shared/i18n'
import { STATUS_GROUPS, fieldKindsFor, type FieldDef, type FieldKind, type StatusGroup, type TypeDef } from '@shared/items/model'
import { fieldName, groupName, optionName, typeName, typeSingular } from '@shared/items/system'
import { setWorkPage, typeOp, useItems } from '../../lib/items'
import { optionTone } from './parts'

const KIND_NAMES: Record<FieldKind, Msg> = {
  text: msg('Text'),
  number: msg('Zahl'),
  date: msg('Datum'),
  range: msg('Zeitraum'),
  checkbox: msg('Häkchen'),
  select: msg('Auswahl'),
  status: msg('Status'),
  relation: msg('Verknüpfung'),
  url: msg('Link'),
  email: msg('E-Mail'),
  phone: msg('Telefon'),
  source: msg('Quelle'),
  microsoft: msg('Microsoft-Konto'),
  computed: msg('Berechnet')
}

export const kindName = (k: FieldKind) => t(KIND_NAMES[k])

export function DatabaseDialog(): JSX.Element | null {
  const id = useItems((s) => s.database)
  const type = useItems((s) => (id && id !== 'new' ? s.types[id] : undefined))
  const readOnly = useItems((s) => s.readOnly)
  if (!id) return null
  const close = () => useItems.setState({ database: null })
  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && close()}>
      <DialogSurface className="work-dialog wide">
        <DialogBody>
          <DialogTitle>{type ? t('{type}: Felder', { type: typeName(type) }) : t('Neue Datenbank')}</DialogTitle>
          <DialogContent>{type ? <TypeEditor type={type} readOnly={readOnly} onDeleted={close} /> : <NewType onCreated={(tid) => useItems.setState({ database: tid })} />}</DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={close}>
              {t('Fertig')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

function NewType({ onCreated }: { onCreated: (id: string) => void }): JSX.Element {
  const [name, setName] = useState('')
  const [singular, setSingular] = useState('')
  const [withStatus, setWithStatus] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    try {
      const fields = withStatus ? [{ name: t('Status'), kind: 'status' as const }] : undefined
      const [created] = await typeOp({ op: 'createType', type: { name: name.trim(), singular: singular.trim() || undefined, fields } })
      setWorkPage({ kind: 'type', id: created.id })
      onCreated(created.id)
    } catch {
      setBusy(false)
    }
  }
  return (
    <form
      className="work-dialog-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="work-plain muted">{t('Eigene Datenbanken halten alles, was nicht Aufgabe, Projekt, Person oder Firma ist, etwa Angebote, Verträge oder Bücher. Felder legst du gleich danach an, auch Verknüpfungen zu Aufgaben, Projekten, Personen und Firmen.')}</div>
      <Field label={t('Name (Mehrzahl)')} required>
        <input className="work-input boxed" autoFocus value={name} placeholder={t('z. B. Angebote')} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t('Ein Eintrag heißt')}>
        <input className="work-input boxed" value={singular} placeholder={t('z. B. Angebot')} onChange={(e) => setSingular(e.target.value)} />
      </Field>
      <Checkbox checked={withStatus} label={t('Mit Status: Einträge lassen sich erledigen und auf dem Board verschieben')} onChange={(_e, d) => setWithStatus(d.checked === true)} />
      <div>
        <Button appearance="primary" type="submit" disabled={!name.trim() || busy}>
          {t('Anlegen')}
        </Button>
      </div>
    </form>
  )
}

function TypeEditor({ type, readOnly, onDeleted }: { type: TypeDef; readOnly: boolean; onDeleted: () => void }): JSX.Element {
  const custom = !type.system
  return (
    <div className="work-db">
      {custom && (
        <div className="work-db-names">
          <Field label={t('Name (Mehrzahl)')}>
            <CommitInput value={typeName(type)} disabled={readOnly} onCommit={(v) => void typeOp({ op: 'updateType', id: type.id, name: v }).catch(() => undefined)} />
          </Field>
          <Field label={t('Ein Eintrag heißt')}>
            <CommitInput value={typeSingular(type)} disabled={readOnly} onCommit={(v) => void typeOp({ op: 'updateType', id: type.id, singular: v }).catch(() => undefined)} />
          </Field>
        </div>
      )}
      {!custom && <div className="work-plain muted">{t('Die Kernfelder gehören zu Plenum und bleiben. Eigene Felder und Optionen kannst du ergänzen, umbenennen und löschen.')}</div>}
      <div className="work-db-fields">
        {type.fields.map((f) => (
          <FieldRow key={f.id} type={type} field={f} readOnly={readOnly} />
        ))}
      </div>
      {!readOnly && <AddField type={type} />}
      {custom && !readOnly && (
        <div className="work-db-danger">
          <Button
            size="small"
            appearance="subtle"
            icon={<Delete16Regular />}
            onClick={() => {
              if (!confirm(t('Datenbank „{name}“ mit allen Einträgen löschen? Verknüpfungen aus anderen Datenbanken fallen weg.', { name: typeName(type) }))) return
              void typeOp({ op: 'deleteType', id: type.id })
                .then(() => {
                  setWorkPage({ kind: 'today' })
                  onDeleted()
                })
                .catch(() => undefined)
            }}
          >
            {t('Datenbank löschen')}
          </Button>
        </div>
      )}
    </div>
  )
}

// Eingabe, die beim Verlassen oder mit Enter speichert
function CommitInput({ value, onCommit, disabled, placeholder }: { value: string; onCommit: (v: string) => void; disabled?: boolean; placeholder?: string }): JSX.Element {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <input
      className="work-input boxed"
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() && text.trim() !== value && onCommit(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setText(value)
      }}
    />
  )
}

function FieldRow({ type, field, readOnly }: { type: TypeDef; field: FieldDef; readOnly: boolean }): JSX.Element {
  const types = useItems((s) => s.types)
  const target = field.target ? types[field.target] : undefined
  const mirrorOf = field.mirror && target ? target.fields.find((f) => f.id === field.mirror) : undefined
  const detail = [kindName(field.kind), target ? t('zu {type}', { type: typeName(target) }) : '', field.multiple ? t('mehrere') : '', mirrorOf ? t('Gegenseite von „{field}“', { field: fieldName(target, mirrorOf) }) : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="work-db-field">
      <div className="work-db-field-head">
        {field.core || readOnly ? (
          <span className="work-db-field-name">{fieldName(type, field)}</span>
        ) : (
          <CommitInput value={fieldName(type, field)} onCommit={(name) => void typeOp({ op: 'updateField', type: type.id, field: field.id, patch: { name } }).catch(() => undefined)} />
        )}
        <span className="work-db-field-kind">{detail}</span>
        {field.core ? (
          <span className="work-db-core">{t('Kernfeld')}</span>
        ) : (
          !readOnly && (
            <Tooltip content={t('Feld löschen')} relationship="label">
              <button
                className="icon-btn small"
                onClick={() => {
                  if (confirm(t('Feld „{field}“ löschen? Die Werte darin gehen verloren.', { field: fieldName(type, field) }))) void typeOp({ op: 'removeField', type: type.id, field: field.id }).catch(() => undefined)
                }}
              >
                <Delete16Regular />
              </button>
            </Tooltip>
          )
        )}
      </div>
      {(field.kind === 'select' || field.kind === 'status') && <OptionsEditor type={type} field={field} readOnly={readOnly} />}
    </div>
  )
}

// Optionen als Chips: umbenennen per Klick, entfernen, neue anhängen. Status-Optionen gehören zu einer Gruppe.
function OptionsEditor({ type, field, readOnly }: { type: TypeDef; field: FieldDef; readOnly: boolean }): JSX.Element {
  const [name, setName] = useState('')
  const [group, setGroup] = useState<StatusGroup>('todo')
  const opts = field.options ?? []
  const save = (next: { id?: string; name: string; group?: StatusGroup }[]) => void typeOp({ op: 'updateField', type: type.id, field: field.id, patch: { options: next } }).catch(() => undefined)
  const current = () => opts.map((o) => ({ id: o.id, name: optionName(type, field, o), group: o.group, tone: o.tone }))
  const add = () => {
    if (!name.trim()) return
    save([...current(), { name: name.trim(), group: field.kind === 'status' ? group : undefined }])
    setName('')
  }
  const groups: (StatusGroup | undefined)[] = field.kind === 'status' ? [...STATUS_GROUPS] : [undefined]
  return (
    <div className="work-db-options">
      {groups.map((g) => (
        <div key={g ?? 'all'} className="work-db-option-group">
          {g && <span className="work-db-group">{groupName(g)}</span>}
          {opts
            .filter((o) => !g || o.group === g)
            .map((o) => (
              <span key={o.id} className={`work-badge editable tone-${optionTone(o)}`}>
                <OptionName
                  value={optionName(type, field, o)}
                  disabled={readOnly}
                  onCommit={(v) => save(current().map((x) => (x.id === o.id ? { ...x, name: v } : x)))}
                />
                {!readOnly && (
                  <button
                    className="work-chip-x"
                    aria-label={t('Option entfernen')}
                    onClick={() => {
                      if (confirm(t('Option „{option}“ entfernen? Einträge damit bekommen {fallback}.', { option: optionName(type, field, o), fallback: field.kind === 'status' ? t('die erste Option derselben Gruppe') : t('keinen Wert') })))
                        save(current().filter((x) => x.id !== o.id))
                    }}
                  >
                    <Dismiss12Regular />
                  </button>
                )}
              </span>
            ))}
        </div>
      ))}
      {!readOnly && (
        <div className="work-db-option-add">
          <input className="work-input boxed small" value={name} placeholder={t('Neue Option')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          {field.kind === 'status' && (
            <Dropdown size="small" value={groupName(group)} selectedOptions={[group]} onOptionSelect={(_e, d) => setGroup(d.optionValue as StatusGroup)}>
              {STATUS_GROUPS.map((g) => (
                <Option key={g} value={g}>
                  {groupName(g)}
                </Option>
              ))}
            </Dropdown>
          )}
          <Button size="small" icon={<Add16Regular />} disabled={!name.trim()} onClick={add}>
            {t('Hinzufügen')}
          </Button>
        </div>
      )}
    </div>
  )
}

function OptionName({ value, onCommit, disabled }: { value: string; onCommit: (v: string) => void; disabled?: boolean }): JSX.Element {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <input
      className="work-option-input"
      value={text}
      disabled={disabled}
      size={Math.max(3, text.length)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => (text.trim() && text.trim() !== value ? onCommit(text.trim()) : setText(value))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        if (e.key === 'Escape') setText(value)
      }}
    />
  )
}

function AddField({ type }: { type: TypeDef }): JSX.Element {
  const types = useItems((s) => s.types)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<FieldKind>('text')
  const [target, setTarget] = useState<string>('')
  const [multiple, setMultiple] = useState(false)
  const [inverse, setInverse] = useState('')
  const [options, setOptions] = useState('')
  const [busy, setBusy] = useState(false)
  const live = Object.values(types).filter((x) => !x.deletedAt)
  const kinds = fieldKindsFor(type)
  // Nach dem Anlegen eines Status steht er nicht mehr zur Wahl
  if (!kinds.includes(kind)) setKind('text')
  const submit = async () => {
    if (!name.trim() || busy || (kind === 'relation' && !target)) return
    setBusy(true)
    try {
      await typeOp({
        op: 'addField',
        type: type.id,
        field: {
          name: name.trim(),
          kind,
          multiple: ['relation', 'select', 'email', 'phone', 'url'].includes(kind) ? multiple : undefined,
          target: kind === 'relation' ? target : undefined,
          inverseName: kind === 'relation' && inverse.trim() ? inverse.trim() : undefined,
          options: kind === 'select' ? options.split(',').map((x) => ({ name: x.trim() })).filter((x) => x.name) : undefined
        }
      })
      setName('')
      setInverse('')
      setOptions('')
      setMultiple(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="work-db-add">
      <div className="work-section-title">{t('Neues Feld')}</div>
      <div className="work-db-add-row">
        <input className="work-input boxed" value={name} placeholder={t('Name des Feldes')} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} />
        <Dropdown size="small" value={kindName(kind)} selectedOptions={[kind]} onOptionSelect={(_e, d) => setKind(d.optionValue as FieldKind)}>
          {kinds.map((k) => (
            <Option key={k} value={k}>
              {kindName(k)}
            </Option>
          ))}
        </Dropdown>
        {kind === 'relation' && (
          <Dropdown size="small" placeholder={t('Ziel')} value={target ? typeName(types[target]) : ''} selectedOptions={target ? [target] : []} onOptionSelect={(_e, d) => setTarget(d.optionValue ?? '')}>
            {live.map((x) => (
              <Option key={x.id} value={x.id}>
                {typeName(x)}
              </Option>
            ))}
          </Dropdown>
        )}
      </div>
      {kind === 'select' && <input className="work-input boxed" value={options} placeholder={t('Optionen, durch Komma getrennt')} onChange={(e) => setOptions(e.target.value)} />}
      {['relation', 'select', 'email', 'phone', 'url'].includes(kind) && <Checkbox checked={multiple} label={t('Mehrere Werte')} onChange={(_e, d) => setMultiple(d.checked === true)} />}
      {kind === 'relation' && target && (
        <input
          className="work-input boxed"
          value={inverse}
          placeholder={t('Gegenseite in {type} (optional), z. B. {example}', { type: typeName(types[target]), example: typeName(type) })}
          onChange={(e) => setInverse(e.target.value)}
        />
      )}
      <div>
        <Button size="small" appearance="primary" icon={<Add16Regular />} disabled={!name.trim() || busy || (kind === 'relation' && !target)} onClick={() => void submit()}>
          {t('Feld anlegen')}
        </Button>
      </div>
    </div>
  )
}
