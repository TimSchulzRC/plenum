import { Button, Spinner } from '@fluentui/react-components'
import { Video20Filled, Warning20Regular } from '@fluentui/react-icons'
import appIcon from '../../../assets/icons/stable.svg'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { api } from './api'
import { track } from './analytics'
import { ImageViewer } from './components/ImageViewer'
import { FileViewer } from './components/FileViewer'
import { OutboxBar } from './components/OutboxBar'
import { Rail } from './components/Rail'
import { SettingsDialog } from './components/SettingsDialog'
import { ForwardDialog } from './components/ForwardDialog'
import { ICloudDialog, openICloudDialog } from './components/ICloudDialog'
import { GoogleDialog, openGoogleDialog } from './components/GoogleDialog'
import { UpdateButton } from './components/UpdateButton'
import { showUpdateButton, updateStatusText } from './update'
import { TitleBar, statusText } from './components/TitleBar'
import { duration } from './lib/format'
import { accountTitle, primaryAccountId } from '@shared/accounts'
import type { AccountInfo } from '@shared/types'
import { initStore, useCurrent, useStore, type View } from './store'
import { ActivityView } from './views/ActivityView'
import { CalendarView } from './views/CalendarView'
import { CallsView, LeftoverNotes } from './views/CallsView'
import { FilesView } from './views/FilesView'
import { AgentView } from './views/AgentView'
import { MailView } from './views/MailView'
import { ChatView } from './views/ChatView'
import { TeamsView } from './views/TeamsView'
import { mod } from './lib/platform'
import { AgentPanel } from './components/AgentPanel'
import { initAgent, toggleAgent, useAgentLab } from './lib/agent'

initStore()
initAgent()

const KEYS: Record<string, View> = { '1': 'activity', '2': 'chat', '3': 'mail', '4': 'calendar', '5': 'calls', '6': 'files', '7': 'agent' }

// Der iCloud-Dialog steht außerhalb, damit er offen bleibt, wenn der Willkommensbildschirm mit dem
// ersten Konto der normalen Ansicht weicht
export default function MainApp(): JSX.Element {
  return (
    <>
      <MainContent />
      <ICloudDialog />
      <GoogleDialog />
      <ForwardDialog />
    </>
  )
}

function MainContent(): JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const others = useStore((s) => s.otherAccounts)
  const agentLab = useAgentLab()
  // Ohne das Experiment gibt es die Seite des Agenten nicht, etwa nach dem Ausschalten auf dieser Seite
  const view = useStore((s) => (s.view === 'agent' && !s.settings?.agentLab ? 'chat' : s.view))
  const settingsLoaded = useStore((s) => !!s.settings)
  const notesLab = useStore((s) => !!s.settings?.callNotesLab)
  const { snapshot } = useCurrent()
  const current = useStore((s) => s.currentAccountId)

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!mod(e)) return
      if (KEYS[e.key] && !e.shiftKey && (KEYS[e.key] !== 'agent' || useStore.getState().settings?.agentLab)) {
        e.preventDefault()
        useStore.getState().setView(KEYS[e.key])
        track('keyboard_shortcut', { shortcut: `cmd+${e.key}` })
      } else if (e.key === 'n' && !e.shiftKey) {
        e.preventDefault()
        useStore.getState().closeSettings()
        // Neuer Chat beginnt im Hauptkonto, im Chat lässt sich das Konto wechseln
        const s = useStore.getState()
        const primary = primaryAccountId(s.accounts, s.settings?.primaryAccountId)
        if (primary) s.open(primary, { newChat: true, chatId: undefined, channelId: undefined }, 'chat')
        track('keyboard_shortcut', { shortcut: 'cmd+n' })
      } else if (e.key === 'j' && !e.shiftKey && useStore.getState().settings?.agentLab) {
        e.preventDefault()
        toggleAgent()
        track('keyboard_shortcut', { shortcut: 'cmd+j' })
      } else if (e.key === '[') {
        useStore.getState().goBack()
        track('keyboard_shortcut', { shortcut: 'cmd+[' })
      } else if (e.key === ']') {
        useStore.getState().goForward()
        track('keyboard_shortcut', { shortcut: 'cmd+]' })
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const onAgentPage = useStore((s) => s.view === 'agent')
  useEffect(() => {
    if (settingsLoaded && onAgentPage && !agentLab) useStore.setState({ view: 'chat' })
  }, [settingsLoaded, onAgentPage, agentLab])

  if (!settingsLoaded) return <div className="app" />

  if (accounts.length === 0 && others.length === 0) return <Welcome />

  // Mail, Dateien, Aktivität und Anrufe zeigen alle Konten und warten nicht auf das ausgewählte. Der Kalender auch,
  // sobald ein iCloud- oder Google-Kalender dabei ist. Mit nur einem Konto bleibt es bei der Ladeanzeige mit Anmeldeknopf, außer
  // bei Anrufen mit Mitschriften: Die liegen auf dem Mac und bleiben auch vor der Anmeldung erreichbar.
  const allAccounts =
    view === 'mail' || view === 'files' || (view === 'calendar' && others.length > 0) || (accounts.length > 1 && (view === 'activity' || view === 'calls')) || (view === 'calls' && notesLab)
  let content: JSX.Element
  if (view === 'mail') content = <MailView />
  else if (view === 'agent') content = <AgentView />
  else if (view === 'calendar' && allAccounts) content = <CalendarView />
  // Nur iCloud oder Google: Chats, Teams, Dateien, Aktivität und Anrufe gibt es dort nicht
  else if (accounts.length === 0) content = <NoMicrosoft />
  else if (view === 'files') content = <FilesView />
  else if (!snapshot && !allAccounts) content = <Loading />
  else if (view === 'chat') content = <ChatView />
  else if (view === 'teams') content = <TeamsView />
  else if (view === 'activity') content = <ActivityView />
  else if (view === 'calendar') content = <CalendarView />
  else content = <CallsView />

  return (
    <div className="app">
      <TitleBar />
      <Rail />
      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
        <CallBanner />
        {/* Hinweise für jedes Konto, nicht nur das ausgewählte. Gastmandanten nur, wenn gerade etwas aus
            ihnen offen ist, ihr Zustand steht sonst im Kopf ihres Blocks. */}
        {accounts
          .filter((a) => (!a.parentId || a.id === current) && (a.status === 'login-required' || a.status === 'error'))
          .map((a) => (
            <AccountBanner key={a.id} account={a} multi={accounts.length > 1} />
          ))}
        {others
          .filter((a) => a.status === 'login-required' || a.status === 'error')
          .map((a) => (
            <OtherBanner key={a.id} account={a} />
          ))}
        <div className="work-row">
          <div className="workspace" style={{ flex: 1 }}>
            {content}
          </div>
          {agentLab && <AgentPanel />}
        </div>
      </div>
      <ImageViewer />
      <FileViewer />
      <OutboxBar />
      <SettingsDialog />
    </div>
  )
}

