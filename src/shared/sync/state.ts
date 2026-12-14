// Stand des Plenum-Kontos für die Oberfläche (Einstellungen › Plenum-Konto)
export type PlenumAccountStatus =
  // Kein Server eingebaut (Build ohne PLENUM_SERVER_URL): Die Seite fehlt
  | 'unavailable'
  | 'signed-out'
  // Code an pendingEmail geschickt, wartet auf die Eingabe
  | 'code-sent'
  | 'connecting'
  | 'synced'
  | 'syncing'
  // Server nicht erreichbar, Änderungen gehen später raus
  | 'offline'
  | 'error'

export interface PlenumAccountState {
  status: PlenumAccountStatus
  email?: string
  pendingEmail?: string
  // Zuletzt mit dem Server abgeglichen (ms)
  lastSyncedAt?: number
  // Meldung zu status 'error' oder zum letzten abgelehnten Schritt
  error?: string
}
