// Verbindet die iPhone-App (api.ts, push.ts, presence.ts) mit den laufenden Konten. Die Schlüssel der Konten
// rechnet dieselbe Funktion aus wie Plenum Sync (localAccounts), damit App, Server und alle Geräte dasselbe
// Konto meinen.
//
// Ohne Electron-Abhängigkeiten zur Laufzeit: Die Konten kommen von index.ts herein.
import { localAccounts } from '@shared/sync/accounts'
import type { MailSignatures, OutlookSignature } from '@shared/types'
import type { PhoneBlob } from '@shared/phone/api'
import { isAmsView } from '../engine/hosts'
import type { AccountService } from '../account'
import type { ICloudAccount } from '../icloud/account'
import type { PhoneDeps, PhoneLocalAccount } from './api'

// Größere Bilder schickt das Gerät nicht über den Server (höchstens 15 MB Ergebnis, Base64 macht ein Drittel mehr)
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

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

async function image(acct: AccountService, family: 'mt' | 'ams', url: string): Promise<PhoneBlob | null> {
  const res = await acct.engine.request(family, url, { headers: { accept: 'image/avif,image/webp,image/png,image/*,*/*' } })
  if (res.status === 404) return null
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
  const type = res.headers.get('content-type') ?? 'image/png'
  // Profilbilder ohne Bild liefern manchmal eine Fehlerseite statt 404
  if (!/^image\//i.test(type)) return null
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_IMAGE_BYTES) return null
  const data = Buffer.from(await res.arrayBuffer())
  if (data.byteLength > MAX_IMAGE_BYTES) return null
  return { type, base64: data.toString('base64') }
}

export function phoneHost(h: PhoneHostDeps): PhoneDeps {
  const ms = (id: string) => h.microsoft().get(id)
  return {
    accounts: () => phoneAccounts(h),
    microsoft: ms,
    icloud: (id) => h.icloud().get(id),
    photo: async (id, mri) => {
      const acct = ms(id)
      if (!acct?.engine.tokens.has('mt')) return null
      return image(acct, 'mt', acct.api.profilePictureUrl(mri, '', 'HR96x96'))
    },
    amsImage: async (id, url) => {
      const acct = ms(id)
      // Noch einmal hier, wo die Tokens rausgehen: nur an die Bilder-Dienste von Teams
      if (!acct || !isAmsView(url)) return null
      return image(acct, 'ams', url)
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
      const name = reply ? sigs?.replyDefault : sigs?.newDefault
      return name ? sigs?.list.find((s: OutlookSignature) => s.name === name) : undefined
    },
    log: h.log
  }
}
