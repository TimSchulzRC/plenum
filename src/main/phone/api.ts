// iPhone-App, Seite des Geräts: führt die Aufrufe aus src/shared/phone/api.ts mit den Konten dieses Geräts
// aus. Dieselben Methoden wie die Oberfläche (createHandlers in index.ts), nur mit Kontoschlüsseln statt
// lokaler IDs und mit geprüften Argumenten: Die kommen über den Plenum-Server, nicht aus der eigenen Oberfläche.
//
// Ohne Electron- und Node-Abhängigkeiten, damit `pnpm test` die Klasse direkt prüft und die iPhone-App sie mit
// eigenen Konten (TeamsAccountCore) nehmen kann. Am Desktop reicht host.ts die Konten herein.
import { t } from '@shared/i18n'
import { bytesToBase64 } from '@shared/base64'
import type { EventReply, EventResponse, MailFile, MailMessage, MailReplyKind, MailSignatures, OutlookSignature } from '@shared/types'
import { isPhoneMethod, type PhoneAccount, type PhoneBlob, type PhoneErrorCode, type PhoneMailDraft, type PhoneMethod, type PhoneResult } from '@shared/phone/api'
import { isAmsView } from '../engine/hosts'
import type { TeamsAccountCore } from '../teams-account'
import type { ICloudAccount } from '../icloud/account'

// Konto dieses Geräts mit dem Schlüssel, unter dem es auf allen Geräten heißt (localAccounts in
// src/shared/sync/accounts.ts)
export interface PhoneLocalAccount {
  key: string
  localId: string
  kind: 'microsoft' | 'icloud'
  // Gastmandant: Schlüssel des Hauptkontos
  parentKey?: string
}

export type PhoneMicrosoft = Pick<
  TeamsAccountCore,
  | 'info'
  | 'snapshot'
  | 'getMessages'
  | 'sendMessage'
  | 'markRead'
  | 'setReaction'
  | 'getActivity'
  | 'getCallHistory'
  | 'searchPeople'
  | 'getCalendars'
  | 'getCalendar'
  | 'respondToEvent'
  | 'getMailFolders'
  | 'listMail'
  | 'getMail'
  | 'getMailImageIndex'
  | 'mailImage'
  | 'setMailRead'
  | 'setMailFlag'
  | 'archiveMail'
  | 'deleteMail'
  | 'saveMailDraft'
  | 'sendMailDraft'
>

export type PhoneICloud = Pick<
  ICloudAccount,
  'info' | 'getCalendars' | 'getCalendar' | 'getMailFolders' | 'listMail' | 'getMail' | 'getMailImageIndex' | 'mailImage' | 'setMailRead' | 'setMailFlag' | 'archiveMail' | 'deleteMail'
>

type Mailbox = PhoneMicrosoft | PhoneICloud

export interface PhoneDeps {
  accounts(): PhoneLocalAccount[]
  microsoft(localId: string): PhoneMicrosoft | undefined
  icloud(localId: string): PhoneICloud | undefined
  // Profilbild und Bild aus einer Teams-Nachricht mit den Tokens des Kontos. Die Adresse ist hier schon geprüft.
  photo(localId: string, mri: string): Promise<PhoneBlob | null>
  amsImage(localId: string, url: string): Promise<PhoneBlob | null>
  // Standard-Signatur aus Outlook für neue Mails bzw. Antworten, wie sie der Editor einsetzt
  signature(localId: string, reply: boolean): Promise<OutlookSignature | undefined>
  log: { warn(...args: unknown[]): void }
}

// Fehler mit Code für die App (PhoneErrorCode). message zeigt die App so an.
export class PhoneFailure extends Error {
  readonly code: PhoneErrorCode

  constructor(code: PhoneErrorCode, message: string) {
    super(message)
    this.name = 'PhoneFailure'
    this.code = code
  }
}

function fail(code: PhoneErrorCode, message: string): never {
  throw new PhoneFailure(code, message)
}

function invalid(field: string): never {
  return fail('invalid', t('Die Anfrage der iPhone-App ist ungültig ({field}).', { field }))
}

type Args = Record<string, unknown>

// ---------- Argumente prüfen ----------

