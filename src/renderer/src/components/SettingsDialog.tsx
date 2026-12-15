import { Avatar, Button, Checkbox, Dropdown, Input, Option, Radio, RadioGroup, Switch, Badge, Textarea } from '@fluentui/react-components'
import {
  Alert20Regular,
  ArrowLeft20Regular,
  ArrowSync20Regular,
  Beaker20Regular,
  CloudSync20Regular,
  Headset20Regular,
  LockClosed20Regular,
  Mail20Regular,
  PaintBrush20Regular,
  PersonCircle20Regular,
  PersonFeedback20Regular,
  PlugConnected20Regular,
  ShieldCheckmark20Regular,
  Sparkle20Regular,
  Wrench20Regular
} from '@fluentui/react-icons'
import { Fragment, useEffect, useRef, useState, type ComponentType } from 'react'
import { FEEDBACK_MAX_LENGTH, type FeedbackKind } from '@shared/analytics'
import { EVENT_REMINDER_CHOICES, MAIL_SEND_DELAY_CHOICES, MAIL_SWIPE_DEFAULTS, MAX_MAIL_SEND_DELAY, eventReminderFor, mailSendDelayFor, type AccountInfo, type AccountPart, type AppSettings, type DebugInfo, type MailSwipeAction, type SettingsPage, type TenantInfo } from '@shared/types'
import { api } from '../api'
import { USAGE_DATA_DOC } from '../analytics'
import { PersonAvatar } from './Avatars'
import { McpSettings } from './McpSettings'
import { PlenumAccountSettings } from './PlenumAccountSettings'
import { AgentSettings } from './AgentSettings'
import { ClaudeInstall } from './ClaudeInstall'
import { refreshStatus, setAgentOpen, useAgent } from '../lib/agent'
import { PermissionSettings, permissionMissing, usePermissions } from './PermissionSettings'
import { statusText } from './TitleBar'
import { confirmInstall, resolveUpdateAction, updateLastChecked, updateStatusText } from '../update'
import { useStore } from '../store'
import { cleanSignature } from '../lib/mail-html'
import { defaultSignature, useMailSignatures } from '../lib/mail-signatures'
import { SignaturePreview } from './SignaturePreview'
import { UpdateChanges } from './UpdateChanges'
import { openICloudDialog } from './ICloudDialog'
import { openGoogleDialog } from './GoogleDialog'
import { isMac, shortcut } from '../lib/platform'
import { ACCENTS, accentChoice, type AccentName } from '../lib/accent'
import { useDarkMode, useOrbisDesign } from '../theme'
import { Segmented, Select } from './Select'
import { accountTitle, accountUses, isMicrosoft, primaryAccountId, setAccountPart } from '@shared/accounts'
import { AUTO_LANGUAGE, CALL_NOTE_LANGUAGES, callNotesLanguage, languageName } from '@shared/call-notes'
import { LOCALES, getLocale, intlLocale, msg, t, tn, type LanguageSetting, type Locale, type Msg, type TimeFormat } from '@shared/i18n'

interface PageInfo {
  id: SettingsPage
  label: Msg
  icon: ComponentType
  // Kurze Erklärung unter der Überschrift
  intro?: Msg
  // Neu und noch im Umbau: Abzeichen „Beta“ in der Seitenleiste und an der Überschrift
  beta?: boolean
}

