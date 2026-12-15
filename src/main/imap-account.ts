// Postfach über IMAP für Konten ohne Teams (iCloud, Google). Liefert der Mail-Ansicht dieselben Typen wie
// ein Microsoft-Konto. Die Unterklasse sagt, wie die Anmeldung geht (Passwort oder OAuth-Token), und
// bringt den Kalender mit. Senden, Chats und Anrufe gibt es hier nicht.
import { EventEmitter } from 'node:events'
import { ImapFlow, type FetchMessageObject } from 'imapflow'
import PostalMime from 'postal-mime'
import type { Email } from 'postal-mime'
import type { AccountInfo, AccountStatus, MailFolder, MailMessage, MailPage, MailSummary, MailThread } from '@shared/types'
import { imapCriteria, parseMailSearch } from '@shared/mail-search'
import { t } from '@shared/i18n'
import { AuthError } from './icloud/caldav'
import { contentIdOf, folderPath, mapFolder, mapMessage, mapSummary, messageId, parseMessageId, previewPart, previewText, specialPaths } from './icloud/imap-map'
import { sortFolders } from './engine/mail'
import { Limiter, type ImageEntry } from './engine/mail-images'

export interface ImapServer {
  host: string
  port: number
  secure: boolean
  rejectUnauthorized?: boolean
}

// Eine Anmeldung am IMAP-Server: Passwort oder OAuth-Zugriffstoken (XOAUTH2)
export type ImapLogin = { user: string; pass: string } | { user: string; accessToken: string }

const PAGE = 40
// Bytes vom Anfang des Textteils für die Vorschau in der Liste
const PREVIEW_BYTES = 2048

export const isAuth = (e: unknown): boolean => e instanceof AuthError || !!(e as { authenticationFailed?: boolean })?.authenticationFailed

export abstract class ImapAccount extends EventEmitter<{ changed: []; 'record-updated': [] }> {
  status: AccountStatus = 'starting'
  statusDetail?: string
  private imapClient?: ImapFlow
  private connecting?: Promise<ImapFlow>
  private readonly limit = new Limiter(1)
  private folders?: { at: number; list: Promise<MailFolder[]> }
  private paths = new Map<string, string>()
  private mails = new Map<string, Promise<Email>>()

  protected constructor(private readonly imapServer: ImapServer) {
    super()
  }

  abstract get id(): string
  abstract info(): AccountInfo
  abstract start(): void
  abstract reconnect(): void
  abstract stop(): Promise<void>

  // Anmeldungen, die der Reihe nach probiert werden, bis der Server eine annimmt
  protected abstract imapLogins(): Promise<ImapLogin[]>
  // Diese Anmeldung hat geklappt (zum Merken für das nächste Mal)
  protected imapLoggedIn(_user: string): void {}
  // Eine Abfrage scheiterte an der Anmeldung
  protected abstract failed(e: unknown): void

  protected setStatus(status: AccountStatus, detail?: string): void {
    if (this.status === status && this.statusDetail === detail) return
    this.status = status
    this.statusDetail = detail
    this.emit('changed')
  }

  protected closeImap(): void {
    const c = this.imapClient
    this.imapClient = undefined
    this.folders = undefined
    if (c) void c.logout().catch(() => c.close())
  }

  protected imap(): Promise<ImapFlow> {
    if (this.imapClient?.usable) return Promise.resolve(this.imapClient)
    this.connecting ??= (async () => {
      let lastError: unknown
      for (const login of await this.imapLogins()) {
        const s = this.imapServer
        const c = new ImapFlow({
          host: s.host,
          port: s.port,
          secure: s.secure,
          auth: login,
          logger: false,
          disableAutoIdle: true,
          tls: s.rejectUnauthorized === false ? { rejectUnauthorized: false } : undefined
        })
        c.on('error', () => undefined)
        try {
          await c.connect()
        } catch (e) {
          lastError = e
          if (isAuth(e)) continue
          throw e
        }
        c.on('close', () => {
          if (this.imapClient === c) this.imapClient = undefined
        })
        this.imapClient = c
        this.imapLoggedIn(login.user)
        return c
      }
      throw lastError ?? new AuthError('IMAP')
    })().finally(() => {
      this.connecting = undefined
    })
    return this.connecting
  }

