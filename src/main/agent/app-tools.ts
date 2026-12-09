// Werkzeuge, die nur der Agent in der App hat: Entwürfe im Mail- oder Chat-Editor öffnen und Mails oder
// Chats in der App zeigen. Gesendet wird nichts, der Nutzer prüft den Entwurf und schickt ihn selbst.
// Ohne Electron-Abhängigkeiten, damit `pnpm test` sie prüft.
import type { AgentAction } from '@shared/agent'
import type { MailReplyKind } from '@shared/types'
import type { ToolDef } from '../mcp/protocol'
import { accountFor, findMail, label, mailAccounts, ToolError, type McpAccount, type ToolDeps } from '../mcp/tools'

export interface AppToolDeps {
  accounts(): McpAccount[]
  // Hauptkonto aus Einstellungen › Konten, für neue Mails ohne Angabe
  primary?(): string | undefined
  // false: Es gibt kein Fenster, das den Entwurf zeigen könnte
  act(action: AgentAction): boolean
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

export function createAppTools(deps: AppToolDeps): ToolDef[] {
  const toolDeps: ToolDeps = { accounts: deps.accounts, saveFile: () => Promise.reject(new Error('nicht verfügbar')) }
  const act = (a: AgentAction) => {
    if (!deps.act(a)) throw new ToolError('Plenum hat gerade kein offenes Fenster. Den Text bitte als Antwort ausgeben.')
  }

  return [
    {
      name: 'draft_mail',
      title: 'Mail-Entwurf öffnen',
      description:
        'Öffnet einen Mail-Entwurf im Editor von Plenum, im richtigen Konto. Für Antworten reply_to_message_id angeben (message_id aus get_mail, list_mail oder dem Kontext), dann setzt Plenum Empfänger, Betreff und den zitierten Verlauf wie beim Klick auf Antworten. Der Nutzer prüft und sendet selbst, das Werkzeug sendet nichts. Den Text als Markdown ohne Anrede-Platzhalter, ohne Signatur (die setzt Plenum) und ohne zitierten Verlauf schreiben.',
      inputSchema: schema(
        {
          body: { type: 'string', description: 'Text der Mail als Markdown (Absätze, Listen, **fett**)' },
          reply_to_message_id: { type: 'string', description: 'Mail, auf die geantwortet oder die weitergeleitet wird' },
          reply_kind: { type: 'string', enum: KINDS, description: 'reply (Standard), replyAll oder forward' },
          account: { type: 'string', description: 'Absenderkonto (E-Mail-Adresse oder id). Bei Antworten das Konto der Mail.' },
          to: { type: 'array', items: { type: 'string' }, description: 'Empfänger als E-Mail-Adressen. Bei Antworten nur angeben, um die Vorgabe zu ersetzen.' },
          cc: { type: 'array', items: { type: 'string' }, description: 'Cc als E-Mail-Adressen. Bei Antworten nur angeben, um die Vorgabe zu ersetzen.' },
          subject: { type: 'string', description: 'Betreff einer neuen Mail. Antworten behalten den Betreff der Mail.' }
        },
        ['body']
      ),
      run: async (args) => {
        const body = str(args.body)
        if (!body) throw new ToolError('body fehlt')
        const to = list(args.to, 'to')
        const cc = list(args.cc, 'cc')
        const replyId = str(args.reply_to_message_id)
        if (replyId) {
          const kind = KINDS.includes(args.reply_kind as MailReplyKind) ? (args.reply_kind as MailReplyKind) : 'reply'
          const { a, value: m } = await findMail(toolDeps, args.account, (x) => x.mail(replyId))
          act({ kind: 'mail-draft', accountId: a.id, reply: { mailId: m.id, kind }, to, cc, markdown: body })
          return { opened: true, account: label(a), reply_kind: kind, subject: m.subject, note: 'Der Entwurf ist in Plenum offen. Der Nutzer prüft und sendet ihn selbst.' }
        }
        if (!to?.length && !cc?.length) throw new ToolError('Eine neue Mail braucht to oder cc')
        const { ready } = mailAccounts(toolDeps, args.account)
        // Ohne Angabe das Hauptkonto wie beim Verfassen von Hand, sonst das erste ohne übergeordnetes Konto
        const primary = deps.primary?.()
        const a = str(args.account) ? ready[0] : (ready.find((x) => x.id === primary) ?? ready.find((x) => !x.info().parentId) ?? ready[0])
        act({ kind: 'mail-draft', accountId: a.id, to, cc, subject: str(args.subject), markdown: body })
        return { opened: true, account: label(a), note: 'Der Entwurf ist in Plenum offen. Der Nutzer prüft und sendet ihn selbst.' }
      }
    },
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
