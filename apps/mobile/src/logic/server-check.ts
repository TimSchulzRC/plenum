// Passt der Server zur App? Die API-Version steigt nur bei Änderungen, die alte Geräte brechen. Neue Funktionen
// zeigt server:info einzeln an. Ohne „phone“ fehlen dem Server die Funktionen der App, auch bei gleicher Version.
// Production-Server verraten in Fehlern nicht, dass eine Funktion fehlt, deshalb fragt die App vorher.
export interface ServerInfo {
  apiVersion: number
  mail?: boolean
  phone?: boolean
  siteUrl?: string
}

export type Mismatch = 'app' | 'server'

export function serverMismatch(info: ServerInfo, appVersion: number): Mismatch | undefined {
  if (info.apiVersion > appVersion) return 'app'
  if (info.apiVersion < appVersion || info.phone !== true) return 'server'
  return undefined
}
