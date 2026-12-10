// Werkzeuge, die der Agent in der App hat: Entwürfe im Mail- oder Chat-Editor öffnen und Mails oder Chats in
// der App zeigen. Den Mail-Entwurf gibt es auch über den MCP-Server (draftMailTool). Gesendet wird nichts, der
// Nutzer prüft den Entwurf und schickt ihn selbst.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` sie prüft.
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, sep } from 'node:path'
import type { AgentAction, AgentFile } from '@shared/agent'
import type { MailReplyKind } from '@shared/types'
import { MAX_ATTACHMENT_BYTES } from '../engine/mail'
import type { ToolDef } from '../mcp/protocol'
import { accountFor, findMail, label, mailAccounts, ToolError, type McpAccount, type ToolDeps } from '../mcp/tools'

export interface AppToolDeps {
  accounts(): McpAccount[]
  // Hauptkonto aus Einstellungen › Konten, für neue Mails ohne Angabe
  primary?(): string | undefined
  // false: Es gibt kein Fenster, das den Entwurf zeigen könnte
  act(action: AgentAction): boolean
  // Ordner, aus denen Anhänge kommen dürfen: Plenums Ablage für read_file und read_mail_attachment und der
  // Arbeitsordner des Agenten. Alles andere muss der Agent erst dorthin kopieren, dann prüft Claude Code
  // den Zugriff wie bei jedem anderen Befehl.
  fileRoots?(): string[]
}

const MAX_FILES = 10

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ics': 'text/calendar',
  '.eml': 'message/rfc822',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}

// Echter Pfad einer erlaubten Wurzel. Nicht, wenn sie selbst ein Link ist oder jemand anderem gehört (etwa ein
// vorab angelegter Ordner im geteilten /tmp), sonst wäre über sie alles Mögliche erlaubt.
async function root(path: string): Promise<string | undefined> {
  const st = await lstat(path).catch(() => undefined)
  if (!st?.isDirectory() || (process.getuid && st.uid !== process.getuid())) return undefined
  return realpath(path).catch(() => undefined)
}

// Liest höchstens MAX_ATTACHMENT_BYTES aus der schon geprüften Datei, ohne Links zu folgen und ohne an einer
// Pipe zu hängen. Typ und Größe
// am offenen Handle, damit ein Tausch oder Wachsen nach der Prüfung nichts ändert.
async function readChecked(file: string, p: string): Promise<Buffer> {
  const h = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => {
    throw new ToolError(`${p}: nicht lesbar`)
  })
  try {
    const info = await h.stat()
    if (!info.isFile()) throw new ToolError(`${p}: keine Datei`)
    const buf = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1)
    let n = 0
    for (let r; n < buf.length && (r = await h.read(buf, n, buf.length - n, n)).bytesRead > 0; ) n += r.bytesRead
    if (n > MAX_ATTACHMENT_BYTES) throw new ToolError(`${p}: größer als 3 MB, das kann Plenum nicht anhängen`)
    if (!n) throw new ToolError(`${p}: Datei ist leer`)
    return buf.subarray(0, n)
  } finally {
    await h.close()
  }
}

// Liest die Anhänge für einen Entwurf. Nur aus den erlaubten Ordnern, Links aufgelöst, damit kein Umweg hinausführt.
export async function readAttachments(v: unknown, roots: string[]): Promise<AgentFile[] | undefined> {
  if (v == null) return undefined
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? [v] : null
  if (!raw || raw.some((x) => typeof x !== 'string')) throw new ToolError('attachments muss eine Liste von Dateipfaden sein')
  const paths = (raw as string[]).filter((x) => x.trim())
  if (!paths.length) return undefined
  if (paths.length > MAX_FILES) throw new ToolError(`Höchstens ${MAX_FILES} Anhänge je Entwurf`)
  const allowed = (await Promise.all(roots.map(root))).filter((r): r is string => !!r)
  const where = roots.join(' oder ')
  const out: AgentFile[] = []
  for (const p of paths) {
    const full = p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p
    if (!isAbsolute(full)) throw new ToolError(`${p}: bitte einen absoluten Pfad angeben`)
    const file = await realpath(full).catch(() => undefined)
    if (!file) throw new ToolError(`${p}: Datei nicht gefunden`)
    if (!allowed.some((r) => file.startsWith(r + sep)))
      throw new ToolError(`${p}: Anhänge nur aus ${where}. Andere Dateien erst in deinen Arbeitsordner kopieren.`)
    const data = await readChecked(file, p)
    out.push({ name: basename(full), contentType: TYPES[extname(full).toLowerCase()] ?? 'application/octet-stream', size: data.length, data: data.toString('base64') })
  }
  return out
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

function list(v: unknown, field: string): string[] | undefined {
  if (v == null) return undefined
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;]/) : null
  if (!raw) throw new ToolError(`${field} muss eine Liste von E-Mail-Adressen sein`)
  const out = raw.map((x) => String(x).trim()).filter(Boolean)
  const bad = out.filter((a) => !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(a))
  if (bad.length) throw new ToolError(`${field}: keine E-Mail-Adresse: ${bad.join(', ')}. Nur Adressen angeben, keine Namen.`)
  return out
}