const GROUPS: { label: Msg; pages: PageInfo[] }[] = [
  {
    label: msg('Allgemein'),
    pages: [
      { id: 'accounts', label: msg('Konten'), icon: PersonCircle20Regular },
      {
        id: 'plenum',
        label: msg('Plenum Sync'),
        icon: CloudSync20Regular,
        beta: true,
        intro: msg('Optional. Mit einem Plenum-Konto sichert die App deine verbundenen Konten und Einstellungen auf dem Plenum-Server und bringt sie auf deine anderen Geräte.')
      },
      { id: 'appearance', label: msg('Darstellung'), icon: PaintBrush20Regular },
      { id: 'mail', label: msg('E-Mail'), icon: Mail20Regular },
      { id: 'notifications', label: msg('Benachrichtigungen'), icon: Alert20Regular }
    ]
  },
  {
    label: msg('Anrufe'),
    pages: [
      {
        id: 'devices',
        label: msg('Geräte'),
        icon: Headset20Regular,
        intro: msg('Diese Geräte nimmt die App in jedem Anruf. Wechselst du im Anruf ein Gerät, wird es hier der neue Standard.')
      },
      { id: 'permissions', label: msg('Berechtigungen'), icon: ShieldCheckmark20Regular }
    ]
  },
  {
    label: msg('App'),
    pages: [
      { id: 'updates', label: msg('Updates'), icon: ArrowSync20Regular },
      {
        id: 'agent',
        label: msg('Agent'),
        icon: Sparkle20Regular,
        intro: msg('Der Agent nutzt Claude Code auf diesem Rechner mit deinem Claude-Abo. Er liest Mails, Chats und Termine aller Konten, dazu die MCP-Server aus Claude Code, etwa Orbis.')
      },
      {
        id: 'mcp',
        label: msg('Claude Code und Codex'),
        icon: PlugConnected20Regular,
        intro: msg('MCP-Clients wie Claude Code und Codex lesen darüber Daten aller Konten, etwa Chats, Mails und Kalender. Senden können sie nichts, nur Mail-Entwürfe anlegen und deine Abwesenheit ändern.')
      },
      {
        id: 'labs',
        label: msg('Experimente'),
        icon: Beaker20Regular,
        intro: msg('Funktionen, die noch nicht fertig sind. Sie können Fehler haben, sich ändern oder wieder wegfallen.')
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
  const agentLab = useStore((s) => !!s.settings?.agentLab)
  const plenum = useStore((s) => s.plenum.status)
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

  const hidden = (id: SettingsPage) => (id === 'updates' && !update) || ((id === 'privacy' || id === 'feedback') && !analyticsInfo?.available) || (id === 'agent' && !agentLab) || (id === 'plenum' && plenum === 'unavailable')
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
              {g.pages.map(({ id, label, icon: Icon, beta }) => (
                <button
                  key={id}
                  className={`settings-nav-item ${id === current.id ? 'active' : ''}`}
                  aria-current={id === current.id ? 'page' : undefined}
                  onClick={() => useStore.getState().openSettings(id)}
                >
                  <Icon />
                  <span className="grow">{t(label)}</span>
                  {beta && <BetaBadge />}
                  {id === 'permissions' && permissionMissing(perms) && <span className="settings-nav-dot" title={t('Eine Freigabe fehlt')} />}
                  {id === 'plenum' && plenum === 'error' && <span className="settings-nav-dot" title={t('Abgleich fehlgeschlagen')} />}
                </button>
              ))}
            </Fragment>
          ))}
          {update && <div className="settings-nav-foot">Plenum {update.currentVersion}</div>}
        </nav>
        <div className="settings" key={current.id}>
          <h1>
            {t(current.label)}
            {current.beta && <BetaBadge />}
          </h1>
          {current.intro && <p className="settings-intro">{t(current.intro)}</p>}
          {current.id === 'accounts' && <AccountsPage />}
          {current.id === 'plenum' && <PlenumAccountSettings />}
          {current.id === 'appearance' && <AppearancePage />}
          {current.id === 'mail' && <MailPage />}
          {current.id === 'notifications' && <NotificationsPage />}
          {current.id === 'devices' && <DevicesPage />}
          {current.id === 'permissions' && <PermissionSettings perms={perms} onChange={setPerms} />}
          {current.id === 'updates' && <UpdatesPage />}
          {current.id === 'agent' && <AgentSettings />}
          {current.id === 'mcp' && <McpSettings />}
          {current.id === 'labs' && <LabsPage />}
          {current.id === 'privacy' && analyticsInfo && <PrivacyPage available={analyticsInfo.available} installId={analyticsInfo.installId} />}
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
  const others = useStore((s) => s.otherAccounts)
  const settings = useStore((s) => s.settings)
  const set = useSet()
  const top = accounts.filter((a) => !a.parentId || !accounts.some((p) => p.id === a.parentId))
  const own = top.filter((a) => !a.parentId)
  const primary = primaryAccountId(accounts, settings?.primaryAccountId)
  return (
    <>
      {own.length > 1 && (
        <section className="acct-card">
          <div className="row">
            <div className="grow">
              {t('Hauptkonto')}
              <div className="hint">{t('Vorausgewählt für neue Mails, Termine und Chats.')}</div>
            </div>
            <Select
              className="primary-account"
              aria-label={t('Hauptkonto')}
              value={primary ?? ''}
              fallbackLabel=""
              options={own.map((a) => ({ value: a.id, label: a.upn ?? a.label }))}
              onChange={(v) => v && set({ primaryAccountId: v })}
            />
          </div>
        </section>
      )}
      {/* Gastmandanten zählen mit: Jeder hat in Teams seinen eigenen Status */}
      {accounts.length > 1 && (
        <section className="acct-card">
          <div className="row">
            <div className="grow">
              {t('Status abgleichen')}
              <div className="hint">{t('Bist du in einem Konto im Termin oder Anruf, zeigen die anderen Konten auch „Beschäftigt“. Danach zeigen sie wieder ihren eigenen Status.')}</div>
            </div>
            <Switch aria-label={t('Status abgleichen')} checked={!!settings?.syncPresence} onChange={(_e, d) => set({ syncPresence: d.checked })} />
          </div>
        </section>
      )}
      {/* Eine Karte je Konto, die Gastmandanten darunter in derselben Karte */}
      {top.map((a) => (
        <section key={a.id} className="acct-card">
          <div className="row acct-row">
            <PersonAvatar mri={a.mri} name={a.label} size={36} accountId={a.id} />
            <div className="grow">
              <div className="acct-title">
                <span className="acct-label">{a.label}</span>
                {own.length > 1 && a.id === primary && (
                  <Badge appearance="tint" color="brand" size="small">
                    {t('Hauptkonto')}
                  </Badge>
                )}
              </div>
              <div className="hint acct-meta">
                <span className="acct-upn">{a.upn}</span>
                <AccountStatusBadge account={a} />
              </div>
            </div>
            <AccountButtons account={a} />
          </div>
          {!a.parentId && <AccountPartsRow account={a} />}
          {!a.parentId && <Tenants account={a} />}
        </section>
      ))}
      {others.map((a) => (
        <section key={a.id} className="acct-card">
          <div className="row acct-row">
            <Avatar name={a.label} size={36} color="colorful" />
            <div className="grow">
              <div className="acct-title">
                <span className="acct-label">{a.label}</span>
                <Badge appearance="tint" color="informative" size="small">
                  {a.kind === 'google' ? 'Google' : 'iCloud'}
                </Badge>
              </div>
              <div className="hint acct-meta">
                <span className="acct-upn">{a.upn}</span>
                <AccountStatusBadge account={a} />
              </div>
            </div>
            <div className="acct-actions">
              {a.status === 'login-required' &&
                (a.kind === 'google' ? (
                  <Button size="small" appearance="primary" onClick={() => openGoogleDialog(a.upn ?? a.label)}>
                    {t('Neu anmelden')}
                  </Button>
                ) : (
                  <Button size="small" appearance="primary" onClick={() => openICloudDialog(a.appleId ?? a.label, !!a.needsPassword)}>
                    {t('Passwort eingeben')}
                  </Button>
                ))}
              <Button size="small" onClick={() => void api.reloadAccount(a.id)}>
                {t('Neu verbinden')}
              </Button>
              <Button
                size="small"
                onClick={() => {
                  const text =
                    a.kind === 'google'
                      ? t('Google-Konto {account} entfernen? Plenum meldet sich bei Google ab und löscht die gespeicherte Anmeldung.', { account: a.upn ?? a.label })
                      : t('iCloud-Konto {account} entfernen? Das gespeicherte Passwort wird gelöscht.', { account: a.upn ?? a.label })
                  if (confirm(text)) void api.removeAccount(a.id)
                }}
              >
                {t('Entfernen')}
              </Button>
            </div>
          </div>
          {/* Unter der Zeile über die volle Breite, sonst bricht der Satz neben den Knöpfen um */}
          <div className="hint acct-note">
            {a.kind === 'google' ? t('Mail lesen und Kalender. Senden, Chats und Anrufe gehen mit Google nicht.') : t('Mail lesen und Kalender. Senden, Chats und Anrufe gehen mit iCloud nicht.')}
          </div>
          <AccountPartsRow account={a} />
        </section>
      ))}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Button appearance="primary" onClick={() => void api.addAccount()}>
          {t('Microsoft-Konto hinzufügen')}
        </Button>
        <Button onClick={() => openGoogleDialog()}>{t('Google-Konto hinzufügen')}</Button>
        <Button onClick={() => openICloudDialog()}>{t('iCloud-Konto hinzufügen')}</Button>
      </div>
    </>
  )
}

