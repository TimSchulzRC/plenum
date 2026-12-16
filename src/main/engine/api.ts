/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ApiEngine, RequestOptions } from './api-engine'
import type { Logger } from './logger'
import { OUTLOOK_AUDIENCES, type Family } from './tokens'
import { guestSession } from '../tenants'
import { uploadAmsImage } from './ams'
import { automaticRepliesBody, automaticRepliesUrl } from './out-of-office'
import { GIPHY_PATH, giphyRequest } from './giphy'
import { DELETE_EVENT_TEXTS, REPLY_ACTION, REPLY_TEXTS, firstWriter, graphEventBody, graphReplyBody, mayTryNextWriter, outlookEventBody, outlookReplyBody } from './events'
import {
  attachmentBody,
  attachmentUrl,
  attachmentsUrl,
  conversationMailsUrl,
  conversationUrl,
  camelize,
  CREATE_REPLY,
  folderListUrl,
  folderName,
  MAIL_BASE,
  MAIL_TEXTS,
  mailPageApi,
  mailQueryUrl,
  messageActionUrl,
  modifiedUrl,
  messageUrl,
  mailEventUrl,
  messagesUrl,
  NO_MAIL_TOKEN,
  REACT_TO_ITEM_URL,
  reactToItemBody,
  reactToItemError,
  reactionsUrl,
  ownAddressUrl,
  pascalize,
  replyUrl,
  sentSinceUrl,
  tokenValid,
  validFirst,
  wellKnownUrl,
  type MailApi,
  type MailQuery
} from './mail'
import type { EventResponse, OutOfOffice, MailFile, MailFolderKind, MailReactionType, MailReplyKind, NewCalendarEvent } from '@shared/types'
import { msg, t } from '@shared/i18n'

export class ApiError extends Error {
  readonly status: number
  readonly body?: string

  constructor(status: number, message: string, body?: string) {
    super(message)
    this.status = status
    this.body = body
  }
}

const CONV_VIEW = 'msnp24Equivalent|supportsMessageProperties'

// Dünne Schicht über die internen Teams-APIs, die die Web-App selbst nutzt.
const FOREIGN_MAIL = msg('Dieses Konto ist gerade in einem anderen Mandanten angemeldet. Die Mails sind gleich wieder da.')

export class TeamsApi {
  private readonly engine: ApiEngine
  private readonly log: Logger

  constructor(engine: ApiEngine, log: Logger) {
    this.engine = engine
    this.log = log
  }

  base(family: Family): string {
    const b = this.engine.tokens.base(family)
    if (!b) throw new ApiError(0, t('Endpunkt {family} noch nicht bekannt', { family }))
    return b
  }

  async json<T = any>(family: Family, url: string, init: RequestOptions = {}): Promise<T> {
    let res = await this.engine.request(family, url, init)
    if (res.status === 401) {
      // Token evtl. gerade abgelaufen – kurz warten, SilentAuth erneuert ihn.
      await new Promise((r) => setTimeout(r, 1500))
      res = await this.engine.request(family, url, init)
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      this.log.warn(`[api] ${init.method ?? 'GET'} ${url.split('?')[0]} -> ${res.status}${this.engine.tokens.source(family) === 'own' ? ' (eigene Werte)' : ''} ${body.slice(0, 300)}`)
      throw new ApiError(res.status, `${family} ${res.status}`, body)
    }
    const text = await res.text()
    if (!text) return {} as T
    try {
      return JSON.parse(text) as T
    } catch {
      return text as unknown as T
    }
  }

  // ---------- Chat-Service ----------
  chatsvc(path: string): string {
    return `${this.base('chatsvc')}${path}`
  }

  conversations(startTime = 1, pageSize = 200): Promise<any> {
    return this.json(
      'chatsvc',
      this.chatsvc(`/v1/users/ME/conversations?view=${encodeURIComponent(CONV_VIEW)}&pageSize=${pageSize}&startTime=${startTime}&targetType=Passport|Skype|Lync|Thread|Agent|ShortCircuit|PSTN|Flxt|NotificationStream|ModernBots|secureConversation|InteropChat`)
    )
  }

  // Anrufverlauf wie die neuere Teams-Web-App über CSA. Liest denselben Speicher wie 48:calllogs, antwortet
  // aber auch in Mandanten ohne einen einzigen Anruf (leer statt 404, dort gibt es 48:calllogs noch nicht).
  // Ältere Seiten über das Fortsetzungs-Token aus _metadata im Kopf x-ms-continuation.
  callHistory(pageSize: number, continuation?: string): Promise<any> {
    return this.json('csa', `${this.base('csa')}/api/v1/calling/users/me/callhistory?pageSize=${pageSize}`, continuation ? { headers: { 'x-ms-continuation': continuation } } : {})
  }

