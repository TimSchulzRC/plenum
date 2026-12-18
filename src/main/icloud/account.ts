// iCloud-Konto: Kalender über CalDAV, Mail über IMAP, angemeldet mit Apple-ID und app-spezifischem
// Passwort. Läuft neben den Microsoft-Konten und liefert der Mail- und Kalenderansicht dieselben Typen.
// Senden, Chats und Anrufe gibt es hier nicht.
import { EventEmitter } from 'node:events'
import { ImapFlow, type FetchMessageObject } from 'imapflow'
import PostalMime from 'postal-mime'
import type { Email } from 'postal-mime'
import { randomUUID } from 'node:crypto'
import type { AccountInfo, AccountStatus, CalendarEvent, CalendarInfo, EventAttendees, MailFolder, MailMessage, MailPage, MailSummary, MailThread, NewCalendarEvent } from '@shared/types'
import { imapCriteria, parseMailSearch } from '@shared/mail-search'
import { msg, t } from '@shared/i18n'
import { AuthError, CalDav, DavError, type DavObject, type Fetch } from './caldav'
import { newEventIcs } from './ics'
import { contentIdOf, folderPath, mapFolder, mapMessage, mapSummary, messageId, parseMessageId, previewPart, previewText, specialPaths } from './imap-map'
import { sortFolders } from '../engine/mail'
import { Limiter, type ImageEntry } from '../engine/mail-images'

export interface ICloudRecord {
  id: string
  appleId: string
  // Name aus iCloud (CalDAV), sonst die Apple-ID
  displayName?: string
  // iCloud-Mailadresse, falls die Apple-ID keine ist
  address?: string
  // Benutzername, mit dem IMAP die Anmeldung angenommen hat
  mailUser?: string
  createdAt: number
}

export interface ICloudServers {
  imap: { host: string; port: number; secure: boolean; rejectUnauthorized?: boolean }
  caldav?: string
  fetch: Fetch
}

export const ICLOUD_IMAP = { host: 'imap.mail.me.com', port: 993, secure: true }

const PAGE = 40
// Bytes vom Anfang des Textteils für die Vorschau in der Liste
const PREVIEW_BYTES = 2048
const RETRY_MS = 60_000
const AUTH_TEXT = msg('Apple-ID oder app-spezifisches Passwort abgelehnt. Leg unter account.apple.com ein neues app-spezifisches Passwort an.')

const isAuth = (e: unknown) => e instanceof AuthError || !!(e as { authenticationFailed?: boolean })?.authenticationFailed

export class ICloudAccount extends EventEmitter<{ changed: []; 'record-updated': [] }> {
  status: AccountStatus = 'starting'
  statusDetail?: string
  private readonly caldav: CalDav
  private client?: ImapFlow
  private connecting?: Promise<ImapFlow>
  private readonly limit = new Limiter(1)
  private folders?: { at: number; list: Promise<MailFolder[]> }
  private paths = new Map<string, string>()
  private mails = new Map<string, Promise<Email>>()
  private details = new Map<string, EventAttendees>()
  // Datei je Termin auf dem Server, zum Verschieben
  private objects = new Map<string, DavObject>()
  private retryTimer?: NodeJS.Timeout
  private stopped = false

  record: ICloudRecord
  readonly password: string
  private readonly servers: ICloudServers

  constructor(record: ICloudRecord, password: string, servers: ICloudServers) {
    super()
    this.record = record
    this.password = password
    this.servers = servers
    this.caldav = new CalDav({ user: record.appleId, password, fetch: servers.fetch, base: servers.caldav })
  }

  get id(): string {
    return this.record.id
  }

  info(): AccountInfo {
    const r = this.record
    return {
      id: r.id,
      kind: 'icloud',
      appleId: r.appleId,
      label: r.displayName || r.appleId,
      displayName: r.displayName,
      upn: r.address || r.appleId,
      tenantName: 'iCloud',
      status: this.status,
      statusDetail: this.statusDetail,
      needsPassword: !this.password || undefined,
      unread: 0,
      teamsUnread: 0,
      activityUnread: 0
    }
  }

  private setStatus(status: AccountStatus, detail?: string): void {
    if (this.status === status && this.statusDetail === detail) return
    this.status = status
    this.statusDetail = detail
    this.emit('changed')
  }

  start(): void {
    this.stopped = false
    void this.connect()
  }

  reconnect(): void {
    this.closeImap()
    this.folders = undefined
    void this.connect()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearTimeout(this.retryTimer)
    this.closeImap()
  }

  private async connect(): Promise<void> {
    clearTimeout(this.retryTimer)
    // Vom Plenum-Konto auf dieses Gerät gekommen: Das Passwort bleibt auf jedem Gerät, also erst eingeben
    if (!this.password) return this.setStatus('login-required', t('Gib auf diesem Gerät das app-spezifische Passwort ein.'))
    this.setStatus('connecting')
    try {
      await this.verify()
      if (!this.stopped) this.setStatus('ready')
    } catch (e) {
      if (this.stopped) return
      this.failed(e)
    }
  }

