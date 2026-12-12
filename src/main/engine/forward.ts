// Nachrichten weiterleiten wie die Teams-Web-App (MessageForwardJob): POST an
// …/conversations/{Chat des Originals}/messages/forward. Der Chat-Service legt im Ziel eine Nachricht an,
// die das Original als <blockquote itemtype="http://schema.skype.com/Forward"> enthält, dazu
// properties.originalMessageContext mit Absender, Zeit und Herkunft. Ein eigener Text geht als
// additionalMessage mit und steht über dem Zitat.

export const FORWARD_TEMPLATE = 'basic_forward_message_template'

// Eigener Text aus dem Dialog: Zeilen als Absätze wie beim normalen Senden, leer bleibt leer
export function forwardCommentHtml(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  return trimmed
    .split('\n')
    .map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') || '&nbsp;'}</p>`)
    .join('')
}

export function forwardBody(target: string, messageId: string, comment: string, opts: { clientMessageId: string; displayName: string }) {
  return {
    targetThreadIds: [target],
    messageIds: [messageId],
    additionalMessage: {
      content: forwardCommentHtml(comment),
      messagetype: 'RichText/Html',
      contenttype: 'text',
      clientmessageid: opts.clientMessageId,
      imdisplayname: opts.displayName,
      properties: { formatVariant: 'TEAMS' }
    },
    templateId: FORWARD_TEMPLATE
  }
}

// Antwort: ein Eintrag je Ziel. Teams wertet jeden Eintrag außerhalb von 2xx oder mit error als Fehler.
export function forwardError(res: unknown): string | undefined {
  const list = Array.isArray(res) ? res : [res]
  for (const e of list) {
    const status = Number((e as any)?.statusCode)
    const error = (e as any)?.error
    if (error || !(status >= 200 && status <= 299)) {
      const detail = typeof error === 'string' ? error : error?.message || error?.code
      return detail ? `${status || '?'}: ${detail}` : String(status || '?')
    }
  }
  return undefined
}

// Weitergeleitete Nachricht beim Lesen: properties.originalMessageContext kommt als Objekt oder JSON-Text
export interface ForwardContext {
  from: string
  time?: number
  messageId?: string
  threadId?: string
}

export function parseForwardContext(v: unknown): ForwardContext | undefined {
  let o: any = v
  if (typeof v === 'string') {
    try {
      o = JSON.parse(v)
    } catch {
      return undefined
    }
  }
  if (!o || typeof o !== 'object' || typeof o.originalSender !== 'string') return undefined
  const time = o.originalSentTime ? Date.parse(String(o.originalSentTime)) || Number(o.originalSentTime) || undefined : undefined
  return {
    from: o.originalSender,
    ...(time ? { time } : {}),
    ...(o.messageId != null ? { messageId: String(o.messageId) } : {}),
    ...(o.originalThreadId ? { threadId: String(o.originalThreadId) } : {})
  }
}
