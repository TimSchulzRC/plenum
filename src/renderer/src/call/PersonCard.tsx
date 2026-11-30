import { useEffect, useState, type JSX, type ReactElement } from 'react'
import { Button, Popover, PopoverSurface, PopoverTrigger, type PositioningShorthand } from '@fluentui/react-components'
import { Chat20Regular } from '@fluentui/react-icons'
import type { Person } from '@shared/types'
import { t } from '@shared/i18n'
import { matchPerson, nameQueries } from '@shared/call-names'
import { track } from '../analytics'
import { api } from '../api'
import { PersonCard } from '../components/PersonCard'

type Lookup = { state: 'loading' } | { state: 'found'; person: Person } | { state: 'none' }

// Profil zum Namen im Anruf im Verzeichnis suchen
function usePersonLookup(accountId: string, name: string, external?: boolean): Lookup {
  // Ergebnis gilt nur für genau diese Anfrage. Ändern sich die Angaben, zählt es nicht mehr.
  const key = `${accountId}|${name}|${!!external}`
  const [result, setResult] = useState<{ key: string; lookup: Lookup } | null>(null)
  useEffect(() => {
    let alive = true
    void (async () => {
      // Erst alle Schreibweisen sammeln, damit gleichnamige Personen auffallen
      const found = await Promise.all(nameQueries(name).map((q) => api.searchPeople(accountId, q).catch(() => [])))
      const person = matchPerson(name, found.flat(), external)
      if (alive) setResult({ key, lookup: person ? { state: 'found', person } : { state: 'none' } })
    })()
    return () => {
      alive = false
    }
  }, [key, accountId, name, external])
  return result?.key === key ? result.lookup : { state: 'loading' }
}

function CallPersonCard({ accountId, name, external }: { accountId: string; name: string; external?: boolean }): JSX.Element {
  const lookup = usePersonLookup(accountId, name, external)
  const person = lookup.state === 'found' ? lookup.person : undefined
  return (
    <PersonCard
      accountId={accountId}
      name={name}
      person={person}
      state={lookup.state}
      context="call"
      external={external}
      noneText={t('Im Verzeichnis gibt es zu diesem Namen kein eindeutiges Profil.')}
      actions={
        person && (
          <Button size="small" icon={<Chat20Regular />} onClick={() => void api.openChatWith(accountId, person.mri, 'call')}>
            {t('Chat')}
          </Button>
        )
      }
    />
  )
}

// Öffnet beim Klick auf children eine Karte mit Profilangaben zur Person
export function PersonPopover({
  accountId,
  name,
  external,
  positioning = 'above-start',
  children
}: {
  accountId: string
  name: string
  external?: boolean
  positioning?: PositioningShorthand
  children: ReactElement
}): JSX.Element {
  return (
    <Popover withArrow positioning={positioning} onOpenChange={(_e, d) => d.open && track('person_card_opened', { context: 'call' })}>
      <PopoverTrigger disableButtonEnhancement>{children}</PopoverTrigger>
      <PopoverSurface className="pcard-surface">
        <CallPersonCard accountId={accountId} name={name} external={external} />
      </PopoverSurface>
    </Popover>
  )
}
