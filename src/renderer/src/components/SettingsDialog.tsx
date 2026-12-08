import { Avatar, Button, Dropdown, Option, Radio, RadioGroup, Switch, Badge, Textarea } from '@fluentui/react-components'
import {
  Alert20Regular,
  ArrowLeft20Regular,
  ArrowSync20Regular,
  Headset20Regular,
  LockClosed20Regular,
  Mail20Regular,
  PaintBrush20Regular,
  PersonCircle20Regular,
  PersonFeedback20Regular,
  PlugConnected20Regular,
  ShieldCheckmark20Regular,
  Wrench20Regular
} from '@fluentui/react-icons'
import { Fragment, useEffect, useRef, useState, type ComponentType } from 'react'
import { FEEDBACK_MAX_LENGTH, type FeedbackKind } from '@shared/analytics'
import { MAIL_SWIPE_DEFAULTS, type AccountInfo, type AppSettings, type DebugInfo, type MailSwipeAction, type SettingsPage, type TenantInfo } from '@shared/types'
import { api } from '../api'
import { USAGE_DATA_DOC } from '../analytics'
import { PersonAvatar } from './Avatars'
import { McpSettings } from './McpSettings'
import { PermissionSettings, permissionMissing, usePermissions } from './PermissionSettings'
import { statusText } from './TitleBar'
import { confirmInstall, resolveUpdateAction, updateLastChecked, updateStatusText } from '../update'
import { useStore } from '../store'
import { cleanSignature } from '../lib/mail-html'
import { defaultSignature, useMailSignatures } from '../lib/mail-signatures'
import { SignaturePreview } from './SignaturePreview'
import { UpdateChanges } from './UpdateChanges'
import { accountTitle, primaryAccountId } from '@shared/accounts'
import { LOCALES, getLocale, intlLocale, msg, t, tn, type LanguageSetting, type Locale, type Msg, type TimeFormat } from '@shared/i18n'

interface PageInfo {
  id: SettingsPage
  label: Msg
  icon: ComponentType
  // Kurze Erklärung unter der Überschrift
  intro?: Msg
}

const GROUPS: { label: Msg; pages: PageInfo[] }[] = [
  {
    label: msg('Allgemein'),
    pages: [
      { id: 'accounts', label: msg('Konten'), icon: PersonCircle20Regular, intro: msg('Jedes Konto und jeder Gastmandant läuft in einer eigenen, getrennten Sitzung.') },
      { id: 'appearance', label: msg('Darstellung'), icon: PaintBrush20Regular },
      { id: 'mail', label: msg('E-Mail'), icon: Mail20Regular },
      { id: 'notifications', label: msg('Benachrichtigungen'), icon: Alert20Regular }
    ]
  },
  {
    label: msg('Anrufe'),
    pages: [
      { id: 'devices', label: msg('Geräte'), icon: Headset20Regular, intro: msg('Diese Auswahl gilt für Anrufe und Besprechungen. „Standard“ übernimmt die Einstellung aus Teams.') },
      {
        id: 'permissions',
        label: msg('Berechtigungen'),
        icon: ShieldCheckmark20Regular,
        intro: msg('Erteile die Freigaben hier vorab, dann fragt macOS nicht erst mitten im ersten Anruf nach.')
      }
    ]
  },
  {
    label: msg('App'),
    pages: [
      { id: 'updates', label: msg('Updates'), icon: ArrowSync20Regular },
      {
        id: 'mcp',
        label: msg('Claude Code und Codex'),
        icon: PlugConnected20Regular,
        intro: msg('Claude Code, Codex und andere MCP-Clients auf diesem Gerät lesen darüber Chats, Kanäle, geteilte Dateien, Anrufverlauf, Aktivität, Kalender und E-Mails aller Konten. Sie können nichts senden oder ändern.')
      },
      { id: 'privacy', label: msg('Datenschutz'), icon: LockClosed20Regular },
      { id: 'feedback', label: msg('Feedback'), icon: PersonFeedback20Regular },
      { id: 'diagnostics', label: msg('Diagnose'), icon: Wrench20Regular }
    ]
  }
]

