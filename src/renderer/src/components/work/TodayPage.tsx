// „Heute“: meine offenen Aufgaben (ohne Zuständige oder mir zugewiesen), oben eine Zeile zum schnellen
// Erfassen. Abschnitte: überfällig, heute fällig, in Arbeit, wartet auf andere, die nächsten sieben Tage.
import { Button } from '@fluentui/react-components'
import { ChevronDown16Regular, ChevronRight16Regular, PersonAdd20Regular } from '@fluentui/react-icons'
import { useMemo, useState } from 'react'
import { t } from '@shared/i18n'
import type { Item } from '@shared/items/model'
import { todaySections, type ItemSource } from '@shared/items/query'
import { F, PERSON, TASK } from '@shared/items/system'
import { useStore } from '../../store'
import { createItem, useItems, useItemSource, useMe } from '../../lib/items'
import { fmt } from '../../lib/format'
import { ItemRow } from './parts'
import { QuickAdd } from './QuickAdd'

export function TodayPage(): JSX.Element {
  const src = useItemSource()
  const me = useMe(src)
  const selected = useItems((s) => s.selected)
  const readOnly = useItems((s) => s.readOnly)
  const s = useMemo(() => todaySections(src, me), [src, me])
  const open = s.overdue.length + s.today.length + s.active.length + s.waiting.length + s.upcoming.length
  return (
    <div className="main-pane work-main">
      <div className="pane-header">
        <div className="title">{t('Heute')}</div>
        <div className="subtitle">{fmt(Date.now(), 'longDay')}</div>
        <div className="grow" />
      </div>
      <div className="work-scroll">
        {!readOnly && <QuickAdd typeId={TASK} />}
        {me.length === 0 && <MeHint src={src} />}
        <Section src={src} title={t('Überfällig')} items={s.overdue} selected={selected} tone="danger" hide={[]} />
        <Section src={src} title={t('Heute fällig')} items={s.today} selected={selected} hide={['due']} />
        <Section src={src} title={t('In Arbeit')} items={s.active} selected={selected} hide={[]} />
        <Section src={src} title={t('Wartet auf andere')} items={s.waiting} selected={selected} hide={[]} />
        <Section src={src} title={t('Nächste 7 Tage')} items={s.upcoming} selected={selected} hide={[]} />
        {open === 0 && (
          <div className="work-empty">
            <div className="work-empty-title">{s.doneToday.length ? t('Alles erledigt für heute.') : t('Nichts offen für heute.')}</div>
            <div>{t('Neue Aufgaben schreibst du oben in die Zeile, etwa „Angebot schicken #Website morgen !“. Aus Mails und Chats geht es mit „Aufgabe erstellen“.')}</div>
          </div>
        )}
        <Section src={src} title={t('Heute erledigt')} items={s.doneToday} selected={selected} hide={[]} collapsible />
      </div>
    </div>
  )
}

function Section({ src, title, items, selected, tone, hide, collapsible }: { src: ItemSource; title: string; items: Item[]; selected: string | null; tone?: 'danger'; hide: string[]; collapsible?: boolean }): JSX.Element | null {
  const [closed, setClosed] = useState(!!collapsible)
  if (!items.length) return null
  return (
    <section className="work-section">
      {collapsible ? (
        <button className={`work-section-head clickable${tone ? ` ${tone}` : ''}`} aria-expanded={!closed} onClick={() => setClosed(!closed)}>
          {closed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
          <span>{title}</span>
          <span className="work-count">{items.length}</span>
        </button>
      ) : (
        <div className={`work-section-head${tone ? ` ${tone}` : ''}`}>
          <span>{title}</span>
          <span className="work-count">{items.length}</span>
        </div>
      )}
      {!closed && items.map((x) => <ItemRow key={x.id} src={src} item={x} selected={x.id === selected} hide={hide} />)}
    </section>
  )
}

// Ohne eigene Person zählen nur Aufgaben ohne Zuständige als meine. Ein Klick legt mich an.
function MeHint({ src }: { src: ItemSource }): JSX.Element | null {
  const accounts = useStore((s) => s.accounts)
  const readOnly = useItems((s) => s.readOnly)
  const primary = useStore((s) => s.accounts.find((a) => a.id === s.settings?.primaryAccountId) ?? s.accounts.find((a) => !a.parentId))
  const assigned = useMemo(() => src.items().some((x) => x.type === TASK && !x.deletedAt && Array.isArray(x.values[F.assignee]) && (x.values[F.assignee] as string[]).length > 0), [src])
  if (!assigned || !primary?.upn || readOnly) return null
  const emails = [...new Set(accounts.filter((a) => !a.parentId).map((a) => a.upn).filter((x): x is string => !!x))]
  return (
    <div className="work-hint">
      <span>{t('Damit hier auch Aufgaben stehen, die dir zugewiesen sind, braucht Plenum dich als Person.')}</span>
      <Button
        size="small"
        icon={<PersonAdd20Regular />}
        onClick={() => void createItem({ type: PERSON, title: primary.displayName || primary.label || primary.upn!, values: { [F.emails]: emails } }, 'dialog')}
      >
        {t('Mich anlegen')}
      </Button>
    </div>
  )
}
