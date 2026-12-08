import type { MailAddress, MailAttachment, MailImages, MailMessage, MailReplyKind, MailSummary } from '@shared/types'
import { intlLocale, t } from '@shared/i18n'

// Empfänger und Betreff für Antworten und Weiterleitungen, wie Outlook sie vorschlägt.
// me: eigene Adressen des Kontos, die bei „Allen antworten“ wegfallen.
export function replyDraft(m: Pick<MailMessage, 'from' | 'to' | 'cc' | 'subject'> & { replyTo?: MailAddress[] }, kind: MailReplyKind, me: string[]): { to: string[]; cc: string[]; subject: string } {
  const mine = new Set(me.map((a) => a.toLowerCase()))
  const seen = new Set<string>()
  const pick = (list: (MailAddress | undefined)[]) => {
    const out: string[] = []
    for (const a of list) {
      const addr = a?.address?.trim()
      if (!addr || mine.has(addr.toLowerCase()) || seen.has(addr.toLowerCase())) continue
      seen.add(addr.toLowerCase())
      out.push(addr)
    }
    return out
  }
  // Platzhalter des Hauptprozesses für Mails ohne Betreff, in der Sprache der App
  const subject = m.subject === t('(Kein Betreff)') ? '' : m.subject
  // Präfix in der Sprache der App, wie Outlook (AW/WG auf Deutsch, RE/FW auf Englisch)
  if (kind === 'forward') return { to: [], cc: [], subject: /^(wg|fw|fwd):/i.test(subject) ? subject : t('WG: {subject}', { subject }) }
  const re = /^(aw|re):/i.test(subject) ? subject : t('AW: {subject}', { subject })
  // Gibt die Mail eine Antwortadresse an, geht die Antwort dorthin statt an den Absender
  const sender = m.replyTo?.length ? m.replyTo : [m.from]
  if (kind === 'reply') {
    // Eigene gesendete Mail beantworten: an die ursprünglichen Empfänger. Wer in Cc stand, bleibt in Cc
    // und lässt sich vor dem Senden entfernen.
    const fromMe = !m.replyTo?.length && !!m.from && mine.has(m.from.address.toLowerCase())
    const to = pick(fromMe ? m.to : sender)
    return { to, cc: pick(m.cc), subject: re }
  }
  const to = pick([...sender, ...m.to])
  return { to, cc: pick(m.cc), subject: re }
}

// Gemeinsamer Posteingang: Seiten aus mehreren Konten nach Eingang sortiert, neueste oben
export function mergeMail(lists: MailSummary[][]): MailSummary[] {
  return lists.flat().sort((a, b) => b.received - a.received)
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toLocaleString(intlLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
}

export function addressLabel(a?: MailAddress): string {
  if (!a) return ''
  return a.name || a.address
}

// Mail mit nachgeladenen Bildern: Bilder ins HTML, eingebettete Anhänge aus der Liste. Solange die
// Bilder fehlen, fehlen auch die Inline-Anhänge in der Liste, sonst spränge sie. Danach bleibt ein
// Inline-Anhang stehen, wenn er nicht geladen wurde, oder wenn das HTML ihn nicht nutzt und er kein
// Bild ist (etwa ein PDF, das ein Mailprogramm inline mitschickt). Inline-Bilder, die das HTML nicht
// nutzt, fallen weg wie in Outlook: Teams-Benachrichtigungen schicken solche Bilder mit.
export function withImages(m: MailMessage, imgs?: MailImages): MailMessage {
  if (!imgs) return { ...m, attachments: m.attachments.filter((a) => !a.isInline), inlineImages: {} }
  const embedded = (a: MailAttachment) => {
    const cid = imgs.cids[a.id]
    return !!cid && (m.body.includes(`cid:${cid}`) || (a.isInline && /^image\//i.test(a.contentType ?? '')))
  }
  return { ...m, attachments: m.attachments.filter((a) => !embedded(a)), inlineImages: imgs.images }
}
