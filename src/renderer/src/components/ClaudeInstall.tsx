import { Button, Tooltip } from '@fluentui/react-components'
import { Checkmark16Regular, Copy16Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { CLAUDE_SETUP_URL, claudeInstallOptions, type ClaudeInstallOption } from '@shared/agent'
import { t } from '@shared/i18n'
import { api } from '../api'
import { refreshStatus } from '../lib/agent'
import { platform } from '../lib/platform'

// Solange irgendwo die Anleitung steht, sucht Plenum alle paar Sekunden und beim Zurückkehren ins Fenster
// erneut nach Claude Code. Wer im Terminal installiert, sieht danach ohne Klick die Anmeldung.
let watchers = 0
let timer: ReturnType<typeof setInterval> | undefined
const check = () => void refreshStatus(true)

function watch(): () => void {
  if (watchers++ === 0) {
    timer = setInterval(check, 5000)
    window.addEventListener('focus', check)
  }
  return () => {
    if (--watchers > 0) return
    clearInterval(timer)
    window.removeEventListener('focus', check)
  }
}

// Fehler von der Suche, wie ihn der Hauptprozess meldet
export function claudeErrorText(error: string): string {
  if (error === 'not-executable') return t('Unter dem eingestellten Pfad liegt kein ausführbares claude.')
  if (error === 'version') return t('claude antwortet nicht mit einer Versionsnummer.')
  return error
}

// Hinweis, wenn Claude Code auf diesem Rechner fehlt. Plenum installiert nichts selbst: Der Befehl kommt
// von Anthropic und läuft im Terminal des Nutzers.
export function ClaudeInstall({ error }: { error?: string }): JSX.Element {
  const [first, ...more] = claudeInstallOptions(platform)
  useEffect(watch, [])
  return (
    <div className="claude-install">
      <p>{platform === 'win32' ? t('Installiere es einmal in PowerShell:') : t('Installiere es einmal im Terminal:')}</p>
      <Command option={first} />
      {more.map((o) => (
        <div key={o.id} className="claude-install-alt">
          <span className="agent-muted">{o.id === 'brew' ? t('Oder mit Homebrew:') : t('Oder mit WinGet:')}</span>
          <Command option={o} />
        </div>
      ))}
      <p className="agent-muted">{t('Plenum merkt von selbst, wenn Claude Code da ist. Danach meldest du dich mit deinem Claude-Abo an.')}</p>
      {error && <p className="agent-error">{claudeErrorText(error)}</p>}
      <a
        href={CLAUDE_SETUP_URL}
        onClick={(e) => {
          e.preventDefault()
          void api.openExternal(CLAUDE_SETUP_URL)
        }}
      >
        {t('Anleitung von Anthropic')}
      </a>
    </div>
  )
}

function Command({ option }: { option: ClaudeInstallOption }): JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(id)
  }, [copied])
  return (
    <div className="claude-install-cmd">
      <code>{option.command}</code>
      <Tooltip content={copied ? t('Kopiert') : t('Kopieren')} relationship="label">
        <Button
          size="small"
          appearance="subtle"
          icon={copied ? <Checkmark16Regular /> : <Copy16Regular />}
          onClick={() => void navigator.clipboard.writeText(option.command).then(() => setCopied(true))}
        />
      </Tooltip>
    </div>
  )
}
