// Profilbild oben rechts: zeigt das Hauptkonto. Das Menü setzt den Status je Konto oder für alle auf
// einmal. Gewechselt wird hier nichts, alle Konten stehen ohnehin nebeneinander in den Listen.
// Jedes Konto ist eine Zeile, aufgeklappt zeigt sie Statusauswahl und die Knöpfe des Kontos.
import { Avatar, Popover, PopoverSurface, PopoverTrigger } from '@fluentui/react-components'
import { ArrowSync16Regular, CalendarClock16Regular, Checkmark16Regular, ChevronDown16Regular, ChevronRight16Regular, PeopleList20Regular, PersonAdd20Regular, Settings16Regular } from '@fluentui/react-icons'
import { useState } from 'react'
import { accountTitle, orderAccounts } from '@shared/accounts'
import type { AccountInfo, Availability, Presence } from '@shared/types'
import { msg, t, tn, type Msg } from '@shared/i18n'
import { api } from '../api'
import { track } from '../analytics'
import { usePrimaryAccount, useStore } from '../store'
import { PersonAvatar, presenceLabel, presenceStatus } from './Avatars'
import { statusText } from './TitleBar'
import { OutOfOfficeDialog } from './OutOfOfficeDialog'

type StatusValue = Availability | 'Reset'

export const STATUS: { value: StatusValue; label: Msg; color: string }[] = [
  { value: 'Available', label: msg('Verfügbar'), color: '#6bb700' },
  { value: 'Busy', label: msg('Beschäftigt'), color: '#c4314b' },
  { value: 'DoNotDisturb', label: msg('Nicht stören'), color: '#c4314b' },
  { value: 'BeRightBack', label: msg('Bin gleich zurück'), color: '#f8d22a' },
  { value: 'Away', label: msg('Als abwesend anzeigen'), color: '#f8d22a' },
  { value: 'Offline', label: msg('Als offline anzeigen'), color: '#8a8a8a' },
  { value: 'Reset', label: msg('Status zurücksetzen'), color: 'transparent' }
]

const DOT: Record<string, string> = {
  available: '#6bb700',
  busy: '#c4314b',
  'do-not-disturb': '#c4314b',
  away: '#f8d22a',
  'out-of-office': '#b4009e',
  offline: '#8a8a8a',
  unknown: '#8a8a8a'
}

function StatusDot({ presence }: { presence?: Presence }): JSX.Element {
  const status = presenceStatus(presence)
  const color = status ? DOT[status] : undefined
  return <span className={`pm-dot ${status === 'offline' ? 'ring' : ''}`} style={{ background: status === 'offline' ? 'transparent' : (color ?? 'transparent'), borderColor: color ?? 'var(--fg-4)' }} />
}

function usePresences(accounts: AccountInfo[]): Record<string, Presence | undefined> {
  const snapshots = useStore((s) => s.snapshots)
  return Object.fromEntries(accounts.map((a) => [a.id, a.mri ? snapshots[a.id]?.presence[a.mri] : undefined]))
}

function setStatus(targets: AccountInfo[], value: StatusValue, scope: 'all' | 'account'): void {
  for (const a of targets) void api.setMyPresence(a.id, value)
  track('presence_menu_set', { scope, accounts: targets.length, guest: targets.some((a) => !!a.parentId) })
}

