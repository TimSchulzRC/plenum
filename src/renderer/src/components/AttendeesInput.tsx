import {
  InteractionTag,
  InteractionTagPrimary,
  InteractionTagSecondary,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  TagGroup,
  useFieldControlProps_unstable
} from '@fluentui/react-components'
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { Person } from '@shared/types'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api } from '../api'
import { parseAttendees, takeAddresses } from '../lib/calendar'
import { MailAvatar, PersonAvatar } from './Avatars'
import { PersonCard } from './PersonCard'

const MAX = 6
const address = (p: Person) => [p.email, p.upn].find((a) => a?.includes('@'))

// Ein Chip, der gerade gezogen wird. Wie in Outlook: In einem anderen Feld abgelegt (etwa von An nach Cc)
// kommt die Person dorthin und fällt im Herkunftsfeld weg.
const DRAG_TYPE = 'application/x-plenum-attendee'
let dragging: { attendee: Attendee; from: string; remove: () => void } | null = null

// Ein Eingeladener im Teilnehmerfeld. Aus dem Verzeichnis gewählt mit Name und MRI fürs Bild,
// accountId ist das Konto, in dessen Verzeichnis die Person stand.
export interface Attendee {
  address: string
  name?: string
  mri?: string
  accountId?: string
}

// Profilkarte eines Chips: Name und Adresse stehen sofort da, Bild und Position aus Teams kommen nach.
// Aus dem Verzeichnis gewählte haben eine MRI, getippte Adressen sucht der Hauptprozess in Teams.
function RecipientCard({ attendee: a, accountId }: { attendee: Attendee; accountId?: string }): JSX.Element {
  const acct = a.accountId ?? accountId
  const key = `${acct}|${a.mri ?? ''}|${a.address}`
  const [found, setFound] = useState<{ key: string; person: Person | null } | null>(null)
  useEffect(() => {
    if (!acct) return
    let alive = true
    const load = a.mri ? api.getPeople(acct, [a.mri]).then(([p]) => (p && p.displayName !== a.mri ? p : null)) : api.getMailPerson(acct, a.address)
    load.then(
      (person) => alive && setFound({ key, person }),
      () => alive && setFound({ key, person: null })
    )
    return () => {
      alive = false
    }
  }, [key, acct, a.mri, a.address])
  const person = found?.key === key ? found.person : null
  return (
    <PersonCard
      accountId={acct ?? ''}
      name={a.name ?? a.address}
      // Die Adresse, an die die Mail geht, auch wenn das Profil eine andere als Hauptadresse führt
      person={{ ...person, mri: person?.mri ?? a.mri ?? '', displayName: person?.displayName || a.name || a.address, email: a.address }}
      // Name und Adresse stehen immer da, Bild und Position kommen still nach
      state="found"
      context="recipient"
      writeMail={false}
    />
  )
}

// Ein Empfänger als Chip: Klick zeigt die Karte, nur das Kreuz entfernt ihn, Ziehen verschiebt ihn in ein anderes Feld
function AttendeeChip({ attendee: a, accountId, disabled, onDragStart }: { attendee: Attendee; accountId?: string; disabled?: boolean; onDragStart: (e: DragEvent) => void }): JSX.Element {
  const [open, setOpen] = useState(false)
  const name = a.name ?? a.address
  return (
    <InteractionTag
      value={a.address}
      shape="circular"
      appearance="outline"
      draggable={!disabled}
      onDragStart={(e) => {
        // React reicht Ereignisse aus dem Portal der Karte hierher durch: markierten Text dort nicht als Chip ziehen
        if (!e.currentTarget.contains(e.target as Node)) return
        setOpen(false)
        onDragStart(e)
      }}
      onDragEnd={() => (dragging = null)}
    >
      <Popover
        withArrow
        positioning="below-start"
        open={open}
        onOpenChange={(_e, d) => {
          setOpen(d.open)
          if (d.open) track('person_card_opened', { context: 'recipient' })
        }}
      >
        <PopoverTrigger>
          <InteractionTagPrimary
            // Fluent setzt keinen Typ: Im Mailformular schickte ein Klick sonst die Mail ab
            type="button"
            hasSecondaryAction
            title={a.name ? `${a.name} <${a.address}>` : a.address}
            media={a.mri ? <PersonAvatar mri={a.mri} name={name} size={20} accountId={a.accountId} showPresence={false} /> : undefined}
          >
            {name}
          </InteractionTagPrimary>
        </PopoverTrigger>
        <PopoverSurface className="pcard-surface">
          <RecipientCard attendee={a} accountId={accountId} />
        </PopoverSurface>
      </Popover>
      <InteractionTagSecondary aria-label={t('{name} entfernen', { name })} title={t('{name} entfernen', { name })} />
    </InteractionTag>
  )
}

