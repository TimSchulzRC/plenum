// Konten und Gastmandanten in der Chatliste. Ein Gastmandant läuft als eigenes Konto
// mit parentId, angemeldet über das Konto, zu dem er gehört.
import type { AccountInfo, AccountPart, AppSettings } from './types'
import { t } from './i18n'

type Named = Pick<AccountInfo, 'id' | 'label' | 'upn' | 'tenantName' | 'parentId'>

// Unterkonten (Gastmandanten) direkt unter ihr Konto, sonst bleibt die Reihenfolge
export function orderAccounts<T extends Pick<AccountInfo, 'id' | 'parentId'>>(accounts: T[]): T[] {
  const top = accounts.filter((a) => !a.parentId || !accounts.some((p) => p.id === a.parentId))
  return top.flatMap((a) => [a, ...accounts.filter((c) => c.parentId === a.id && c !== a)])
}

// Kopf eines Blocks: Organisation vorn, damit zwei Konten derselben Person unterscheidbar sind
export function accountTitle(a: Named): { name: string; sub: string } {
  if (a.parentId) return { name: a.tenantName || t('Mandant'), sub: a.upn ? `${t('Gast')} · ${a.upn}` : t('Gast') }
  const domain = a.upn?.split('@')[1]
  return { name: a.tenantName || domain || a.label, sub: a.upn || '' }
}

// Reihenfolge für die Kontofarben: erst die Konten wie in Mail und Kalender (die zeigen keine
// Gastmandanten), dann die Gastmandanten. So behält ein Konto überall dieselbe Farbe.
export function colorOrder(accounts: Pick<AccountInfo, 'id' | 'parentId'>[]): string[] {
  return [...accounts.filter((a) => !a.parentId), ...accounts.filter((a) => a.parentId)].map((a) => a.id)
}

export interface FromAccount<T> {
  accountId: string
  item: T
}

// Listen aller Konten zu einer, neueste zuerst. Gleich alte Einträge bleiben in der Kontenreihenfolge.
export function mergeByTime<T extends { time: number }>(lists: { accountId: string; items: T[] }[]): FromAccount<T>[] {
  return lists.flatMap(({ accountId, items }) => items.map((item) => ({ accountId, item }))).sort((a, b) => b.item.time - a.item.time)
}

// Hauptkonto: das in den Einstellungen gewählte Konto. Gastmandanten können es nicht sein, eine alte
// Einstellung mit einem Gastmandanten zählt als dessen Konto. Fehlt es, gilt das erste Konto.
export function primaryAccountId(accounts: Pick<AccountInfo, 'id' | 'parentId'>[], chosen: string | undefined): string | undefined {
  const top = accounts.filter((a) => !a.parentId || !accounts.some((p) => p.id === a.parentId))
  const picked = accounts.find((a) => a.id === chosen)
  const own = picked?.parentId ? top.find((a) => a.id === picked.parentId) : picked
  return (own && top.includes(own) ? own : top[0])?.id
}

// Gespeicherte Einstellungen von vor dem Hauptkonto: Das zuletzt im Kontowechsler gewählte Konto
// (activeAccountId) wird Hauptkonto, solange keins gewählt ist.
export function migrateAccountSettings<T extends { primaryAccountId?: string }>(raw: T & { activeAccountId?: string }): T {
  const { activeAccountId, ...rest } = raw
  return (rest.primaryAccountId || !activeAccountId ? rest : { ...rest, primaryAccountId: activeAccountId }) as T
}

// Zeigt das Konto Daten in diesem Teil der App (Einstellungen › Konten)? Fehlt die Einstellung: ja.
export function accountUses(settings: Pick<AppSettings, 'accountParts'> | undefined, accountId: string, part: AccountPart): boolean {
  return settings?.accountParts?.[accountId]?.[part] !== false
}

// Einen Teil für ein Konto an- oder ausschalten. An heißt: Eintrag weg, damit nur Abweichungen gespeichert sind.
// Das Konto selbst bleibt, auch leer: Plenum Sync gleicht nur vorhandene Einträge ab, {} heißt dort „alles an“.
export function setAccountPart(parts: AppSettings['accountParts'], accountId: string, part: AccountPart, on: boolean): NonNullable<AppSettings['accountParts']> {
  const next = { ...(parts ?? {}) }
  const own = { ...(next[accountId] ?? {}) }
  if (on) delete own[part]
  else own[part] = false
  next[accountId] = own
  return next
}

// Microsoft-Konto (mit Teams), sonst iCloud oder Google (nur Mail und Kalender)
export const isMicrosoft = (a: Pick<AccountInfo, 'kind'> | undefined): boolean => !!a && !a.kind