export function ProfileMenu(): JSX.Element {
  const primary = usePrimaryAccount()
  const all = useStore((s) => s.accounts)
  const accounts = orderAccounts(all)
  const presences = usePresences(accounts)
  const [open, setOpen] = useState(false)
  // Aufgeklappte Zeile: Konto-ID oder 'all'. Immer nur eine, damit das Menü kurz bleibt.
  const [expanded, setExpanded] = useState<string>()
  // Abwesenheit: Konto, für das der Dialog offen ist. Gastmandanten teilen sich das Postfach des Hauptkontos.
  const [outOfOffice, setOutOfOffice] = useState<string>()
  const mailboxes = accounts.filter((a) => !a.parentId)
  const multi = accounts.length > 1
  const close = () => {
    setOpen(false)
    setExpanded(undefined)
  }
  const toggle = (id: string) => setExpanded((e) => (e === id ? undefined : id))

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(_e, d) => {
          setOpen(d.open)
          if (!d.open) setExpanded(undefined)
        }}
        positioning="below-end"
        trapFocus
      >
        <PopoverTrigger disableButtonEnhancement>
          <button className="icon-btn" style={{ width: 36, height: 36 }} title={primary ? `${primary.label} · ${t('Status und Konten')}` : t('Konto hinzufügen')}>
            {primary ? <PersonAvatar mri={primary.mri} name={primary.label} size={28} accountId={primary.id} /> : <PersonAdd20Regular />}
          </button>
        </PopoverTrigger>
        <PopoverSurface className="pm-surface" style={{ padding: 6 }}>
          {primary && (
            <div className="pm-head">
              <PersonAvatar mri={primary.mri} name={primary.label} size={48} accountId={primary.id} />
              <div className="pm-head-text">
                <div className="pm-name">{primary.displayName ?? primary.label}</div>
                <div className="pm-sub">{primary.upn}</div>
                <div className="pm-sub">{presenceLabel(presences[primary.id]) || statusText(primary.status)}</div>
              </div>
            </div>
          )}
          {!multi && primary && (
            <>
              <div className="pm-section">{t('Status festlegen')}</div>
              <StatusOptions current={presences[primary.id]} disabled={primary.status !== 'ready'} onPick={(v) => (setStatus([primary], v, 'account'), close())} />
              <div className="pm-divider" />
              <AccountActions account={primary} onDone={close} />
            </>
          )}
          {multi && (
            <>
              <div className="pm-section">{t('Status je Konto')}</div>
              <AllRow accounts={accounts} presences={presences} open={expanded === 'all'} onToggle={() => toggle('all')} onPick={(v, targets) => (setStatus(targets, v, 'all'), close())} />
              {accounts.map((a) => (
                <AccountRow
                  key={a.id}
                  account={a}
                  primary={a.id === primary?.id}
                  presence={presences[a.id]}
                  open={expanded === a.id}
                  onToggle={() => toggle(a.id)}
                  onPick={(v) => (setStatus([a], v, 'account'), close())}
                  onDone={close}
                />
              ))}
            </>
          )}
          <div className="pm-divider" />
          {mailboxes.length > 0 && (
            <button
              className="pm-item"
              onClick={() => {
                setOutOfOffice(mailboxes.some((a) => a.id === primary?.id) ? primary!.id : mailboxes[0].id)
                close()
              }}
            >
              <CalendarClock16Regular />
              {t('Abwesenheit planen …')}
            </button>
          )}
          <button
            className="pm-item"
            onClick={() => {
              useStore.getState().openSettings('accounts')
              close()
            }}
          >
            <Settings16Regular />
            {t('Konten verwalten …')}
          </button>
        </PopoverSurface>
      </Popover>
      {outOfOffice && <OutOfOfficeDialog accounts={mailboxes} accountId={outOfOffice} onClose={() => setOutOfOffice(undefined)} />}
    </>
  )
}

function StatusOptions({ current, disabled, onPick }: { current?: Presence; disabled?: boolean; onPick: (v: StatusValue) => void }): JSX.Element {
  return (
    <div className="pm-status" role="group">
      {STATUS.map((s) => (
        <button key={s.value} className="pm-option" disabled={disabled} onClick={() => onPick(s.value)}>
          <span className="pm-dot" style={{ background: s.value === 'Offline' ? 'transparent' : s.color, borderColor: s.value === 'Reset' ? 'transparent' : s.color }} />
          <span className="grow">{t(s.label)}</span>
          {current?.availability === s.value && <Checkmark16Regular />}
        </button>
      ))}
    </div>
  )
}