  // Eine Abfrage in einem Ordner. high: geöffnet, background (false): vorgeladen, wartet dahinter.
  private box<T>(path: string, fn: (c: ImapFlow) => Promise<T>, high = true): Promise<T> {
    return this.limit.run(async () => {
      try {
        const c = await this.imap()
        const lock = await c.getMailboxLock(path)
        try {
          return await fn(c)
        } finally {
          lock.release()
        }
      } catch (e) {
        if (isAuth(e)) this.failed(e)
        throw e
      }
    }, high)
  }

  private async withClient<T>(fn: (c: ImapFlow) => Promise<T>, high = true): Promise<T> {
    return this.limit.run(async () => {
      try {
        return await fn(await this.imap())
      } catch (e) {
        if (isAuth(e)) this.failed(e)
        throw e
      }
    }, high)
  }

  getMailFolders(background = false): Promise<MailFolder[]> {
    const f = this.folders
    if (f && Date.now() - f.at < 5_000) return f.list
    const list = this.withClient(async (c) => {
      const raw = await c.list({ statusQuery: { messages: true, unseen: true } })
      this.paths = specialPaths(raw)
      return sortFolders(raw.map(mapFolder).filter((x): x is MailFolder => !!x))
    }, !background)
    this.folders = { at: Date.now(), list }
    list.catch(() => {
      if (this.folders?.list === list) this.folders = undefined
    })
    return list
  }

  async getMailUnread(): Promise<number | null> {
    if (this.status !== 'ready') return null
    const s = await this.withClient((c) => c.status('INBOX', { unseen: true }), false)
    return s ? (s.unseen ?? 0) : null
  }

  // Neueste zuerst, je Seite PAGE Mails. next ist die kleinste UID der letzten Seite.
  listMail(folderId: string, next?: string, background = false): Promise<MailPage> {
    const path = folderPath(folderId)
    return this.box(
      path,
      async (c) => {
        const all = (await c.search({ all: true }, { uid: true })) || []
        const before = next ? Number(next) : Infinity
        const uids = all.filter((u) => u < before).sort((a, b) => a - b).slice(-PAGE)
        if (!uids.length) return { items: [] }
        const msgs = await c.fetchAll(uids, { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true, headers: ['subject'] }, { uid: true })
        const previews = await this.previews(c, msgs)
        const items = msgs.map((m) => mapSummary(m, this.id, path, previews.get(m.uid))).sort((a, b) => b.received - a.received)
        return { items, next: uids[0] > Math.min(...all) ? String(uids[0]) : undefined }
      },
      !background
    )
  }

  // Ordner für die Suche. Hat das Postfach einen Ordner mit allen Mails (Gmail: „Alle Nachrichten“), nur
  // den: In Gmail ist jedes Label ein Ordner, dieselbe Mail stünde sonst mehrfach in den Treffern.
  private async searchFolders(): Promise<MailFolder[]> {
    const folders = await this.getMailFolders()
    const all = this.paths.get('\\All')
    const only = all ? folders.filter((f) => folderPath(f.id) === all) : []
    return only.length ? only : folders
  }

