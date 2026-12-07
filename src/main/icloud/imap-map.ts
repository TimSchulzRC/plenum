// IMAP-Daten (imapflow) und zerlegte Mails (postal-mime) in die Typen der Mail-Ansicht. Ohne
// Electron-Abhängigkeit, damit die Tests die Datei direkt laden.
import type { FetchMessageObject, ListResponse, MessageAddressObject, MessageStructureObject } from 'imapflow'
import { decodeWords } from 'postal-mime'
import type { Address, Email } from 'postal-mime'
import type { MailAddress, MailAttachment, MailFolder, MailFolderKind, MailMessage, MailSummary } from '@shared/types'
import { t } from '@shared/i18n'

const SPECIAL: Record<string, MailFolderKind> = {
  '\\Inbox': 'inbox',
  '\\Drafts': 'drafts',
  '\\Sent': 'sentitems',
  '\\Archive': 'archive',
  '\\Trash': 'deleteditems',
  '\\Junk': 'junkemail'
}

export function folderKind(f: Pick<ListResponse, 'path' | 'specialUse'>): MailFolderKind | undefined {
  if (f.path.toUpperCase() === 'INBOX') return 'inbox'
  return f.specialUse ? SPECIAL[f.specialUse] : undefined
}

// Pfade der Sonderordner für Löschen und Archivieren. Ohne SPECIAL-USE rät imapflow die Rolle aus dem Namen,
// ein eigener Ordner „Bin“ wäre dann der Papierkorb. Deshalb zählt eine vom Server genannte Rolle, sonst
// nur der Name, den iCloud nimmt.
const ICLOUD_NAMES: Record<string, string> = { '\\Trash': 'Deleted Messages', '\\Archive': 'Archive' }

export function specialPaths(list: Pick<ListResponse, 'path' | 'specialUse' | 'specialUseSource'>[]): Map<string, string> {
  const declared = list.filter((f) => f.specialUse && f.specialUseSource !== 'name')
  const out = new Map(declared.map((f) => [f.specialUse as string, f.path]))
  for (const [use, name] of Object.entries(ICLOUD_NAMES)) if (!out.has(use) && list.some((f) => f.path === name)) out.set(use, name)
  return out
}

// Ordner-ID ist der Pfad, der Posteingang heißt in der Ansicht wie bei Microsoft 'inbox'
export const folderPath = (id: string): string => (id === 'inbox' ? 'INBOX' : id)

export function mapFolder(f: ListResponse): MailFolder | undefined {
  if (f.flags?.has('\\Noselect') || f.flags?.has('\\NonExistent')) return undefined
  const kind = folderKind(f)
  return {
    id: kind === 'inbox' ? 'inbox' : f.path,
    name: kind === 'inbox' ? t('Posteingang') : f.name || f.path,
    kind,
    unread: f.status?.unseen ?? 0,
    total: f.status?.messages ?? 0
  }
}

// Mail-ID für die Ansicht: Ordner und UID. Verschoben bekommt die Mail eine neue.
export const messageId = (path: string, uid: number): string => `${encodeURIComponent(path)}:${uid}`

export function parseMessageId(id: string): { path: string; uid: number } {
  const i = id.lastIndexOf(':')
  const uid = Number(id.slice(i + 1))
  if (i < 1 || !Number.isInteger(uid) || uid <= 0) throw new Error(t('Mail nicht gefunden'))
  return { path: decodeURIComponent(id.slice(0, i)), uid }
}

const addr = (a?: MessageAddressObject): MailAddress | undefined => (a?.address ? { name: a.name || undefined, address: a.address } : undefined)
const addrs = (list?: MessageAddressObject[]): MailAddress[] => (list ?? []).map(addr).filter((a): a is MailAddress => !!a)

// Teile, die als Anhang zählen: ausdrücklich angehängt oder keine Text- und Mehrteil-Teile mit Dateinamen
export function hasAttachments(s?: MessageStructureObject): boolean {
  if (!s) return false
  if (s.childNodes?.length) return s.childNodes.some(hasAttachments)
  if (s.disposition === 'attachment') return true
  const name = s.dispositionParameters?.filename ?? s.parameters?.name
  return !!name && !/^text\//i.test(s.type) && s.disposition !== 'inline'
}

export interface PreviewPart {
  part: string
  encoding: string
  charset: string
  html: boolean
}

// Text für die Vorschau in der Liste: der erste Klartext-Teil, sonst der erste HTML-Teil
export function previewPart(s?: MessageStructureObject): PreviewPart | undefined {
  const leaves: MessageStructureObject[] = []
  const walk = (n: MessageStructureObject) => {
    if (n.childNodes?.length) n.childNodes.forEach(walk)
    else if (n.disposition !== 'attachment') leaves.push(n)
  }
  if (s) walk(s)
  const pick = leaves.find((n) => /^text\/plain$/i.test(n.type)) ?? leaves.find((n) => /^text\/html$/i.test(n.type))
  if (!pick) return undefined
  // Eine Mail aus nur einem Teil hat im BODYSTRUCTURE keine Teilnummer, ihr Inhalt ist Teil 1
  return { part: pick.part || '1', encoding: (pick.encoding ?? '7bit').toLowerCase(), charset: pick.parameters?.charset ?? 'utf-8', html: /html/i.test(pick.type) }
}