// Einstellungen als Fenster über der App: links die Bereiche, rechts der gewählte.
// Escape, „Zurück“ oder ein Klick daneben schließen es.
export function SettingsDialog(): JSX.Element | null {
  const page = useStore((s) => s.settingsPage)
  const update = useStore((s) => s.update)
  const [analyticsInfo, setAnalyticsInfo] = useState<{ available: boolean; installId?: string } | null>(null)
  const [perms, setPerms] = usePermissions(page !== null, page === 'permissions')
  const dialogRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const open = page !== null

  useEffect(() => {
    if (!open) return
    void api.getAnalyticsInfo().then(setAnalyticsInfo)
    const prevFocus = document.activeElement as HTMLElement | null
    // Die App dahinter ist weder per Tab noch per focus() erreichbar
    const overlay = overlayRef.current
    const behind = overlay?.parentElement ? [...overlay.parentElement.children].filter((el): el is HTMLElement => el !== overlay && el instanceof HTMLElement) : []
    for (const el of behind) el.inert = true
    dialogRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      // Offene Dropdowns schließen sich mit Escape selbst und markieren das Ereignis
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        useStore.getState().closeSettings()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      for (const el of behind) el.inert = false
      prevFocus?.focus?.()
    }
  }, [open])

  if (!page) return null

  const hidden = (id: SettingsPage) => (id === 'updates' && !update) || ((id === 'privacy' || id === 'feedback') && !analyticsInfo?.available)
  const groups = GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => !hidden(p.id)) }))
  const all = groups.flatMap((g) => g.pages)
  const current = all.find((p) => p.id === page) ?? all[0]
  const close = () => useStore.getState().closeSettings()

  return (
    <div
      className="settings-overlay"
      ref={overlayRef}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="settings-dialog" role="dialog" aria-modal="true" aria-label={t('Einstellungen')} tabIndex={-1} ref={dialogRef}>
        <nav className="settings-nav">
          <button className="settings-back" onClick={close}>
            <ArrowLeft20Regular />
            {t('Zurück')}
          </button>
          {groups.map((g) => (
            <Fragment key={g.label}>
              <div className="settings-nav-group">{t(g.label)}</div>
              {g.pages.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  className={`settings-nav-item ${id === current.id ? 'active' : ''}`}
                  aria-current={id === current.id ? 'page' : undefined}
                  onClick={() => useStore.getState().openSettings(id)}
                >
                  <Icon />
                  <span className="grow">{t(label)}</span>
                  {id === 'permissions' && permissionMissing(perms) && <span className="settings-nav-dot" title={t('Eine Freigabe fehlt')} />}
                </button>
              ))}
            </Fragment>
          ))}
          {update && <div className="settings-nav-foot">Plenum {update.currentVersion}</div>}
        </nav>
        <div className="settings" key={current.id}>
          <h1>{t(current.label)}</h1>
          {current.intro && <p className="settings-intro">{t(current.intro)}</p>}
          {current.id === 'accounts' && <AccountsPage />}
          {current.id === 'appearance' && <AppearancePage />}
          {current.id === 'mail' && <MailPage />}
          {current.id === 'notifications' && <NotificationsPage />}
          {current.id === 'devices' && <DevicesPage />}
          {current.id === 'permissions' && <PermissionSettings perms={perms} onChange={setPerms} />}
          {current.id === 'updates' && <UpdatesPage />}
          {current.id === 'mcp' && <McpSettings />}
          {current.id === 'privacy' && analyticsInfo && <PrivacyPage installId={analyticsInfo.installId} />}
          {current.id === 'feedback' && <FeedbackSection />}
          {current.id === 'diagnostics' && <DiagnosticsPage />}
        </div>
      </div>
    </div>
  )
}

function useSet(): (patch: Partial<AppSettings>) => void {
  return (patch) => void api.setSettings(patch)
}