function AppearancePage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  if (!settings) return null
  const language = (
    <>
      <LanguageRow value={settings.language ?? 'system'} onChange={(language) => set({ language })} />
      <TimeFormatRow value={settings.timeFormat ?? 'auto'} onChange={(timeFormat) => set({ timeFormat })} />
    </>
  )
  const colors = (
    <>
      <ThemeRow value={settings.theme} onChange={(theme) => set({ theme })} />
      <div className="row">
        <div className="grow">
          <div>{t('Neues Design')}</div>
          <div className="hint">{t('Farben aus Orbis statt Teams-Lila. Termine und Chats aus Teams bleiben lila.')}</div>
        </div>
        <Switch checked={!!settings.orbisDesign} onChange={(_e, d) => set({ orbisDesign: d.checked })} />
      </div>
      {settings.orbisDesign && <AccentRow value={settings.orbisAccent} onChange={(orbisAccent) => set({ orbisAccent })} />}
    </>
  )
  const chats = (
    <>
      <div className="row">
        <div className="grow">{t('Nachrichtenvorschau in der Chatliste')}</div>
        <Switch checked={!!settings.chatPreviews} onChange={(_e, d) => set({ chatPreviews: d.checked })} />
      </div>
      <div className="row">
        <div className="grow">
          <div>{t('Meeting-Chats in eigenem Abschnitt')}</div>
          <div className="hint">{t('Aus: Sie stehen zwischen den anderen Chats.')}</div>
        </div>
        <Switch checked={settings.groupMeetingChats !== false} onChange={(_e, d) => set({ groupMeetingChats: d.checked })} />
      </div>
      <div className="row">
        <div className="grow">
          <div>{t('Emoji-Kürzel beim Tippen umwandeln')}</div>
          <div className="hint">{t('Etwa :D, <3 oder (like), wie in Teams.')}</div>
        </div>
        <Switch checked={settings.emojiShortcuts !== false} onChange={(_e, d) => set({ emojiShortcuts: d.checked })} />
      </div>
    </>
  )
  // Im neuen Design in drei Gruppen wie die Systemeinstellungen, im alten eine Karte wie bisher
  if (!settings.orbisDesign)
    return (
      <section>
        {language}
        {colors}
        {chats}
      </section>
    )
  return (
    <>
      <section>
        <h2>{t('Sprache und Format')}</h2>
        {language}
      </section>
      <section>
        <h2>{t('Farben')}</h2>
        {colors}
      </section>
      <section>
        <h2>{t('Chats')}</h2>
        {chats}
      </section>
    </>
  )
}

function ThemeRow({ value, onChange }: { value: AppSettings['theme']; onChange: (v: AppSettings['theme']) => void }): JSX.Element {
  const orbis = useOrbisDesign()
  return (
    <div className="row">
      <div className="grow">{t('Farbschema')}</div>
      {orbis ? (
        <Segmented
          aria-label={t('Farbschema')}
          value={value}
          onChange={onChange}
          options={[
            { value: 'system', label: t('Wie System') },
            { value: 'light', label: t('Hell') },
            { value: 'dark', label: t('Dunkel') }
          ]}
        />
      ) : (
        <RadioGroup layout="horizontal" value={value} onChange={(_e, d) => onChange(d.value as AppSettings['theme'])}>
          <Radio value="system" label={t('Wie System')} />
          <Radio value="light" label={t('Hell')} />
          <Radio value="dark" label={t('Dunkel')} />
        </RadioGroup>
      )}
    </div>
  )
}