// Hinweis für ein iCloud- oder Google-Konto, das nicht verbunden ist
function OtherBanner({ account }: { account: AccountInfo }): JSX.Element {
  const login = account.status === 'login-required'
  const google = account.kind === 'google'
  const who = account.upn ?? account.label
  return (
    <div className="banner warn">
      <Warning20Regular />
      <span style={{ flex: 1 }}>
        {google
          ? login
            ? t('Google ({account}) nimmt die gespeicherte Anmeldung nicht mehr an.', { account: who })
            : `Google: ${account.statusDetail ?? t('Google nicht erreichbar.')}`
          : login && account.needsPassword
            ? t('iCloud ({account}) braucht auf diesem Gerät noch das app-spezifische Passwort.', { account: who })
            : login
              ? t('iCloud ({account}) nimmt das gespeicherte Passwort nicht mehr an.', { account: who })
              : `iCloud: ${account.statusDetail ?? t('iCloud nicht erreichbar.')}`}
      </span>
      {login ? (
        <Button size="small" appearance="primary" onClick={() => (google ? openGoogleDialog(who) : openICloudDialog(account.appleId ?? account.label, !!account.needsPassword))}>
          {google ? t('Neu anmelden') : t('Passwort eingeben')}
        </Button>
      ) : (
        <Button size="small" onClick={() => void api.reloadAccount(account.id)}>
          {t('Neu verbinden')}
        </Button>
      )}
    </div>
  )
}

// Nur iCloud- oder Google-Konten: Chats, Teams, Aktivität und Anrufe brauchen ein Microsoft-Konto
function NoMicrosoft(): JSX.Element {
  return (
    <div className="main-pane">
      <div className="empty-state">
        <h2>{t('Kein Microsoft-Konto')}</h2>
        <div style={{ maxWidth: 420 }}>{t('iCloud- und Google-Konten zeigen nur Mail und Kalender. Für Chats, Teams, Aktivität und Anrufe melde dich mit einem Microsoft-Konto an.')}</div>
        <Button appearance="primary" onClick={() => void api.addAccount()}>
          {t('Microsoft-Konto hinzufügen')}
        </Button>
        <LeftoverNotes />
      </div>
    </div>
  )
}