function AccountsPage(): JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const settings = useStore((s) => s.settings)
  const set = useSet()
  const top = accounts.filter((a) => !a.parentId || !accounts.some((p) => p.id === a.parentId))
  const own = top.filter((a) => !a.parentId)
  const primary = primaryAccountId(accounts, settings?.primaryAccountId)
  return (
    <section>
      {own.length > 1 && (
        <div className="row">
          <div className="grow">
            {t('Hauptkonto')}
            <div className="hint">{t('Das Profilbild oben zeigt das Hauptkonto. Neue Mails, Termine und Chats beginnen darin, du kannst das Konto dort aber jedes Mal wählen. Alles andere zeigt die App für alle Konten gleich.')}</div>
          </div>
          <Dropdown
            className="primary-account"
            value={own.find((a) => a.id === primary)?.upn ?? own.find((a) => a.id === primary)?.label ?? ''}
            selectedOptions={primary ? [primary] : []}
            onOptionSelect={(_e, d) => d.optionValue && d.optionValue !== primary && set({ primaryAccountId: d.optionValue })}
          >
            {own.map((a) => (
              <Option key={a.id} value={a.id} text={a.upn ?? a.label}>
                {a.upn ?? a.label}
              </Option>
            ))}
          </Dropdown>
        </div>
      )}
      {top.map((a) => (
        <Fragment key={a.id}>
          <div className="row acct-row">
            <PersonAvatar mri={a.mri} name={a.label} size={36} accountId={a.id} />
            <div className="grow">
              <div style={{ fontWeight: 600 }}>
                {a.label}
                {own.length > 1 && a.id === primary && (
                  <Badge appearance="tint" color="brand" size="small" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
                    {t('Hauptkonto')}
                  </Badge>
                )}
              </div>
              <div className="hint">
                {a.upn} · <AccountStatusBadge account={a} />
              </div>
              <AccountButtons account={a} />
            </div>
          </div>
          {!a.parentId && <Tenants account={a} />}
        </Fragment>
      ))}
      <div className="row">
        <Button appearance="primary" onClick={() => void api.addAccount()}>
          {t('Konto hinzufügen')}
        </Button>
      </div>
    </section>
  )
}

function AppearancePage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  if (!settings) return null
  return (
    <section>
      <LanguageRow value={settings.language ?? 'system'} onChange={(language) => set({ language })} />
      <TimeFormatRow value={settings.timeFormat ?? 'auto'} onChange={(timeFormat) => set({ timeFormat })} />
      <div className="row">
        <div className="grow">{t('Farbschema')}</div>
        <RadioGroup layout="horizontal" value={settings.theme} onChange={(_e, d) => set({ theme: d.value as AppSettings['theme'] })}>
          <Radio value="system" label={t('Wie System')} />
          <Radio value="light" label={t('Hell')} />
          <Radio value="dark" label={t('Dunkel')} />
        </RadioGroup>
      </div>
      <div className="row">
        <div className="grow">{t('Nachrichtenvorschau in der Chatliste')}</div>
        <Switch checked={!!settings.chatPreviews} onChange={(_e, d) => set({ chatPreviews: d.checked })} />
      </div>
      <div className="row">
        <div className="grow">
          <div>{t('Emoji-Kürzel beim Tippen umwandeln')}</div>
          <div className="hint">{t('Aus :D, <3 oder (like) wird beim Tippen das Emoji, wie in Teams.')}</div>
        </div>
        <Switch checked={settings.emojiShortcuts !== false} onChange={(_e, d) => set({ emojiShortcuts: d.checked })} />
      </div>
    </section>
  )
}

// Sprachen stehen in ihrer eigenen Sprache, damit man die eigene auch in einer fremden Oberfläche findet
function LanguageRow({ value, onChange }: { value: LanguageSetting; onChange: (v: LanguageSetting) => void }): JSX.Element {
  const [system, setSystem] = useState<Locale | null>(null)
  useEffect(() => {
    void api.getLocale().then((l) => setSystem(l.system))
  }, [])
  const systemName = LOCALES.find((l) => l.id === system)?.name ?? ''
  const options: { id: LanguageSetting; label: string }[] = [
    { id: 'system', label: systemName ? t('Systemsprache ({language})', { language: systemName }) : t('Systemsprache') },
    ...LOCALES.map((l) => ({ id: l.id, label: l.name }))
  ]
  return (
    <div className="row">
      <div className="grow">
        <div>{t('Sprache')}</div>
        <div className="hint">{t('Die App folgt der Sprache von macOS. Spricht das System keine der Sprachen, läuft sie auf Englisch.')}</div>
      </div>
      <Dropdown
        aria-label={t('Sprache')}
        value={options.find((o) => o.id === value)?.label ?? ''}
        selectedOptions={[value]}
        onOptionSelect={(_e, d) => d.optionValue && onChange(d.optionValue as LanguageSetting)}
      >
        {options.map((o) => (
          <Option key={o.id} value={o.id}>
            {o.label}
          </Option>
        ))}
      </Dropdown>
    </div>
  )
}

