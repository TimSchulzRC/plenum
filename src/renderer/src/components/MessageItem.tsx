import { Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, PopoverTrigger, Tooltip } from '@fluentui/react-components'
import {
  MoreHorizontal20Regular,
  Copy20Regular,
  Edit20Regular,
  Delete20Regular,
  Call20Regular,
  DocumentText20Regular,
  Open16Regular,
  Video20Regular,
  Important16Filled,
  TextQuote20Regular,
  EmojiAdd20Regular,
  ChatMultiple20Regular,
  ArrowForward20Regular
} from '@fluentui/react-icons'
import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { intlLocale, t, uses12Hours } from '@shared/i18n'
import type { Message } from '@shared/types'
import { api } from '../api'
import { clock, duration, messageTime, sameDay } from '../lib/format'
import { fitImage, isImageOnly, reactionEmoji, renderMessageHtml, REACTIONS } from '../lib/html'
import { fullSizeImage } from '../lib/media'
import { PersonAvatar } from './Avatars'
import { ChatPersonPopover } from './ChatPersonPopover'
import { ReactionPicker } from './EmojiPicker'
import { FileIcon } from './FileIcon'
import { openForward } from './ForwardDialog'
import { openAttachment, openLink } from './FileViewer'
import { openImage } from './ImageViewer'

interface Props {
  msg: Message
  accountId: string
  myMri?: string
  myName?: string
  showHeader: boolean
  names: (mri: string) => string
  onReply?: (m: Message) => void
  onEdit?: (m: Message) => void
  // Kanalbeitrag: öffnet den Thread zum Antworten
  onThread?: (m: Message) => void
  onChanged?: () => void
}

export const MessageBody = memo(function MessageBody({
  msg,
  accountId,
  myMri,
  myName,
  names
}: {
  msg: Message
  accountId: string
  myMri?: string
  myName?: string
  names?: (mri: string) => string
}) {
  const fwd = msg.forwarded
  const forwardName = fwd ? fwd.fromName || names?.(fwd.from) || '' : ''
  const html = useMemo(
    () => renderMessageHtml(msg.html, accountId, { myMri, myName, mentions: msg.mentions, forwarded: fwd ? { name: forwardName, time: fwd.time } : undefined }),
    [msg.html, msg.mentions, accountId, myMri, myName, fwd, forwardName]
  )
  const body = useRef<HTMLDivElement>(null)
  // Bilder ohne Größenangabe bekommen sie nach dem Laden (siehe fitImage), auch solche aus
  // dem Cache, die schon vor dem Effekt fertig waren
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    const fit = (img: EventTarget | null) => {
      if (img instanceof HTMLImageElement && img.classList.contains('msg-image') && !img.hasAttribute('width') && img.naturalWidth)
        fitImage(img, img.naturalWidth, img.naturalHeight)
    }
    el.querySelectorAll('img').forEach(fit)
    const onLoad = (e: Event) => fit(e.target)
    el.addEventListener('load', onLoad, true)
    return () => el.removeEventListener('load', onLoad, true)
  }, [html])
  if (msg.kind === 'deleted') return <div className="msg-deleted">{t('Diese Nachricht wurde gelöscht.')}</div>
  return (
    <>
      {msg.subject && <div className="subject">{msg.subject}</div>}
      {msg.importance && (
        <div style={{ color: 'var(--danger-fg)', fontSize: 12, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2 }}>
          <Important16Filled /> {msg.importance === 'urgent' ? t('DRINGEND') : t('WICHTIG')}
        </div>
      )}
      {html ? (
        <div
          ref={body}
          dangerouslySetInnerHTML={{ __html: html }}
          onClick={(e) => {
            const target = e.target as HTMLElement
            if (target instanceof HTMLImageElement && target.classList.contains('msg-image')) {
              e.preventDefault()
              // Alle Bilder desselben Verlaufs, damit die Großansicht durch sie blättern kann
              const scope = target.closest('.messages') ?? e.currentTarget
              const imgs = [...scope.querySelectorAll<HTMLImageElement>('img.msg-image')].filter((i) => i.currentSrc || i.src)
              openImage(
                imgs.map((i) => {
                  const preview = i.currentSrc || i.src
                  return { src: fullSizeImage(preview), preview }
                }),
                imgs.indexOf(target)
              )
              return
            }
            const a = target.closest('a')
            if (a?.href) {
              e.preventDefault()
              openLink(accountId, a.href, a.textContent ?? undefined)
              return
            }
            const quote = target.closest<HTMLElement>('.quote[data-mid]')
            if (quote) jumpToMessage(quote.dataset['mid'] ?? '')
          }}
          onContextMenu={(e) => {
            const target = e.target as HTMLElement
            if (!(target instanceof HTMLImageElement) || !target.classList.contains('msg-image')) return
            e.preventDefault()
            void api.imageAction(fullSizeImage(target.currentSrc || target.src), 'menu', e.clientX, e.clientY)
          }}
        />
      ) : msg.kind === 'card' ? (
        <div style={{ color: 'var(--fg-3)', fontStyle: 'italic' }}>{t('Karte (in Teams anzeigen)')}</div>
      ) : msg.kind === 'unknown' ? (
        <div style={{ color: 'var(--fg-3)', fontStyle: 'italic' }}>{t('Nicht unterstützter Inhalt ({type})', { type: msg.type })}</div>
      ) : null}
      {msg.attachments.length > 0 && (
        <div className="attachments">
          {msg.attachments.map((a, i) => (
            <button key={i} className="attachment" disabled={!a.url} onClick={() => openAttachment(accountId, a)}>
              <FileIcon name={a.name} />
              <span className="attachment-name">{a.name}</span>
            </button>
          ))}
        </div>
      )}
    </>
  )
})

