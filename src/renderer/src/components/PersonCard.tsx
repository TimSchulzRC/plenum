import { useState, type JSX, type ReactNode } from 'react'
import { Avatar, Button, Spinner, Tooltip } from '@fluentui/react-components'
import { Checkmark20Regular, Copy20Regular, Mail20Regular } from '@fluentui/react-icons'
import type { Person, Presence } from '@shared/types'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api } from '../api'
import { avatarUrl } from '../lib/media'
import { presenceLabel, presenceStatus } from './Avatars'
import './person-card.css'

// Wo die Karte steht, für die Nutzungsdaten
export type PersonCardContext = 'call' | 'chat' | 'recipient'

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
  writeMail = true,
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
  // Adresse als Link und Knopf „E-Mail“. Aus, wo man der Person gerade schreibt (Empfänger im Mailformular).
  writeMail?: boolean
  noneText?: string
}): JSX.Element {
  const email = person?.email || person?.upn
  const [copied, setCopied] = useState(false)
  const shown = person?.displayName || name
  const img = person ? avatarUrl(accountId, person.mri, shown, 'HR196x196') : undefined
  const status = presenceStatus(presence)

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
          {writeMail ? (
            <button className="pcard-link" onClick={mail} title={t('E-Mail schreiben')}>
              {breakableAddress(email)}
            </button>
          ) : (
            <span className="pcard-link pcard-addr">{breakableAddress(email)}</span>
          )}
          <Tooltip content={copied ? t('Kopiert') : t('Adresse kopieren')} relationship="label" withArrow>
            <Button appearance="subtle" size="small" icon={copied ? <Checkmark20Regular /> : <Copy20Regular />} onClick={copy} aria-label={t('Adresse kopieren')} />
          </Tooltip>
        </div>
      )}
      {(actions || (email && writeMail)) && (
        <div className="pcard-actions">
          {actions}
          {email && writeMail && (
            <Button size="small" icon={<Mail20Regular />} onClick={mail}>
              {t('E-Mail##Profilkarte')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