// Akzentfarbe des neuen Designs: wenige fest abgestimmte Farben wie die Themes in T3 Code, keine freie
// Farbwahl, damit Kontraste und Zusammenspiel in hell und dunkel stimmen.
function AccentRow({ value, onChange }: { value: string | undefined; onChange: (v: AccentName) => void }): JSX.Element {
  const choice = accentChoice(value)
  const dark = useDarkMode()
  const names: Record<AccentName, string> = {
    amber: t('Gelb'),
    orange: t('Orange'),
    rose: t('Rot'),
    violet: t('Violett'),
    blue: t('Blau'),
    teal: t('Türkis'),
    green: t('Grün'),
    graphite: t('Graphit')
  }
  return (
    <div className="row">
      <div className="grow">{t('Akzentfarbe')}</div>
      <div className="accent-swatches" role="radiogroup" aria-label={t('Akzentfarbe')}>
        {(Object.keys(ACCENTS) as AccentName[]).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={choice === k}
            aria-label={names[k]}
            title={names[k]}
            className="accent-swatch"
            style={{ background: ACCENTS[k][dark ? 'dark' : 'light'].fill }}
            onClick={() => onChange(k)}
          />
        ))}
      </div>
    </div>
  )
}

// Sprachen stehen in ihrer eigenen Sprache, damit man die eigene auch in einer fremden Oberfläche findet
function LanguageRow({ value, onChange }: { value: LanguageSetting; onChange: (v: LanguageSetting) => void }): JSX.Element {
  const [system, setSystem] = useState<Locale | null>(null)
  useEffect(() => {
    void api.getLocale().then((l) => setSystem(l.system))
  }, [])
  const systemName = LOCALES.find((l) => l.id === system)?.name ?? ''
  const orbis = useOrbisDesign()
  // Im neuen Design steht der Name der Systemsprache als Hinweis unter dem Label statt in Klammern
  if (orbis)
    return (
      <div className="row">
        <div className="grow">
          <div>{t('Sprache')}</div>
          {systemName && <div className="hint">{t('Systemsprache: {language}', { language: systemName })}</div>}
        </div>
        <Select
          aria-label={t('Sprache')}
          value={value}
          onChange={(v) => onChange(v as LanguageSetting)}
          options={[{ value: 'system', label: t('Wie System') }, ...LOCALES.map((l) => ({ value: l.id, label: l.name }))]}
        />
      </div>
    )
  const options: { id: LanguageSetting; label: string }[] = [
    { id: 'system', label: systemName ? t('Systemsprache ({language})', { language: systemName }) : t('Systemsprache') },
    ...LOCALES.map((l) => ({ id: l.id, label: l.name }))
  ]
  return (
    <div className="row">
      <div className="grow">{t('Sprache')}</div>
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
  const orbis = useOrbisDesign()
  // Im neuen Design drei Segmente, das Beispiel für die aktuelle Wahl steht unter dem Label
  if (orbis) {
    const example = value === '12h' || (value !== '24h' && getLocale() === 'en') ? h12 : h24
    return (
      <div className="row">
        <div className="grow">
          <div>{t('Zeitformat')}</div>
          <div className="hint">{t('Uhrzeiten wie {example}', { example })}</div>
        </div>
        <Segmented
          aria-label={t('Zeitformat')}
          value={value}
          onChange={onChange}
          options={[
            { value: 'auto', label: t('Wie Sprache') },
            { value: '24h', label: t('24 h') },
            { value: '12h', label: t('12 h') }
          ]}
        />
      </div>
    )
  }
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
  if (!settings) return null
  const main = accounts.filter((a) => !a.parentId)
  return (
    <section>
      {main.map((a) => (
        <SignatureRow key={a.id} account={a} multi={main.length > 1} />
      ))}
      <div className="hint">
        {t('Die Signaturen kommen aus Outlook. Du bearbeitest sie dort unter Einstellungen › Konten › Signaturen.')}
      </div>
      <SwipeRow label={t('Nach links wischen')} value={settings.mailSwipeLeft ?? MAIL_SWIPE_DEFAULTS.left} onChange={(mailSwipeLeft) => set({ mailSwipeLeft })} />
      <SwipeRow label={t('Nach rechts wischen')} value={settings.mailSwipeRight ?? MAIL_SWIPE_DEFAULTS.right} onChange={(mailSwipeRight) => set({ mailSwipeRight })} />
      <SendDelayRow value={mailSendDelayFor(settings)} onChange={(mailSendDelay) => set({ mailSendDelay })} />
    </section>
  )
}

// Wartezeit vor dem Verschicken, wie „Verzögerung für Senden widerrufen“ in Apple Mail: feste Vorschläge
// und eine eigene Dauer in Sekunden
function SendDelayRow({ value, onChange }: { value: number; onChange: (v: number) => void }): JSX.Element {
  const label = (n: number) => (n === 0 ? t('Aus##Verzögerung') : n % 60 === 0 ? tn(n / 60, '{n} Minute', '{n} Minuten') : tn(n, '{n} Sekunde', '{n} Sekunden'))
  const [custom, setCustom] = useState(!MAIL_SEND_DELAY_CHOICES.includes(value))
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const options = [...MAIL_SEND_DELAY_CHOICES.map((n) => ({ id: String(n), label: label(n) })), { id: 'custom', label: t('Eigene Dauer …') }]
  const selected = custom ? 'custom' : String(value)
  const commit = () => {
    const n = Math.round(Number(text.replace(',', '.')))
    if (!Number.isFinite(n) || n < 0) return setText(String(value))
    const v = Math.min(n, MAX_MAIL_SEND_DELAY)
    setText(String(v))
    if (v !== value) onChange(v)
  }
  return (
    <div className="row">
      <div className="grow">
        <div>{t('Senden verzögern')}</div>
        <div className="hint">{t('Gesendete Mails warten so lange, bevor sie rausgehen. Bis dahin holst du sie mit „Rückgängig“ zurück.')}</div>
      </div>
      {custom && (
        <Input
          className="send-delay-input"
          aria-label={t('Eigene Dauer in Sekunden')}
          type="number"
          min={0}
          max={MAX_MAIL_SEND_DELAY}
          value={text}
          onChange={(_e, d) => setText(d.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
          }}
          contentAfter={<span className="hint">{t('Sek.')}</span>}
        />
      )}
      <Select
        aria-label={t('Senden verzögern')}
        value={selected}
        options={options.map((o) => ({ value: o.id, label: o.label }))}
        onChange={(v) => {
          if (v === 'custom') return setCustom(true)
          setCustom(false)
          onChange(Number(v))
        }}
      />
    </div>
  )
}

// Funktionen, die erst eingeschaltet werden müssen. Ohne sie zeigt die App Mails wie Outlook.
function LabsPage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  const chat = !!settings?.mailChatLab
  // Apple Intelligence für Signaturen: null, solange die App noch nachsieht. Die Prüfung startet das
  // Hilfsprogramm, deshalb erst mit eingeschaltetem Experiment.
  const [sigModel, setSigModel] = useState<boolean | null>(null)
  useEffect(() => {
    // Apple Intelligence gibt es nur auf dem Mac
    if (!isMac) return setSigModel(false)
    if (!chat) return
    void api
      .signatureModelAvailable()
      .then(setSigModel)
      .catch(() => setSigModel(false))
  }, [chat])
  if (!settings) return null
  return (
    <section>
      <div className="row">
        <div className="grow">
          {t('Mails als Chat anzeigen und Signaturen ausblenden')}
          <div className="hint">
            {t('Zeigt den Verlauf einer Mail als Chat und klappt Signaturen und die Kopfzeilen zitierter Nachrichten ein. Über der Mail schaltest du zwischen Chat und Mail um.')}
          </div>
        </div>
        <Switch checked={chat} onChange={(_e, d) => set({ mailChatLab: d.checked })} />
      </div>
      {isMac && (
        <div className="row">
          <div className="grow">
            {t('Signaturen auch mit Apple Intelligence erkennen')}
            <div className="hint">
              {sigModel === false
                ? t('Braucht macOS 26 oder neuer mit eingeschaltetem Apple Intelligence.')
                : t('Findet Signaturen, die die festen Regeln übersehen. Die Mail verlässt den Mac nicht.')}
            </div>
          </div>
          <Switch
            checked={chat && sigModel === true && settings.mailSignatureModel !== false}
            disabled={!chat || sigModel !== true}
            onChange={(_e, d) => set({ mailSignatureModel: d.checked })}
          />
        </div>
      )}
      <div className="row">
        <div className="grow">
          {t('Agent')}
          <div className="hint">
            {t('Beantwortet Fragen zu Mails, Chats und Terminen und schreibt Entwürfe in Plenums Editor. Braucht Claude Code auf diesem Rechner und ein Claude-Abo.')}
          </div>
        </div>
        <Switch checked={!!settings.agentLab} onChange={(_e, d) => set({ agentLab: d.checked })} />
      </div>
      {settings.agentLab && <AgentLabStatus />}
      {isMac && (
        <div className="row">
          <div className="grow">
            {t('Anrufe und Besprechungen mitschreiben')}
            <div className="hint">
              {t('Nimmt dein Mikrofon und den Ton der anderen getrennt auf. Nach dem Anruf schreibt der Mac mit, wer was gesagt hat, und Apple Intelligence fasst es zusammen, beides auf dem Mac. Den Ton hebt Plenum eine Weile auf, damit du neu mitschreiben kannst. Die Mitschrift steht unter Anrufe. Der Agent, Claude Code und Codex können sie lesen und geben sie dann wie Mails und Chats an ihr Sprachmodell weiter. Die anderen erfahren von der Mitschrift nichts, sag ihnen vorher Bescheid.')}
            </div>
          </div>
          <Switch checked={!!settings.callNotesLab} onChange={(_e, d) => set({ callNotesLab: d.checked })} />
        </div>
      )}
      {isMac && settings.callNotesLab && <CallNotesSettings settings={settings} set={set} />}
    </section>
  )
}