// 24 oder 12 Stunden für alle Uhrzeiten, unabhängig von der Sprache. Jede Wahl zeigt ein Beispiel.
function TimeFormatRow({ value, onChange }: { value: TimeFormat; onChange: (v: TimeFormat) => void }): JSX.Element {
  const h24 = '14:30'
  const h12 = '2:30 PM'
  const options: { id: TimeFormat; label: string }[] = [
    { id: 'auto', label: t('Wie Sprache ({example})', { example: getLocale() === 'en' ? h12 : h24 }) },
    { id: '24h', label: t('24 Stunden ({example})', { example: h24 }) },
    { id: '12h', label: t('12 Stunden ({example})', { example: h12 }) }
  ]
  return (
    <div className="row">
      <div className="grow">{t('Zeitformat')}</div>
      <Dropdown
        aria-label={t('Zeitformat')}
        value={options.find((o) => o.id === value)?.label ?? ''}
        selectedOptions={[value]}
        onOptionSelect={(_e, d) => d.optionValue && onChange(d.optionValue as TimeFormat)}
      >
        {options.map((o) => (
          <Option key={o.id} value={o.id}>
            {o.label}
          </Option>
        ))}
      </Dropdown>
    </div>
  )
}

function MailPage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const accounts = useStore((s) => s.accounts)
  const set = useSet()
  // Apple Intelligence für Signaturen: null, solange die App noch nachsieht
  const [sigModel, setSigModel] = useState<boolean | null>(null)
  useEffect(() => {
    void api
      .signatureModelAvailable()
      .then(setSigModel)
      .catch(() => setSigModel(false))
  }, [])
  if (!settings) return null
  const main = accounts.filter((a) => !a.parentId)
  return (
    <section>
      {main.map((a) => (
        <SignatureRow key={a.id} account={a} multi={main.length > 1} />
      ))}
      <div className="hint">
        {t('Die Signaturen kommen aus Outlook, mit Formatierung und Logo. Neue Mails und Antworten bekommen den Standard, den du dort eingestellt hast. Beim Schreiben wählst du eine andere, änderst sie für diese Mail oder lässt sie weg. Die Signaturen selbst bearbeitest du in Outlook unter Einstellungen › Konten › Signaturen.')}
      </div>
      <div className="row">
        <div className="grow">
          {t('Signaturen auch mit Apple Intelligence erkennen')}
          <div className="hint">
            {sigModel === false
              ? t('Auf diesem Mac nicht verfügbar (macOS 26 oder neuer mit eingeschaltetem Apple Intelligence). Signaturen erkennt die App dann nur mit festen Regeln.')
              : t('Findet Signaturen, die die festen Regeln nicht erkennen. Das Modell läuft auf dem Mac, die Mail verlässt das Gerät nicht. Ausblenden lassen sich Signaturen im Lesebereich.')}
          </div>
        </div>
        <Switch
          checked={sigModel === true && settings.mailSignatureModel !== false}
          disabled={sigModel !== true}
          onChange={(_e, d) => set({ mailSignatureModel: d.checked })}
        />
      </div>
      <SwipeRow label={t('Nach links wischen')} value={settings.mailSwipeLeft ?? MAIL_SWIPE_DEFAULTS.left} onChange={(mailSwipeLeft) => set({ mailSwipeLeft })} />
      <SwipeRow label={t('Nach rechts wischen')} value={settings.mailSwipeRight ?? MAIL_SWIPE_DEFAULTS.right} onChange={(mailSwipeRight) => set({ mailSwipeRight })} />
      <div className="hint">{t('Mit zwei Fingern auf dem Trackpad oder dem seitlichen Scrollrad der Maus über eine Mail in der Liste.')}</div>
    </section>
  )
}