// Alle verbundenen Konten auf einmal. Darunter steht der gemeinsame Status oder „Unterschiedlich“.
function AllRow({
  accounts,
  presences,
  open,
  onToggle,
  onPick
}: {
  accounts: AccountInfo[]
  presences: Record<string, Presence | undefined>
  open: boolean
  onToggle: () => void
  onPick: (v: StatusValue, targets: AccountInfo[]) => void
}): JSX.Element {
  const ready = accounts.filter((a) => a.status === 'ready')
  const labels = new Set(ready.map((a) => presences[a.id]?.availability ?? ''))
  const same = labels.size === 1 ? presences[ready[0].id] : undefined
  return (
    <>
      <button className="pm-row" aria-expanded={open} onClick={onToggle}>
        <span className="pm-row-icon">
          <PeopleList20Regular />
        </span>
        <span className="pm-row-text">
          <span className="pm-row-name">{t('Alle Konten')}</span>
          <span className="pm-row-sub">
            {same ? (
              <>
                <StatusDot presence={same} />
                {presenceLabel(same)}
              </>
            ) : ready.length ? (
              t('Unterschiedlich')
            ) : (
              t('Kein Konto verbunden')
            )}
          </span>
        </span>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
      </button>
      {open && (
        <div className="pm-expand">
          {ready.length < accounts.length && ready.length > 0 && <div className="pm-note">{tn(ready.length, 'Gilt für {n} verbundenes Konto.', 'Gilt für die {n} verbundenen Konten.')}</div>}
          <StatusOptions current={same} disabled={!ready.length} onPick={(v) => onPick(v, ready)} />
        </div>
      )}
    </>
  )
}

function AccountRow({
  account: a,
  primary,
  presence,
  open,
  onToggle,
  onPick,
  onDone
}: {
  account: AccountInfo
  primary: boolean
  presence?: Presence
  open: boolean
  onToggle: () => void
  onPick: (v: StatusValue) => void
  onDone: () => void
}): JSX.Element {
  const { name, sub } = accountTitle(a)
  const ready = a.status === 'ready'
  return (
    <>
      <button className={`pm-row ${a.parentId ? 'guest' : ''}`} aria-expanded={open} onClick={onToggle} title={[name, sub].filter(Boolean).join(' · ')}>
        <span className="pm-row-icon">
          {a.parentId ? <Avatar shape="square" size={20} name={name} color="colorful" /> : <PersonAvatar mri={a.mri} name={a.label} size={24} accountId={a.id} showPresence={false} />}
        </span>
        <span className="pm-row-text">
          <span className="pm-row-name">
            <span className="pm-row-label">{name}</span>
            {primary && <span className="pm-tag">{t('Hauptkonto')}</span>}
            {a.parentId && <span className="pm-tag subtle">{t('Gast')}</span>}
          </span>
          <span className={`pm-row-sub ${ready ? '' : 'warn'}`}>
            {ready ? (
              <>
                <StatusDot presence={presence} />
                {presenceLabel(presence) || t('Status unbekannt')}
              </>
            ) : (
              statusText(a.status)
            )}
          </span>
        </span>
        {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
      </button>
      {open && (
        <div className="pm-expand">
          {ready && <StatusOptions current={presence} onPick={onPick} />}
          <AccountActions account={a} onDone={onDone} />
        </div>
      )}
    </>
  )
}

function AccountActions({ account: a, onDone }: { account: AccountInfo; onDone: () => void }): JSX.Element {
  const run = (fn: () => unknown) => () => {
    void fn()
    onDone()
  }
  return (
    <div className="pm-actions">
      {a.status === 'login-required' && (
        <button className="pm-action primary" onClick={run(() => api.showLogin(a.id))}>
          {t('Anmelden')}
        </button>
      )}
      <button className="pm-action" onClick={run(() => api.refresh(a.id))}>
        <ArrowSync16Regular />
        {t('Daten neu laden')}
      </button>
    </div>
  )
}
