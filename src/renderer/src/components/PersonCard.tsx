import { useState, type JSX, type ReactNode } from 'react'
import { Avatar, Button, Spinner, Tooltip } from '@fluentui/react-components'
import { Checkmark20Regular, Copy20Regular, Mail20Regular, Person20Regular, PersonAdd20Regular } from '@fluentui/react-icons'
import type { Person, Presence } from '@shared/types'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api } from '../api'
import { avatarUrl } from '../lib/media'
import { presenceLabel, presenceStatus } from './Avatars'
import { personFor, savePerson, useItems, useWorkLab } from '../lib/items'
import './person-card.css'

// Wo die Karte steht, für die Nutzungsdaten
export type PersonCardContext = 'call' | 'chat'

// Lange Adressen umbrechen statt kürzen. Name und Domain sind je ein Block, so bricht die
// Zeile zuerst vor dem @ und erst dann innerhalb eines Teils.
function breakableAddress(email: string): ReactNode {
  const at = email.lastIndexOf('@')
  if (at <= 0) return email
  return (
    <>
      <span className="pcard-addr-part">{email.slice(0, at)}</span>
      <span className="pcard-addr-part">{email.slice(at)}</span>
    </>
  )
}

// Profilkarte wie in Teams: Bild, Name, Position, Mailadresse zum Kopieren und Knöpfe.
// Woher die Angaben kommen (Namenssuche im Anruf, MRI im Chat), entscheidet der Aufrufer.
export function PersonCard({
  accountId,
  name,
  person,
  state,
  context,
  external,
  presence,
  actions,
  noneText = t('Zu dieser Person gibt es keine Profilangaben.')
}: {
  accountId: string
  name: string
  person?: Person
  state: 'loading' | 'found' | 'none'
  context: PersonCardContext
  external?: boolean
  presence?: Presence
  actions?: ReactNode
  noneText?: string
}): JSX.Element {
  const email = person?.email || person?.upn
  const [copied, setCopied] = useState(false)
  const shown = person?.displayName || name
  const img = person ? avatarUrl(accountId, person.mri, shown, 'HR196x196') : undefined
  const status = presenceStatus(presence)
  const workLab = useWorkLab()
  // Schon unter Plenums Personen? Liest den Stand, damit der Knopf nach dem Anlegen umspringt.
  const saved = useItems((s) => (workLab && s.loaded ? personFor(email?.toLowerCase(), person?.mri) : null))
  const save = () => {
    track('person_card_action', { action: saved ? 'open_person' : 'save_person', context })
    void savePerson({ name: shown, email: person?.email, mri: person?.mri, upn: person?.upn, jobTitle: person?.jobTitle }).catch(() => undefined)
  }

  const copy = () => {
    if (!email) return
    void navigator.clipboard.writeText(email).then(() => {
      track('person_card_action', { action: 'copy_email', context })
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const mail = () => {
    if (!email) return
    track('person_card_action', { action: 'write_mail', context })
    void api.openExternal(`mailto:${email}`)
  }

  return (
    <div className="pcard">
      <div className="pcard-head">
        <Avatar
          name={shown}
          size={56}
          color="colorful"
          idForColor={name}
          image={img ? { src: img } : undefined}
          badge={status ? { status, outOfOffice: !!presence?.outOfOffice && status !== 'out-of-office' } : undefined}
        />
        <div className="pcard-titles">
          <div className="pcard-name">{shown}</div>
          {person?.jobTitle && <div className="pcard-sub">{person.jobTitle}</div>}
          {person?.department && <div className="pcard-sub">{person.department}</div>}
          {status && <div className="pcard-sub">{presenceLabel(presence)}</div>}
          {external && <span className="pcard-badge">{t('Extern')}</span>}
        </div>
      </div>
      {state === 'loading' && !email && <Spinner size="tiny" label={t('Profil wird geladen …')} />}
      {state === 'none' && !email && <p className="pcard-note">{noneText}</p>}
      {email && (
        <div className="pcard-row">
          <Mail20Regular />
          <button className="pcard-link" onClick={mail} title={t('E-Mail schreiben')}>
            {breakableAddress(email)}
          </button>
          <Tooltip content={copied ? t('Kopiert') : t('Adresse kopieren')} relationship="label" withArrow>
            <Button appearance="subtle" size="small" icon={copied ? <Checkmark20Regular /> : <Copy20Regular />} onClick={copy} aria-label={t('Adresse kopieren')} />
          </Tooltip>
        </div>
      )}
      {(actions || email || (workLab && person?.mri)) && (
        <div className="pcard-actions">
          {actions}
          {workLab && (email || person?.mri) && (
            <Button size="small" icon={saved ? <Person20Regular /> : <PersonAdd20Regular />} onClick={save}>
              {saved ? t('Person öffnen') : t('Als Person speichern')}
            </Button>
          )}
          {email && (
            <Button size="small" icon={<Mail20Regular />} onClick={mail}>
              {t('E-Mail##Profilkarte')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
