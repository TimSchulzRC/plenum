import { app } from 'electron'
import { readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { migrateAccountSettings } from '@shared/accounts'
import type { AppSettings } from '@shared/types'
import type { AccountRecord } from './teams-account'
import type { ForcedStatus } from './presence-sync'

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  notifications: true,
  notificationSound: true,
  showMessagePreview: true,
  runAllAccounts: true,
  compactChatList: false
}

function file(name: string): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}

function readJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file(name), 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJson(name: string, data: unknown): void {
  writeFileSync(file(name), JSON.stringify(data, null, 2))
}

export const store = {
  loadAccounts(): AccountRecord[] {
    return readJson<AccountRecord[]>('accounts.json', [])
  },
  saveAccounts(records: AccountRecord[]): void {
    writeJson('accounts.json', records)
  },
  loadSettings(): AppSettings {
    return { ...DEFAULT_SETTINGS, ...migrateAccountSettings(readJson<Partial<AppSettings>>('settings.json', {})) }
  },
  saveSettings(s: AppSettings): void {
    writeJson('settings.json', s)
  },
  // Konten, deren Status der Abgleich gerade auf rot gesetzt hat (presence-sync.ts)
  loadPresenceSync(): Record<string, ForcedStatus> {
    return readJson<Record<string, ForcedStatus>>('presence-sync.json', {})
  },
  savePresenceSync(forced: Record<string, ForcedStatus>): void {
    writeJson('presence-sync.json', forced)
  },
  // Geheimnis der Adresse für MCP von überall (mcp/remote.ts), verschlüsselt, nur für den Benutzer lesbar
  loadMcpRemote(): { userId: string; secret: string; previous?: string } | undefined {
    return readJson<{ userId: string; secret: string; previous?: string } | undefined>('mcp-remote.json', undefined)
  },
  saveMcpRemote(data: { userId: string; secret: string; previous?: string } | undefined): void {
    const target = file('mcp-remote.json')
    if (!data) return rmSync(target, { force: true })
    const tmp = `${target}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, target)
  }
}
