// Lokaler MCP-Server: Zustand für die Einstellungen und die Konfiguration für Claude Code und Codex.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` die Texte direkt prüfen kann.

export interface McpInfo {
  enabled: boolean
  running: boolean
  // Name des Eintrags in Claude Code und Codex. Dev hat einen eigenen, damit beide nebeneinander gehen.
  name: string
  // Vollständige Adresse mit Schlüssel im Pfad, z. B. http://127.0.0.1:47311/mcp/<schlüssel>
  url?: string
  error?: string
}

export type McpClient = 'claude' | 'codex'

// MCP von überall: dieselben Werkzeuge über den Plenum-Server (convex/mcpRelay.ts)
export interface McpRemoteInfo {
  // unavailable: Build ohne Plenum-Server. signed-out: nicht bei Plenum Sync angemeldet. unsupported: Der
  // Server kennt den Fernzugriff noch nicht.
  status: 'unavailable' | 'signed-out' | 'connecting' | 'unsupported' | 'ready'
  enabled: boolean
  // Adresse mit dem Geheimnis im Pfad, nur auf dem Gerät, das das gültige Geheimnis erzeugt hat
  url?: string
  // /mcp ohne Geheimnis, für „Authorization: Bearer <secret>“
  endpoint?: string
  secret?: string
  // An, aber das Geheimnis kennt nur das Gerät, das es erzeugt hat
  foreign: boolean
  // Schalter „Dieses Gerät beantwortet Aufrufe“
  answers: boolean
  // Dieses Gerät beantwortet gerade Aufrufe (an, verbunden, Schalter an)
  answering: boolean
  // Nur, solange die Einstellungen offen sind
  devices?: McpRemoteDevice[]
  error?: string
}

export interface McpRemoteDevice {
  id: string
  name: string
  platform: string
  headless: boolean
  answers: boolean
  reachable: boolean
  self: boolean
}

// Claude Code auf einem anderen Rechner: Geheimnis in der Kopfzeile statt in der Adresse
export function mcpRemoteCommand(name: string, endpoint: string, secret: string): string {
  return `claude mcp add --transport http --scope user ${name} ${shellQuote(endpoint)} --header ${shellQuote(`Authorization: Bearer ${secret}`)}`
}

// Einfache Anführungszeichen für zsh und bash
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

// Befehl für das Terminal, der den Server für alle Projekte einträgt.
export function mcpCommand(client: McpClient, name: string, url: string): string {
  return client === 'claude'
    ? `claude mcp add --transport http --scope user ${name} ${shellQuote(url)}`
    : `codex mcp add ${name} --url ${shellQuote(url)}`
}

// Eintrag für .mcp.json, ~/.claude.json und andere Clients mit JSON-Konfiguration.
export function mcpJsonConfig(name: string, url: string): string {
  return JSON.stringify({ mcpServers: { [name]: { type: 'http', url } } }, null, 2)
}

// Eintrag für ~/.codex/config.toml.
export function mcpTomlConfig(name: string, url: string): string {
  return `[mcp_servers.${name}]\nurl = "${url}"\n`
}
