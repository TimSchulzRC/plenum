// Neuer Eintrag im Dialog: aus einer Mail, einer Chat-Nachricht, vom Brett oder über „Neu“.
// Die Quelle steht schon drin, Titel und Felder lassen sich vor dem Anlegen anpassen.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Option, Textarea } from '@fluentui/react-components'
import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { firstOption, type FieldDef, type TypeDef, type Value } from '@shared/items/model'
import { F, TASK, fieldName, titleName, typeName, typeSingular } from '@shared/items/system'
import { createItem, notify, openItem, useItems, useItemSource } from '../../lib/items'
import { FieldEditor } from './FieldEditor'

// Was der Dialog zeigt: keine Gegenseiten, nichts Berechnetes, kein Microsoft-Link
const editable = (f: FieldDef) => !f.mirror && f.kind !== 'computed' && f.kind !== 'microsoft'

export function NewItemDialog(): JSX.Element | null {
  const draft = useItems((s) => s.draft)
  const types = useItems((s) => s.types)
  const src = useItemSource()
  const [typeId, setTypeId] = useState(TASK)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [values, setValues] = useState<Record<string, Value>>({})
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!draft) return
    setTypeId(draft.type)
    setTitle(draft.title ?? '')
    setBody(draft.body ?? '')
    setValues(draft.values ?? {})
    setBusy(false)
  }, [draft])
  if (!draft) return null
  const type: TypeDef | undefined = types[typeId]
  const live = Object.values(types).filter((x) => !x.deletedAt)
  const close = () => useItems.setState({ draft: null })
  // Die Quelle bleibt nur bei Datenbanken mit einem Feld dafür
  const sourceField = type?.fields.find((f) => f.kind === 'source')
  const fields = type ? type.fields.filter(editable).filter((f) => f.kind !== 'source' || !!values[f.id]) : []
  const submit = async () => {
    if (!type || !title.trim() || busy) return
    // Ein Feld mit ungültigem Text (etwa keine Zahl) erst berichtigen
    const bad = form.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')
    if (bad) return bad.focus()
    setBusy(true)
    const v: Record<string, Value> = {}
    for (const f of type.fields) if (values[f.id] != null && editable(f)) v[f.id] = values[f.id]
    // Eine Quelle aus einer anderen Datenbank übernehmen, wenn diese ein Quellfeld hat
    const carried = Object.entries(values).find(([k]) => k === F.source)?.[1]
    if (sourceField && carried && !v[sourceField.id]) v[sourceField.id] = carried
    try {
      const item = await createItem({ type: type.id, title: title.trim(), body: body.trim() || undefined, values: v }, draft.from, { createPeople: true })
      close()
      notify({ text: t('{type} „{title}“ angelegt', { type: typeSingular(type), title: item.title }), action: { label: t('Öffnen'), run: () => openItem(item.id) } })
    } catch {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && close()}>
      <DialogSurface className="work-dialog">
        <DialogBody>
          <DialogTitle>{type ? t('Neu: {type}', { type: typeSingular(type) }) : t('Neuer Eintrag')}</DialogTitle>
          <DialogContent>
            <form
              ref={form}
              className="work-dialog-form"
              onSubmit={(e) => {
                e.preventDefault()
                void submit()
              }}
            >
              {draft.from !== 'board' && live.length > 1 && (
                <Field label={t('Datenbank')}>
                  <Dropdown value={type ? typeName(type) : ''} selectedOptions={[typeId]} onOptionSelect={(_e, d) => d.optionValue && setTypeId(d.optionValue)}>
                    {live.map((x) => (
                      <Option key={x.id} value={x.id}>
                        {typeName(x)}
                      </Option>
                    ))}
                  </Dropdown>
                </Field>
              )}
              <Field label={type ? titleName(type) : t('Titel')} required>
                <input className="work-input boxed" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
              </Field>
              {type && (
                <div className="work-fields dialog">
                  {fields.map((f) => (
                    <div key={f.id} className={`work-field kind-${f.kind}`}>
                      <div className="work-field-name">{fieldName(type, f)}</div>
                      <div className="work-field-value">
                        <FieldEditor
                          src={src}
                          type={type}
                          field={f}
                          // Ohne Wahl legt der Speicher den ersten offenen Status an: den gleich zeigen
                          value={values[f.id] ?? (f.kind === 'status' ? firstOption(type, 'todo')?.id : undefined)}
                          allowEmail
                          onChange={(v) =>
                            setValues((cur) => {
                              const next = { ...cur }
                              if (v == null) delete next[f.id]
                              else next[f.id] = v
                              return next
                            })
                          }
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <Field label={t('Beschreibung')}>
                <Textarea value={body} resize="vertical" placeholder={t('Notizen in Markdown …')} onChange={(_e, d) => setBody(d.value)} />
              </Field>
              {values[F.source] != null && !sourceField && <div className="work-plain muted">{t('{type} hat kein Feld für die Quelle, sie wird nicht gespeichert.', { type: type ? typeName(type) : '' })}</div>}
              <button type="submit" hidden />
            </form>
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>{t('Abbrechen')}</Button>
            <Button appearance="primary" disabled={!title.trim() || busy || !type} onClick={() => void submit()}>
              {t('Anlegen')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