export function Reactions({ msg, accountId, myMri, names, onChanged }: { msg: Message; accountId: string; myMri?: string; names: (m: string) => string; onChanged?: () => void }): JSX.Element | null {
  if (msg.reactions.length === 0) return null
  return (
    <div className="reactions">
      {msg.reactions.map((r) => {
        const mine = !!myMri && r.users.some((u) => u.mri === myMri)
        const who = r.users.map((u) => (u.mri === myMri ? t('Du') : names(u.mri))).join(', ')
        return (
          <Tooltip key={r.key} content={who} relationship="description">
            <button
              className={`reaction ${mine ? 'mine' : ''}`}
              onClick={() => void api.setReaction(accountId, msg.conversationId, msg.id, r.key, !mine).then(() => onChanged?.())}
            >
              <span>{reactionEmoji(r.key)}</span>
              <span>{r.users.length}</span>
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

// Nachricht mit Kopf (Bild, Name, Zeit): neuer Absender, mehr als fünf Minuten oder ein neuer Tag seit
// der vorigen, nach einer Anruf- oder Systemzeile, und jede mit Betreff. Gilt im Chat und im Thread.
export function startsGroup(prev: Message | undefined, m: Message): boolean {
  return !prev || prev.from !== m.from || m.time - prev.time > 5 * 60_000 || prev.kind !== 'text' || !sameDay(prev.time, m.time) || !!m.subject
}

// Zur zitierten Nachricht springen und sie kurz hervorheben
function jumpToMessage(id: string): void {
  if (!id) return
  const row = document.querySelector<HTMLElement>(`.msg-row[data-mid="${CSS.escape(id)}"]`)
  if (!row) return
  row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  row.classList.remove('flash')
  void row.offsetWidth
  row.classList.add('flash')
  setTimeout(() => row.classList.remove('flash'), 1600)
}

// Leiste über der Nachricht. Wird so verschoben, dass sie im sichtbaren Chatbereich bleibt:
// seitlich nach innen, und unter die Nachricht, wenn oben kein Platz ist.
function HoverToolbar({ children }: { children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const box = el?.closest<HTMLElement>('.messages')
    if (!el || !box) return
    el.style.transform = ''
    el.style.top = ''
    el.classList.remove('below')
    const b = box.getBoundingClientRect()
    const pad = 8
    const col = el.closest('.msg-col')
    if (el.getBoundingClientRect().top < b.top + box.clientTop + pad && col && el.parentElement) {
      // Unter die ganze Nachricht samt Reaktionen, 4px Abstand wie oben
      el.classList.add('below')
      el.style.top = `${Math.round(col.getBoundingClientRect().bottom - el.parentElement.getBoundingClientRect().top + 4)}px`
    }
    const r = el.getBoundingClientRect()
    const left = b.left + box.clientLeft + pad
    const right = b.left + box.clientLeft + box.clientWidth - pad
    let dx = 0
    if (r.right > right) dx = right - r.right
    if (r.left + dx < left) dx = left - r.left
    if (dx) el.style.transform = `translateX(${Math.round(dx)}px)`
  })
  return (
    <div ref={ref} className="msg-toolbar">
      {children}
    </div>
  )
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3|[#*0-9]\ufe0f?\u20e3)+$/u
function isEmojiOnly(msg: Message): boolean {
  if (msg.kind !== 'text' || msg.attachments.length || msg.subject) return false
  const t = msg.text.replace(/\s+/g, '')
  if (!t || t.length > 24) return false
  if (/<img(?![^>]*Emoji)/i.test(msg.html) && !/emoticon|Emoji/i.test(msg.html)) return false
  return EMOJI_ONLY.test(t)
}

export const MessageItem = memo(function MessageItem({ msg, accountId, myMri, myName, showHeader, names, onReply, onEdit, onThread, onChanged }: Props) {
  const [hover, setHover] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  if (msg.kind === 'system') {
    return msg.systemText ? <div className="msg-system">{msg.systemText}</div> : null
  }
  if (msg.kind === 'call') {
    // Zwischenstände einer Aufzeichnung zeigen wir nicht, die fertige Nachricht folgt
    if (!msg.systemText) return null
    const rec = msg.recording
    if (rec?.status === 'ready') {
      const what = rec.transcriptOnly ? t('Transkript') : t('Aufzeichnung')
      return (
        <div style={{ display: 'flex' }}>
          <div className="msg-recording">
            <span className="rec-icon">{rec.transcriptOnly ? <DocumentText20Regular /> : <Video20Regular />}</span>
            <div className="rec-body">
              <b>{rec.title || what}</b>
              <span>
                {[rec.title ? what : '', rec.durationSec ? duration(rec.durationSec) : '', clock(msg.time)].filter(Boolean).join(' · ')}
              </span>
            </div>
            {rec.url && (
              <Tooltip content={t('In OneDrive öffnen, dort zeigt Microsoft Video und Transkript an')} relationship="description">
                <button className="rec-open" onClick={() => void api.openExternal(rec.url!)}>
                  {t('Öffnen')}
                  <Open16Regular />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      )
    }
    return (
      <div style={{ display: 'flex' }}>
        <div className="msg-call">
          {rec ? rec.transcriptOnly ? <DocumentText20Regular /> : <Video20Regular /> : /video/i.test(msg.systemText ?? '') ? <Video20Regular /> : <Call20Regular />}
          <span>{msg.systemText}</span>
          <span style={{ color: 'var(--fg-3)' }}>{clock(msg.time)}</span>
        </div>
      </div>
    )
  }
  const mine = msg.isMine
  const imageOnly = msg.kind === 'text' && !msg.subject && !msg.importance && msg.attachments.length === 0 && isImageOnly(msg.html)
  const canEdit = mine && !!onEdit && msg.kind === 'text'
  const react = (key: string) => {
    const has = msg.reactions.find((r) => r.key === key)?.users.some((u) => u.mri === myMri)
    void api.setReaction(accountId, msg.conversationId, msg.id, key, !has).then(() => onChanged?.())
  }
  const showToolbar = (hover || menuOpen || pickerOpen) && msg.kind !== 'deleted' && !msg.pending
  const author = msg.fromName || names(msg.from)
  // Profilkarte nur für Teams-Nutzer (8:…), Bots und Telefonnummern haben kein Profil
  const profile = !mine && msg.from.startsWith('8:')
  return (
    <div className={`msg-row ${mine ? 'mine' : ''} ${showHeader ? 'first' : ''}`} data-mid={msg.id}>
      {!mine && (
        <div className="msg-avatar">
          {showHeader &&
            (profile ? (
              <ChatPersonPopover accountId={accountId} mri={msg.from} name={author}>
                <button className="msg-author-avatar" aria-label={t('Profil von {name}', { name: author })}>
                  <PersonAvatar mri={msg.from} name={author} size={32} />
                </button>
              </ChatPersonPopover>
            ) : (
              <PersonAvatar mri={msg.from} name={author} size={32} />
            ))}
        </div>
      )}
      <div className="msg-col" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
        {showHeader && (
          <div className="msg-meta">
            {!mine &&
              (profile ? (
                <ChatPersonPopover accountId={accountId} mri={msg.from} name={author}>
                  <button className="msg-author" title={t('Profil anzeigen')}>
                    {author}
                  </button>
                </ChatPersonPopover>
              ) : (
                <b>{author}</b>
              ))}
            <span title={new Date(msg.time).toLocaleString(intlLocale(), { hour12: uses12Hours() })}>{messageTime(msg.time)}</span>
            {msg.pending && <span>{t('Wird gesendet …')}</span>}
            {msg.failed && <span style={{ color: 'var(--danger-fg)' }}>{t('Fehler beim Senden')}</span>}
          </div>
        )}
        <div className={`bubble ${msg.importance ? 'important' : ''} ${msg.reactions.length ? 'has-reactions' : ''} ${isEmojiOnly(msg) ? 'emoji-only' : ''} ${imageOnly ? 'image-only' : ''}`} style={msg.pending ? { opacity: 0.6 } : undefined}>
          <MessageBody msg={msg} accountId={accountId} myMri={myMri} myName={myName} names={names} />
          {msg.editedTime && msg.kind !== 'deleted' && <span className="edited">{t('Bearbeitet')}</span>}
          {showToolbar && (
            <HoverToolbar>
              {REACTIONS.map((r) => (
                <button key={r.key} title={t(r.label)} onClick={() => react(r.key)}>
                  {r.emoji}
                </button>
              ))}
              <Popover open={pickerOpen} onOpenChange={(_e, d) => setPickerOpen(d.open)} positioning="below-end" trapFocus>
                <PopoverTrigger disableButtonEnhancement>
                  <button className="tool" title={t('Weitere Reaktionen')}>
                    <EmojiAdd20Regular />
                  </button>
                </PopoverTrigger>
                <PopoverSurface style={{ padding: 0 }}>
                  <ReactionPicker
                    onPick={(id) => {
                      setPickerOpen(false)
                      react(id)
                    }}
                  />
                </PopoverSurface>
              </Popover>
              <span className="sep" />
              {onThread && (
                <Tooltip content={t('Im Thread antworten')} relationship="label">
                  <button className="tool" onClick={() => onThread(msg)}>
                    <ChatMultiple20Regular />
                  </button>
                </Tooltip>
              )}
              {canEdit && (
                <Tooltip content={t('Bearbeiten')} relationship="label">
                  <button className="tool" onClick={() => onEdit(msg)}>
                    <Edit20Regular />
                  </button>
                </Tooltip>
              )}
              {onReply && (
                <Tooltip content={t('Zitieren')} relationship="label">
                  <button className="tool" onClick={() => onReply(msg)}>
                    <TextQuote20Regular />
                  </button>
                </Tooltip>
              )}
              <Menu positioning="below-end" open={menuOpen} onOpenChange={(_e, d) => setMenuOpen(d.open)}>
                <MenuTrigger disableButtonEnhancement>
                  <button className="tool" title={t('Weitere Optionen')}>
                    <MoreHorizontal20Regular />
                  </button>
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {onReply && (
                      <MenuItem icon={<TextQuote20Regular />} onClick={() => onReply(msg)}>
                        {t('Zitieren')}
                      </MenuItem>
                    )}
                    {msg.kind === 'text' && (
                      <MenuItem icon={<ArrowForward20Regular />} onClick={() => openForward(accountId, msg)}>
                        {t('Weiterleiten')}
                      </MenuItem>
                    )}
                    <MenuItem icon={<Copy20Regular />} onClick={() => void navigator.clipboard.writeText(msg.text)}>
                      {t('Text kopieren')}
                    </MenuItem>
                    {canEdit && (
                      <MenuItem icon={<Edit20Regular />} onClick={() => onEdit(msg)}>
                        {t('Bearbeiten')}
                      </MenuItem>
                    )}
                    {mine && (
                      <MenuItem
                        icon={<Delete20Regular />}
                        onClick={() => {
                          if (confirm(t('Nachricht löschen?'))) void api.deleteMessage(accountId, msg.conversationId, msg.id).then(() => onChanged?.())
                        }}
                      >
                        {t('Löschen')}
                      </MenuItem>
                    )}
                  </MenuList>
                </MenuPopover>
              </Menu>
            </HoverToolbar>
          )}
        </div>
        <Reactions msg={msg} accountId={accountId} myMri={myMri} names={names} onChanged={onChanged} />
      </div>
    </div>
  )
})