function str(a: Args, name: string, max: number): string {
  const v = a[name]
  if (typeof v !== 'string' || !v.trim() || v.length > max) invalid(name)
  return v
}

function optStr(a: Args, name: string, max: number): string | undefined {
  return a[name] === undefined || a[name] === null ? undefined : str(a, name, max)
}

function num(a: Args, name: string): number {
  const v = a[name]
  if (typeof v !== 'number' || !Number.isFinite(v)) invalid(name)
  return v
}

function optNum(a: Args, name: string): number | undefined {
  return a[name] === undefined || a[name] === null ? undefined : num(a, name)
}

function bool(a: Args, name: string): boolean {
  const v = a[name]
  if (typeof v !== 'boolean') invalid(name)
  return v
}

function list(a: Args, name: string, maxItems: number, maxLength: number): string[] {
  const v = a[name]
  if (!Array.isArray(v) || v.length > maxItems || v.some((x) => typeof x !== 'string' || !x.trim() || x.length > maxLength)) invalid(name)
  return v as string[]
}

function obj(v: unknown, name: string): Args {
  if (!v || typeof v !== 'object' || Array.isArray(v)) invalid(name)
  return v as Args
}

const ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+$/
const MRI = /^\d+:\S{1,290}$/
const REPLIES: readonly EventReply[] = ['accept', 'tentative', 'decline']
const DRAFT_KINDS: readonly PhoneMailDraft['kind'][] = ['new', 'reply', 'replyAll', 'forward']
// Teams nimmt Nachrichten bis etwa 28 KB
const MAX_MESSAGE = 28_000
const MAX_MAIL_TEXT = 200_000
const MAX_RANGE_MS = 400 * 24 * 60 * 60_000