// Auswahl wie in Outlook für Mac unter Einstellungen › Lesen
function SwipeRow({ label, value, onChange }: { label: string; value: MailSwipeAction; onChange: (v: MailSwipeAction) => void }): JSX.Element {
  const options: { id: MailSwipeAction; label: string }[] = [
    { id: 'delete', label: t('Löschen') },
    { id: 'archive', label: t('Archivieren') },
    { id: 'read', label: t('Als gelesen markieren') },
    { id: 'flag', label: t('Kennzeichnen') },
    { id: 'none', label: t('Keine##Wischaktion') }
  ]
  return (
    <div className="row">
      <div className="grow">{label}</div>
      <Dropdown
        aria-label={label}
        value={options.find((o) => o.id === value)?.label ?? ''}
        selectedOptions={[value]}
        onOptionSelect={(_e, d) => d.optionValue && onChange(d.optionValue as MailSwipeAction)}
      >
        {options.map((o) => (
          <Option key={o.id} value={o.id}>
            {o.label}
          </Option>
        ))}
      </Dropdown>
    </div>
  )
}

// Eigene Signatur eines Kontos: Vorschau, neu einlesen, abschalten
function SignatureRow({ account, multi }: { account: AccountInfo; multi: boolean }): JSX.Element {
  const { sigs, status, retry } = useMailSignatures(account.id, account.status === 'ready')
  const loading = status === 'loading' && account.status === 'ready'
  const def = defaultSignature(sigs, false)
  const reply = sigs?.replyDefault
  const q = (n?: string) => (n ? t('„{name}“', { name: n }) : t('keine##Signatur'))
  const text = !sigs
    ? loading
      ? t('Wird aus Outlook geladen …')
      : t('Aus Outlook nicht erreichbar.')
    : !sigs.list.length
      ? t('In Outlook ist keine Signatur hinterlegt.')
      : tn(sigs.list.length, '{n} Signatur in Outlook. Neue Mails: {forNew}, Antworten: {forReply}.', '{n} Signaturen in Outlook. Neue Mails: {forNew}, Antworten: {forReply}.', {
          forNew: q(sigs.newDefault),
          forReply: q(reply)
        })
  return (
    <div className="row own-signature">
      <div className="grow">
        <div>{multi ? t('Signatur · {account}', { account: accountTitle(account).name }) : t('Signatur')}</div>
        <div className="hint">{text}</div>
        {def && <SignaturePreview html={cleanSignature(def)} />}
      </div>
      <Button size="small" disabled={loading || account.status !== 'ready'} onClick={retry}>
        {t('Neu laden')}
      </Button>
    </div>
  )
}

function NotificationsPage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  if (!settings) return null
  return (
    <section>
      <div className="row">
        <div className="grow">{t('Benachrichtigungen anzeigen')}</div>
        <Switch checked={settings.notifications} onChange={(_e, d) => set({ notifications: d.checked })} />
      </div>
      <div className="row">
        <div className="grow">{t('Ton abspielen')}</div>
        <Switch checked={settings.notificationSound} onChange={(_e, d) => set({ notificationSound: d.checked })} />
      </div>
      <div className="row">
        <div className="grow">{t('Nachrichtenvorschau anzeigen')}</div>
        <Switch checked={settings.showMessagePreview} onChange={(_e, d) => set({ showMessagePreview: d.checked })} />
      </div>
      <div className="row">
        <div className="grow hint">{t('Ob macOS die Mitteilungen dieser App anzeigt, prüfst du unter Berechtigungen.')}</div>
        <Button size="small" onClick={() => useStore.getState().openSettings('permissions')}>
          {t('Berechtigungen')}
        </Button>
      </div>
    </section>
  )
}

