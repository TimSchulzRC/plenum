import { Popover, PopoverSurface, PopoverTrigger, Tooltip } from '@fluentui/react-components'
import {
  Attach20Regular,
  Dismiss12Regular,
  Document20Regular,
  Emoji20Regular,
  Gif20Regular,
  Send20Filled,
  Send20Regular,
  TextBold20Regular,
  TextItalic20Regular,
  TextUnderline20Regular,
  Important20Regular,
  Dismiss16Regular,
  Delete20Regular,
  TextBulletListLtr20Regular
} from '@fluentui/react-icons'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { ChatFile, Gif, Message, Person } from '@shared/types'
import { getDraft, setDraft } from '../lib/drafts'
import { useDraftReload } from '../lib/agent'
import { shortcutAt } from '../lib/emoji-shortcuts'
import { gifHtml } from '../lib/gif'
import { EMOJI_SHORTCUTS } from '../lib/html'
import { fileSize } from '../lib/mail'
import { releaseGuards, useStore } from '../store'
import { PersonAvatar } from './Avatars'
import { UnicodeEmojiPicker } from './EmojiPicker'
import { GifPicker } from './GifPicker'
import { mod } from '../lib/platform'

export interface ComposerHandle {
  focus(): void
  insertText(t: string): void
  setContent(html: string): void
  // Bilder landen im Text, alle anderen Dateien als Anhang
  addFiles(files: File[], at?: { x: number; y: number }): void
}

export interface SendPayload {
  html: string
  text: string
  subject?: string
  importance?: 'normal' | 'high' | 'urgent'
  files: ChatFile[]
}

interface Props {
  placeholder?: string
  onSend: (p: SendPayload) => Promise<void> | void
  onTyping?: () => void
  replyTo?: Message | null
  onCancelReply?: () => void
  withSubject?: boolean
  compact?: boolean
  autoFocus?: boolean
  disabled?: boolean
  onCancel?: () => void
  // Unter diesem Schlüssel bleibt der Entwurf erhalten. Ohne (z. B. beim Bearbeiten) wird nichts gespeichert.
  draftKey?: string
  // Personen für @-Erwähnungen zum eingegebenen Namensanfang. Ohne gibt es keine Erwähnungen.
  mentionSearch?: (q: string) => Person[] | Promise<Person[]>
  // GIF-Suche, leer für die beliebten. Ohne gibt es keinen GIF-Knopf.
  gifSearch?: (q: string) => Promise<Gif[]>
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'])
const MAX_IMAGE_BYTES = 25 * 1024 * 1024

// Teams selbst lässt viel größere Dateien zu. Die Bytes gehen hier aber einmal komplett durch den
// Speicher und über IPC, darum eine Grenze, die das noch verträgt.
const MAX_FILE_BYTES = 250 * 1024 * 1024

type PendingFile = ChatFile & { key: number; size: number }

const isImage = (f: File) => IMAGE_TYPES.has(f.type)

// Angehängte Dateien eines Entwurfs. Nur für die Sitzung: Die Bytes passen nicht in den localStorage.
const draftFiles = new Map<string, PendingFile[]>()
// Das Hauptfenster darf seine Oberfläche nicht freigeben, solange Anhänge nur hier liegen (store.ts)
// Auch nicht während eines Sendens: Schlägt es fehl, holt das Eingabefeld den Entwurf aus seinem Speicher zurück
let sendsInFlight = 0
releaseGuards.push(() => sendsInFlight === 0 && draftFiles.size === 0 && !document.querySelector('.composer-files .chip-file'))
// Offene Eingabefelder je Entwurf, damit ein fehlgeschlagenes Senden dort landet, wo der Entwurf gerade steht
type Restore = (html: string, subject: string, files: PendingFile[]) => boolean
const liveComposers = new Map<string, Restore>()
// Fortlaufend über alle Eingabefelder, damit zurückgeholte Anhänge keine Schlüssel doppelt vergeben
let nextFileKey = 0

function caretToEnd(el: HTMLElement): void {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}

// Text vor der Schreibmarke: @ am Anfang oder nach einem Leerzeichen, danach bis zu zwei Wörter
// („@Anna B“), wie Teams es beim Tippen eines Namens zulässt. Direkt nach dem @ kein Leerzeichen,
// sonst würde „Treffen @ 10“ die Liste öffnen.
const MENTION_QUERY = /(?:^|[\s\u00a0(])@((?:[^\s\u00a0@]{1,40}(?:[ \u00a0][^\s\u00a0@]{0,40})?)?)$/

const hasContent = (el: HTMLElement) => el.innerText.trim() !== '' || !!el.querySelector('img')

// Eingabefeld, Betreff und Anhänge unter dem Schlüssel ablegen, leer löscht den Entwurf
function storeDraft(key: string | undefined, el: HTMLElement | null, subject: string, files: PendingFile[]): void {
  if (!key || !el) return
  if (files.length) draftFiles.set(key, files)
  else draftFiles.delete(key)
  const content = hasContent(el)
  const sub = subject.trim()
  if (!content && !sub && files.length === 0) return setDraft(key, null)
  const text = el.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) || (el.querySelector('img') ? t('Bild') : '') || sub || files.map((f) => f.name).join(', ')
  setDraft(key, { html: content ? el.innerHTML : '', subject: sub || undefined, text })
}

// Dateien aus der Zwischenablage. Bilder nur, wenn sie das Kopierte selbst sind: Word und Excel legen
// neben dem Text ein Bild der Auswahl ab, dann soll der Text ankommen. Andere Dateien (aus dem
// Finder kopiert) kommen immer als Anhang.
function clipboardFiles(data: DataTransfer): File[] {
  const files = [...data.files]
  const others = files.filter((f) => !isImage(f))
  const images = files.filter(isImage)
  if (images.length === 0 || data.types.includes('text/rtf')) return others
  const html = data.getData('text/html')
  if (html && !/<img\b/i.test(html)) return others
  return files
}

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error(t('Datei nicht lesbar')))
    r.readAsDataURL(file)
  })
}