  // Suche über alle Ordner: jede Bedingung als eigene IMAP-Suche, Treffer sind die Schnittmenge. next ist
  // die Zahl schon gelieferter Treffer; je Ordner werden nur die neuesten next + top ganz geladen. Ein Ordner,
  // den der Server nicht durchsuchen kann, fällt weg (auch aus der Trefferzahl), solange ein anderer klappt.
  async searchMail(query: string, next?: string, top = 25): Promise<MailPage> {
    const terms = parseMailSearch(query)
    if (!terms.length) return { items: [] }
    const skip = Math.max(0, Number(next) || 0)
    const want = skip + top
    // Neueste zuerst, bei gleicher Zeit nach ID: dieselbe Reihenfolge je Ordner und über alle
    const order = (a: { received: number; id: string }, b: { received: number; id: string }) => b.received - a.received || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    let total = 0
    const folders = await this.searchFolders()
    const items: MailSummary[] = []
    let failed: unknown
    let searched = 0
    for (const f of folders) {
      const path = folderPath(f.id)
      try {
        const found = await this.box(path, async (c) => {
          let uids: number[] | undefined
          for (const term of terms) {
            const hit = new Set((await c.search(imapCriteria(term) as Parameters<ImapFlow['search']>[0], { uid: true })) || [])
            uids = (uids ?? [...hit]).filter((u) => hit.has(u))
            if (!uids.length) return { count: 0, items: [] }
          }
          const all = uids ?? []
          if (!all.length) return { count: 0, items: [] }
          const dated = await c.fetchAll(all, { uid: true, internalDate: true }, { uid: true })
          const pick = dated
            .map((m) => ({ uid: m.uid, id: messageId(path, m.uid), received: m.internalDate ? new Date(m.internalDate).getTime() || 0 : 0 }))
            .sort(order)
            .slice(0, want)
            .map((x) => x.uid)
          const msgs = await c.fetchAll(pick, { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true, headers: ['subject'] }, { uid: true })
          const previews = await this.previews(c, msgs)
          return { count: all.length, items: msgs.map((m) => ({ ...mapSummary(m, this.id, path, previews.get(m.uid)), folderId: f.id })) }
        })
        items.push(...found.items)
        total += found.count
        searched++
      } catch (e) {
        if (isAuth(e)) throw e
        failed ??= e
      }
    }
    if (!searched && failed) throw failed
    return { items: items.sort(order).slice(skip, want), next: total > want ? String(want) : undefined }
  }

  // Vorschautexte: der Anfang des ersten Textteils, gebündelt je Teilnummer
  private async previews(c: ImapFlow, msgs: FetchMessageObject[]): Promise<Map<number, string>> {
    const out = new Map<number, string>()
    const groups = new Map<string, { uid: number; part: NonNullable<ReturnType<typeof previewPart>> }[]>()
    for (const m of msgs) {
      const part = previewPart(m.bodyStructure)
      if (!part) continue
      groups.set(part.part, [...(groups.get(part.part) ?? []), { uid: m.uid, part }])
    }
    for (const [key, list] of groups) {
      try {
        const got = await c.fetchAll(
          list.map((x) => x.uid),
          { uid: true, bodyParts: [{ key, maxLength: PREVIEW_BYTES }] },
          { uid: true }
        )
        for (const g of got) {
          const raw = g.bodyParts ? [...g.bodyParts.values()][0] : undefined
          const p = list.find((x) => x.uid === g.uid)?.part
          if (raw && p) out.set(g.uid, previewText(raw, g.binaryParts?.size ? { ...p, encoding: 'binary' } : p))
        }
      } catch {
        // Ohne Vorschau geht die Liste auch
      }
    }
    return out
  }

  // Ganze Mail laden und zerlegen. Bleibt im Speicher für Anhänge und eingebettete Bilder.
  private load(id: string, high: boolean): Promise<Email> {
    const hit = this.mails.get(id)
    if (hit) {
      this.mails.delete(id)
      this.mails.set(id, hit)
      return hit
    }
    const { path, uid } = parseMessageId(id)
    const p = this.box(
      path,
      async (c) => {
        const m = await c.fetchOne(String(uid), { uid: true, source: true }, { uid: true })
        if (!m || !m.source) throw new Error(t('Mail nicht gefunden'))
        return PostalMime.parse(m.source, { attachmentEncoding: 'arraybuffer' })
      },
      high
    )
    this.mails.set(id, p)
    p.catch(() => this.mails.delete(id))
    while (this.mails.size > 30) this.mails.delete(this.mails.keys().next().value as string)
    return p
  }

  async getMail(id: string, background = false): Promise<MailMessage> {
    const { path, uid } = parseMessageId(id)
    const [email, head] = await Promise.all([
      this.load(id, !background),
      this.box(path, (c) => c.fetchOne(String(uid), { uid: true, flags: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true }), !background)
    ])
    if (!head) throw new Error(t('Mail nicht gefunden'))
    return mapMessage(email, mapSummary(head, this.id, path))
  }

  async getMailAttachment(id: string, attachmentId: string): Promise<{ name: string; contentType?: string; data: Uint8Array }> {
    const email = await this.load(id, true)
    const a = email.attachments[Number(attachmentId)]
    if (!a) throw new Error(t('Anhang nicht gefunden'))
    const data = typeof a.content === 'string' ? Buffer.from(a.content, a.encoding === 'base64' ? 'base64' : 'utf8') : new Uint8Array(a.content as ArrayBuffer)
    return { name: a.filename || t('Anhang'), contentType: a.mimeType || undefined, data }
  }