function DevicesPage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])

  useEffect(() => {
    void navigator.mediaDevices.enumerateDevices().then(setDevices)
  }, [])

  const loadDevices = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
      s.getTracks().forEach((track) => track.stop())
    } catch {
      /* ohne Freigabe nur IDs */
    }
    setDevices(await navigator.mediaDevices.enumerateDevices())
  }

  if (!settings) return null

  const byKind = (k: MediaDeviceKind) => devices.filter((d) => d.kind === k && d.deviceId !== 'default' && d.label)
  const deviceSelect = (label: string, kind: MediaDeviceKind, key: 'preferredCamera' | 'preferredMic' | 'preferredSpeaker') => (
    <div className="row">
      <div className="grow">{label}</div>
      <Dropdown
        style={{ minWidth: 280 }}
        value={settings[key] || t('Standard (wie in Teams)')}
        selectedOptions={[settings[key] ?? '']}
        onOptionSelect={(_e, d) => set({ [key]: d.optionValue || undefined })}
      >
        <Option value="">{t('Standard (wie in Teams)')}</Option>
        {byKind(kind).map((d) => (
          <Option key={d.deviceId} value={d.label}>
            {d.label}
          </Option>
        ))}
      </Dropdown>
    </div>
  )

  return (
    <section>
      {deviceSelect(t('Kamera'), 'videoinput', 'preferredCamera')}
      {deviceSelect(t('Mikrofon##Gerät'), 'audioinput', 'preferredMic')}
      {deviceSelect(t('Lautsprecher'), 'audiooutput', 'preferredSpeaker')}
      <div className="row">
        <div className="grow hint">{t('Fehlen Geräte in der Liste, lies sie neu ein. Ohne Freigabe für Mikrofon und Kamera kennt die App ihre Namen nicht.')}</div>
        <Button size="small" onClick={() => void loadDevices()}>
          {t('Geräte erkennen')}
        </Button>
      </div>
    </section>
  )
}

function UpdatesPage(): JSX.Element | null {
  const update = useStore((s) => s.update)
  const inCall = useStore((s) => s.callState !== null)
  if (!update) return null
  return (
    <section>
      <div className="row">
        <div className="grow">
          <div>
            {t('Version {version}', { version: update.currentVersion })} · {update.channel === 'nightly' ? 'Nightly' : update.channel === 'dev' ? 'Dev' : 'Stable'}
          </div>
          <div className="hint">
            {updateStatusText(update)}
            {updateLastChecked(update) ? ` · ${updateLastChecked(update)}` : ''}
          </div>
        </div>
        {update.releaseUrl && (
          <Button size="small" appearance="transparent" onClick={() => void api.openExternal(update.releaseUrl!)}>
            {t('Release-Notes')}
          </Button>
        )}
        {resolveUpdateAction(update) === 'download' && (
          <Button size="small" appearance="primary" onClick={() => void api.downloadUpdate()}>
            {t('Herunterladen')}
          </Button>
        )}
        {resolveUpdateAction(update) === 'install' && (
          <Button size="small" appearance="primary" onClick={() => confirmInstall(update, inCall) && void api.installUpdate()}>
            {t('Neu starten und installieren')}
          </Button>
        )}
        <Button
          size="small"
          disabled={['disabled', 'checking', 'downloading', 'downloaded', 'installing'].includes(update.status)}
          onClick={() => void api.checkForUpdates()}
        >
          {t('Nach Updates suchen')}
        </Button>
      </div>
      {update.changes.length > 0 && (
        <div className="row">
          <UpdateChanges changes={update.changes} />
        </div>
      )}
    </section>
  )
}

function PrivacyPage({ installId }: { installId?: string }): JSX.Element {
  return (
    <section>
      <div className="row">
        <div className="grow">
          {t('Anonyme Nutzungsdaten und Fehlerberichte')}
          <div className="hint">
            {t('Die App sendet, welche Funktionen genutzt werden und wo Fehler auftreten. Nachrichten, Namen, Mailadressen und Kontodaten gehen nie mit.')}{' '}
            <a
              href={USAGE_DATA_DOC}
              onClick={(e) => {
                e.preventDefault()
                void api.openExternal(USAGE_DATA_DOC)
              }}
            >
              {t('Was genau gesendet wird')}
            </a>
          </div>
        </div>
      </div>
      {installId && (
        <div className="row">
          <div className="grow">
            {t('Anonyme ID dieser Installation')}
            <div className="hint">{t('Nenne sie bei einem Fehlerbericht, dann lassen sich die passenden Fehlermeldungen finden.')}</div>
          </div>
          <code className="selectable" style={{ fontSize: 12 }}>
            {installId}
          </code>
        </div>
      )}
    </section>
  )
}

