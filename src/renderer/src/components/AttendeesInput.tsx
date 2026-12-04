import { Input, Popover, PopoverSurface } from '@fluentui/react-components'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { Person } from '@shared/types'
import { t } from '@shared/i18n'
import { api } from '../api'
import { attendeeSegment, insertAttendee, parseAttendees } from '../lib/calendar'
import { PersonAvatar } from './Avatars'

const MAX = 6
const address = (p: Person) => [p.email, p.upn].find((a) => a?.includes('@'))

// Teilnehmerfeld im Dialog „Neuer Termin“, wie in Teams: Beim Tippen eines Namens schlägt das Verzeichnis
// des Kontos Personen vor, die Wahl setzt deren Adresse ein. Das Feld bleibt Text, Adressen von außerhalb
// lassen sich weiter direkt eintippen oder einfügen.
export function AttendeesInput({
  accountId,
  ownAddress,
  value,
  onChange,
  disabled,
  placeholder
}: {
  accountId?: string
  ownAddress?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
}): JSX.Element {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [box, setBox] = useState<HTMLElement | null>(null)
  const [caret, setCaret] = useState(value.length)
  const [focused, setFocused] = useState(false)
  // Treffer gelten nur für genau diese Suche, sonst stünde beim Tippen kurz die vorige Liste da
  const [result, setResult] = useState<{ key: string; people: Person[] } | null>(null)
  const [active, setActive] = useState(0)
  // Mit Escape oder Klick daneben geschlossen: erst die nächste Eingabe öffnet die Liste wieder
  const [dismissed, setDismissed] = useState<string>()

  const segment = attendeeSegment(value, caret)
  const key = `${accountId}|${segment.query}`

  useEffect(() => {
    if (!accountId || !segment.query || disabled) return
    // Eine Antwort, die erst nach der nächsten Eingabe ankommt, verwerfen
    let alive = true
    const timer = setTimeout(() => {
      api
        .searchPeople(accountId, segment.query)
        .then((people) => alive && setResult({ key, people }))
        .catch(() => alive && setResult({ key, people: [] }))
    }, 220)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [key, accountId, segment.query, disabled])

  // Wer schon eingetragen ist, das eigene Konto und Treffer ohne Adresse (Bots, Telefonnummern) fehlen
  const taken = new Set([...parseAttendees(value).valid, ownAddress].map((a) => a?.toLowerCase()))
  const found =
    result?.key === key && segment.query
      ? result.people.filter((p) => p.type !== 'bot' && address(p) && !taken.has(address(p)!.toLowerCase())).slice(0, MAX)
      : []
  const open = focused && !disabled && found.length > 0 && dismissed !== key
  const current = Math.min(active, found.length - 1)

  useEffect(() => setActive(0), [key])

  const pick = (p: Person) => {
    const next = insertAttendee(value, segment, address(p)!)
    onChange(next.text)
    setCaret(next.caret)
    setResult(null)
    // Nach dem Rendern mit dem neuen Text die Einfügemarke hinter das Komma setzen
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((current + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      // Enter würde sonst den Termin speichern, Tab das Feld verlassen
      e.preventDefault()
      pick(found[current])
    } else if (e.key === 'Escape') {
      // Nur die Liste schließen, nicht den ganzen Dialog
      e.preventDefault()
      e.stopPropagation()
      setDismissed(key)
    }
  }

  return (
    <>
      <Input
        ref={inputRef}
        root={{ ref: setBox }}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${current}` : undefined}
        autoComplete="off"
        spellCheck={false}
        onChange={(e, d) => {
          onChange(d.value)
          setCaret(e.currentTarget.selectionStart ?? d.value.length)
          setDismissed(undefined)
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? value.length)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
      />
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
                <PersonAvatar mri={p.mri} name={p.displayName} size={28} accountId={accountId} showPresence={false} />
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