const KINDS: MailReplyKind[] = ['reply', 'replyAll', 'forward']

function schema(props: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties: props, required, additionalProperties: false }
}

// Wo Anhänge herkommen dürfen, als Text für Beschreibung und Schema. Der Agent in der App hat einen eigenen
// Arbeitsordner, Programme über den MCP-Server nur Plenums Ablage.
export interface DraftMailOptions {
  files: string
}

const AGENT_FILES: DraftMailOptions = {
  files: 'saved_to aus read_mail_attachment oder read_file, oder Dateien in deinem Arbeitsordner. Andere Dateien erst dorthin kopieren.'
}

function toolDepsOf(deps: AppToolDeps): ToolDeps {
  return { accounts: deps.accounts, saveFile: () => Promise.reject(new Error('nicht verfügbar')) }
}

function actOf(deps: AppToolDeps): (a: AgentAction) => void {
  return (a) => {
    if (!deps.act(a)) throw new ToolError('Plenum hat gerade kein offenes Fenster. Den Text bitte als Antwort ausgeben.')
  }
}

// Mail-Entwurf im Editor von Plenum. Der Editor speichert ihn gleich unter „Entwürfe“ im Postfach.
export function draftMailTool(deps: AppToolDeps, opts: DraftMailOptions = AGENT_FILES): ToolDef {
  const toolDeps = toolDepsOf(deps)
  const act = actOf(deps)
  return {
    name: 'draft_mail',
    title: 'Mail-Entwurf öffnen',
    creates: true,
    description:
      `Öffnet einen Mail-Entwurf im Editor von Plenum, im richtigen Konto, und legt ihn unter „Entwürfe“ im Postfach ab. Für Antworten reply_to_message_id angeben (message_id aus get_mail, list_mail oder dem Kontext), dann setzt Plenum Empfänger, Betreff und den zitierten Verlauf wie beim Klick auf Antworten. Der Nutzer prüft und sendet selbst, das Werkzeug sendet nichts. Den Text als Markdown ohne Anrede-Platzhalter, ohne Signatur (die setzt Plenum) und ohne zitierten Verlauf schreiben. Anhänge als lokale Dateipfade in attachments: ${opts.files} Je Datei höchstens 3 MB.`,
    inputSchema: schema(
      {
        body: { type: 'string', description: 'Text der Mail als Markdown (Absätze, Listen, **fett**)' },
        reply_to_message_id: { type: 'string', description: 'Mail, auf die geantwortet oder die weitergeleitet wird' },
        reply_kind: { type: 'string', enum: KINDS, description: 'reply (Standard), replyAll oder forward' },
        account: { type: 'string', description: 'Absenderkonto (E-Mail-Adresse oder id). Bei Antworten das Konto der Mail.' },
        to: { type: 'array', items: { type: 'string' }, description: 'Empfänger als E-Mail-Adressen. Bei Antworten nur angeben, um die Vorgabe zu ersetzen.' },
        cc: { type: 'array', items: { type: 'string' }, description: 'Cc als E-Mail-Adressen. Bei Antworten nur angeben, um die Vorgabe zu ersetzen.' },
        subject: { type: 'string', description: 'Betreff einer neuen Mail. Antworten behalten den Betreff der Mail.' },
        attachments: {
          type: 'array',
          items: { type: 'string' },
          description: `Absolute Pfade der Dateien, die an den Entwurf sollen: ${opts.files}`
        }
      },
      ['body']
    ),
    run: async (args) => {
      const body = str(args.body)
      if (!body) throw new ToolError('body fehlt')
      const to = list(args.to, 'to')
      const cc = list(args.cc, 'cc')
      const replyId = str(args.reply_to_message_id)
      if (!replyId && !to?.length && !cc?.length) throw new ToolError('Eine neue Mail braucht to oder cc')
      const files = await readAttachments(args.attachments, deps.fileRoots?.() ?? [])
      const attached = files?.length ? { attachments: files.map((f) => f.name) } : {}
      if (replyId) {
        const kind = KINDS.includes(args.reply_kind as MailReplyKind) ? (args.reply_kind as MailReplyKind) : 'reply'
        const { a, value: m } = await findMail(toolDeps, args.account, (x) => x.mail(replyId))
        act({ kind: 'mail-draft', accountId: a.id, reply: { mailId: m.id, kind }, to, cc, markdown: body, ...(files ? { files } : {}) })
        return { opened: true, account: label(a), reply_kind: kind, subject: m.subject, ...attached, note: 'Der Entwurf ist in Plenum offen. Der Nutzer prüft und sendet ihn selbst.' }
      }
      const { ready } = mailAccounts(toolDeps, args.account)
      // Ohne Angabe das Hauptkonto wie beim Verfassen von Hand, sonst das erste ohne übergeordnetes Konto
      const primary = deps.primary?.()
      const a = str(args.account) ? ready[0] : (ready.find((x) => x.id === primary) ?? ready.find((x) => !x.info().parentId) ?? ready[0])
      act({ kind: 'mail-draft', accountId: a.id, to, cc, subject: str(args.subject), markdown: body, ...(files ? { files } : {}) })
      return { opened: true, account: label(a), ...attached, note: 'Der Entwurf ist in Plenum offen. Der Nutzer prüft und sendet ihn selbst.' }
    }
  }
}

