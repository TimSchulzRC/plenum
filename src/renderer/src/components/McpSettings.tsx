import { Button, Switch, Tooltip } from '@fluentui/react-components'
import { Checkmark16Regular, Copy16Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { mcpCommand, mcpJsonConfig, mcpTomlConfig, type McpClient, type McpInfo } from '@shared/mcp'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api, onEvent } from '../api'
import { McpRemoteSettings } from './McpRemoteSettings'

const CLIENTS: { id: McpClient; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' }
]

// Box mit Befehl oder Konfiguration in voller Breite, Kopieren-Symbol oben rechts.
export function CopyBox({ text, label, onCopy }: { text: string; label: string; onCopy: () => void }): JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      onCopy()
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="mcp-copybox">
      <pre className="mcp-command selectable">{text}</pre>
      <Tooltip content={copied ? t('Kopiert') : label} relationship="label" withArrow>
        <button className="icon-btn mcp-copy" onClick={copy}>
          {copied ? <Checkmark16Regular /> : <Copy16Regular />}
        </button>
      </Tooltip>
    </div>
  )
}

// Einstellungen für den lokalen MCP-Server: an/aus und Befehle zum Kopieren. Darunter der Zugang von
// überall über den Plenum-Server. Was der Server liest, erklärt die Einleitung des Bereichs im
// Einstellungsfenster.
export function McpSettings(): JSX.Element {
  const [info, setInfo] = useState<McpInfo | null>(null)

  useEffect(() => {
    void api.getMcpInfo().then(setInfo)
    return onEvent('mcp', setInfo)
  }, [])

  if (!info) return <section />

  const resetToken = () => {
    const text = t('Neuen Schlüssel erzeugen? Bisherige Einträge in Claude Code und Codex funktionieren danach nicht mehr. Entferne sie (claude mcp remove --scope user {name} bzw. codex mcp remove {name}) und führe den neuen Befehl aus.', { name: info.name })
    if (confirm(text)) {
      void api.resetMcpToken().then(setInfo)
    }
  }

  const port = info.url ? new URL(info.url).port : undefined
  const copied = (client: string) => () => track('mcp_command_copied', { client })

  return (
    <>
      <section>
        <div className="row">
          <div className="grow">{t('MCP-Server')}</div>
          <Switch checked={info.enabled} onChange={(_e, d) => void api.setMcpEnabled(d.checked).then(setInfo)} />
        </div>
        {info.enabled && info.url && (
          <>
            <div className="row">
              <div className="grow hint">
                {info.error
                  ? t('Der Server startet nicht: {error}', { error: info.error })
                  : info.running
                    ? t('Läuft auf 127.0.0.1:{port}, solange die App geöffnet ist.', { port: port ?? '' })
                    : t('Startet …')}
              </div>
            </div>
            {CLIENTS.map((c) => (
              <div className="row" key={c.id}>
                <div className="grow">
                  <div>{c.label}</div>
                  <CopyBox text={mcpCommand(c.id, info.name, info.url!)} label={t('Befehl kopieren')} onCopy={copied(c.id)} />
                </div>
              </div>
            ))}
            <details className="mcp-more">
              <summary className="hint">{t('Andere Clients und Konfigurationsdateien')}</summary>
              <div className="row">
                <div className="grow">
                  <div className="hint">{t('JSON-Konfiguration (.mcp.json, ~/.claude.json)')}</div>
                  <CopyBox text={mcpJsonConfig(info.name, info.url)} label={t('Kopieren')} onCopy={copied('json')} />
                </div>
              </div>
              <div className="row">
                <div className="grow">
                  <div className="hint">~/.codex/config.toml</div>
                  <CopyBox text={mcpTomlConfig(info.name, info.url)} label={t('Kopieren')} onCopy={copied('toml')} />
                </div>
              </div>
            </details>
            <div className="row">
              <div className="grow hint">{t('Wer die Adresse kennt, kann auf diesem Gerät alles lesen, was Plenum aus deinen Konten lädt, Mail-Entwürfe anlegen und deine Abwesenheit setzen.')}</div>
              <Button size="small" onClick={resetToken}>
                {t('Neuer Schlüssel')}
              </Button>
            </div>
          </>
        )}
      </section>
      <McpRemoteSettings name={info.name} />
    </>
  )
}