function DiagnosticsPage(): JSX.Element {
  const accounts = useStore((s) => s.accounts)
  const [debug, setDebug] = useState<DebugInfo | null>(null)
  return (
    <section>
      {accounts.length === 0 && <div className="row hint">{t('Noch kein Konto verbunden.')}</div>}
      {accounts.map((a) => (
        <div key={a.id} className="row" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <div>{a.label}</div>
            {debug?.accountId === a.id && (
              <pre className="selectable" style={{ fontSize: 11, whiteSpace: 'pre-wrap', color: 'var(--fg-3)' }}>
                {JSON.stringify({ endpoints: debug.endpoints, tokens: debug.tokens.map((tok) => t('{audience} bis {time}', { audience: tok.audience ?? '?', time: tok.expires ? new Date(tok.expires).toLocaleTimeString(intlLocale()) : '?' })) }, null, 2)}
              </pre>
            )}
          </div>
          <Button size="small" onClick={() => void api.getDebugInfo(a.id).then(setDebug)}>
            {t('Verbindungsdetails')}
          </Button>
        </div>
      ))}
    </section>
  )
}

const FEEDBACK_KINDS: { value: FeedbackKind; label: Msg }[] = [
  { value: 'bug', label: msg('Problem') },
  { value: 'idea', label: msg('Idee') },
  { value: 'other', label: msg('Sonstiges') }
]

const ISSUES_URL = 'https://github.com/TimSchulzRC/plenum/issues/new/choose'