export function createAppTools(deps: AppToolDeps): ToolDef[] {
  const toolDeps = toolDepsOf(deps)
  const act = actOf(deps)

  return [
    draftMailTool(deps),
    {
      name: 'draft_chat_message',
      title: 'Chat-Entwurf öffnen',
      description:
        'Schreibt einen Entwurf in das Eingabefeld eines Teams-Chats oder Kanals in Plenum und öffnet ihn. Der Nutzer prüft und sendet selbst, das Werkzeug sendet nichts. Chatnachrichten kurz halten.',
      inputSchema: schema(
        {
          conversation_id: { type: 'string', description: 'Aus list_conversations, list_teams oder dem Kontext' },
          body: { type: 'string', description: 'Text als Markdown' },
          account: { type: 'string', description: 'Nur nötig, wenn die Unterhaltung in keinem Konto bekannt ist' }
        },
        ['conversation_id', 'body']
      ),
      run: async (args) => {
        const conv = str(args.conversation_id)
        const body = str(args.body)
        if (!conv) throw new ToolError('conversation_id fehlt')
        if (!body) throw new ToolError('body fehlt')
        const a = accountFor(toolDeps, conv, args.account)
        act({ kind: 'chat-draft', accountId: a.id, conversationId: conv, markdown: body })
        return { opened: true, account: label(a), note: 'Der Entwurf steht im Eingabefeld des Chats. Der Nutzer prüft und sendet ihn selbst.' }
      }
    },
    {
      name: 'open_in_plenum',
      title: 'In Plenum öffnen',
      description: 'Zeigt eine Mail oder einen Chat in Plenum, etwa wenn der Nutzer sie sehen will. Für Quellen in Antworten reichen Links (plenum://…).',
      inputSchema: schema(
        {
          kind: { type: 'string', enum: ['mail', 'chat'] },
          id: { type: 'string', description: 'message_id der Mail oder conversation_id des Chats' },
          account: { type: 'string', description: 'Konto (E-Mail-Adresse oder id)' }
        },
        ['kind', 'id']
      ),
      run: async (args) => {
        const id = str(args.id)
        if (!id) throw new ToolError('id fehlt')
        if (args.kind === 'chat') {
          const a = accountFor(toolDeps, id, args.account)
          act({ kind: 'open', target: { kind: 'chat', account: a.id, id } })
          return { opened: true }
        }
        const { a, value: m } = await findMail(toolDeps, args.account, (x) => x.mail(id))
        act({ kind: 'open', target: { kind: 'mail', account: a.id, id: m.id } })
        return { opened: true, subject: m.subject }
      }
    }
  ]
}