// Alle Adressen des Felds: die Chips und was an fertigen Adressen noch als Text dasteht
export function attendeeAddresses(value: Attendee[], text: string): string[] {
  const chips = value.map((a) => a.address)
  return [...chips, ...parseAttendees(text).valid.filter((v) => !chips.some((c) => c.toLowerCase() === v.toLowerCase()))]
}

// Teilnehmer- bzw. Empfängerfeld mit Chips wie in Teams und Outlook, Vorschläge aus dem Verzeichnis des Kontos.
// Getippte Adressen werden ein Chip nach Komma, Semikolon, Leerzeichen, Enter oder beim Verlassen des Felds,
// anderes bleibt als Text. text gehört dem Dialog, damit er Reste als Fehler melden kann.
export function AttendeesInput({
  accountId,
  ownAddress,
  value,
  onChange,
  text,
  onTextChange,
  disabled,
  placeholder,
  label = t('Teilnehmer##Termin'),
  autoFocus,
  after
}: {
  accountId?: string
  ownAddress?: string
  value: Attendee[]
  onChange: (value: Attendee[]) => void
  text: string
  onTextChange: (text: string) => void
  disabled?: boolean
  placeholder?: string
  // Name der Chip-Liste für Bildschirmleser
  label?: string
  autoFocus?: boolean
  // Am Ende des Felds, etwa der Knopf für Cc
  after?: ReactNode
}): JSX.Element {
  // Beschriftung und Hinweis des umgebenden Field ans Textfeld binden
  const field = useFieldControlProps_unstable({}, { supportsLabelFor: true })
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const [focused, setFocused] = useState(false)
  // Treffer gelten nur für genau diese Suche, sonst stünde beim Tippen kurz die vorige Liste da
  const [result, setResult] = useState<{ key: string; people: Person[] } | null>(null)
  const [active, setActive] = useState(0)
  // Mit den Pfeiltasten einen Vorschlag markiert: Enter nimmt ihn auch statt einer getippten Adresse
  const [navigated, setNavigated] = useState(false)
  // Mit Escape oder Klick daneben geschlossen: erst die nächste Eingabe öffnet die Liste wieder
  const [dismissed, setDismissed] = useState<string>()
  // Ein Chip aus einem anderen Feld schwebt über diesem
  const [dropping, setDropping] = useState(false)

  const raw = text.replace(/[,;\s]+$/, '').trim()
  const query = raw.length >= 2 && !/[<>]/.test(raw) ? raw : ''
  const key = `${accountId}|${query}`

  useEffect(() => {
    if (!accountId || !query || disabled) return
    // Eine Antwort, die erst nach der nächsten Eingabe ankommt, verwerfen
    let alive = true
    const timer = setTimeout(() => {
      api
        // Auch Kontakte nur mit Adresse: Externe und alle, denen man schon geschrieben hat
        .searchPeople(accountId, query, true)
        .then((people) => alive && setResult({ key, people }))
        .catch(() => alive && setResult({ key, people: [] }))
    }, 220)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [key, accountId, query, disabled])

  // Wer schon eingetragen ist, das eigene Konto und Treffer ohne Adresse (Bots, Telefonnummern) fehlen
  const taken = new Set([...value.map((a) => a.address), ownAddress].map((a) => a?.toLowerCase()))
  const found =
    result?.key === key && query
      ? result.people.filter((p) => p.type !== 'bot' && address(p) && !taken.has(address(p)!.toLowerCase())).slice(0, MAX)
      : []
  const open = focused && !disabled && found.length > 0 && dismissed !== key
  const current = Math.min(active, found.length - 1)

  useEffect(() => {
    setActive(0)
    setNavigated(false)
  }, [key])

  // Doppelte fallen weg. Die eigene Adresse nicht: Getippt ist sie gewollt, etwa nach einem Wechsel des Organisators.
  const add = (list: Attendee[]) => {
    const have = new Set(value.map((a) => a.address.toLowerCase()))
    const fresh = list.filter((a, i) => !have.has(a.address.toLowerCase()) && list.findIndex((b) => b.address.toLowerCase() === a.address.toLowerCase()) === i)
    if (fresh.length) onChange([...value, ...fresh])
  }

  // Fertige Adressen aus dem Text als Chips übernehmen, den Rest stehen lassen
  const commit = (next: string, final: boolean) => {
    const { addresses, rest } = takeAddresses(next, final)
    if (addresses.length) add(addresses.map((a) => ({ address: a })))
    onTextChange(rest)
  }

  const pick = (p: Person) => {
    add([{ address: address(p)!, name: p.displayName, mri: p.type === 'contact' ? undefined : p.mri, accountId }])
    onTextChange('')
    setResult(null)
    inputRef.current?.focus()
  }

  const remove = (addr: string) => {
    onChange(value.filter((a) => a.address !== addr))
    inputRef.current?.focus()
  }

  const droppable = (e: DragEvent) => !disabled && !!dragging && dragging.from !== listId && e.dataTransfer.types.includes(DRAG_TYPE)
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!droppable(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropping(true)
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    setDropping(false)
    if (!droppable(e) || !dragging) return
    e.preventDefault()
    const { attendee, remove: leave } = dragging
    dragging = null
    // Steht die Person hier schon, fällt sie nur im Herkunftsfeld weg
    add([attendee])
    leave()
  }

  // Eine fertig getippte Adresse geht vor, außer ein Vorschlag ist mit den Pfeiltasten gewählt. So hängt
  // es nicht davon ab, ob die Suche schon geantwortet hat.
  const typed = takeAddresses(text, true).addresses.length > 0
  const pickable = open && (navigated || !typed)

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setNavigated(true)
      setActive((current + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
    } else if (pickable && (e.key === 'Enter' || e.key === 'Tab')) {
      // Enter würde sonst den Termin speichern, Tab das Feld verlassen
      e.preventDefault()
      pick(found[current])
    } else if (open && e.key === 'Escape') {
      // Nur die Liste schließen, nicht den ganzen Dialog
      e.preventDefault()
      e.stopPropagation()
      setDismissed(key)
    } else if (e.key === 'Enter' && text.trim()) {
      // Getippte Adresse übernehmen statt den Termin zu speichern
      e.preventDefault()
      commit(text, true)
    } else if (e.key === 'Backspace' && !text && value.length && e.currentTarget.selectionStart === 0) {
      // Wie in Outlook: Rücktaste im leeren Feld entfernt den letzten Chip
      e.preventDefault()
      onChange(value.slice(0, -1))
    }
  }

  return (
    <>
      <div
        ref={setBox}
        className={`attendee-box ${disabled ? 'disabled' : ''} ${dropping ? 'dropping' : ''}`}
        // Klick in die freie Fläche setzt die Einfügemarke ins Textfeld
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            inputRef.current?.focus()
          }
        }}
        onDragOver={onDragOver}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDropping(false)}
        onDrop={onDrop}
      >
        {value.length > 0 && (
          <TagGroup className="attendee-chips" size="small" disabled={disabled} onDismiss={(_e, d) => remove(String(d.value))} aria-label={label}>
            {value.map((a) => (
              <AttendeeChip
                key={a.address}
                attendee={a}
                accountId={accountId}
                disabled={disabled}
                onDragStart={(e) => {
                  dragging = { attendee: a, from: listId, remove: () => onChange(value.filter((x) => x.address !== a.address)) }
                  // Nur dieser Typ: Als Text landete der Chip sonst auch im Textfeld oder im Mailtext
                  e.dataTransfer.setData(DRAG_TYPE, a.address)
                  e.dataTransfer.effectAllowed = 'move'
                }}
              />
            ))}
          </TagGroup>
        )}
        <input
          ref={inputRef}
          className="attendee-text"
          autoFocus={autoFocus}
          disabled={disabled}
          value={text}
          placeholder={value.length ? undefined : placeholder}
          role="combobox"
          {...field}
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${current}` : undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            commit(e.target.value, false)
            setDismissed(undefined)
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            commit(text, true)
          }}
          onKeyDown={onKeyDown}
        />
        {after}
      </div>
      <Popover
        open={open}
        onOpenChange={(_e, d) => !d.open && setDismissed(key)}
        positioning={{ target: box, position: 'below', align: 'start', offset: 4, matchTargetSize: 'width' }}
        unstable_disableAutoFocus
      >
        <PopoverSurface className="attendee-suggest">
          <div id={listId} role="listbox" aria-label={t('Vorgeschlagene Personen')}>
            {found.map((p, i) => (
              <div
                key={p.mri}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className={`person-row ${i === current ? 'active' : ''}`}
                // Der Fokus bleibt im Feld, sonst schlösse sich die Liste vor dem Klick
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(p)}
              >
                {p.type === 'contact' ? (
                  <MailAvatar accountId={accountId ?? ''} address={{ name: p.displayName, address: address(p)! }} size={28} />
                ) : (
                  <PersonAvatar mri={p.mri} name={p.displayName} size={28} accountId={accountId} showPresence={false} />
                )}
                <div style={{ minWidth: 0 }}>
                  <div className="p-name">{p.displayName}</div>
                  <div className="p-sub">{[address(p), p.jobTitle].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
            ))}
          </div>
        </PopoverSurface>
      </Popover>
    </>
  )
}