function decodeQp(s: string): Uint8Array {
  const out: number[] = []
  const src = s.replace(/=\r?\n/g, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(src.slice(i + 1, i + 3))) {
      out.push(parseInt(src.slice(i + 1, i + 3), 16))
      i += 2
    } else out.push(src.charCodeAt(i) & 0xff)
  }
  return Uint8Array.from(out)
}

// Der Anfang eines Teils (abgeschnitten nach maxLength Bytes) als kurzer Vorschautext
export function previewText(raw: Buffer, p: PreviewPart, max = 200): string {
  let bytes: Uint8Array = raw
  if (p.encoding === 'base64') {
    const b64 = raw.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '')
    bytes = Buffer.from(b64.slice(0, b64.length - (b64.length % 4)), 'base64')
  } else if (p.encoding === 'quoted-printable') bytes = decodeQp(raw.toString('latin1'))
  let text: string
  try {
    text = new TextDecoder(p.charset, { fatal: false }).decode(bytes)
  } catch {
    text = new TextDecoder('utf-8').decode(bytes)
  }
  if (p.html) {
    text = text
      .replace(/<(style|script|head|title)[\s\S]*?(<\/\1>|$)/gi, ' ')
      .replace(/<[^>]*>?/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
  }
  // Ein abgeschnittenes Zeichen am Ende fällt weg
  return text.replace(/�+$/, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

const time = (d: Date | string | undefined): number => (d ? new Date(d).getTime() || 0 : 0)

// Betreff aus den rohen Kopfzeilen (fetch mit headers: ['subject']). ENVELOPE verliert Umlaute, wenn der
// Absender den Betreff unkodiert in UTF-8 schreibt, wie es manche Programme tun.
export function subjectHeader(raw?: Buffer): string | undefined {
  if (!raw?.length) return undefined
  const text = new TextDecoder('utf-8').decode(raw).replace(/\r?\n[ \t]+/g, ' ')
  const m = /^subject:[ \t]*(.*)$/im.exec(text)
  return m ? decodeWords(m[1]).trim() : undefined
}

export function mapSummary(m: FetchMessageObject, accountId: string, path: string, preview = ''): MailSummary {
  const flags = m.flags ?? new Set<string>()
  return {
    id: messageId(path, m.uid),
    accountId,
    subject: subjectHeader(m.headers) || m.envelope?.subject || t('(Kein Betreff)'),
    from: addr(m.envelope?.from?.[0]),
    to: addrs(m.envelope?.to),
    preview,
    received: time(m.internalDate) || time(m.envelope?.date),
    isRead: flags.has('\\Seen'),
    isDraft: flags.has('\\Draft'),
    hasAttachments: hasAttachments(m.bodyStructure),
    importance: 'normal',
    flagged: flags.has('\\Flagged')
  }
}

const mailbox = (a?: Address): MailAddress[] => (!a ? [] : a.group ? a.group.map((g) => ({ name: g.name || undefined, address: g.address })) : [{ name: a.name || undefined, address: a.address }])
const mailboxes = (list?: Address[]): MailAddress[] => (list ?? []).flatMap(mailbox).filter((a) => a.address)

export const contentIdOf = (raw?: string): string | undefined => raw?.replace(/^<|>$/g, '').trim() || undefined

// Inline heißt: eingebettet und per cid: im HTML verwendet (sonst erscheint es als normaler Anhang)
export function mapAttachments(email: Email): MailAttachment[] {
  const html = email.html ?? ''
  return email.attachments.map((a, i) => {
    const cid = contentIdOf(a.contentId)
    const size = typeof a.content === 'string' ? Buffer.byteLength(a.content, a.encoding === 'base64' ? 'base64' : 'utf8') : a.content.byteLength
    return {
      id: String(i),
      name: a.filename || (cid ? `${cid}` : t('Anhang')),
      contentType: a.mimeType || undefined,
      size,
      isInline: !!cid && html.includes(`cid:${cid}`)
    }
  })
}

export function mapMessage(email: Email, summary: MailSummary): MailMessage {
  const html = email.html?.trim()
  return {
    ...summary,
    subject: email.subject || summary.subject,
    from: mailbox(email.from)[0] ?? summary.from,
    to: mailboxes(email.to),
    cc: mailboxes(email.cc),
    replyTo: mailboxes(email.replyTo),
    bodyType: html ? 'html' : 'text',
    body: html || email.text || '',
    attachments: mapAttachments(email),
    inlineImages: {},
    conversationId: undefined
  }
}