// Unter dem Schalter: wann mitgeschrieben wird, in welcher Sprache, wie lange der Ton bleibt, und ob der Mac das kann
const KEEP_AUDIO: { days: number; label: () => string }[] = [
  { days: 0, label: () => t('Nicht aufheben') },
  { days: 7, label: () => t('7 Tage') },
  { days: 30, label: () => t('30 Tage') },
  { days: -1, label: () => t('Bis ich die Mitschrift lösche') }
]

function CallNotesSettings({ settings, set }: { settings: AppSettings; set: (patch: Partial<AppSettings>) => void }): JSX.Element {
  const ui = getLocale()
  const choice = callNotesLanguage(settings.callNotesLanguage)
  const auto = choice === AUTO_LANGUAGE
  // null, solange der Hilfsprozess nachsieht; 'missing', wenn es ihn nicht gibt (macOS vor 26, Intel)
  const [status, setStatus] = useState<{ speech: string; model: string; languages: string[]; candidates: string[] } | 'missing' | null>(null)
  useEffect(() => {
    let alive = true
    setStatus(null)
    void api
      .callNotesStatus()
      .then((s) => alive && setStatus(s))
      .catch(() => alive && setStatus('missing'))
    return () => {
      alive = false
    }
  }, [choice])
  const known = status && status !== 'missing' && status.languages.length ? status.languages : CALL_NOTE_LANGUAGES
  // Eine gewählte Sprache, die diese macOS-Version nicht (mehr) kennt, bleibt sichtbar
  const options = [...new Set([...known, ...(auto ? [] : [choice])])]
    .map((id) => ({ id, name: languageName(id, ui, true) }))
    .sort((a, b) => a.name.localeCompare(b.name, ui))
  const candidates = status && status !== 'missing' ? status.candidates : []
  const language = auto ? (candidates[0] ? languageName(candidates[0], ui) : '') : languageName(choice, ui)
  const keep = settings.callNotesKeepAudio ?? 30
  const problems: string[] = []
  if (status === 'missing') problems.push(t('Braucht macOS 26 oder neuer auf einem Mac mit Apple-Chip.'))
  else if (status) {
    if (status.speech === 'unavailable') problems.push(t('Die Spracherkennung von macOS ist auf diesem Mac nicht verfügbar.'))
    else if (status.speech === 'unsupported') problems.push(t('macOS kann {language} nicht mitschreiben.', { language }))
    else if (status.speech === 'download') problems.push(t('Beim ersten Mal lädt macOS die Spracherkennung für {language}. Das dauert einen Moment.', { language }))
    if (status.model === 'language') problems.push(t('Apple Intelligence kann {language} nicht zusammenfassen. Dann gibt es nur das Transkript.', { language }))
    else if (status.model !== 'ready') problems.push(t('Apple Intelligence ist aus oder noch nicht bereit. Dann gibt es nur das Transkript, keine Zusammenfassung.'))
  }
  return (
    <>
      <div className="row">
        <div className="grow">{t('Wann mitschreiben')}</div>
        <RadioGroup value={settings.callNotesMode ?? 'manual'} onChange={(_e, d) => set({ callNotesMode: d.value === 'always' ? 'always' : 'manual' })}>
          <Radio value="always" label={t('Bei jedem Anruf und jeder Besprechung')} />
          <Radio value="manual" label={t('Nur, wenn ich es im Anruf starte (Mehr › Auf dem Mac mitschreiben)')} />
        </RadioGroup>
      </div>
      <div className="row">
        <div className="grow">
          {t('Gesprochene Sprache')}
          {auto && candidates.length > 0 && (
            <div className="hint">
              {t('Der Mac schreibt in {languages} mit und nimmt je halbe Minute die Sprache, die er am sichersten versteht. Weitere Sprachen kommen aus den Systemeinstellungen (Allgemein › Sprache & Region).', {
                languages: new Intl.ListFormat(ui, { type: 'disjunction' }).format(candidates.map((c) => languageName(c, ui)))
              })}
            </div>
          )}
        </div>
        <Select
          aria-label={t('Gesprochene Sprache')}
          value={choice}
          options={[{ value: AUTO_LANGUAGE, label: t('Automatisch erkennen') }, ...options.map((l) => ({ value: l.id, label: l.name }))]}
          onChange={(v) => v && set({ callNotesLanguage: v })}
        />
      </div>
      <div className="row">
        <div className="grow">
          {t('Ton aufheben')}
          <div className="hint">{t('Mit dem Ton lässt sich eine Mitschrift später in einer anderen Sprache neu machen. Plenum speichert ihn komprimiert, rund 20 MB je Stunde.')}</div>
        </div>
        <Select
          aria-label={t('Ton aufheben')}
          value={String((KEEP_AUDIO.find((k) => k.days === keep) ?? KEEP_AUDIO[2]).days)}
          options={KEEP_AUDIO.map((k) => ({ value: String(k.days), label: k.label() }))}
          onChange={(v) => set({ callNotesKeepAudio: Number(v) })}
        />
      </div>
      <div className="row hint">{status === null ? t('Plenum sieht nach, ob dieser Mac mitschreiben kann …') : problems.length ? problems.join(' ') : t('Dieser Mac kann mitschreiben und zusammenfassen.')}</div>
    </>
  )
}