// Anzeigegröße im Chat, wie Teams sie mitschickt: höchstens 400 × 300, Seitenverhältnis bleibt
async function imageTag(file: File): Promise<string> {
  const url = await readDataUrl(file)
  const img = new Image()
  img.src = url
  await img.decode().catch(() => undefined)
  const w = img.naturalWidth
  const h = img.naturalHeight
  const scale = w && h ? Math.min(1, 400 / w, 300 / h) : 1
  const size = w && h ? ` width="${Math.max(1, Math.round(w * scale))}" height="${Math.max(1, Math.round(h * scale))}"` : ''
  return `<img src="${url}"${size}>`
}

function normalizeHtml(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement
  // Zeilen aus <div> werden zu <p>
  clone.querySelectorAll('div').forEach((d) => {
    const p = document.createElement('p')
    p.innerHTML = d.innerHTML
    d.replaceWith(p)
  })
  let html = clone.innerHTML.trim()
  html = html.replace(/(<br\s*\/?>\s*)+$/i, '')
  if (!/^<(p|ul|ol|blockquote|pre)/i.test(html)) {
    // Text vor dem ersten Block in <p> fassen
    const firstBlock = html.search(/<(p|ul|ol|blockquote|pre)\b/i)
    if (firstBlock === -1) html = `<p>${html}</p>`
    else html = `<p>${html.slice(0, firstBlock)}</p>${html.slice(firstBlock)}`
  }
  // Links klickbar machen
  html = html.replace(/(^|[\s>])(https?:\/\/[^\s<]+)/g, (_m, pre: string, url: string) => `${pre}<a href="${url}">${url}</a>`)
  return html
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { placeholder, onSend, onTyping, replyTo, onCancelReply, withSubject, compact, autoFocus, disabled, onCancel, draftKey, mentionSearch, gifSearch },
  ref
) {
  const editor = useRef<HTMLDivElement>(null)
  const [empty, setEmpty] = useState(true)
  // In den Einstellungen abschaltbar, fehlt der Wert: an
  const emojiShortcuts = useStore((s) => s.settings?.emojiShortcuts !== false)
  const [subject, setSubjectState] = useState('')
  const subjectRef = useRef('')
  const setSubject = (v: string) => {
    subjectRef.current = v
    setSubjectState(v)
  }
  const [important, setImportant] = useState(false)
  const [sending, setSending] = useState(false)
  const [showFormat, setShowFormat] = useState(false)
  const [dropping, setDropping] = useState(false)
  const [files, setFilesState] = useState<PendingFile[]>([])
  // Senden liest die Anhänge direkt nach dem Einlesen, bevor React neu gezeichnet hat
  const filesRef = useRef<PendingFile[]>([])
  const setFiles = (next: PendingFile[] | ((cur: PendingFile[]) => PendingFile[])) => {
    filesRef.current = typeof next === 'function' ? next(filesRef.current) : next
    setFilesState(filesRef.current)
  }
  const picker = useRef<HTMLInputElement>(null)
  const lastTyping = useRef(0)
  // Bilder werden erst gelesen, dann eingefügt. Enter direkt danach wartet darauf.
  const inserting = useRef<Promise<void>>(Promise.resolve())
  // Zählt hoch, wenn setContent den Entwurf ersetzt. Ein wartendes Senden bricht dann ab.
  const draftId = useRef(0)
  const keyRef = useRef(draftKey)
  keyRef.current = draftKey
  const saveDraft = () => storeDraft(keyRef.current, editor.current, subjectRef.current, filesRef.current)

  // @-Erwähnung: getippter Namensanfang, Treffer und wo im Text das @ steht
  const [mentionQ, setMentionQ] = useState<string | null>(null)
  // Treffer mit der Anfrage, zu der sie gehören. Solange die Suche zum aktuellen Text läuft,
  // zeigt die Liste noch die alten, wählen lässt sich aber erst mit den neuen.
  const [mentionHits, setMentionHits] = useState<{ q: string | null; people: Person[] }>({ q: null, people: [] })
  const [mentionActive, setMentionActive] = useState(0)
  const mentionAt = useRef<{ node: Text; start: number; end: number } | null>(null)
  const searchRef = useRef(mentionSearch)
  searchRef.current = mentionSearch
  const mentionResults = mentionHits.people
  const mentionOpen = mentionQ !== null && mentionResults.length > 0
  const mentionPending = mentionQ !== null && mentionHits.q !== mentionQ
  const closeMention = () => {
    mentionAt.current = null
    setMentionQ(null)
    setMentionHits({ q: null, people: [] })
  }
  const checkMention = () => {
    const el = editor.current
    const sel = window.getSelection()
    if (!searchRef.current || !el || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return closeMention()
    const r = sel.getRangeAt(0)
    const node = r.startContainer
    if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return closeMention()
    const m = (node.textContent ?? '').slice(0, r.startOffset).match(MENTION_QUERY)
    if (!m) return closeMention()
    mentionAt.current = { node: node as Text, start: r.startOffset - m[1].length - 1, end: r.startOffset }
    setMentionQ(m[1].replace(/\u00a0/g, ' '))
  }
  useEffect(() => {
    if (mentionQ === null) return
    // Eine Antwort, die erst nach der nächsten Eingabe ankommt, verwerfen
    let alive = true
    const timer = setTimeout(() => {
      void Promise.resolve(searchRef.current?.(mentionQ) ?? [])
        .catch(() => [])
        .then((r) => {
          if (!alive) return
          setMentionHits({ q: mentionQ, people: r.slice(0, 8) })
          setMentionActive(0)
        })
    }, 120)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [mentionQ])
  // „@Name“ durch die Erwähnung ersetzen. Der Hauptprozess macht daraus das Teams-Format (engine/mentions.ts).
  const pickMention = (p: Person) => {
    const el = editor.current
    const at = mentionAt.current
    closeMention()
    if (!el || !at || !el.contains(at.node)) return
    el.focus()
    const range = document.createRange()
    range.setStart(at.node, Math.min(at.start, at.node.length))
    range.setEnd(at.node, Math.min(at.end, at.node.length))
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
    document.execCommand('insertHTML', false, `<span class="mention" contenteditable="false" data-mri="${escapeHtml(p.mri)}">${escapeHtml(p.displayName)}</span>&nbsp;`)
    setEmpty(false)
  }

  // Emoji- und GIF-Auswahl: Das Suchfeld nimmt den Fokus, darum merken wir uns vorher die Schreibmarke
  const caretInEditor = (): Range | null => {
    const sel = window.getSelection()
    const r = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    return r && editor.current?.contains(r.startContainer) ? r.cloneRange() : null
  }
  // Fokus zurück ins Feld und die gemerkte Schreibmarke setzen, ohne eine ans Ende
  const restoreCaret = (el: HTMLDivElement, at: Range | null) => {
    el.focus()
    const sel = window.getSelection()
    if (at && el.contains(at.startContainer)) {
      sel?.removeAllRanges()
      sel?.addRange(at)
    } else {
      caretToEnd(el)
    }
  }

  const [emojiOpen, setEmojiOpen] = useState(false)
  const emojiAt = useRef<Range | null>(null)
  const pickEmoji = (text: string) => {
    setEmojiOpen(false)
    const el = editor.current
    if (!el || disabled) return
    restoreCaret(el, emojiAt.current)
    emojiAt.current = null
    document.execCommand('insertText', false, text)
    setEmpty(false)
  }

  const [gifOpen, setGifOpen] = useState(false)
  const gifAt = useRef<Range | null>(null)
  const pickGif = (gif: Gif) => {
    setGifOpen(false)
    const el = editor.current
    if (!el || disabled) return
    restoreCaret(el, gifAt.current)
    gifAt.current = null
    // Die Titel von Giphy enden schon auf „GIF“ (Cat Chilling GIF)
    document.execCommand('insertHTML', false, gifHtml(gif, gif.title || 'GIF'))
    setEmpty(false)
    saveDraft()
  }

  // Kürzel wie :D vor der Schreibmarke in das Emoji verwandeln, wie Teams beim Tippen. gap ist das
  // Leerzeichen, das gerade dahinter getippt wurde (1), beim Senden oder Zeilenumbruch 0. Über
  // insertText, damit ⌘Z das Kürzel zurückholt.
  const replaceShortcut = (gap: 0 | 1) => {
    if (!emojiShortcuts) return
    const el = editor.current
    const sel = window.getSelection()
    if (!el || !sel || sel.rangeCount === 0 || !sel.isCollapsed) return
    const caret = sel.getRangeAt(0)
    const node = caret.startContainer
    if (node.nodeType !== Node.TEXT_NODE || !el.contains(node)) return
    const end = caret.startOffset - gap
    const text = node.textContent ?? ''
    if (end < 0 || (gap && !/[\s\u00a0]/.test(text[end] ?? ''))) return
    const hit = shortcutAt(text.slice(0, end), EMOJI_SHORTCUTS)
    if (!hit) return
    const range = document.createRange()
    range.setStart(node, end - hit.length)
    range.setEnd(node, caret.startOffset)
    sel.removeAllRanges()
    sel.addRange(range)
    document.execCommand('insertText', false, hit.emoji + (gap ? ' ' : ''))
  }

  // Entwurf des Agenten für diesen Chat: neu laden, auch wenn der Chat schon offen ist
  const reload = useDraftReload((r) => (r.key === draftKey ? r.n : 0))
  // Gespeicherten Entwurf zurückholen: beim Öffnen und wenn das Bearbeiten einer Nachricht endet
  useLayoutEffect(() => {
    const el = editor.current
    if (!draftKey || !el) return
    const d = getDraft(draftKey)
    const att = draftFiles.get(draftKey) ?? []
    if (!d && att.length === 0) return
    draftId.current++
    el.innerHTML = d?.html ?? ''
    setSubject(d?.subject ?? '')
    if (d?.subject) setShowFormat(true)
    setFiles(att)
    setEmpty(!hasContent(el))
    if (document.activeElement === el || reload) {
      el.focus()
      caretToEnd(el)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, reload])

  const addImages = (files: File[], at?: { x: number; y: number }) => {
    const draft = draftId.current
    inserting.current = inserting.current.then(() => insertImages(files, draft, at)).catch((e: Error) => alert(t('Bild konnte nicht eingefügt werden: {error}', { error: e.message })))
  }

  // Dateien als Anhang einlesen. Senden wartet darauf wie auf eingefügte Bilder.
  const attachFiles = (list: File[]) => {
    if (disabled || list.length === 0) return
    const draft = draftId.current
    const tooBig = list.filter((f) => f.size > MAX_FILE_BYTES)
    if (tooBig.length) alert(t('{files}: Dateien dürfen hier höchstens 250 MB groß sein.', { files: tooBig.map((f) => f.name).join(', ') }))
    const empty = list.filter((f) => f.size === 0)
    if (empty.length) alert(t('{files}: Die Datei ist leer.', { files: empty.map((f) => f.name).join(', ') }))
    const ok = list.filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES)
    if (ok.length === 0) return
    inserting.current = inserting.current
      .then(async () => {
        const read = await Promise.all(
          ok.map(async (f) => ({ key: ++nextFileKey, name: f.name || t('Datei'), contentType: f.type || 'application/octet-stream', size: f.size, data: new Uint8Array(await f.arrayBuffer()) }))
        )
        if (draft !== draftId.current) return
        setFiles((cur) => [...cur, ...read])
        saveDraft()
      })
      .catch((e: Error) => alert(t('Datei konnte nicht angehängt werden: {error}', { error: e.message })))
  }

  const addFiles = (list: File[], at?: { x: number; y: number }) => {
    const images = list.filter(isImage)
    if (images.length) addImages(images, at)
    attachFiles(list.filter((f) => !isImage(f)))
  }

  // Bilder an der Schreibmarke einfügen, bei Drag & Drop an der Stelle, wo sie abgelegt wurden
  const insertImages = async (files: File[], draft: number, at?: { x: number; y: number }) => {
    const el = editor.current
    if (!el || disabled || files.length === 0 || draft !== draftId.current) return
    const tooBig = files.filter((f) => f.size > MAX_IMAGE_BYTES)
    if (tooBig.length) alert(t('{files}: Bilder dürfen höchstens 25 MB groß sein.', { files: tooBig.map((f) => f.name || t('Bild')).join(', ') }))
    const ok = files.filter((f) => f.size <= MAX_IMAGE_BYTES)
    if (ok.length === 0) return
    const tags = await Promise.all(ok.map(imageTag))
    // Inzwischen wird eine andere Nachricht bearbeitet: Das Bild gehörte zum alten Entwurf
    if (draft !== draftId.current) return
    el.focus()
    const sel = window.getSelection()
    const dropAt = at ? document.caretRangeFromPoint(at.x, at.y) : null
    if (dropAt && el.contains(dropAt.startContainer)) {
      sel?.removeAllRanges()
      sel?.addRange(dropAt)
    } else if (!sel || sel.rangeCount === 0 || !el.contains(sel.getRangeAt(0).startContainer)) {
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    document.execCommand('insertHTML', false, tags.join(''))
    setEmpty(false)
  }

  useImperativeHandle(ref, () => ({
    focus: () => {
      const el = editor.current
      if (!el) return
      // Ein zurückgeholter Entwurf wird am Ende weitergeschrieben. focus() allein setzt die Marke an den Anfang.
      const sel = window.getSelection()
      const inside = !!sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).startContainer)
      el.focus()
      if (!inside) caretToEnd(el)
    },
    insertText: (t: string) => {
      editor.current?.focus()
      document.execCommand('insertText', false, t)
      setEmpty(false)
    },
    setContent: (html: string) => {
      const el = editor.current
      if (!el) return
      draftId.current++
      el.innerHTML = html
      setFiles([])
      setEmpty(el.innerText.trim() === '')
      el.focus()
      caretToEnd(el)
    },
    addFiles
  }))

  // Fehlgeschlagene Nachricht zurückholen, vor dem, was inzwischen getippt wurde
  const restoreFailed = (html: string, sub: string, att: PendingFile[]): boolean => {
    const el = editor.current
    if (!el) return false
    el.innerHTML = hasContent(el) ? `${html}<br>${el.innerHTML}` : html
    if (document.activeElement === el) caretToEnd(el)
    setFiles((cur) => [...att, ...cur])
    setEmpty(false)
    setSubject(subjectRef.current || sub)
    saveDraft()
    return true
  }
  const restoreRef = useRef(restoreFailed)
  restoreRef.current = restoreFailed
  // Im Layout-Effekt wie das Zurückholen des Entwurfs, damit beides zum selben Stand gehört
  useLayoutEffect(() => {
    if (!draftKey) return
    const fn: Restore = (...a) => restoreRef.current(...a)
    liveComposers.set(draftKey, fn)
    return () => {
      if (liveComposers.get(draftKey) === fn) liveComposers.delete(draftKey)
    }
  }, [draftKey])

  const send = async () => {
    // Ein Kürzel ganz am Ende („ok :D“ und gleich Enter) zählt wie in Teams auch
    replaceShortcut(0)
    const key = keyRef.current
    const draftAtEnter = draftId.current
    await inserting.current
    if (draftAtEnter !== draftId.current) return
    const el = editor.current
    if (!el || sending) return
    const text = el.innerText.trim()
    const attached = filesRef.current
    if (!text && !el.querySelector('img') && attached.length === 0) return
    let html = text || el.querySelector('img') ? normalizeHtml(el) : ''
    if (replyTo) {
      const preview = escapeHtml(replyTo.text.slice(0, 200))
      html =
        `<blockquote itemscope="" itemtype="http://schema.skype.com/Reply" itemid="${replyTo.id}">` +
        `<strong itemprop="mri" itemid="${replyTo.from}">${escapeHtml(replyTo.fromName)}</strong>` +
        `<span itemprop="time" itemid="${replyTo.id}"></span><p itemprop="preview">${preview}</p></blockquote>` +
        html
    }
    setSending(true)
    sendsInFlight++
    // Sofort leeren: Was während des Sendens getippt wird, gehört zur nächsten Nachricht.
    const draft = el.innerHTML
    const draftSubject = subject
    el.innerHTML = ''
    setEmpty(true)
    setSubject('')
    setFiles([])
    storeDraft(key, el, '', [])
    try {
      await onSend({
        html,
        text,
        subject: withSubject && showFormat && draftSubject.trim() ? draftSubject.trim() : undefined,
        importance: important ? 'high' : undefined,
        files: attached.map(({ name, contentType, data }) => ({ name, contentType, data }))
      })
      setImportant(false)
      onCancelReply?.()
    } catch (e) {
      // Zurück in das Eingabefeld, das diesen Entwurf gerade zeigt. Ist keins offen (anderer Chat,
      // oder hier wird inzwischen eine Nachricht bearbeitet), vor den gespeicherten Entwurf.
      // Bearbeiten (ohne Schlüssel) nur zurückholen, solange dieselbe Bearbeitung noch läuft
      const sameEdit = keyRef.current === undefined && draftId.current === draftAtEnter
      const target = key ? liveComposers.get(key) : sameEdit ? restoreFailed : undefined
      const restored = target?.(draft, draftSubject, attached) ?? false
      if (!restored && key) {
        const cur = getDraft(key)
        const holder = document.createElement('div')
        holder.innerHTML = cur?.html ? `${draft}<br>${cur.html}` : draft
        storeDraft(key, holder, cur?.subject || draftSubject, [...attached, ...(draftFiles.get(key) ?? [])])
      }
      alert(t('Nachricht konnte nicht gesendet werden: {error}', { error: (e as Error).message }))
    } finally {
      sendsInFlight--
      setSending(false)
      el.focus()
    }
  }

  return (
    <div className="composer-wrap" style={compact ? { padding: '8px 0 0' } : undefined}>
      <div
        className={`composer ${dropping ? 'drop' : ''}`}
        onDragOver={(e) => {
          if (disabled || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDropping(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
        }}
        onDrop={(e) => {
          setDropping(false)
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.stopPropagation()
          addFiles([...e.dataTransfer.files], { x: e.clientX, y: e.clientY })
        }}
      >
        {replyTo && (
          <div className="reply-to">
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{replyTo.fromName}</b>
              <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{replyTo.text}</div>
            </div>
            <button className="icon-btn" style={{ width: 20, height: 20 }} onClick={onCancelReply}>
              <Dismiss16Regular />
            </button>
          </div>
        )}
        {/* Wie in Teams: Der Betreff erscheint erst mit der Formatierung */}
        {withSubject && showFormat && (
          <input
            className="subject-input"
            placeholder={t('Betreff hinzufügen')}
            value={subject}
            onChange={(e) => {
              setSubject(e.target.value)
              saveDraft()
            }}
          />
        )}
        <div
          ref={editor}
          className="editor"
          contentEditable={!disabled}
          suppressContentEditableWarning
          data-placeholder={placeholder ?? t('Nachricht eingeben')}
          autoFocus={autoFocus}
          onInput={(e) => {
            const input = e.nativeEvent as InputEvent
            if (input.inputType === 'insertText' && (input.data === ' ' || input.data === '\u00a0')) replaceShortcut(1)
            const el = editor.current
            const isEmpty = !el || (el.innerText.trim() === '' && !el.querySelector('img'))
            if (isEmpty && el) el.innerHTML = ''
            setEmpty(isEmpty)
            saveDraft()
            if (onTyping && Date.now() - lastTyping.current > 4000) {
              lastTyping.current = Date.now()
              onTyping()
            }
            checkMention()
          }}
          onKeyUp={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) checkMention()
          }}
          onMouseUp={() => checkMention()}
          onBlur={closeMention}
          onKeyDown={(e) => {
            if (mentionOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault()
              const n = mentionResults.length
              setMentionActive((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
            } else if ((mentionOpen || mentionPending) && ((e.key === 'Enter' && !e.shiftKey && !e.altKey) || e.key === 'Tab') && !e.nativeEvent.isComposing) {
              // Während die Suche zum getippten Namen läuft, weder senden noch einen alten Treffer nehmen
              e.preventDefault()
              if (!mentionPending) pickMention(mentionResults[mentionActive] ?? mentionResults[0])
            } else if ((mentionOpen || mentionPending) && e.key === 'Escape') {
              e.preventDefault()
              closeMention()
            } else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              // Zeilenumbruch: Kürzel davor noch umwandeln, der Umbruch selbst passiert danach wie gewohnt
              replaceShortcut(0)
            } else if (mod(e) && e.key === 'b') {
              e.preventDefault()
              document.execCommand('bold')
            } else if (mod(e) && e.key === 'i') {
              e.preventDefault()
              document.execCommand('italic')
            } else if (mod(e) && e.key === 'u') {
              e.preventDefault()
              document.execCommand('underline')
            } else if (e.key === 'Escape' && replyTo) {
              onCancelReply?.()
            } else if (e.key === 'Escape' && onCancel && empty) {
              onCancel()
            }
          }}
          onPaste={(e) => {
            e.preventDefault()
            const pasted = clipboardFiles(e.clipboardData)
            if (pasted.length) {
              addFiles(pasted)
              return
            }
            const text = e.clipboardData.getData('text/plain')
            document.execCommand('insertText', false, text)
          }}
        />
        {mentionOpen && (
          <div className="mention-picker" role="listbox" aria-label={t('Person erwähnen')}>
            {mentionResults.map((p, i) => (
              <div
                key={p.mri}
                role="option"
                aria-selected={i === mentionActive}
                className={`person-row ${i === mentionActive ? 'active' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setMentionActive(i)}
                onClick={() => pickMention(p)}
              >
                <PersonAvatar mri={p.mri} name={p.displayName} size={24} />
                <div style={{ minWidth: 0 }}>
                  <div className="p-name">{p.displayName}</div>
                  {p.jobTitle && <div className="p-sub">{p.jobTitle}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div className="composer-files">
            {files.map((f) => (
              <span key={f.key} className="mail-attachment chip-file">
                <Document20Regular className="file-icon" />
                <span className="att-name" title={f.name}>
                  {f.name}
                </span>
                <span className="att-size">{fileSize(f.size)}</span>
                <button
                  type="button"
                  className="icon-btn"
                  title={t('Entfernen')}
                  onClick={() => {
                    setFiles((cur) => cur.filter((x) => x.key !== f.key))
                    saveDraft()
                  }}
                >
                  <Dismiss12Regular />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="tools">
          <Tooltip content={t('Formatieren')} relationship="label">
            <button className={`icon-btn ${showFormat ? 'active' : ''}`} onClick={() => setShowFormat(!showFormat)}>
              <TextBold20Regular />
            </button>
          </Tooltip>
          {showFormat && (
            <>
              <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => document.execCommand('italic')} title={t('Kursiv')}>
                <TextItalic20Regular />
              </button>
              <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => document.execCommand('underline')} title={t('Unterstrichen')}>
                <TextUnderline20Regular />
              </button>
              <button className="icon-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => document.execCommand('insertUnorderedList')} title={t('Aufzählung')}>
                <TextBulletListLtr20Regular />
              </button>
            </>
          )}
          <Popover
            positioning="above-start"
            withArrow
            open={emojiOpen}
            onOpenChange={(_e, d) => {
              if (d.open) emojiAt.current = caretInEditor()
              setEmojiOpen(d.open)
            }}
          >
            <PopoverTrigger disableButtonEnhancement>
              <button className="icon-btn" title={t('Emoji')} onMouseDown={(e) => e.preventDefault()}>
                <Emoji20Regular />
              </button>
            </PopoverTrigger>
            <PopoverSurface style={{ padding: 0 }}>
              <UnicodeEmojiPicker onPick={pickEmoji} />
            </PopoverSurface>
          </Popover>
          {gifSearch && (
            <Popover
              positioning="above-start"
              withArrow
              open={gifOpen}
              onOpenChange={(_e, d) => {
                if (d.open) gifAt.current = caretInEditor()
                setGifOpen(d.open)
              }}
            >
              <PopoverTrigger disableButtonEnhancement>
                <button className="icon-btn" title={t('GIF')} disabled={disabled} onMouseDown={(e) => e.preventDefault()}>
                  <Gif20Regular />
                </button>
              </PopoverTrigger>
              <PopoverSurface style={{ padding: 0 }}>
                <GifPicker search={gifSearch} onPick={pickGif} />
              </PopoverSurface>
            </Popover>
          )}
          <Tooltip content={t('Datei anhängen')} relationship="label">
            <button className="icon-btn" disabled={disabled} onClick={() => picker.current?.click()}>
              <Attach20Regular />
            </button>
          </Tooltip>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.currentTarget.files ?? [])])
              e.currentTarget.value = ''
              editor.current?.focus()
            }}
          />
          <Tooltip content={t('Als wichtig markieren')} relationship="label">
            <button className={`icon-btn ${important ? 'active' : ''}`} onClick={() => setImportant(!important)} style={important ? { color: 'var(--danger-fg)' } : undefined}>
              <Important20Regular />
            </button>
          </Tooltip>
          <div className="grow" />
          {onCancel && (
            <Tooltip content={t('Verwerfen')} relationship="label">
              <button className="icon-btn" onClick={onCancel}>
                <Delete20Regular />
              </button>
            </Tooltip>
          )}
          <button className="send-btn" disabled={(empty && files.length === 0) || sending || disabled} onClick={() => void send()} title={t('Senden (Eingabetaste)')}>
            {empty && files.length === 0 ? <Send20Regular /> : <Send20Filled />}
          </button>
        </div>
      </div>
    </div>
  )
})