// ---------- HTML ----------

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Text aus der App als HTML, wie das Eingabefeld am Mac es schickt: ein Absatz je Zeile, Adressen als Link
export function messageHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `<p>${escapeHtml(line).replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`) || '&nbsp;'}</p>`)
    .join('')
}

// Signatur aus Outlook für den Entwurf: Inhalt von <body> ohne Skripte und Stile, eingebettete Bilder
// (data:) als Anhänge mit Content-ID wie signatureForSend in der Oberfläche. Das HTML wird hier nirgends
// angezeigt, es geht nur an Exchange, so wie Outlook dieselbe Signatur selbst einsetzt.
export function signatureForSend(sig: OutlookSignature): { html: string; files: (MailFile & { key: string })[] } | undefined {
  let html = sig.html.trim() ? sig.html : escapeHtml(sig.text.trim()).replace(/\r?\n/g, '<br>')
  html = (/<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html)
    .replace(/<(script|style|title)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(link|meta|base)\b[^>]*>/gi, '')
    .trim()
  if (!html) return undefined
  // Dieselbe Signatur gibt dieselben Content-IDs (wie in der Oberfläche)
  let h = 0x811c9dc5
  for (let i = 0; i < html.length; i++) h = Math.imul(h ^ html.charCodeAt(i), 0x01000193)
  const stamp = (h >>> 0).toString(36)
  const files: (MailFile & { key: string })[] = []
  html = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:([\w.+-]+\/[\w.+-]+);base64,([A-Za-z0-9+/=\s]+)\2/gi, (_m, head: string, q: string, type: string, data: string) => {
    const n = files.length + 1
    const contentId = `signatur-${n}-${stamp}@te`
    const ext = type.split('/')[1].split('+')[0].replace(/\W/g, '') || 'png'
    files.push({ key: `sig:${contentId}`, name: `signatur-${n}.${ext}`, contentType: type, data: data.replace(/\s/g, ''), contentId })
    return `${head}${q}cid:${contentId}${q}`
  })
  return { html, files }
}

// ---------- Bilder und Signatur mit den Tokens eines Kontos (PhoneDeps) ----------

// Größere Bilder schickt das Gerät nicht über den Server (höchstens 15 MB Ergebnis, Base64 macht ein Drittel mehr)
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

type ImageAccount = Pick<TeamsAccountCore, 'engine' | 'api'>

async function image(acct: ImageAccount, family: 'mt' | 'ams', url: string): Promise<PhoneBlob | null> {
  const res = await acct.engine.request(family, url, { headers: { accept: 'image/avif,image/webp,image/png,image/*,*/*' } })
  if (res.status === 404) return null
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
  const type = res.headers.get('content-type') ?? 'image/png'
  // Profilbilder ohne Bild liefern manchmal eine Fehlerseite statt 404
  if (!/^image\//i.test(type)) return null
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_IMAGE_BYTES) return null
  const data = new Uint8Array(await res.arrayBuffer())
  if (data.byteLength > MAX_IMAGE_BYTES) return null
  return { type, base64: bytesToBase64(data) }
}

// Profilbild einer Person (PhoneDeps.photo)
export async function teamsPhoto(acct: ImageAccount, mri: string): Promise<PhoneBlob | null> {
  if (!acct.engine.tokens.has('mt')) return null
  return image(acct, 'mt', acct.api.profilePictureUrl(mri, '', 'HR96x96'))
}

// Bild aus einer Teams-Nachricht (PhoneDeps.amsImage). Noch einmal hier, wo die Tokens rausgehen: nur an die
// Bilder-Dienste von Teams.
export async function teamsImage(acct: ImageAccount, url: string): Promise<PhoneBlob | null> {
  if (!isAmsView(url)) return null
  return image(acct, 'ams', url)
}

// Standard-Signatur aus Outlook für neue Mails bzw. Antworten (PhoneDeps.signature)
export function defaultSignature(sigs: MailSignatures | undefined, reply: boolean): OutlookSignature | undefined {
  const name = reply ? sigs?.replyDefault : sigs?.newDefault
  return name ? sigs?.list.find((s: OutlookSignature) => s.name === name) : undefined
}

// ---------- Aufrufe ----------

interface Target {
  local: PhoneLocalAccount
  ms?: PhoneMicrosoft
  ic?: PhoneICloud
}

type Handler<M extends PhoneMethod> = (target: Target, a: Args) => Promise<PhoneResult<M>>

export class PhoneApi {
  private readonly deps: PhoneDeps

  constructor(deps: PhoneDeps) {
    this.deps = deps
  }

  // Ein Aufruf aus der App. account: Konto, für das der Server den Aufruf verteilt hat. Wirft PhoneFailure.
  async run(method: string, account: string | undefined, raw: unknown): Promise<unknown> {
    if (!isPhoneMethod(method)) invalid('method')
    const a = obj(raw ?? {}, 'args')
    if (method === 'accounts') return this.accounts()
    if (account !== undefined && a.account !== undefined && a.account !== account) invalid('account')
    const target = this.target(a.account ?? account)
    try {
      return await (this.handlers[method] as Handler<typeof method>)(target, a)
    } catch (e) {
      if (e instanceof PhoneFailure) throw e
      const status = (e as { status?: unknown }).status
      if (status === 404) fail('not-found', t('Das gibt es nicht mehr.'))
      fail('failed', (e instanceof Error && e.message) || t('Das hat auf dem Gerät nicht geklappt.'))
    }
  }

  accounts(): PhoneAccount[] {
    return this.deps.accounts().flatMap((a): PhoneAccount[] => {
      if (a.kind === 'microsoft') {
        const ms = this.deps.microsoft(a.localId)
        if (!ms) return []
        const i = ms.info()
        return [
          {
            key: a.key,
            kind: 'microsoft',
            label: i.upn ?? i.label,
            displayName: i.displayName,
            tenantName: i.tenantName,
            parentKey: a.parentKey,
            status: i.status,
            unread: i.unread,
            teamsUnread: i.teamsUnread,
            activityUnread: i.activityUnread,
            chats: true,
            // Gastmandanten haben im fremden Mandanten kein Postfach
            mail: !a.parentKey
          }
        ]
      }
      const ic = this.deps.icloud(a.localId)
      if (!ic) return []
      const i = ic.info()
      return [
        {
          key: a.key,
          kind: 'icloud',
          label: i.appleId ?? i.label,
          displayName: i.displayName,
          status: i.status,
          unread: i.unread,
          teamsUnread: 0,
          activityUnread: 0,
          chats: false,
          mail: true
        }
      ]
    })
  }

  private target(key: unknown): Target {
    if (typeof key !== 'string' || !key || key.length > 300) invalid('account')
    const local = this.deps.accounts().find((x) => x.key === key)
    const ms = local?.kind === 'microsoft' ? this.deps.microsoft(local.localId) : undefined
    const ic = local?.kind === 'icloud' ? this.deps.icloud(local.localId) : undefined
    const src = ms ?? ic
    if (!local || !src) fail('account-unavailable', t('Dieses Konto ist auf diesem Gerät nicht verbunden.'))
    if (src.info().status !== 'ready') fail('account-unavailable', t('Dieses Konto ist auf diesem Gerät gerade nicht angemeldet.'))
    return { local, ms, ic }
  }

  private teams(t0: Target): PhoneMicrosoft {
    if (!t0.ms) fail('invalid', t('Das geht mit iCloud-Konten nicht.'))
    return t0.ms
  }

  private mailbox(t0: Target): Mailbox {
    if (t0.local.parentKey) fail('invalid', t('Gastmandanten haben kein Postfach.'))
    return (t0.ms ?? t0.ic) as Mailbox
  }

  private calendarSource(t0: Target): Mailbox {
    return (t0.ms ?? t0.ic) as Mailbox
  }

  // Eingebettete Bilder als data:-Adressen. Fehlen sie, steht die Mail trotzdem da.
  private async inlineImages(box: Mailbox, id: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    try {
      const index = await box.getMailImageIndex(id)
      for (const cid of new Set(Object.values(index))) {
        const e = await box.mailImage(id, cid)
        if (e && /^image\//i.test(e.type)) out[cid] = `data:${e.type};base64,${bytesToBase64(e.data)}`
      }
    } catch (e) {
      this.deps.log.warn('[phone] eingebettete Bilder nicht geladen', (e as Error).name)
    }
    return out
  }

  private readonly handlers: { [M in Exclude<PhoneMethod, 'accounts'>]: Handler<M> } = {
    chats: async (t0) => {
      const s = this.teams(t0).snapshot()
      const names: Record<string, string> = {}
      for (const [mri, p] of Object.entries(s.people)) if (p.displayName) names[mri] = p.displayName
      return { me: s.me, chats: s.chats, teams: s.teams, folders: s.folders, names, syncedAt: s.syncedAt }
    },
    messages: async (t0, a) => this.teams(t0).getMessages(str(a, 'conversationId', 500), optNum(a, 'before')),
    sendMessage: async (t0, a) => {
      const ms = this.teams(t0)
      const conversationId = str(a, 'conversationId', 500)
      const text = str(a, 'text', MAX_MESSAGE)
      const replyToId = optStr(a, 'replyToId', 200)
      const cmid = optStr(a, 'clientMessageId', 32)
      return ms.sendMessage(conversationId, messageHtml(text.trim()), {
        ...(replyToId ? { replyToId } : {}),
        ...(cmid && /^\d+$/.test(cmid) ? { clientMessageId: cmid } : {})
      })
    },
    markRead: async (t0, a) => {
      await this.teams(t0).markRead(str(a, 'conversationId', 500), str(a, 'messageId', 200))
      return null
    },
    setReaction: async (t0, a) => {
      await this.teams(t0).setReaction(str(a, 'conversationId', 500), str(a, 'messageId', 200), str(a, 'key', 100), bool(a, 'on'))
      return null
    },
    activity: async (t0) => this.teams(t0).getActivity(),
    callHistory: async (t0) => this.teams(t0).getCallHistory(),
    // Auch Kontakte nur mit Mailadresse, für Empfänger von Mails. Für Chats nimmt die App die mit MRI.
    searchPeople: async (t0, a) => this.teams(t0).searchPeople(str(a, 'query', 200), true),
    photo: async (t0, a) => {
      this.teams(t0)
      const mri = str(a, 'mri', 300)
      if (!MRI.test(mri)) invalid('mri')
      return this.deps.photo(t0.local.localId, mri)
    },
    image: async (t0, a) => {
      this.teams(t0)
      const url = str(a, 'url', 4000)
      // Tokens gehen nur an die Bilder-Dienste von Teams, wie beim MCP-Werkzeug read_file
      if (!isAmsView(url)) fail('invalid', t('Abrufbar sind nur Bilder aus Teams-Nachrichten.'))
      return this.deps.amsImage(t0.local.localId, url)
    },
    calendars: async (t0) => this.calendarSource(t0).getCalendars(),
    calendar: async (t0, a) => {
      const start = num(a, 'start')
      const end = num(a, 'end')
      if (end <= start || end - start > MAX_RANGE_MS) invalid('end')
      const ids = a.calendarIds === undefined || a.calendarIds === null ? undefined : list(a, 'calendarIds', 50, 1000)
      return this.calendarSource(t0).getCalendar(start, end, ids)
    },
    respondToEvent: async (t0, a) => {
      const ms = this.teams(t0)
      const eventId = str(a, 'eventId', 1000)
      const r = obj(a.response, 'response')
      const reply = r.reply as EventReply
      if (!REPLIES.includes(reply)) invalid('response.reply')
      const comment = optStr(r, 'comment', 10_000)
      const response: EventResponse = { reply, sendResponse: bool(r, 'sendResponse'), ...(comment ? { comment } : {}) }
      await ms.respondToEvent(eventId, response)
      return null
    },
    mailFolders: async (t0) => this.mailbox(t0).getMailFolders(),
    mailList: async (t0, a) => {
      const page = await this.mailbox(t0).listMail(str(a, 'folderId', 1000), optStr(a, 'next', 4000))
      return { ...page, items: page.items.map((m) => ({ ...m, accountId: t0.local.key })) }
    },
    mail: async (t0, a): Promise<MailMessage> => {
      const box = this.mailbox(t0)
      const id = str(a, 'messageId', 1000)
      const m = await box.getMail(id)
      const inlineImages = m.bodyType === 'html' && /cid:/i.test(m.body) ? await this.inlineImages(box, id) : {}
      return { ...m, accountId: t0.local.key, inlineImages }
    },
    setMailRead: async (t0, a) => {
      await this.mailbox(t0).setMailRead(str(a, 'messageId', 1000), bool(a, 'isRead'))
      return null
    },
    setMailFlag: async (t0, a) => {
      await this.mailbox(t0).setMailFlag(str(a, 'messageId', 1000), bool(a, 'flagged'))
      return null
    },
    archiveMail: async (t0, a) => {
      await this.mailbox(t0).archiveMail(str(a, 'messageId', 1000))
      return null
    },
    deleteMail: async (t0, a) => {
      await this.mailbox(t0).deleteMail(str(a, 'messageId', 1000))
      return null
    },
    sendMail: async (t0, a) => {
      this.mailbox(t0)
      if (!t0.ms) fail('invalid', t('Mit iCloud-Konten kann die App bisher keine Mails senden.'))
      const d = obj(a.draft, 'draft')
      const kind = d.kind as PhoneMailDraft['kind']
      if (!DRAFT_KINDS.includes(kind)) invalid('draft.kind')
      const source = kind === 'new' ? undefined : str(d, 'source', 1000)
      const to = list(d, 'to', 100, 320)
      const cc = d.cc === undefined ? [] : list(d, 'cc', 100, 320)
      // Auch bei Antworten: Der Entwurf bekommt genau diese Empfänger (draftPatch)
      if (!to.length) invalid('draft.to')
      if ([...to, ...cc].some((x) => !ADDRESS.test(x.trim()))) invalid('draft.to')
      const subject = kind === 'new' ? (typeof d.subject === 'string' ? d.subject.slice(0, 1000) : '') : undefined
      const text = typeof d.text === 'string' && d.text.length <= MAX_MAIL_TEXT ? d.text : invalid('draft.text')
      const sig = await this.deps.signature(t0.local.localId, kind !== 'new')
      const sent = sig ? signatureForSend(sig) : undefined
      const saved = await t0.ms.saveMailDraft({
        kind: kind as 'new' | MailReplyKind,
        ...(source ? { source } : {}),
        to: to.map((x) => x.trim()),
        cc: cc.map((x) => x.trim()),
        ...(subject !== undefined ? { subject } : {}),
        body: { text, ...(sent ? { signature: sent.html } : {}) },
        add: sent?.files ?? [],
        remove: []
      })
      // Der Entwurf bleibt dann unter „Entwürfe“
      if (saved.error) fail('failed', saved.error)
      await t0.ms.sendMailDraft(saved.id)
      return null
    }
  }
}
