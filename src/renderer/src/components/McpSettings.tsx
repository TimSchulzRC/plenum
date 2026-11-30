import { Button, Switch, Tooltip } from '@fluentui/react-components'
import { Checkmark16Regular, Copy16Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { mcpCommand, mcpJsonConfig, mcpTomlConfig, type McpClient, type McpInfo } from '@shared/mcp'
import { track } from '../analytics'
import { api, onEvent } from '../api'

const CLIENTS: { id: McpClient; label: string }[] = [
  { id: 'claude', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' }
]

// Box mit Befehl oder Konfiguration in voller Breite, Kopieren-Symbol oben rechts.
function CopyBox({ text, label, onCopy }: { text: string; label: string; onCopy: () => void }): JSX.Element {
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
      <Tooltip content={copied ? 'Kopiert' : label} relationship="label" withArrow>
        <button className="icon-btn mcp-copy" onClick={copy}>
          {copied ? <Checkmark16Regular /> : <Copy16Regular />}
        </button>
      </Tooltip>
    </div>
  )
}

// Einstellungen für den lokalen MCP-Server: an/aus und Befehle zum Kopieren.
// Was der Server liest, erklärt die Einleitung des Bereichs im Einstellungsfenster.
export function McpSettings(): JSX.Element {
  const [info, setInfo] = useState<McpInfo | null>(null)

  useEffect(() => {
    void api.getMcpInfo().then(setInfo)
    return onEvent('mcp', setInfo)
  }, [])

  if (!info) return <section />

  const resetToken = () => {
    const msg = `Neuen Schlüssel erzeugen? Bisherige Einträge in Claude Code und Codex funktionieren danach nicht mehr. Entferne sie (claude mcp remove --scope user ${info.name} bzw. codex mcp remove ${info.name}) und führe den neuen Befehl aus.`
    if (confirm(msg)) {
      void api.resetMcpToken().then(setInfo)
    }
  }

  const port = info.url ? new URL(info.url).port : undefined
  const copied = (client: string) => () => track('mcp_command_copied', { client })

  return (
    <section>
      <div className="row">
        <div className="grow">MCP-Server</div>
        <Switch checked={info.enabled} onChange={(_e, d) => void api.setMcpEnabled(d.checked).then(setInfo)} />
      </div>
      {info.enabled && info.url && (
        <>
          <div className="row">
            <div className="grow hint">
              {info.error
                ? `Der Server startet nicht: ${info.error}`
                : info.running
                  ? `Läuft auf 127.0.0.1:${port}, solange die App geöffnet ist.`
                  : 'Startet …'}
            </div>
          </div>
          {CLIENTS.map((c) => (
            <div className="row" key={c.id}>
              <div className="grow">
                <div>{c.label}</div>
                <CopyBox text={mcpCommand(c.id, info.name, info.url!)} label="Befehl kopieren" onCopy={copied(c.id)} />
              </div>
            </div>
          ))}
          <details className="mcp-more">
            <summary className="hint">Andere Clients und Konfigurationsdateien</summary>
            <div className="row">
              <div className="grow">
                <div className="hint">.mcp.json, ~/.claude.json und andere Clients mit JSON-Konfiguration</div>
                <CopyBox text={mcpJsonConfig(info.name, info.url)} label="Kopieren" onCopy={copied('json')} />
              </div>
            </div>
            <div className="row">
              <div className="grow">
                <div className="hint">~/.codex/config.toml</div>
                <CopyBox text={mcpTomlConfig(info.name, info.url)} label="Kopieren" onCopy={copied('toml')} />
              </div>
            </div>
          </details>
          <div className="row">
            <div className="grow hint">Die Adresse enthält einen geheimen Schlüssel. Wer ihn kennt, kann auf diesem Gerät deine Teams-Daten lesen.</div>
            <Button size="small" onClick={resetToken}>
              Neuer Schlüssel
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