  // Fehler aus einer Abfrage: abgelehnte Anmeldung braucht ein neues Passwort, alles andere versucht es später wieder
  private failed(e: unknown): void {
    if (isAuth(e)) return this.setStatus('login-required', t(AUTH_TEXT))
    this.setStatus('error', t('iCloud nicht erreichbar.'))
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.connect(), RETRY_MS)
  }

  // Kalender und Mail einmal anmelden. Wirft AuthError (oder einen IMAP-Fehler mit authenticationFailed),
  // wenn iCloud Apple-ID oder Passwort ablehnt.
  async verify(): Promise<void> {
    const p = await this.caldav.principal()
    const address = p.addresses.find((a) => /@(icloud|me|mac)\.com$/i.test(a)) ?? p.addresses[0]
    const changed = (p.displayName && p.displayName !== this.record.displayName) || (address && address !== this.record.address)
    if (changed) {
      this.record = { ...this.record, displayName: p.displayName || this.record.displayName, address: address || this.record.address }
      this.emit('record-updated')
    }
    await this.imap()
  }

  // ---------- IMAP ----------

  private closeImap(): void {
    const c = this.client
    this.client = undefined
    if (c) void c.logout().catch(() => c.close())
  }

  // IMAP will den Namen der iCloud-Adresse (vor dem @) oder die ganze Adresse. Ist die Apple-ID keine
  // iCloud-Adresse, klappt sie dort nicht. Die App probiert der Reihe nach und merkt sich, was ging.
  private userCandidates(): string[] {
    const r = this.record
    const list = [r.mailUser, r.appleId, r.address, r.address?.split('@')[0]].filter((u): u is string => !!u)
    return [...new Set(list)]
  }

  private imap(): Promise<ImapFlow> {
    if (this.client?.usable) return Promise.resolve(this.client)
    this.connecting ??= (async () => {
      let lastError: unknown
      for (const user of this.userCandidates()) {
        const c = new ImapFlow({
          host: this.servers.imap.host,
          port: this.servers.imap.port,
          secure: this.servers.imap.secure,
          auth: { user, pass: this.password },
          logger: false,
          disableAutoIdle: true,
          tls: this.servers.imap.rejectUnauthorized === false ? { rejectUnauthorized: false } : undefined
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
          if (this.client === c) this.client = undefined
        })
        this.client = c
        if (this.record.mailUser !== user) {
          this.record = { ...this.record, mailUser: user }
          this.emit('record-updated')
        }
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
    const folders = await this.getMailFolders()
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

  // IMAP-Mails tragen keine Verlaufs-ID, die Liste klappt bei iCloud nichts auf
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

  async archiveMail(id: string): Promise<void> {
    const archive = await this.special('\\Archive')
    if (!archive) throw new Error(t('Das Postfach hat keinen Archivordner'))
    await this.move(id, archive)
  }

  async moveMail(id: string, folderId: string): Promise<void> {
    await this.move(id, folderPath(folderId))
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

  // ---------- Kalender ----------

  async getCalendars(): Promise<CalendarInfo[]> {
    try {
      return (await this.caldav.calendars()).map((c) => ({
        id: c.href,
        name: c.name || t('Kalender'),
        color: c.color,
        ...(c.isDefault ? { isDefault: true } : {}),
        ...(c.readOnly ? { readOnly: true } : {})
      }))
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw e
    }
  }

  async getCalendar(start: number, end: number, calendarIds?: string[]): Promise<CalendarEvent[]> {
    try {
      const list = await this.caldav.events(start, end, calendarIds)
      for (const e of list) {
        this.details.set(e.event.id, e.details)
        if (e.object) this.objects.set(e.event.id, e.object)
      }
      for (const m of [this.details, this.objects]) while (m.size > 2000) m.delete(m.keys().next().value as string)
      return list.map((e) => e.event).sort((a, b) => a.start - b.start)
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw e
    }
  }

  async getEventAttendees(eventId: string): Promise<EventAttendees> {
    return this.details.get(eventId) ?? { attendees: [] }
  }

  // Neuer Termin im gewählten Kalender, sonst im Standardkalender. Einladungen und Teams-Besprechungen
  // gibt es nur in Microsoft-Konten.
  async createEvent(ev: NewCalendarEvent): Promise<void> {
    if (!ev.subject.trim()) throw new Error(t('Titel fehlt'))
    if (!(ev.end > ev.start)) throw new Error(t('Das Ende muss nach dem Beginn liegen'))
    if (ev.attendees.length || ev.teamsMeeting) throw new Error(t('iCloud-Termine verschickt die App ohne Einladungen und ohne Teams-Besprechung.'))
    const calendar = await this.writableCalendar(ev.calendarId)
    const uid = randomUUID().toUpperCase()
    try {
      await this.caldav.create(calendar, uid, newEventIcs(ev, uid))
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      throw this.writeError(e, t('Termin nicht angelegt'))
    }
  }

  // Termin in einen anderen Kalender desselben Kontos. Bei einer Serie wandern alle Termine mit.
  async moveEvent(eventId: string, calendarId: string): Promise<void> {
    const obj = this.objects.get(eventId)
    if (!obj) throw new Error(t('Termin nicht gefunden. Lade den Kalender neu und versuche es noch einmal.'))
    const calendar = await this.writableCalendar(calendarId)
    try {
      await this.caldav.move(obj, calendar)
      this.objects.delete(eventId)
    } catch (e) {
      if (isAuth(e)) this.failed(e)
      if (e instanceof DavError && e.status === 412) throw new Error(t('Der Termin wurde inzwischen geändert. Lade den Kalender neu und versuche es noch einmal.'))
      throw this.writeError(e, t('Termin nicht verschoben'))
    }
  }

  private async writableCalendar(id?: string): Promise<string> {
    const list = await this.caldav.calendars()
    const cal = id ? list.find((c) => c.href === id) : list.find((c) => c.isDefault)
    if (!cal) throw new Error(t('Kalender nicht gefunden'))
    if (cal.readOnly) throw new Error(t('In diesen Kalender kann die App keine Termine schreiben'))
    return cal.href
  }

  private writeError(e: unknown, what: string): Error {
    if (e instanceof DavError) return new Error(`${what} (iCloud ${e.status})`)
    return e instanceof Error ? e : new Error(what)
  }
}
