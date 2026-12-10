// Zeile zum schnellen Erfassen. Bei Aufgaben versteht sie #Projekt, @Person, ein Datum (morgen, Freitag,
// 24.12.) und ! für hohe, !! für dringende Priorität. Was sie erkannt hat, steht darunter.
import { Add20Regular, Briefcase16Regular, CalendarLtr16Regular, Flag16Filled, Person16Regular } from '@fluentui/react-icons'
import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import type { Value } from '@shared/items/model'
import { parseQuick } from '@shared/items/quick'
import { F, TASK, typeSingular } from '@shared/items/system'
import { createItem, useItems } from '../../lib/items'
import { dayText } from './parts'

export function QuickAdd({ typeId, values }: { typeId: string; values?: Record<string, Value> }): JSX.Element {
  const type = useItems((s) => s.types[typeId])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const isTask = typeId === TASK
  const parsed = useMemo(() => (isTask && text.trim() ? parseQuick(text) : null), [isTask, text])
  const submit = async () => {
    const line = text.trim()
    if (!line || busy) return
    const v: Record<string, Value> = { ...values }
    let title = line
    if (parsed) {
      title = parsed.title || line
      if (parsed.due) v[F.due] = parsed.due
      if (parsed.priority) v[F.priority] = parsed.priority
      if (parsed.project) v[F.project] = parsed.project
      if (parsed.person) v[F.assignee] = parsed.person
    }
    setBusy(true)
    try {
      await createItem({ type: typeId, title, values: v }, 'quick')
      setText('')
    } catch {
      // Die Meldung steht unten, der Text bleibt zum Korrigieren
    } finally {
      setBusy(false)
    }
  }
  const placeholder = isTask ? t('Neue Aufgabe, z. B. „Angebot schicken #Website @Anna morgen !“') : t('Neu: {type} …', { type: typeSingular(type) })
  return (
    <div className="work-quick">
      <div className="work-quick-line">
        <Add20Regular />
        <input
          className="work-quick-input"
          value={text}
          disabled={busy}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
            if (e.key === 'Escape') setText('')
          }}
        />
      </div>
      {parsed && parsed.tokens.length > 0 && (
        <div className="work-quick-tokens">
          {parsed.due && (
            <span className="work-token">
              <CalendarLtr16Regular />
              {dayText(parsed.due)}
            </span>
          )}
          {parsed.priority && (
            <span className={`work-token prio-${parsed.priority}`}>
              <Flag16Filled />
              {parsed.priority === 'urgent' ? t('Dringend') : parsed.priority === 'high' ? t('Hoch') : t('Niedrig')}
            </span>
          )}
          {parsed.project && (
            <span className="work-token">
              <Briefcase16Regular />
              {parsed.project}
            </span>
          )}
          {parsed.person && (
            <span className="work-token">
              <Person16Regular />
              {parsed.person}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