// Unter dem Schalter: ist Claude Code da und angemeldet? Fehlt es, steht hier gleich die Anleitung.
function AgentLabStatus(): JSX.Element {
  const status = useAgent((s) => s.status)
  useEffect(() => void refreshStatus(true), [])
  const openAgent = () => {
    useStore.getState().closeSettings()
    setAgentOpen(true)
  }
  if (!status || (status.checking && !status.cli.found && !status.cli.error)) return <div className="row hint">{t('Claude Code wird gesucht …')}</div>
  if (!status.cli.found)
    return (
      <div className="row agent-lab-setup">
        <div className="grow">
          {t('Claude Code fehlt auf diesem Rechner.')}
          <ClaudeInstall error={status.cli.error} />
        </div>
      </div>
    )
  return (
    <div className="row">
      <div className="grow hint">
        {status.auth?.loggedIn
          ? t('Bereit. Den Agenten öffnest du mit {shortcut} oder oben rechts.', { shortcut: shortcut('J') })
          : t('Claude Code {version} ist da. Angemeldet wird in der Agent-Leiste.', { version: status.cli.version ?? '' })}
      </div>
      <Button size="small" appearance={status.auth?.loggedIn ? 'secondary' : 'primary'} onClick={openAgent}>
        {status.auth?.loggedIn ? t('Agent öffnen') : t('Anmelden')}
      </Button>
    </div>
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
      <Select aria-label={label} value={value} options={options.map((o) => ({ value: o.id, label: o.label }))} onChange={(v) => onChange(v as MailSwipeAction)} />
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
  const accounts = useStore((s) => s.accounts)
  const dev = useStore((s) => s.update?.channel === 'dev')
  const set = useSet()
  if (!settings) return null
  const main = accounts.filter((a) => !a.parentId)
  return (
    <>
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
          <div className="grow hint">{isMac ? t('Freigabe in macOS prüfen') : t('Mitteilungen testen')}</div>
          <Button size="small" onClick={() => useStore.getState().openSettings('permissions')}>
            {t('Berechtigungen')}
          </Button>
        </div>
      </section>
      {main.length > 0 && (
        <section>
          <h2>{t('Terminerinnerungen')}</h2>
          {main.map((a) => (
            <ReminderRow
              key={a.id}
              label={main.length > 1 ? accountTitle(a).name : t('Erinnern')}
              hint={main.length > 1 ? a.upn : undefined}
              value={eventReminderFor(settings, a.id)}
              disabled={!settings.notifications}
              onChange={(v) => set({ eventReminders: { ...settings.eventReminders, [a.id]: v } })}
            />
          ))}
          <div className="row">
            <div className="grow hint">
              {settings.notifications
                ? t('Für Termine mit Uhrzeit. Abgesagte und abgelehnte Termine kommen nicht.')
                : t('Erinnerungen kommen erst, wenn Benachrichtigungen an sind.')}
            </div>
          </div>
          {isMac && (
            <div className="row">
              <div className="grow hint">
                {t('Damit Erinnerungen stehen bleiben, bis du teilnimmst oder sie schließt, stell Plenum in den Mitteilungen von macOS auf „Dauerhaft“ (in älteren Versionen „Hinweise“).')}
              </div>
              <Button size="small" onClick={() => void api.openNotificationSettings()}>
                {t('Mitteilungsstil')}
              </Button>
            </div>
          )}
          {dev && <TestReminderRow />}
        </section>
      )}
    </>
  )
}

// Nur in der Dev-Variante: zeigt, wie eine Erinnerung aussieht, ohne auf einen Termin zu warten
function TestReminderRow(): JSX.Element {
  const [state, setState] = useState<{ testing?: boolean; ok?: boolean; error?: string }>({})
  const test = async () => {
    setState({ testing: true })
    setState(await api.testEventReminder().catch((e: Error) => ({ ok: false, error: e.message })))
  }
  return (
    <div className="row">
      <div className="grow">
        <div>{t('Testerinnerung')}</div>
        <div className="hint">
          {state.testing
            ? t('Testmitteilung wird gesendet …')
            : state.ok === false
              ? t('Mitteilungen kommen nicht an ({error}).', { error: state.error ?? '' })
              : t('Ein Beispieltermin in 15 Minuten. Teilnehmen öffnet hier nur den Kalender.')}
        </div>
      </div>
      <Button size="small" disabled={state.testing} onClick={() => void test()}>
        {t('Testen')}
      </Button>
    </div>
  )
}

// Vorlaufzeit der Terminerinnerung eines Kontos, wie in Outlook
function ReminderRow(props: { label: string; hint?: string; value: number | false; disabled: boolean; onChange: (v: number | false) => void }): JSX.Element {
  const options: { id: string; label: string }[] = [
    { id: 'off', label: t('Aus##Erinnerung') },
    ...EVENT_REMINDER_CHOICES.map((m) => ({
      id: String(m),
      label: m === 0 ? t('Bei Beginn') : m % 60 === 0 ? tn(m / 60, '{n} Stunde vorher', '{n} Stunden vorher') : tn(m, '{n} Minute vorher', '{n} Minuten vorher')
    }))
  ]
  const id = props.value === false ? 'off' : String(props.value)
  // Ein Wert aus einer anderen Version, den die Liste nicht hat, steht trotzdem lesbar da
  const label = options.find((o) => o.id === id)?.label ?? tn(Number(id), '{n} Minute vorher', '{n} Minuten vorher')
  return (
    <div className="row">
      <div className="grow">
        <div>{props.label}</div>
        {props.hint && <div className="hint">{props.hint}</div>}
      </div>
      <Select
        aria-label={t('Terminerinnerung · {account}', { account: props.label })}
        value={id}
        fallbackLabel={label}
        disabled={props.disabled}
        options={options.map((o) => ({ value: o.id, label: o.label }))}
        onChange={(v) => props.onChange(v === 'off' ? false : Number(v))}
      />
    </div>
  )
}

function DevicesPage(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  const orbis = useOrbisDesign()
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
      <Select
        aria-label={label}
        style={orbis ? { maxWidth: 360 } : { minWidth: 280 }}
        value={settings[key] ?? ''}
        options={[{ value: '', label: t('Standard') }, ...byKind(kind).map((d) => ({ value: d.label, label: d.label }))]}
        onChange={(v) => set({ [key]: v || undefined })}
      />
    </div>
  )

  return (
    <section>
      {deviceSelect(t('Kamera'), 'videoinput', 'preferredCamera')}
      {deviceSelect(t('Mikrofon##Gerät'), 'audioinput', 'preferredMic')}
      {deviceSelect(t('Lautsprecher'), 'audiooutput', 'preferredSpeaker')}
      <div className="row">
        <div className="grow hint">{t('Fehlt ein Gerät? Ohne Freigabe für Mikrofon und Kamera zeigt die App nicht alle an.')}</div>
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

function PrivacyPage({ available, installId }: { available: boolean; installId?: string }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  return (
    <section>
      <div className="row">
        <div className="grow">
          {t('Anonyme Nutzungsdaten und Fehlerberichte senden')}
          <div className="hint">
            {available
              ? t('Die App sendet, welche Funktionen genutzt werden und wo Fehler auftreten. Nachrichten, Namen, Mailadressen und Kontodaten gehen nie mit. Die Daten helfen, Plenum zu verbessern.')
              : t('Diese Ausgabe sendet keine Nutzungsdaten.')}{' '}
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
        {available && <Switch aria-label={t('Anonyme Nutzungsdaten und Fehlerberichte senden')} checked={settings?.usageData !== false} onChange={(_e, d) => set({ usageData: d.checked })} />}
      </div>
      {installId && (
        <div className="row">
          <div className="grow">
            {t('Anonyme ID dieser Installation')}
            <div className="hint">{t('Für Fehlerberichte.')}</div>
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
                : isMac
                  ? t('App- und macOS-Version gehen mit. Bitte nichts Vertrauliches.')
                  : t('App- und Systemversion gehen mit. Bitte nichts Vertrauliches.')}{' '}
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

function BetaBadge(): JSX.Element {
  return (
    <Badge appearance="tint" color="brand" size="small" className="settings-beta">
      {t('Beta')}
    </Badge>
  )
}

function AccountStatusBadge({ account: a }: { account: AccountInfo }): JSX.Element {
  return (
    <>
      <Badge appearance="tint" color={a.status === 'ready' ? 'success' : a.status === 'error' ? 'danger' : 'warning'} size="small">
        {statusText(a.status)}
      </Badge>
      {/* Nur Fehler erklären, „Anmeldung erforderlich“ steht schon im Badge */}
      {a.status === 'error' && a.statusDetail && <span>{a.statusDetail}</span>}
    </>
  )
}

// Rechts neben Name und Status. Gastmandanten haben nur „Neu verbinden“ und „Anmelden“.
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
// Wofür das Konto in der App da ist: Mail und Kalender lassen sich je Konto abschalten. Ein Konto mit Mail aus
// fehlt in der Mail-Ansicht, in der Suche und bei der Zahl ungelesener Mails und meldet keine neuen Mails. Mit
// Kalender aus fehlt es im Kalender und erinnert nicht an Termine. Chats und Anrufe hängen nicht daran.
const PARTS: { part: AccountPart; label: () => string }[] = [
  { part: 'mail', label: () => t('E-Mail') },
  { part: 'calendar', label: () => t('Kalender') }
]

function AccountPartsRow({ account }: { account: AccountInfo }): JSX.Element {
  const settings = useStore((s) => s.settings)
  const set = useSet()
  return (
    <div className="acct-parts">
      <span className="hint">{t('Verwenden für')}</span>
      {PARTS.map(({ part, label }) => (
        <Checkbox
          key={part}
          label={label()}
          checked={accountUses(settings, account.id, part)}
          onChange={(_e, d) => set({ accountParts: setAccountPart(useStore.getState().settings?.accountParts, account.id, part, d.checked === true) })}
        />
      ))}
      {isMicrosoft(account) && <span className="hint">{t('Chats, Teams und Anrufe bleiben an.')}</span>}
    </div>
  )
}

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
      <div className="tenant-head">
        <span>{t('Gastmandanten')}</span>
        {rows.length > 0 && <span>{t('In der Chatliste')}</span>}
      </div>
      {error && <div className="hint">{t('Mandanten konnten nicht geladen werden ({error}).', { error })}</div>}
      {rows.map((tenant) => {
        const child = children.find((c) => sameTenant(c.tenantId, tenant.tenantId) || c.id === tenant.tenantId)
        const name = tenant.tenantName || tenant.tenantId
        return (
          <div className="row tenant-row" key={tenant.tenantId}>
            <Avatar shape="square" size={28} name={name} color="colorful" />
            <div className="grow">
              <div className="acct-label">{name}</div>
              <div className="hint acct-meta">
                <span>{[tenant.guest ? t('Gast') : t('Mitglied'), tenant.hidden && t('in Teams ausgeblendet')].filter(Boolean).join(' · ')}</span>
                {child && <AccountStatusBadge account={child} />}
              </div>
            </div>
            {child && <AccountButtons account={child} />}
            <Switch
              aria-label={t('{tenant} in der Chatliste', { tenant: name })}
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
