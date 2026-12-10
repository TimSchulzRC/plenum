// Letzte Mails, Chats und Termine mit einer Person aus allen Konten, für die Personen- und Firmenseite und
// das berechnete Feld „Letzter Kontakt“. Liest nur. Ohne Electron, damit `pnpm test` es mit Testkonten prüft.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { asMicrosoft, type Item, type LastContact, type PersonActivity } from '@shared/items/model'
import { personEmails } from '@shared/items/values'
import { F } from '@shared/items/system'
import { personMailSearch } from '@shared/mail-search'
import type { McpAccount } from '../mcp/tools'

const DAY = 86_400_000
// Termine so weit zurück und voraus
const PAST = 60 * DAY
const AHEAD = 30 * DAY
// Große Runden zählen nicht als Kontakt mit einer Person
const MAX_ATTENDEES = 12
// Wie lange ein Letzter Kontakt als aktuell gilt
const FRESH = 6 * 60 * 60_000
// Höchstens so viele Personen je Durchlauf nachsehen
const PER_RUN = 25
// Auf der Firmenseite die Mails von so vielen ihrer Personen suchen, die mit dem jüngsten Kontakt zuerst,
// je 4 gleichzeitig. Chats und Termine kommen von allen, sie liegen schon vor.
const PER_COMPANY = 25
const PARALLEL = 4

export interface ContactDeps {
  accounts(): McpAccount[]
  // Datei für den Zwischenspeicher (Letzter Kontakt je Person)
  file?: string
  now?(): number
  // Etwas hat sich geändert: Personen-ID → neuer Stand
  emit?(changed: Record<string, LastContact>): void
  log?(msg: string): void
  // false, sobald das Experiment aus ist: Ein laufender Abgleich hört auf
  active?(): boolean
}

interface Calendars {
  at: number
  events: Map<string, Awaited<ReturnType<McpAccount['calendar']>>>
}

export class PersonContacts {
  private cache = new Map<string, LastContact>()
  private running?: Promise<void>
  private calendars?: Calendars
  private readonly d: ContactDeps

  constructor(d: ContactDeps) {
    this.d = d
    if (d.file && existsSync(d.file)) {
      try {
        const data = JSON.parse(readFileSync(d.file, 'utf8')) as Record<string, LastContact>
        for (const [id, c] of Object.entries(data)) if (c && typeof c.at === 'number') this.cache.set(id, c)
      } catch {
        // Zwischenspeicher, der nächste Durchlauf füllt ihn neu
      }
    }
  }

  private now(): number {
    return this.d.now?.() ?? Date.now()
  }

  get(personId: string): LastContact | undefined {
    return this.cache.get(personId)
  }

  all(): Record<string, LastContact> {
    return Object.fromEntries(this.cache)
  }

  // Kalender aller Konten, für einen Durchlauf über viele Personen nur einmal geholt
  private async calendarsFor(accounts: McpAccount[]): Promise<Calendars['events']> {
    const now = this.now()
    if (this.calendars && now - this.calendars.at < 10 * 60_000) return this.calendars.events
    const events = new Map<string, Awaited<ReturnType<McpAccount['calendar']>>>()
    await Promise.all(
      accounts.map(async (a) => {
        try {
          events.set(a.id, await a.calendar(now - PAST, now + AHEAD))
        } catch (e) {
          this.d.log?.(`[items] Kalender ${a.id} nicht lesbar: ${(e as Error).message}`)
        }
      })
    )
    this.calendars = { at: now, events }
    return events
  }

