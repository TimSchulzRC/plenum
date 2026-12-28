import { query } from './_generated/server'
import { API_VERSION, mailConfigured } from './lib'

// Ohne Anmeldung: Die Apps prüfen damit vor dem Anmelden, ob der Server zu ihnen passt und Codes senden kann.
// phone: Der Server hat die Funktionen der iPhone-App (phone:*, push:*). Production-Server melden eine fehlende
// Funktion nur als „Server Error“, deshalb steht es hier.
// siteUrl: Adresse der HTTP-Aktionen (Anmeldung). Selbst gehostet folgt sie nicht aus der Server-Adresse, so
// reicht in der iPhone-App die eine Adresse.
export const info = query({
  args: {},
  handler: async () => ({ apiVersion: API_VERSION, mail: mailConfigured(), phone: true, siteUrl: process.env.CONVEX_SITE_URL })
})
