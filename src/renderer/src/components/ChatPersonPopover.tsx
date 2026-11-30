import { useEffect, useState, type JSX, type ReactElement } from 'react'
import { Button, Popover, PopoverSurface, PopoverTrigger, type PositioningShorthand } from '@fluentui/react-components'
import { Call20Regular, Chat20Regular } from '@fluentui/react-icons'
import type { Person } from '@shared/types'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api } from '../api'
import { useStore } from '../store'
import { PersonCard } from './PersonCard'

// Profil zur MRI: sofort, was der Snapshot kennt, dann das volle Profil (Mail, Position, Abteilung)
function useChatPerson(accountId: string, mri: string): { person?: Person; state: 'loading' | 'found' | 'none' } {
  const cached = useStore((s) => s.snapshots[accountId]?.people[mri])
  const key = `${accountId}|${mri}`
  const [fetched, setFetched] = useState<{ key: string; person?: Person } | null>(null)
  useEffect(() => {
    let alive = true
    void api
      .getPeople(accountId, [mri])
      .then(([p]) => {
        // Unbekannte MRIs kommen mit der MRI als Namen zurück
        if (alive) setFetched({ key, person: p && p.displayName !== mri ? p : undefined })
      })
      .catch(() => alive && setFetched({ key }))
    return () => {
      alive = false
    }
  }, [key, accountId, mri])
  const done = fetched?.key === key
  const person = (done && fetched.person) || cached
  return { person, state: !done ? 'loading' : person ? 'found' : 'none' }
}

function ChatPersonCard({ accountId, mri, name, onDone }: { accountId: string; mri: string; name: string; onDone: () => void }): JSX.Element {
  const { person, state } = useChatPerson(accountId, mri)
  const presence = useStore((s) => s.snapshots[accountId]?.presence[mri])
  // Status fehlt bei Personen, die die App nicht beobachtet. Die Antwort kommt als Ereignis in den Store.
  const missingPresence = !presence
  useEffect(() => {
    if (missingPresence) void api.getPresence(accountId, [mri]).catch(() => undefined)
  }, [missingPresence, accountId, mri])
  return (
    <PersonCard
      accountId={accountId}
      name={name}
      person={person}
      state={state}
      context="chat"
      presence={presence}
      actions={
        <>
          <Button
            size="small"
            icon={<Chat20Regular />}
            onClick={() => {
              onDone()
              void api.openChatWith(accountId, mri, 'chat')
            }}
          >
            {t('Chat')}
          </Button>
          <Button
            size="small"
            icon={<Call20Regular />}
            onClick={() => {
              onDone()
              void api.startCall(accountId, { mris: [mri] }, false)
            }}
          >
            {t('Anrufen')}
          </Button>
        </>
      }
    />
  )
}

// Klick auf Name oder Bild eines Absenders im Chat öffnet seine Profilkarte
export function ChatPersonPopover({
  accountId,
  mri,
  name,
  positioning = 'below-start',
  children
}: {
  accountId: string
  mri: string
  name: string
  positioning?: PositioningShorthand
  children: ReactElement
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <Popover
      withArrow
      positioning={positioning}
      open={open}
      onOpenChange={(_e, d) => {
        setOpen(d.open)
        if (d.open) track('person_card_opened', { context: 'chat' })
      }}
    >
      <PopoverTrigger disableButtonEnhancement>{children}</PopoverTrigger>
      <PopoverSurface className="pcard-surface">
        <ChatPersonCard accountId={accountId} mri={mri} name={name} onDone={() => setOpen(false)} />
      </PopoverSurface>
    </Popover>
  )
}