  // mail false: nur Chats und Kalender, beides liegt schon vor. Ohne Mails ist der Letzte Kontakt
  // unvollständig und wird nicht gemerkt.
  async activity(person: Item, opts: { mail?: boolean } = {}): Promise<PersonActivity> {
    const withMail = opts.mail !== false
    const now = this.now()
    const emails = personEmails(person)
    const ms = asMicrosoft(person.values[F.microsoft])
    const out: PersonActivity = { mails: [], chats: [], events: [] }
    const errors: string[] = []
    const accounts = this.d.accounts()
    const calendars = await this.calendarsFor(accounts)
    // Experiment inzwischen aus: keine Mailabfragen mehr starten, nichts merken
    const off = () => this.d.active?.() === false
    if (off()) return out
    const small = new Set<string>()
    await Promise.all(
      accounts.map(async (a) => {
        const info = a.info()
        const label = info.upn || info.displayName || a.id
        if (info.status !== 'ready') {
          errors.push(`${label}: nicht verbunden`)
          return
        }
        // Mails, in denen die Person Absender oder Empfänger ist
        if (withMail && emails.length && a.hasMail()) {
          try {
            for (const email of emails.slice(0, 3)) {
              if (off()) break
              const res = await a.mailQuery({ search: personMailSearch(email), top: 8 })
              for (const m of res.items) {
                if (out.mails.some((x) => x.id === m.id)) continue
                out.mails.push({ accountId: a.id, id: m.id, subject: m.subject, from: m.from?.name || m.from?.address, at: m.received, preview: m.preview?.slice(0, 160) })
              }
            }
          } catch (e) {
            errors.push(`${label}: ${(e as Error).message}`)
          }
        }
        // Chats mit der Person: über die MRI aus dem Microsoft-Link oder aus Plenums Personen
        const mris = new Set<string>()
        if (ms?.mri) mris.add(ms.mri)
        for (const email of emails) {
          const mri = a.findPerson?.(email)?.mri
          if (mri) mris.add(mri)
        }
        if (mris.size) {
          for (const c of a.chats()) {
            if (c.kind === 'channel' || c.kind === 'system' || c.kind === 'self' || c.hidden) continue
            if (!c.members.some((m) => mris.has(m))) continue
            out.chats.push({ accountId: a.id, conversationId: c.id, title: c.title, at: c.lastActivity, kind: c.kind, last: c.lastMessage?.text?.slice(0, 160) })
          }
        }
        // Termine, zu denen die Person eingeladen ist oder die sie organisiert
        for (const ev of calendars.get(a.id) ?? []) {
          if (ev.isCancelled) continue
          const att = (ev.attendees ?? []).map((x) => x.email?.toLowerCase()).filter(Boolean) as string[]
          const organizer = ev.organizerEmail?.toLowerCase()
          if (!emails.some((e) => att.includes(e) || organizer === e)) continue
          if (out.events.some((x) => x.id === ev.id)) continue
          out.events.push({ accountId: a.id, id: ev.id, subject: ev.subject, start: ev.start, end: ev.end })
          if (att.length <= MAX_ATTENDEES) small.add(ev.id)
        }
      })
    )
    out.mails.sort((x, y) => y.at - x.at)
    out.chats.sort((x, y) => y.at - x.at)
    out.events.sort((x, y) => y.start - x.start)
    out.mails = out.mails.slice(0, 10)
    out.chats = out.chats.slice(0, 8)
    out.lastContact = lastContactOf(out, now, small)
    out.events = trimEvents(out.events, now)
    if (errors.length) out.errors = errors
    if (withMail && !off()) this.remember(person.id, out.lastContact ?? { at: 0, kind: 'mail', checkedAt: now })
    return out
  }

  // Mails, Chats und Termine mit den Personen einer Firma, zusammengeführt
  async companyActivity(people: Item[]): Promise<PersonActivity> {
    const ask = people
      .filter((p) => personEmails(p).length || asMicrosoft(p.values[F.microsoft])?.mri)
      .sort((x, y) => (this.cache.get(y.id)?.at ?? 0) - (this.cache.get(x.id)?.at ?? 0))
    const all: PersonActivity[] = []
    for (let i = 0; i < ask.length; i += PARALLEL) {
      all.push(...(await Promise.all(ask.slice(i, i + PARALLEL).map((p, j) => this.activity(p, { mail: i + j < PER_COMPANY })))))
      // Ohne Mailsuche läuft alles ohne Warten: zwischendurch den Hauptprozess atmen lassen
      await new Promise((r) => setImmediate(r))
    }
    const out: PersonActivity = { mails: [], chats: [], events: [] }
    const errors = new Set<string>()
    for (const a of all) {
      for (const m of a.mails) if (!out.mails.some((x) => x.id === m.id)) out.mails.push(m)
      for (const c of a.chats) if (!out.chats.some((x) => x.conversationId === c.conversationId)) out.chats.push(c)
      for (const e of a.events) if (!out.events.some((x) => x.id === e.id)) out.events.push(e)
      if (a.lastContact?.at && (!out.lastContact || a.lastContact.at > out.lastContact.at)) out.lastContact = a.lastContact
      for (const e of a.errors ?? []) errors.add(e)
    }
    out.mails = out.mails.sort((x, y) => y.at - x.at).slice(0, 10)
    out.chats = out.chats.sort((x, y) => y.at - x.at).slice(0, 8)
    out.events = trimEvents(out.events, this.now())
    if (errors.size) out.errors = [...errors]
    return out
  }