  conversationsByUrl(url: string): Promise<any> {
    return this.json('chatsvc', url)
  }

  messages(conversationId: string, pageSize = 60, startTime = 1, endTime?: number): Promise<any> {
    const end = endTime ? `&endTime=${endTime}` : ''
    return this.json(
      'chatsvc',
      this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages?view=${encodeURIComponent(CONV_VIEW)}&pageSize=${pageSize}&startTime=${startTime}${end}`)
    )
  }

  messagesByUrl(url: string): Promise<any> {
    return this.json('chatsvc', url)
  }

  consumptionHorizons(conversationId: string): Promise<any> {
    return this.json('chatsvc', this.chatsvc(`/v1/threads/${encodeURIComponent(conversationId)}/consumptionhorizons`))
  }

  // Mitglieder eines Threads seitenweise, wie die Web-App sie für Teams und Kanäle lädt (GET auf den
  // Thread selbst liefert dort nur mich). `next` ist der nextLink der vorigen Seite, davon geht nur
  // der Pfad an den eigenen Chat-Service.
  threadMembers(threadId: string, next?: string): Promise<any> {
    const at = next?.indexOf('v1/threads/') ?? -1
    const path = next && at >= 0 ? `/${next.slice(at)}` : `/v1/threads/${encodeURIComponent(threadId)}/members?view=msnp24Equivalent&selectMemberRoles=User|Admin|Guest&pageSize=100`
    return this.json('chatsvc', this.chatsvc(path))
  }

  thread(conversationId: string): Promise<any> {
    return this.json('chatsvc', this.chatsvc(`/v1/threads/${encodeURIComponent(conversationId)}?view=msnp24Equivalent`))
  }

  sendMessage(conversationId: string, body: any): Promise<any> {
    return this.json('chatsvc', this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages`), {
      method: 'POST',
      body
    })
  }

  // Weiterleiten wie die Teams-Web-App: Die URL nennt den Chat der Originalnachricht, der Server baut im Ziel
  // die Nachricht mit dem Zitat (blockquote …/Forward) und properties.originalMessageContext. Antwort: ein
  // Eintrag je Ziel mit statusCode, messageId und error.
  forwardMessages(sourceConversationId: string, body: { targetThreadIds: string[]; messageIds: string[]; additionalMessage: any; templateId: string }): Promise<any> {
    return this.json('chatsvc', this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(sourceConversationId)}/messages/forward`), {
      method: 'POST',
      body
    })
  }

  editMessage(conversationId: string, messageId: string, body: any): Promise<any> {
    return this.json('chatsvc', this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}`), {
      method: 'PUT',
      body
    })
  }

  deleteMessage(conversationId: string, messageId: string): Promise<any> {
    return this.json(
      'chatsvc',
      this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}?behavior=softDelete`),
      { method: 'DELETE' }
    )
  }

  setEmotion(conversationId: string, messageId: string, key: string, on: boolean): Promise<any> {
    const url = this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/messages/${messageId}/properties?name=emotions`)
    return on
      ? this.json('chatsvc', url, { method: 'PUT', body: { emotions: { key, value: Date.now() } } })
      : this.json('chatsvc', url, { method: 'DELETE', body: { emotions: { key } } })
  }

  setConsumptionHorizon(conversationId: string, horizon: string): Promise<any> {
    return this.json(
      'chatsvc',
      this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/properties?name=consumptionhorizon`),
      { method: 'PUT', body: { consumptionhorizon: horizon } }
    )
  }

  // Stummschalten wie die Web-App: Eigenschaft "alerts" der eigenen Unterhaltung, "false" ist stumm
  setConversationAlerts(conversationId: string, on: boolean): Promise<any> {
    return this.json(
      'chatsvc',
      this.chatsvc(`/v1/users/ME/conversations/${encodeURIComponent(conversationId)}/properties?name=alerts`),
      { method: 'PUT', body: { alerts: String(on) } }
    )
  }

  createThread(members: { id: string; role: string }[], properties: Record<string, unknown>): Promise<Response> {
    return this.engine.request('chatsvc', this.chatsvc('/v1/threads'), { method: 'POST', body: { members, properties } })
  }

  // Bild in den Async Media Service laden, Leserecht für die Unterhaltung. Gibt die Objekt-ID zurück.
  async uploadImage(conversationId: string, data: Uint8Array, mime: string): Promise<string> {
    const skype = this.engine.tokens.skype()
    if (!skype) throw new ApiError(0, t('Das Konto ist noch nicht verbunden, das Bild kann noch nicht hochgeladen werden'))
    return uploadAmsImage((url, init) => this.json('ams', url, init), skype, conversationId, data, mime)
  }

  // ---------- Dateien in OneDrive/SharePoint (Anhänge an Chatnachrichten) ----------
  // Graph mit dem eigenen Token. Den gibt es erst kurz nach dem Start.
  files<T = any>(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const tokens = this.engine.tokens
    if (!tokens.has('graph') && !tokens.findBearer('graph.microsoft.com')) throw new ApiError(0, t('OneDrive ist noch nicht bereit. Versuch es in einer Minute noch einmal.'))
    return this.json<T>('graph', url, init)
  }

  // Upload-Session (Teil hochladen, abbrechen): Die Adresse ist vorsigniert und bekommt keinen Token.
  // Ohne Cookies, sie antwortet wie Graph mit Access-Control-Allow-Origin: *.
  uploadSession(url: string, init: { method: string; body?: Uint8Array; headers?: Record<string, string> }): Promise<any> {
    return this.json('other', url, { ...init, omitCookies: true })
  }

  // ---------- Chat-Service-Aggregator (Teams, Kanäle, Chats) ----------
  teamsAndChats(): Promise<any> {
    return this.json(
      'csa',
      `${this.base('csa')}/api/v3/teams/users/me?isPrefetch=false&enableMembershipSummary=true&supportsAdditionalSystemGeneratedFolders=true&supportsSliceItems=true&enableEngageCommunities=false`
    )
  }

  folderActions(body: Record<string, unknown>): Promise<any> {
    return this.json('csa', `${this.base('csa')}/api/v1/teams/users/me/conversationFolders?supportsAdditionalSystemGeneratedFolders=true&supportsSliceItems=true`, {
      method: 'POST',
      body
    })
  }

  channelPosts(teamId: string, channelId: string, pageSize = 20): Promise<any> {
    return this.json(
      'csa',
      `${this.base('csa')}/api/v2/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}?filterSystemMessage=true&pageSize=${pageSize}`
    )
  }

  // ---------- Middle Tier (Personen) ----------
  fetchShortProfiles(mris: string[]): Promise<any> {
    return this.json(
      'mt',
      `${this.base('mt')}/beta/users/fetchShortProfile?isMailAddress=false&enableGuest=true&includeIBBarredUsers=true&skypeTeamsInfo=true`,
      { method: 'POST', body: mris }
    )
  }

  // Dasselbe für Mailadressen, so findet die E-Mail-Ansicht die MRI zu Absendern
  fetchShortProfilesByMail(addresses: string[]): Promise<any> {
    return this.json(
      'mt',
      `${this.base('mt')}/beta/users/fetchShortProfile?isMailAddress=true&canBeSmtpAddress=false&enableGuest=true&includeIBBarredUsers=true&skypeTeamsInfo=true`,
      { method: 'POST', body: addresses }
    )
  }

  fetchFederated(mris: string[]): Promise<any> {
    return this.json('mt', `${this.base('mt')}/beta/users/fetchFederated`, { method: 'POST', body: mris })
  }

  // GIFs über die Giphy-Erweiterung von Teams (engine/giphy.ts)
  searchGiphy(query: string, lang: string): Promise<any> {
    return this.json('mt', `${this.base('mt')}${GIPHY_PATH}`, { method: 'POST', body: giphyRequest(query, lang) })
  }

  searchUsersMt(query: string): Promise<any> {
    return this.json(
      'mt',
      `${this.base('mt')}/beta/users/searchV2?includeDLs=false&includeBots=false&enableGuest=true&source=newChat&skypeTeamsInfo=true`,
      { method: 'POST', body: query }
    )
  }

  searchSubstrate(query: string): Promise<any> {
    return this.json('substrate', 'https://substrate.office.com/search/api/v1/suggestions?scenario=powerbar', {
      method: 'POST',
      body: {
        EntityRequests: [
          {
            Query: { QueryString: query, DisplayQueryString: query },
            EntityType: 'People',
            Size: 15,
            Fields: ['Id', 'MRI', 'DisplayName', 'EmailAddresses', 'GivenName', 'Surname', 'JobTitle', 'Department', 'UserPrincipalName', 'ExternalDirectoryObjectId', 'PeopleType', 'PeopleSubtype'],
            Filter: { And: [{ Or: [{ Term: { PeopleType: 'Person' } }, { Term: { PeopleType: 'Other' } }] }] }
          }
        ],
        Cvid: cryptoRandomId(),
        AppName: 'Microsoft Teams',
        Scenario: { Name: 'powerbar' }
      }
    })
  }

  profilePictureUrl(mri: string, displayName: string, size = 'HR96x96'): string {
    return `${this.base('mt')}/beta/users/${encodeURIComponent(mri)}/profilepicturev2?size=${size}&displayname=${encodeURIComponent(displayName)}`
  }

  teamPictureUrl(groupId: string, etag: string | undefined, displayName: string): string {
    return `${this.base('mt')}/beta/teams/${encodeURIComponent(groupId)}/profilepicturev2?etag=${encodeURIComponent(etag ?? '')}&displayName=${encodeURIComponent(displayName)}&size=HR64x64`
  }

  // ---------- Präsenz ----------
  presenceUrl(path: string): string {
    const b = this.engine.tokens.base('presence') ?? 'https://presence.teams.microsoft.com'
    return `${b}${path}`
  }

  getPresence(mris: string[]): Promise<any> {
    return this.json('presence', this.presenceUrl('/v1/presence/getpresence/'), {
      method: 'POST',
      body: mris.map((mri) => ({ mri }))
    })
  }

  // Zurücksetzen macht die Web-App mit einem PUT ohne Inhalt (DELETE wird mit 401 abgelehnt).
  forceAvailability(availability: string | null): Promise<any> {
    return availability
      ? this.json('presence', this.presenceUrl('/v1/me/forceavailability/'), { method: 'PUT', body: { availability } })
      : this.json('presence', this.presenceUrl('/v1/me/forceavailability/'), { method: 'PUT' })
  }

  // ---------- Kalender ----------
  async calendarView(startIso: string, endIso: string): Promise<{ source: string; data: any }> {
    const errors: string[] = []
    const tries: [string, () => Promise<any>][] = []
    if (this.engine.tokens.has('mt')) {
      const mt = this.base('mt')
      tries.push(['mt-v2.1', () => this.json('mt', `${mt}/v2.1/me/calendars/default/calendarView?StartDate=${encodeURIComponent(startIso)}&EndDate=${encodeURIComponent(endIso)}&shouldDecryptData=true`)])
      tries.push(['mt-beta', () => this.json('mt', `${mt}/beta/me/calendarEvents?StartDate=${encodeURIComponent(startIso)}&EndDate=${encodeURIComponent(endIso)}`)])
    }
    if (this.engine.tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=200&$orderby=start/dateTime`, { headers: { prefer: 'outlook.timezone="UTC"' } })])
    }
    if (this.engine.tokens.findBearer('outlook.office')) {
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/calendarview?startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=200`, { headers: { prefer: 'outlook.timezone="UTC"' } })])
    }
    for (const [name, fn] of tries) {
      try {
        return { source: name, data: await fn() }
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`)
      }
    }
    throw new ApiError(0, t('Kalender nicht abrufbar ({errors})', { errors: errors.join('; ') || t('kein Token') }))
  }

  // Alle Kalender des Postfachs (eigene, Geburtstage, Feiertage, geteilte) über Graph, sonst Outlook.
  // Teams selbst kennt nur den Hauptkalender. Outlook nennt den Hauptkalender nicht in der Liste,
  // dafür fragt die App /me/calendar nach seiner ID.
  async calendars(): Promise<{ source: 'graph' | 'outlook'; list: any[]; defaultId?: string } | undefined> {
    const tokens = this.engine.tokens
    const errors: string[] = []
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      try {
        const data = await this.json('graph', 'https://graph.microsoft.com/v1.0/me/calendars?$top=100')
        return { source: 'graph', list: data?.value ?? [] }
      } catch (e) {
        errors.push(`graph: ${(e as Error).message}`)
      }
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      try {
        const headers = { authorization: `Bearer ${outlook}` }
        const data = await this.json('outlook', 'https://outlook.office.com/api/v2.0/me/calendars?$top=100', { headers })
        const main = await this.json('outlook', 'https://outlook.office.com/api/v2.0/me/calendar?$select=Id', { headers }).catch(() => undefined)
        return { source: 'outlook', list: data?.value ?? [], defaultId: main?.Id ?? main?.id }
      } catch (e) {
        errors.push(`outlook: ${(e as Error).message}`)
      }
    }
    if (errors.length) throw new ApiError(0, t('Kalender nicht abrufbar ({errors})', { errors: errors.join('; ') }))
    return undefined
  }

  // Termine eines weiteren Kalenders. Den Hauptkalender lädt calendarView, auch über Teams.
  async calendarViewOf(calendarId: string, startIso: string, endIso: string): Promise<{ source: string; data: any }> {
    const tokens = this.engine.tokens
    const id = encodeURIComponent(calendarId)
    const range = `startDateTime=${encodeURIComponent(startIso)}&endDateTime=${encodeURIComponent(endIso)}&$top=200`
    const prefer = 'outlook.timezone="UTC"'
    const tries: [string, () => Promise<any>][] = []
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/calendars/${id}/calendarView?${range}&$orderby=start/dateTime`, { headers: { prefer } })])
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/calendars/${id}/calendarview?${range}`, { headers: { prefer, authorization: `Bearer ${outlook}` } })])
    }
    const errors: string[] = []
    for (const [name, fn] of tries) {
      try {
        return { source: name, data: await fn() }
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`)
      }
    }
    throw new ApiError(0, t('Kalender nicht abrufbar ({errors})', { errors: errors.join('; ') || t('kein Token') }))
  }

  // Ein Termin mit Teilnehmern. Die Liste aus mt-v2.1 hat keine, die Teams-Web-App lädt sie wie hier je
  // Termin nach. Die ID aus mt (objectId) gilt auch bei Outlook und Graph.
  async eventDetails(eventId: string, skipMt = false): Promise<{ source: string; data: any }> {
    const errors: string[] = []
    const id = encodeURIComponent(eventId)
    const tries: [string, () => Promise<any>][] = []
    if (!skipMt && this.engine.tokens.has('mt')) {
      tries.push(['mt', () => this.json('mt', `${this.base('mt')}/v2.0/me/calendars/events/${id}?shouldDecryptData=true`)])
    }
    if (this.engine.tokens.findBearer('outlook.office')) {
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/events/${id}?$select=Attendees,Organizer,Body`)])
    }
    if (this.engine.tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/events/${id}?$select=attendees,organizer,body`)])
    }
    for (const [name, fn] of tries) {
      try {
        return { source: name, data: await fn() }
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`)
      }
    }
    throw new ApiError(0, t('Teilnehmer nicht abrufbar ({errors})', { errors: errors.join('; ') || t('kein Token') }))
  }

  // Termin im Kalender dieses Kontos anlegen. Der nächste Weg kommt nur dran, wenn der vorige sicher
  // nichts angelegt hat (siehe mayTryNextWriter), sonst stünde der Termin doppelt im Kalender.
  async createEvent(ev: NewCalendarEvent): Promise<{ source: string; data: any }> {
    const tries: [string, () => Promise<any>][] = []
    // Die Graph- und Outlook-Tokens des Teams-Clients dürfen Calendars.ReadWrite. Graph legt die
    // Teams-Besprechung selbst an. Die Outlook-Felder dafür gibt es nur in der Beta-API.
    const tokens = this.engine.tokens
    // Ein weiterer Kalender über seine ID, der Hauptkalender über /me/events
    const path = ev.calendarId && ev.calendarId !== 'default' ? `me/calendars/${encodeURIComponent(ev.calendarId)}/events` : 'me/events'
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/${path}`, { method: 'POST', body: graphEventBody(ev) })])
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      const version = ev.teamsMeeting ? 'beta' : 'v2.0'
      const headers = { authorization: `Bearer ${outlook}` }
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/${version}/${path}`, { method: 'POST', body: outlookEventBody(ev), headers })])
    }
    try {
      return await firstWriter(tries)
    } catch (e) {
      throw new ApiError((e as { status?: number }).status ?? 0, (e as Error).message)
    }
  }

  // Auf eine Einladung antworten, über Graph, sonst Outlook (beide Tokens dürfen Calendars.ReadWrite).
  // Die ID aus mt gilt auch dort. Die ID eines einzelnen Termins einer Serie antwortet nur für diesen,
  // die der Serie (eventSeriesId) für alle.
  async respondToEvent(eventId: string, r: EventResponse): Promise<{ source: string; data: any }> {
    const id = encodeURIComponent(eventId)
    const action = REPLY_ACTION[r.reply]
    const tokens = this.engine.tokens
    const tries: [string, () => Promise<any>][] = []
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/events/${id}/${action}`, { method: 'POST', body: graphReplyBody(r) })])
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      const headers = { authorization: `Bearer ${outlook}` }
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/events/${id}/${action}`, { method: 'POST', body: outlookReplyBody(r), headers })])
    }
    try {
      return await firstWriter(tries, REPLY_TEXTS)
    } catch (e) {
      throw new ApiError((e as { status?: number }).status ?? 0, (e as Error).message)
    }
  }

  // Serie, zu der ein Termin gehört. mt nennt sie in der Terminliste nicht, deshalb über Graph oder Outlook.
  async eventSeriesId(eventId: string): Promise<string | undefined> {
    const id = encodeURIComponent(eventId)
    const tokens = this.engine.tokens
    const tries: [string, () => Promise<any>][] = []
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/events/${id}?$select=type,seriesMasterId`)])
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      const headers = { authorization: `Bearer ${outlook}` }
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/events/${id}?$select=Type,SeriesMasterId`, { headers })])
    }
    const errors: string[] = []
    for (const [name, fn] of tries) {
      try {
        const e = await fn()
        return (e?.seriesMasterId ?? e?.SeriesMasterId) || undefined
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`)
      }
    }
    throw new ApiError(0, t('Termin nicht abrufbar ({errors})', { errors: errors.join('; ') || t('kein Token') }))
  }

  // Termin aus dem Kalender dieses Kontos löschen. Die ID eines Vorkommens löscht nur dieses, die der Serie
  // (eventSeriesId) die ganze Serie mit allen Terminen, auch vergangenen. Organisiert man
  // ihn und hat Eingeladene, schickt Exchange ihnen eine Absage. Als Eingeladener verschwindet er nur aus
  // dem eigenen Kalender, der Organisator erfährt davon nichts.
  async deleteEvent(eventId: string): Promise<{ source: string }> {
    const id = encodeURIComponent(eventId)
    const tries: [string, () => Promise<any>][] = []
    const tokens = this.engine.tokens
    if (tokens.has('graph') || tokens.findBearer('graph.microsoft.com')) {
      tries.push(['graph', () => this.json('graph', `https://graph.microsoft.com/v1.0/me/events/${id}`, { method: 'DELETE' })])
    }
    const outlook = tokens.bearerFor(OUTLOOK_AUDIENCES)
    if (outlook) {
      tries.push(['outlook', () => this.json('outlook', `https://outlook.office.com/api/v2.0/me/events/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${outlook}` } })])
    }
    try {
      return await firstWriter(tries, DELETE_EVENT_TEXTS)
    } catch (e) {
      throw new ApiError((e as { status?: number }).status ?? 0, (e as Error).message)
    }
  }

  // ---------- E-Mail: Graph, sonst Outlook (siehe mail.ts) ----------
  // Dienste mit Token, solche mit gültigem Token zuerst: Mit abgelaufenem Token kostete jede Anfrage erst
  // 401, 1,5 s Warten und einen zweiten Versuch.
  private mailApis(order: MailApi[]): MailApi[] {
    const t = this.engine.tokens
    // Nur mit einem Token des eigenen Mandanten (siehe TokenStore.pick), eine Vorlage allein reicht nicht
    const bearer = (a: MailApi) => (a === 'graph' ? t.graphBearer() : t.bearerFor(OUTLOOK_AUDIENCES))
    return validFirst(
      order.filter((a) => !!bearer(a)),
      (a) => tokenValid(t.bearerExpiry(bearer(a)))
    )
  }

  hasMailToken(): boolean {
    return this.mailApis(['graph', 'outlook']).length > 0
  }

  // Outlook mit dem Mail-Token (nicht dem Such-Token), Anfrage in PascalCase, Antwort in camelCase.
  // Nur mit dem geprüften Token des eigenen Mandanten (Graph: Adresse oder App-ID als Audience). Vor
  // jedem Versuch prüfen, ob die Sitzung inzwischen als Gast läuft: dann kein fremdes Postfach. Bei 401
  // noch einmal mit dem Token, den SilentAuth inzwischen erneuert hat.
  private async mailRequest<T = any>(api: MailApi, url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const tokens = this.engine.tokens
    const current = () => {
      if (guestSession(tokens.me)) throw new ApiError(0, t(FOREIGN_MAIL))
      return api === 'graph' ? tokens.graphBearer() : tokens.bearerFor(OUTLOOK_AUDIENCES)
    }
    const body = api === 'outlook' && init.body !== undefined ? pascalize(init.body) : init.body
    const send = (token: string): Promise<T> =>
      api === 'graph'
        ? this.json<T>('graph', url, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } })
        : this.json('outlook', url, { ...init, body, headers: { ...init.headers, authorization: `Bearer ${token}` } }).then(camelize)
    const token = current()
    if (!token) throw new ApiError(0, t(NO_MAIL_TOKEN))
    try {
      return await send(token)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e
      const fresh = current()
      if (!fresh || fresh === token) throw e
      return send(fresh)
    }
  }

  // Outlook-Einstellungen (OWS) mit dem Mail-Token, nur lesen. Ohne Origin von Teams (bare): Den lässt OWS
  // nicht zu, Chromium bricht dann mit net::ERR_FAILED ab. large: Signaturtexte liegen bei den großen
  // Einstellungen, ohne den Header antwortet OWS mit 404.
  async outlookSettings(url: string, large = false): Promise<unknown> {
    const send = (token: string) =>
      this.json('outlook', url, {
        bare: true,
        timeout: 15_000,
        headers: { authorization: `Bearer ${token}`, 'x-outlook-client': 'owa', ...(large ? { 'x-islargesetting': 'true' } : {}) }
      })
    // Wie bei mailRequest: Läuft die Sitzung gerade als Gast, nicht das fremde Postfach fragen
    const current = () => {
      if (guestSession(this.engine.tokens.me)) throw new ApiError(0, t(FOREIGN_MAIL))
      return this.engine.tokens.bearerFor(OUTLOOK_AUDIENCES)
    }
    const token = current()
    if (!token) throw new ApiError(0, t(NO_MAIL_TOKEN))
    try {
      return await send(token)
    } catch (e) {
      const fresh = current()
      if (!(e instanceof ApiError && e.status === 401) || !fresh || fresh === token) throw e
      return send(fresh)
    }
  }

  // Erster Weg, der klappt. Zum nächsten nur, wenn der vorige sicher nichts getan hat (mayTryNextWriter),
  // auch beim Schreiben: sonst entstünde ein Entwurf doppelt.
  private async mail<T = any>(build: (api: MailApi) => [string, { method?: string; body?: unknown; headers?: Record<string, string> }?]): Promise<T> {
    const apis = this.mailApis(['graph', 'outlook'])
    if (!apis.length) throw new ApiError(0, t(NO_MAIL_TOKEN))
    let last: unknown
    for (const api of apis) {
      const [url, init] = build(api)
      try {
        return await this.mailRequest<T>(api, url, init)
      } catch (e) {
        last = e
        if (!(e instanceof ApiError && mayTryNextWriter(e.status))) throw e
      }
    }
    throw last
  }

  mailFolders(): Promise<any> {
    return this.mail((api) => [folderListUrl(api)])
  }

  mailWellKnown(kind: MailFolderKind): Promise<any> {
    return this.mail((api) => [wellKnownUrl(api, kind)])
  }

  // Folgeseiten gehen an den Dienst, der sie geliefert hat
  mailMessages(folderId: string, next?: string): Promise<any> {
    if (next === undefined) return this.mail((api) => [messagesUrl(api, folderId)])
    const api = mailPageApi(next)
    if (!api) throw new ApiError(0, t('Ungültige Folgeseite'))
    return this.mailRequest(api, next)
  }

  // Für den MCP-Server: Ordner oder ganzes Postfach, mit Filter oder Suche (siehe mailQueryUrl).
  // Folgeseiten wie bei mailMessages nur an den Dienst, der sie geliefert hat.
  mailQuery(q: MailQuery, next?: string): Promise<any> {
    if (next === undefined) return this.mail((api) => [mailQueryUrl(api, q)])
    const api = mailPageApi(next)
    if (!api) throw new ApiError(0, t('Ungültige Folgeseite'))
    return this.mailRequest(api, next)
  }

  mailMessage(id: string): Promise<any> {
    return this.mail((api) => [messageUrl(api, id)])
  }

  // Abwesenheit (automatische Antworten), siehe out-of-office.ts. Zeiten in UTC.
  automaticReplies(): Promise<any> {
    return this.mail((api) => [automaticRepliesUrl(api), { headers: { prefer: 'outlook.timezone="UTC"' } }])
  }

  setAutomaticReplies(o: OutOfOffice): Promise<any> {
    return this.mail((api) => [automaticRepliesUrl(api, true), { method: 'PATCH', body: automaticRepliesBody(o, api) }])
  }

  // Termin zu einer Einladungs-Mail, Zeiten in UTC
  mailEvent(id: string): Promise<any> {
    return this.mail((api) => [mailEventUrl(api, id), { headers: { prefer: 'outlook.timezone="UTC"' } }])
  }

  mailConversation(conversationId: string): Promise<any> {
    return this.mail((api) => [conversationUrl(api, conversationId)])
  }

  mailConversationMails(conversationId: string): Promise<any> {
    return this.mail((api) => [conversationMailsUrl(api, conversationId)])
  }

  mailReply(id: string): Promise<any> {
    return this.mail((api) => [replyUrl(api, id)])
  }

  mailSentSince(since: number, next?: string): Promise<any> {
    if (next === undefined) return this.mail((api) => [sentSinceUrl(api, since)])
    const api = mailPageApi(next)
    if (!api) throw new ApiError(0, t('Ungültige Folgeseite'))
    return this.mailRequest(api, next)
  }

  mailAttachments(id: string): Promise<any> {
    return this.mail((api) => [attachmentsUrl(api, id)])
  }

  mailAttachment(id: string, attachmentId: string): Promise<any> {
    return this.mail((api) => [attachmentUrl(api, id, attachmentId)])
  }

  setMailRead(id: string, isRead: boolean): Promise<any> {
    return this.mail((api) => [messageActionUrl(api, id), { method: 'PATCH', body: { isRead } }])
  }

  // Graph schreibt flagStatus klein, die Outlook-REST-API wie ihre Antworten groß
  setMailFlag(id: string, flagged: boolean): Promise<any> {
    return this.mail((api) => [
      messageActionUrl(api, id),
      { method: 'PATCH', body: api === 'graph' ? { flag: { flagStatus: flagged ? 'flagged' : 'notFlagged' } } : { Flag: { FlagStatus: flagged ? 'Flagged' : 'NotFlagged' } } }
    ])
  }

  mailOwnAddress(): Promise<any> {
    return this.mail((api) => [ownAddressUrl(api)])
  }

  // Reaktionen und Kopfzeilen einer Mail (siehe reactionsUrl)
  mailReactions(id: string): Promise<any> {
    return this.mail((api) => [reactionsUrl(api, id)])
  }

  // Eigene Reaktion über die OWA-Aktion ReactToItem, wie Outlook im Web. Graph und Outlook REST können
  // Reaktionen nur lesen. Ohne Origin von Teams (bare) wie bei outlookSettings.
  async reactToMail(id: string, reaction: MailReactionType | null): Promise<void> {
    const send = (token: string) =>
      this.json('outlook', REACT_TO_ITEM_URL, {
        method: 'POST',
        bare: true,
        timeout: 15_000,
        body: reactToItemBody(id, reaction),
        headers: { authorization: `Bearer ${token}`, action: 'ReactToItem', 'x-owa-actionsource': 'ReactToItem', 'x-outlook-client': 'owa' }
      })
    const current = () => {
      if (guestSession(this.engine.tokens.me)) throw new ApiError(0, t(FOREIGN_MAIL))
      return this.engine.tokens.bearerFor(OUTLOOK_AUDIENCES)
    }
    const token = current()
    if (!token) throw new ApiError(0, t(NO_MAIL_TOKEN))
    let res: unknown
    try {
      res = await send(token)
    } catch (e) {
      const fresh = current()
      if (!(e instanceof ApiError && e.status === 401) || !fresh || fresh === token) throw e
      res = await send(fresh)
    }
    const error = reactToItemError(res)
    if (error) {
      this.log.warn(`[api] ReactToItem abgelehnt: ${error.slice(0, 200)}`)
      throw new ApiError(0, t('Reaktion nicht gespeichert ({error})', { error }))
    }
  }

  // In einen festen Ordner verschieben, etwa „Gelöschte Elemente“ wie Entf in Outlook
  moveMail(id: string, destination: MailFolderKind): Promise<any> {
    return this.mail((api) => [messageActionUrl(api, id, 'move'), { method: 'POST', body: { destinationId: folderName(api, destination) } }])
  }

  // Entwurf anlegen: neue Mail (body aus newDraftBody) oder Antwort/Weiterleitung mit Zitat (replyDraftBody).
  // Gibt die angelegte Nachricht zurück, mit id, body und lastModifiedDateTime.
  async createMailDraft(body: Record<string, unknown>, reply?: { id: string; kind: MailReplyKind }): Promise<any> {
    const res = reply
      ? await this.mail((api) => [messageActionUrl(api, reply.id, CREATE_REPLY[api][reply.kind]), { method: 'POST', body }])
      : await this.mail((api) => [`${MAIL_BASE[api]}/messages`, { method: 'POST', body }])
    if (!res?.id) throw new ApiError(0, t('Kein Entwurf angelegt'))
    return res
  }

  patchMail(id: string, body: Record<string, unknown>): Promise<any> {
    return this.mail((api) => [messageActionUrl(api, id), { method: 'PATCH', body }])
  }

  mailModified(id: string): Promise<any> {
    return this.mail((api) => [modifiedUrl(api, id)])
  }

  deleteMailAttachment(draftId: string, attachmentId: string): Promise<any> {
    return this.mail((api) => [messageActionUrl(api, draftId, `attachments/${encodeURIComponent(attachmentId)}`), { method: 'DELETE' }])
  }

  addMailAttachment(draftId: string, file: MailFile): Promise<any> {
    return this.mail((api) => [messageActionUrl(api, draftId, 'attachments'), { method: 'POST', body: attachmentBody(file) }])
  }

  // Entwurf verschicken. Mail.Send hat nur der Outlook-Token, Graph kommt nur dran, wenn
  // Outlook sicher nichts verschickt hat (siehe firstWriter), etwa weil ein Token fehlt.
  async sendMailDraft(draftId: string): Promise<{ source: string }> {
    const tries = this.mailApis(['outlook', 'graph']).map((api): [string, () => Promise<any>] => [api, () => this.mailRequest(api, messageActionUrl(api, draftId, 'send'), { method: 'POST' })])
    try {
      return await firstWriter(tries, MAIL_TEXTS)
    } catch (e) {
      throw new ApiError((e as { status?: number }).status ?? 0, (e as Error).message)
    }
  }
}

// Kennung, mit der Microsoft Anfragen zuordnet (Cvid), kein Geheimnis. Hermes in der iPhone-App hat kein
// globalThis.crypto, dort reicht Math.random.
export function cryptoRandomId(): string {
  const b = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b)
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256)
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

export function clientMessageId(): string {
  let s = String(Math.floor(Math.random() * 9) + 1)
  for (let i = 0; i < 18; i++) s += Math.floor(Math.random() * 10)
  return s
}