  // Eingebettetes Bild für tmimg://mailcid
  async mailImage(id: string, cid: string): Promise<ImageEntry | undefined> {
    const email = await this.load(id, true)
    const a = email.attachments.find((x) => contentIdOf(x.contentId) === cid)
    if (!a || typeof a.content === 'string') return undefined
    return { cid, type: a.mimeType, data: new Uint8Array(a.content as ArrayBuffer) }
  }

  async getMailImageIndex(id: string): Promise<Record<string, string>> {
    const email = await this.load(id, true)
    const out: Record<string, string> = {}
    email.attachments.forEach((a, i) => {
      const cid = contentIdOf(a.contentId)
      if (cid && /^image\//i.test(a.mimeType)) out[String(i)] = cid
    })
    return out
  }

  prefetchMailImages(id: string): void {
    void this.load(id, false).catch(() => undefined)
  }

  // Die Chat-Ansicht hängt hier nur die Anhänge der geöffneten Mail an, ohne eigene Antworten aus dem Verlauf
  async getMailThread(): Promise<MailThread> {
    return { files: [], replies: [], others: [] }
  }

  // IMAP-Mails tragen keine Verlaufs-ID, die Liste klappt hier nichts auf
  async getMailConversation(): Promise<MailSummary[]> {
    return []
  }

  async setMailRead(id: string, isRead: boolean): Promise<void> {
    await this.flag(id, '\\Seen', isRead)
  }

  async setMailFlag(id: string, flagged: boolean): Promise<void> {
    await this.flag(id, '\\Flagged', flagged)
  }

  private async flag(id: string, flag: string, on: boolean): Promise<void> {
    const { path, uid } = parseMessageId(id)
    const ok = await this.box(path, (c) => (on ? c.messageFlagsAdd(String(uid), [flag], { uid: true }) : c.messageFlagsRemove(String(uid), [flag], { uid: true })))
    if (!ok) throw new Error(t('Mail nicht geändert'))
    this.folders = undefined
  }

  async deleteMail(id: string): Promise<void> {
    const { path } = parseMessageId(id)
    // Endgültig löschen nur im Papierkorb selbst, sonst dorthin verschieben
    const trash = await this.special('\\Trash')
    if (!trash) throw new Error(t('Das Postfach hat keinen Papierkorb'))
    if (trash === path) return this.remove(id)
    await this.move(id, trash)
  }

  // Archivieren: in den Archivordner. Gmail hat keinen, dort heißt Archivieren „raus aus dem Posteingang“,
  // also nach „Alle Nachrichten“ verschieben (Gmail nimmt dabei nur das Label Posteingang weg).
  async archiveMail(id: string): Promise<void> {
    const archive = (await this.special('\\Archive')) ?? this.paths.get('\\All')
    if (!archive) throw new Error(t('Das Postfach hat keinen Archivordner'))
    const { path, uid } = parseMessageId(id)
    if (archive !== path) return this.move(id, archive)
    // Gmail-Suchtreffer liegen schon in „Alle Nachrichten“: dort nur das Label Posteingang abnehmen
    if (this.paths.has('\\Archive')) return
    await this.box(path, (c) => c.messageFlagsRemove(String(uid), ['\\Inbox'], { uid: true, useLabels: true }))
    this.folders = undefined
  }

  private async special(use: string): Promise<string | undefined> {
    if (!this.paths.size) await this.getMailFolders()
    return this.paths.get(use)
  }

  private async move(id: string, to: string): Promise<void> {
    const { path, uid } = parseMessageId(id)
    const ok = await this.box(path, (c) => c.messageMove(String(uid), to, { uid: true }))
    if (!ok) throw new Error(t('Mail nicht verschoben'))
    this.mails.delete(id)
    this.folders = undefined
  }

  private async remove(id: string): Promise<void> {
    const { path, uid } = parseMessageId(id)
    const ok = await this.box(path, (c) => c.messageDelete(String(uid), { uid: true }))
    if (!ok) throw new Error(t('Mail nicht gelöscht'))
    this.mails.delete(id)
    this.folders = undefined
  }
}