  private remember(personId: string, c: LastContact): void {
    const prev = this.cache.get(personId)
    this.cache.set(personId, c)
    if (prev?.at !== c.at || prev?.title !== c.title) this.d.emit?.({ [personId]: c })
    this.save()
  }

  private saveTimer?: ReturnType<typeof setTimeout>
  private save(): void {
    if (!this.d.file || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.flush()
    }, 2000)
    this.saveTimer.unref?.()
  }

  flush(): void {
    if (!this.d.file) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    try {
      mkdirSync(dirname(this.d.file), { recursive: true })
      const tmp = `${this.d.file}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.cache)))
      renameSync(tmp, this.d.file)
    } catch (e) {
      this.d.log?.(`[items] Letzter Kontakt nicht gespeichert: ${(e as Error).message}`)
    }
  }

  // Sieht bei Personen nach, deren Stand älter als ein paar Stunden ist. Läuft nur einmal gleichzeitig,
  // höchstens PER_RUN Personen, älteste zuerst.
  refresh(persons: Item[]): Promise<void> {
    if (this.running) return this.running
    const now = this.now()
    const due = persons
      .filter((p) => personEmails(p).length || asMicrosoft(p.values[F.microsoft])?.mri)
      .filter((p) => now - (this.cache.get(p.id)?.checkedAt ?? 0) > FRESH)
      .sort((x, y) => (this.cache.get(x.id)?.checkedAt ?? 0) - (this.cache.get(y.id)?.checkedAt ?? 0))
      .slice(0, PER_RUN)
    if (!due.length) return Promise.resolve()
    this.running = (async () => {
      for (const p of due) {
        if (this.d.active?.() === false) break
        try {
          await this.activity(p)
        } catch (e) {
          this.d.log?.(`[items] Letzter Kontakt für eine Person nicht ermittelt: ${(e as Error).message}`)
        }
      }
    })().finally(() => {
      this.running = undefined
    })
    return this.running
  }
}

// Die nächsten und die letzten Termine getrennt kürzen, sonst verdrängen viele künftige die vergangenen.
// Neueste zuerst wie die übrigen Listen.
function trimEvents(events: PersonActivity['events'], now: number): PersonActivity['events'] {
  const upcoming = events.filter((e) => e.start > now).sort((x, y) => x.start - y.start).slice(0, 6)
  const past = events.filter((e) => e.start <= now).sort((x, y) => y.start - x.start).slice(0, 6)
  return [...upcoming.reverse(), ...past]
}

// Letzter Kontakt: neueste Mail, neuester Einzelchat oder der letzte vergangene Termin in kleiner Runde
// (small: IDs dieser Termine, ohne Angabe zählen alle). Gruppenchats zählen nicht, dort war die Person
// vielleicht nur Mitglied. Nichts in der Zukunft.
export function lastContactOf(a: PersonActivity, now: number, small?: Set<string>): LastContact | undefined {
  const candidates: LastContact[] = []
  const mail = a.mails.find((m) => m.at <= now)
  if (mail) candidates.push({ at: mail.at, kind: 'mail', title: mail.subject, checkedAt: now })
  const chat = a.chats.find((c) => c.kind === 'oneOnOne' && c.at <= now)
  if (chat) candidates.push({ at: chat.at, kind: 'chat', title: chat.title, checkedAt: now })
  const ev = a.events.find((e) => e.start <= now && (!small || small.has(e.id)))
  if (ev) candidates.push({ at: ev.start, kind: 'event', title: ev.subject, checkedAt: now })
  candidates.sort((x, y) => y.at - x.at)
  return candidates[0]
}
