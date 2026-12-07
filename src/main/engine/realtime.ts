/* eslint-disable @typescript-eslint/no-explicit-any */
// Liest Ereignisse des Chat-Dienstes, die der Chat-Trouter an {surl}/messaging zustellt (ein JSON-Ereignis je
// Anfrage, ältere Zustellungen auch als {eventMessages: [...]}).
// Ohne Abhängigkeiten, damit node --test die Datei direkt laden kann.

export type RealtimeKind =
  | 'typing'
  | 'read-receipt'
  | 'new-message'
  | 'message-update'
  | 'thread-update'
  | 'conversation-update'
  | 'thread-activity'
  | 'other'

export interface RealtimeEvent {
  kind: RealtimeKind
  conversationId?: string
  // Absender (bei Tippen und Lesebestätigungen)
  from?: string
  name?: string
  clear?: boolean
}

// Konversations-ID aus conversationLink, to oder id
// (".../v1/users/ME/conversations/19%3Aabc%40thread.v2/messages/123" -> "19:abc@thread.v2")
export function conversationOf(resource: any): string | undefined {
  const link = String(resource?.conversationLink || resource?.to || resource?.id || '')
  if (!link) return undefined
  const m = /(?:conversations|threads)\/([^;/?]+)/.exec(link)
  const id = decode(m ? m[1] : link.split(';')[0])
  return /^\d+:/.test(id) ? id : undefined
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

function classify(resourceType: string, messageType: string): RealtimeKind {
  switch (resourceType) {
    case 'NewMessage':
      if (/^Control\/(Clear)?Typing/i.test(messageType)) return 'typing'
      if (/^ThreadActivity\/MemberConsumptionHorizonUpdate/i.test(messageType)) return 'read-receipt'
      if (/^ThreadActivity\//i.test(messageType)) return 'thread-activity'
      if (/^Control\//i.test(messageType)) return 'other'
      return 'new-message'
    case 'MessageUpdate':
      return 'message-update'
    case 'ThreadUpdate':
      return 'thread-update'
    case 'ConversationUpdate':
      return 'conversation-update'
    default:
      return 'other'
  }
}

function eventOf(body: any): RealtimeEvent | null {
  if (!body || typeof body !== 'object' || typeof body.resourceType !== 'string') return null
  const resource = body.resource ?? {}
  const messageType = String(resource.messagetype ?? resource.messageType ?? '')
  const kind = classify(body.resourceType, messageType)
  const ev: RealtimeEvent = { kind, conversationId: conversationOf(resource) ?? conversationOf({ id: body.resourceLink }) }
  if (kind === 'typing') {
    const f = /contacts\/(\d+:[^/?]+)/.exec(String(resource.from ?? ''))
    if (f) ev.from = decode(f[1])
    if (typeof resource.imdisplayname === 'string') ev.name = resource.imdisplayname
    ev.clear = /ClearTyping/i.test(messageType)
  }
  // Lesebestätigung: content ist JSON mit dem Leser, {"user":"8:orgid:…","consumptionhorizon":"…"}
  if (kind === 'read-receipt') {
    try {
      const c = typeof resource.content === 'string' ? JSON.parse(resource.content) : resource.content
      if (typeof c?.user === 'string' && c.user) ev.from = c.user
    } catch {
      /* ignore */
    }
  }
  return ev
}

// Ereignisse aus dem Körper einer Anfrage, null wenn er kein lesbares Ereignis enthält
export function parseRealtimeEvents(body: string): RealtimeEvent[] | null {
  let json: any
  try {
    json = JSON.parse(body)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object') return null
  const list: unknown[] = Array.isArray(json.eventMessages) ? json.eventMessages : [json]
  const out = list.map(eventOf).filter((e): e is RealtimeEvent => !!e)
  return out.length > 0 ? out : null
}
