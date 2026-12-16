// Verbindet die iPhone-App (api.ts, push.ts, presence.ts) mit den laufenden Konten. Die Schlüssel der Konten
// rechnet dieselbe Funktion aus wie Plenum Sync (localAccounts), damit App, Server und alle Geräte dasselbe
// Konto meinen.
//
// Ohne Electron-Abhängigkeiten zur Laufzeit: Die Konten kommen von index.ts herein.
import { localAccounts } from '@shared/sync/accounts'
import type { MailSignatures } from '@shared/types'
import type { AccountService } from '../account'
import type { ICloudAccount } from '../icloud/account'
import { defaultSignature, teamsImage, teamsPhoto, type PhoneDeps, type PhoneLocalAccount } from './api'

export interface PhoneHostDeps {
  microsoft(): Map<string, AccountService>
  icloud(): Map<string, ICloudAccount>
  // Zuletzt geladene Signaturen aus Outlook (settings.mailSignatures)
  signatures(localId: string): MailSignatures | undefined
  log: { warn(...args: unknown[]): void }
}

export function phoneAccounts(h: Pick<PhoneHostDeps, 'microsoft' | 'icloud'>): PhoneLocalAccount[] {
  const ms = h.microsoft()
  // Doppelte Gastmandanten laufen nicht und gehen auch nicht mit Plenum Sync
  const records = [...ms.values()].filter((a) => !a.isDuplicate).map((a) => a.record)
  return localAccounts(records, [...h.icloud().values()].map((a) => a.record)).map((a) => ({
    key: a.key,
    localId: a.localId,
    kind: a.data.kind,
    parentKey: a.data.kind === 'microsoft' ? a.data.parentKey : undefined
  }))
}

// Schlüssel der Konten, die gerade Aufrufe beantworten können (für das Lebenszeichen)
export function readyAccountKeys(h: Pick<PhoneHostDeps, 'microsoft' | 'icloud'>): string[] {
  const ms = h.microsoft()
  const ic = h.icloud()
  return phoneAccounts(h)
    .filter((a) => (a.kind === 'microsoft' ? ms.get(a.localId)?.engine.status : ic.get(a.localId)?.status) === 'ready')
    .map((a) => a.key)
    .sort()
}

export function phoneHost(h: PhoneHostDeps): PhoneDeps {
  const ms = (id: string) => h.microsoft().get(id)
  return {
    accounts: () => phoneAccounts(h),
    microsoft: ms,
    icloud: (id) => h.icloud().get(id),
    photo: async (id, mri) => {
      const acct = ms(id)
      return acct ? teamsPhoto(acct, mri) : null
    },
    amsImage: async (id, url) => {
      const acct = ms(id)
      return acct ? teamsImage(acct, url) : null
    },
    signature: async (id, reply) => {
      let sigs = h.signatures(id)
      // Noch nie im Editor geöffnet (auch im Headless-Client): einmal aus Outlook laden
      if (!sigs) {
        try {
          sigs = await ms(id)?.getMailSignatures()
        } catch (e) {
          h.log.warn('[phone] Signaturen nicht geladen', (e as Error).name)
          return undefined
        }
      }
      return defaultSignature(sigs, reply)
    },
    log: h.log
  }
}