// Problem melden oder Idee schicken, ohne GitHub-Konto. Geht als Ereignis an PostHog.
function FeedbackSection(): JSX.Element {
  const [kind, setKind] = useState<FeedbackKind>('bug')
  const [text, setText] = useState('')
  const [state, setState] = useState<{ sending?: boolean; sent?: boolean; error?: string }>({})

  const send = async () => {
    setState({ sending: true })
    try {
      await api.sendFeedback(kind, text)
      setText('')
      setState({ sent: true })
    } catch (e) {
      // Electron setzt „Error invoking remote method 'api': Error: “ vor die Meldung
      setState({ error: (e as Error).message.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '') })
    }
  }

  return (
    <section>
      <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
        <RadioGroup layout="horizontal" value={kind} onChange={(_e, d) => setKind(d.value as FeedbackKind)}>
          {FEEDBACK_KINDS.map((k) => (
            <Radio key={k.value} value={k.value} label={t(k.label)} />
          ))}
        </RadioGroup>
        <Textarea
          value={text}
          maxLength={FEEDBACK_MAX_LENGTH}
          resize="vertical"
          rows={4}
          placeholder={kind === 'bug' ? t('Was ist passiert, und was hast du erwartet?') : kind === 'idea' ? t('Was fehlt dir, oder was würde dir die Arbeit leichter machen?') : t('Was möchtest du loswerden?')}
          onChange={(_e, d) => {
            setText(d.value)
            if (state.sent || state.error) setState({})
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="hint grow">
            {state.sent
              ? t('Danke, dein Feedback ist angekommen.')
              : state.error
                ? t('Senden fehlgeschlagen: {error}', { error: state.error })
                : t('Mit dem Text gehen App-Version und macOS-Version mit. Schreib bitte keine vertraulichen Inhalte hinein.')}{' '}
            {!state.sent && (
              <a
                href={ISSUES_URL}
                onClick={(e) => {
                  e.preventDefault()
                  void api.openExternal(ISSUES_URL)
                }}
              >
                {t('Lieber als GitHub-Issue')}
              </a>
            )}
          </div>
          <Button appearance="primary" disabled={!text.trim() || state.sending} onClick={() => void send()}>
            {state.sending ? t('Wird gesendet …') : t('Senden')}
          </Button>
        </div>
      </div>
    </section>
  )
}

function AccountStatusBadge({ account: a }: { account: AccountInfo }): JSX.Element {
  return (
    <>
      <Badge appearance="tint" color={a.status === 'ready' ? 'success' : a.status === 'error' ? 'danger' : 'warning'} size="small" style={{ whiteSpace: 'nowrap' }}>
        {statusText(a.status)}
      </Badge>
      {/* Nur Fehler erklären, „Anmeldung erforderlich“ steht schon im Badge */}
      {a.status === 'error' && a.statusDetail ? ` ${a.statusDetail}` : ''}
    </>
  )
}

// Steht unter Name und Status statt daneben, sonst bleibt für den Namen kaum Breite
function AccountButtons({ account: a }: { account: AccountInfo }): JSX.Element {
  return (
    <div className="acct-actions">
      {a.status === 'login-required' && (
        <Button size="small" appearance="primary" onClick={() => void api.showLogin(a.id)}>
          {t('Anmelden')}
        </Button>
      )}
      <Button size="small" onClick={() => void api.reloadAccount(a.id)}>
        {t('Neu verbinden')}
      </Button>
      {!a.parentId && (
        <Button
          size="small"
          onClick={() => {
            if (confirm(t('{account} abmelden und entfernen?', { account: a.label }))) void api.removeAccount(a.id)
          }}
        >
          {t('Entfernen')}
        </Button>
      )}
    </div>
  )
}

// Gastmandanten eines Kontos. Eingeschaltete laufen als eigener Block in der Chatliste.
function Tenants({ account }: { account: AccountInfo }): JSX.Element | null {
  const accounts = useStore((s) => s.accounts)
  const [tenants, setTenants] = useState<TenantInfo[] | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState<string>()
  const ready = account.status === 'ready'

  useEffect(() => {
    if (!ready) return
    let alive = true
    void api
      .listTenants(account.id)
      .then((list) => {
        if (!alive) return
        setTenants(list)
        setError(undefined)
      })
      .catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
    }
  }, [account.id, ready])

  const children = accounts.filter((c) => c.parentId === account.id)
  const sameTenant = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()
  // Eingeschaltete Mandanten bleiben sichtbar, auch wenn die Liste gerade nicht ladbar ist
  const rows: TenantInfo[] = [
    // Der eigene Mandant nur, wenn er fälschlich als Gastmandant angelegt ist: zum Entfernen
    ...(tenants ?? []).filter((tn) => !tn.current || children.some((c) => sameTenant(c.tenantId, tn.tenantId))),
    ...children.filter((c) => !tenants?.some((tn) => sameTenant(tn.tenantId, c.tenantId))).map((c) => ({ tenantId: c.tenantId ?? c.id, tenantName: c.tenantName, guest: true, current: false, hidden: false }))
  ]
  if (rows.length === 0 && !error) return null
  return (
    <div className="tenant-list">
      <div className="hint" style={{ marginBottom: 4 }}>
        {error ? t('Mandanten konnten nicht geladen werden ({error}).', { error }) : t('Weitere Mandanten, in denen du Gast bist. Eingeschaltete erscheinen als eigener Block in der Chatliste.')}
      </div>
      {rows.map((tenant) => {
        const child = children.find((c) => sameTenant(c.tenantId, tenant.tenantId) || c.id === tenant.tenantId)
        const name = tenant.tenantName || tenant.tenantId
        return (
          <div className="row acct-row" key={tenant.tenantId}>
            <Avatar shape="square" size={24} name={name} color="colorful" />
            <div className="grow">
              <div>{name}</div>
              <div className="hint">
                {[tenant.guest ? t('Gast') : t('Mitglied'), tenant.hidden && t('in Teams ausgeblendet')].filter(Boolean).join(' · ')}
                {child && (
                  <>
                    {' · '}
                    <AccountStatusBadge account={child} />
                  </>
                )}
              </div>
              {child && <AccountButtons account={child} />}
            </div>
            <Switch
              label={t('In der Chatliste')}
              labelPosition="before"
              checked={!!child}
              disabled={busy === tenant.tenantId}
              onChange={(_e, d) => {
                setBusy(tenant.tenantId)
                const done = () => setBusy(undefined)
                if (d.checked) void api.addTenant(account.id, tenant.tenantId, tenant.tenantName).catch((e: Error) => alert(e.message)).finally(done)
                else if (child) void Promise.resolve(api.removeAccount(child.id)).finally(done)
                else done()
              }}
            />
          </div>
        )
      })}
    </div>
  )
}
