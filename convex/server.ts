import { query } from './_generated/server'
import { API_VERSION } from './lib'

// Ohne Anmeldung: Die App prüft damit vor dem Anmelden, ob der Server zu ihr passt
export const info = query({
  args: {},
  handler: async () => ({ apiVersion: API_VERSION })
})