function AccountBanner({ account, multi }: { account: AccountInfo; multi: boolean }): JSX.Element {
  if (account.status === 'error') {
    return (
      <div className="banner warn">
        <Warning20Regular />
        <span style={{ flex: 1 }}>
          {multi && `${accountTitle(account).name}: `}
          {account.statusDetail ?? t('Verbindung zu Microsoft unterbrochen.')}
        </span>
        <Button size="small" onClick={() => void api.reloadAccount(account.id)}>
          {t('Neu verbinden')}
        </Button>
      </div>
    )
  }
  return (
    <div className="banner warn">
      <Warning20Regular />
      <span style={{ flex: 1 }}>{account.mri ? t('Die Anmeldung für {account} ist abgelaufen.', { account: account.label }) : t('Bitte melde dich im Microsoft-Fenster an, um das Konto zu verbinden.')}</span>
      <Button size="small" appearance="primary" onClick={() => void api.showLogin(account.id)}>
        {t('Anmelden')}
      </Button>
    </div>
  )
}

function Loading(): JSX.Element {
  const { account } = useCurrent()
  return (
    <div className="main-pane">
      <div className="empty-state">
        {account?.status !== 'login-required' && <Spinner />}
        <div>{account?.status === 'ready' ? t('Daten werden synchronisiert …') : statusText(account?.status ?? 'starting')}</div>
        {account?.status === 'login-required' && (
          <Button appearance="primary" onClick={() => void api.showLogin(account.id)}>
            {t('Anmeldefenster öffnen')}
          </Button>
        )}
      </div>
    </div>
  )
}

function Welcome(): JSX.Element {
  const plenum = useStore((s) => s.plenum.status !== 'unavailable')
  return (
    <div className="app" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="drag" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 48 }} />
      <div style={{ position: 'fixed', left: 8, bottom: 8 }}>
        <WelcomeUpdate />
      </div>
      <div style={{ textAlign: 'center', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center' }}>
        <img src={appIcon} alt="" width={96} height={96} style={{ margin: -12 }} />
        <h1 style={{ margin: 0, fontSize: 26 }}>{t('Willkommen bei Plenum')}</h1>
        <div style={{ color: 'var(--fg-3)', lineHeight: '20px' }}>
          {t('Melde dich mit deinem Geschäfts- oder Schulkonto an. Die Anmeldung läuft direkt bei Microsoft.')}
        </div>
        <Button appearance="primary" size="large" onClick={() => void api.addAccount()}>
          {t('Anmelden')}
        </Button>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
          <Button appearance="subtle" onClick={() => openGoogleDialog()}>
            {t('Google-Konto hinzufügen')}
          </Button>
          <Button appearance="subtle" onClick={() => openICloudDialog()}>
            {t('iCloud-Konto hinzufügen')}
          </Button>
        </div>
        <div style={{ color: 'var(--fg-3)', fontSize: 12, marginTop: -8 }}>{t('Google und iCloud: Mail und Kalender, ohne Teams')}</div>
        {plenum && (
          <Button appearance="subtle" onClick={() => useStore.getState().openSettings('plenum')}>
            {t('Konten über Plenum Sync von einem anderen Gerät holen')}
          </Button>
        )}
        <LeftoverNotes />
      </div>
      <SettingsDialog />
    </div>
  )
}

// Ohne Konto gibt es keine Seitenleiste mit Update-Knopf. Hier zeigt der Willkommensbildschirm,
// was die Suche nach Updates ergeben hat.
function WelcomeUpdate(): JSX.Element | null {
  const update = useStore((s) => s.update)
  if (showUpdateButton(update)) return <UpdateButton />
  if (update && ['checking', 'up-to-date', 'error'].includes(update.status)) {
    return <div style={{ padding: 8, fontSize: 12, color: 'var(--fg-3)' }}>{updateStatusText(update)}</div>
  }
  return null
}

function CallBanner(): JSX.Element | null {
  const call = useStore((s) => s.callState)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!call) return
    const timer = setInterval(() => tick((x) => x + 1), 1000)
    return () => clearInterval(timer)
  }, [call])
  if (!call) return null
  return (
    <div className="call-banner" onClick={() => void api.openCallWindow()}>
      <Video20Filled />
      <span className="grow">
        {call.title || t('Anruf')} {call.startedAt ? `· ${duration((Date.now() - call.startedAt) / 1000)}` : ''}
      </span>
      <Button
        size="small"
        appearance="primary"
        style={{ background: 'rgba(255,255,255,0.18)' }}
        onClick={(e) => {
          e.stopPropagation()
          void api.callAction('toggleMute')
        }}
      >
        {call.muted ? t('Stummschaltung aufheben') : t('Stummschalten')}
      </Button>
      <Button
        size="small"
        style={{ background: 'var(--danger)', color: 'white', border: 0 }}
        onClick={(e) => {
          e.stopPropagation()
          void api.callAction('hangup')
        }}
      >
        {t('Verlassen')}
      </Button>
    </div>
  )
}
