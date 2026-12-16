import { Button, Input, Spinner, Switch } from '@fluentui/react-components'
import { useState } from 'react'
import { t } from '@shared/i18n'
import type { PlenumAccountState } from '@shared/sync/state'
import { api } from '../api'
import { useStore } from '../store'
import { ipcErrorText } from '../lib/calendar'
import { fmt } from '../lib/format'

// Einstellungen › Plenum Sync: optional anmelden (Code per Mail), danach gleicht die App Konten und
// Einstellungen mit dem Plenum-Server ab. Ohne Anmeldung bleibt alles nur auf dem Gerät.
export function PlenumAccountSettings(): JSX.Element {
  const state = useStore((s) => s.plenum)
  const signedIn = !['unavailable', 'signed-out', 'code-sent'].includes(state.status)
  return (
    <>
      {signedIn ? <SignedIn state={state} /> : state.status === 'code-sent' ? <CodeForm state={state} /> : <EmailForm state={state} />}
      <section>
        <div className="row">
          <div className="grow">
            {t('Mit dem Server abgeglichen')}
            <div className="hint">{t('Welche Konten verbunden sind (Adresse, Mandant, Name) und die meisten Einstellungen, etwa Darstellung, E-Mail, Benachrichtigungen und Terminerinnerungen je Konto.')}</div>
          </div>
        </div>
        <div className="row">
          <div className="grow">
            {t('Nur auf diesem Gerät')}
            <div className="hint">
              {t('Anmeldungen bei Microsoft, iCloud-Passwörter, Mails, Chats und Termine. Dazu Geräte für Anrufe, Signaturen, der Agent, Mitschriften und ob die App Nutzungsdaten sendet.')}
            </div>
          </div>
        </div>
        <div className="row">
          <div className="grow hint">
            {t('Auf einem weiteren Gerät erscheinen die Konten nach der Anmeldung von selbst. Bei Microsoft meldest du dich dort einmal an, für iCloud gibst du das app-spezifische Passwort ein.')}
          </div>
        </div>
      </section>
    </>
  )
}

function EmailForm({ state }: { state: PlenumAccountState }): JSX.Element {
  const [email, setEmail] = useState(state.pendingEmail ?? state.email ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>(state.error)
  const send = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api.requestPlenumCode(email)
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }
  return (
    <section>
      <form
        className="row plenum-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && email.trim()) void send()
        }}
      >
        <div className="grow">
          {t('Anmelden oder Konto anlegen')}
          <div className="hint">{t('Du bekommst einen Code per Mail, ein Passwort gibt es nicht.')}</div>
        </div>
        <Input type="email" aria-label={t('Mailadresse')} placeholder="name@example.com" value={email} disabled={busy} onChange={(_e, d) => setEmail(d.value)} />
        <Button type="submit" appearance="primary" disabled={busy || !email.trim()}>
          {busy ? <Spinner size="extra-tiny" /> : t('Code senden')}
        </Button>
      </form>
      {error && (
        <div className="row">
          <div className="grow new-event-error" role="alert">
            {error}
          </div>
        </div>
      )}
    </section>
  )
}

function CodeForm({ state }: { state: PlenumAccountState }): JSX.Element {
  const email = state.pendingEmail ?? ''
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [resent, setResent] = useState(false)
  const verify = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api.verifyPlenumCode(email, code)
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }
  const resend = async () => {
    setError(undefined)
    try {
      await api.requestPlenumCode(email)
      setResent(true)
    } catch (e) {
      setError(ipcErrorText(e))
    }
  }
  return (
    <section>
      <form
        className="row plenum-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && code.trim()) void verify()
        }}
      >
        <div className="grow">
          {t('Code eingeben')}
          <div className="hint">{resent ? t('Neuer Code an {email} gesendet.', { email }) : t('Der Code ging an {email} und gilt zehn Minuten.', { email })}</div>
        </div>
        <Input
          className="plenum-code"
          aria-label={t('Code aus der Mail')}
          placeholder="123456"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={7}
          value={code}
          disabled={busy}
          onChange={(_e, d) => setCode(d.value)}
        />
        <Button type="submit" appearance="primary" disabled={busy || !code.trim()}>
          {busy ? <Spinner size="extra-tiny" /> : t('Anmelden')}
        </Button>
      </form>
      {error && (
        <div className="row">
          <div className="grow new-event-error" role="alert">
            {error}
          </div>
        </div>
      )}
      <div className="row">
        <div className="grow hint">{t('Keine Mail da? Sieh im Spam-Ordner nach.')}</div>
        <Button size="small" appearance="transparent" disabled={busy} onClick={() => void resend()}>
          {t('Neuen Code senden')}
        </Button>
        <Button size="small" appearance="transparent" disabled={busy} onClick={() => void api.cancelPlenumCode()}>
          {t('Andere Adresse')}
        </Button>
      </div>
    </section>
  )
}

function SignedIn({ state }: { state: PlenumAccountState }): JSX.Element {
  const [busy, setBusy] = useState(false)
  // Derselbe Schalter wie unter Claude Code und Codex › Von überall, hier für die iPhone-App
  const answers = useStore((s) => s.settings?.mcpRemoteAnswers !== false)
  const signOut = async () => {
    if (!window.confirm(t('Vom Plenum-Konto abmelden? Konten und Einstellungen bleiben auf diesem Gerät, die App gleicht sie nur nicht mehr ab.'))) return
    setBusy(true)
    try {
      await api.signOutPlenum()
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <div className="row">
        <div className="grow">
          <span className="selectable">{state.email}</span>
          <div className={`hint ${state.status === 'error' ? 'plenum-status-error' : ''}`} role="status">
            {statusText(state)}
          </div>
        </div>
        <Button disabled={busy} onClick={() => void signOut()}>
          {t('Abmelden')}
        </Button>
      </div>
      <div className="row">
        <div className="grow">
          {t('Dieses Gerät beantwortet Aufrufe')}
          <div className="hint">{t('Die iPhone-App und Claude von überall erreichen deine Konten über ein Gerät, auf dem Plenum läuft. Die Anmeldungen bei Microsoft bleiben dort.')}</div>
        </div>
        <Switch checked={answers} aria-label={t('Dieses Gerät beantwortet Aufrufe')} onChange={(_e, d) => void api.setSettings({ mcpRemoteAnswers: d.checked })} />
      </div>
    </section>
  )
}

function statusText(state: PlenumAccountState): string {
  switch (state.status) {
    case 'syncing':
      return t('Gleicht ab …')
    case 'synced':
      return state.lastSyncedAt ? t('Abgeglichen um {time} Uhr', { time: fmt(state.lastSyncedAt, 'time') }) : t('Abgeglichen')
    case 'offline':
      return t('Offline. Die App gleicht ab, sobald der Server wieder erreichbar ist.')
    case 'error':
      return state.error ?? t('Abgleich mit dem Plenum-Server fehlgeschlagen.')
    default:
      return t('Verbindet mit dem Server …')
  }
}
