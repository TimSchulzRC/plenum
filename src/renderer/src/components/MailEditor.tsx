import { Button, Input, Popover, PopoverSurface, PopoverTrigger, ToggleButton, Tooltip } from '@fluentui/react-components'
import {
  Link20Regular,
  TextBold20Regular,
  TextBulletListLtr20Regular,
  TextClearFormatting20Regular,
  TextIndentDecreaseLtr20Regular,
  TextIndentIncreaseLtr20Regular,
  TextItalic20Regular,
  TextNumberListLtr20Regular,
  TextStrikethrough20Regular,
  TextUnderline20Regular
} from '@fluentui/react-icons'
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactElement } from 'react'
import { t } from '@shared/i18n'
import { hasFormatting, pastedMailHtml } from '../lib/mail-editor'
import { looksLikeMarkdown, markdownToMailHtml } from '../lib/mail-markdown'
import { mod, shortcut } from '../lib/platform'

export interface MailEditorHandle {
  focus(): void
}

// Was beim Einfügen ins Feld kommt: HTML mit Auszeichnung bereinigt, Markdown (etwa aus einem Chatbot)
// als Formatierung, sonst der reine Text. undefined: als Text einfügen.
export function clipboardHtml(html: string, text: string): string | undefined {
  if (html && hasFormatting(html)) return pastedMailHtml(html)
  if (text && looksLikeMarkdown(text)) return pastedMailHtml(markdownToMailHtml(text))
  return undefined
}

const STATES = ['bold', 'italic', 'underline', 'strikeThrough', 'insertUnorderedList', 'insertOrderedList'] as const
type State = (typeof STATES)[number]

// Adresse aus dem Link-Feld: Mailadressen als mailto:, ohne Schema https://
function linkUrl(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (/^[^\s@/:]+@[^\s@/]+\.[^\s@/]+$/.test(s)) return `mailto:${s}`
  if (/^(https?:|mailto:)/i.test(s)) return s
  if (/^[a-z][\w+.-]*:/i.test(s)) return ''
  return `https://${s}`
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Text einer Mail mit Formatierung wie in Outlook: Leiste über dem Feld, die üblichen Kürzel, Listen per
// „- “ oder „1. “ am Zeilenanfang. Eingefügtes behält Fett, Listen und Co., Markdown wird Formatierung.
export const MailEditor = forwardRef<
  MailEditorHandle,
  {
    placeholder: string
    // Text beim Öffnen, etwa aus einem gespeicherten Entwurf (HTML wie im Feld)
    initialHtml?: string
    autoFocus?: boolean
    disabled?: boolean
    // html wie im Feld, text als Klartext (für die Anzeige im Verlauf)
    onChange: (html: string, text: string) => void
    // Eingefügte oder hineingezogene Dateien ohne Text: als Anhang
    onFiles: (files: File[]) => void
  }
>(function MailEditor({ placeholder, initialHtml, autoFocus, disabled, onChange, onFiles }, ref) {
  const el = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<Partial<Record<State | 'link', boolean>>>({})
  const [empty, setEmpty] = useState(!initialHtml)
  // Strg+Umschalt+V: nur den Text einfügen
  const plainPaste = useRef(false)
  const dragging = useRef(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkText, setLinkText] = useState('')
  const linkRange = useRef<Range | null>(null)

  useImperativeHandle(ref, () => ({ focus: () => el.current?.focus() }), [])
  useEffect(() => {
    if (initialHtml && el.current) el.current.innerHTML = initialHtml
    if (autoFocus) el.current?.focus()
  }, [])

  const inside = (n: Node | null | undefined) => !!n && !!el.current?.contains(n)
  const range = () => {
    const sel = getSelection()
    return sel?.rangeCount && inside(sel.getRangeAt(0).commonAncestorContainer) ? sel.getRangeAt(0) : null
  }
  const linkAt = (r: Range | null) => {
    const n = r?.commonAncestorContainer
    const a = (n?.nodeType === Node.ELEMENT_NODE ? (n as Element) : n?.parentElement)?.closest('a')
    return a && inside(a) ? a : null
  }

  const inList = () => {
    const n = range()?.startContainer
    return !!(n?.nodeType === Node.ELEMENT_NODE ? (n as Element) : n?.parentElement)?.closest('li')
  }

  const refresh = () => {
    const r = range()
    if (!r) return
    const next: Partial<Record<State | 'link', boolean>> = { link: !!linkAt(r) }
    for (const s of STATES) next[s] = document.queryCommandState(s)
    setActive((cur) => (Object.keys(next).every((k) => cur[k as State] === next[k as State]) ? cur : next))
  }
  useEffect(() => {
    document.addEventListener('selectionchange', refresh)
    return () => document.removeEventListener('selectionchange', refresh)
  }, [])

  const changed = () => {
    const div = el.current
    if (!div) return
    // Ganz leer (nur noch <br> oder leere Zeilen): leeren, damit der Platzhalter erscheint
    const isEmpty = !div.textContent && !div.querySelector('li,img,table,hr')
    if (isEmpty && div.innerHTML) div.innerHTML = ''
    setEmpty(isEmpty)
    onChange(isEmpty ? '' : div.innerHTML, isEmpty ? '' : div.innerText)
    refresh()
  }

  const run = (cmd: string, value?: string) => {
    if (disabled) return
    if (!range()) el.current?.focus()
    document.execCommand(cmd, false, value)
    refresh()
  }

  const insert = (data: DataTransfer, plain: boolean) => {
    const text = data.getData('text/plain')
    const html = data.getData('text/html')
    if (!text && !html) {
      const files = [...data.files]
      if (files.length) onFiles(files)
      return
    }
    const clean = plain ? undefined : clipboardHtml(html, text)
    if (clean) document.execCommand('insertHTML', false, clean)
    else document.execCommand('insertText', false, text)
  }

  // „- “, „* “ oder „1. “ am Anfang einer Zeile startet eine Liste, wie in Outlook
  const autoList = () => {
    const sel = getSelection()
    const node = sel?.anchorNode
    if (!sel?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE || !inside(node)) return
    const before = node.textContent!.slice(0, sel.anchorOffset)
    const m = before.match(/^(?:([-*])|1[.)])[\s ]$/)
    if (!m || node.parentElement?.closest('li,pre,td,th')) return
    // Vor dem Zeichen steht nichts in derselben Zeile: davor ein Umbruch (Umschalt+Enter) oder der Anfang
    // des Absatzes
    let prev = node.previousSibling
    while (prev?.nodeType === Node.TEXT_NODE && !prev.textContent) prev = prev.previousSibling
    if (prev) {
      if (prev.nodeName !== 'BR') return
    } else {
      const start = document.createRange()
      start.setStart(node.parentElement?.closest('div,p,blockquote') ?? el.current!, 0)
      start.setEnd(node, 0)
      if (start.toString() !== '') return
    }
    const marker = document.createRange()
    marker.setStart(node, 0)
    marker.setEnd(node, sel.anchorOffset)
    sel.removeAllRanges()
    sel.addRange(marker)
    document.execCommand('delete')
    document.execCommand(m[1] ? 'insertUnorderedList' : 'insertOrderedList')
  }

  const openLink = () => {
    if (disabled) return
    const r = range()
    linkRange.current = r?.cloneRange() ?? null
    const a = linkAt(r)
    setLinkText(a?.getAttribute('href')?.replace(/^mailto:/i, '') ?? '')
    setLinkOpen(true)
  }
  const restore = () => {
    const r = linkRange.current
    el.current?.focus()
    if (!r) return
    const sel = getSelection()
    sel?.removeAllRanges()
    sel?.addRange(r)
  }
  const applyLink = () => {
    const url = linkUrl(linkText)
    setLinkOpen(false)
    restore()
    if (!url) return
    const r = range()
    const a = linkAt(r)
    if (a && r?.collapsed) {
      // Cursor im Link: den ganzen Link ändern
      a.setAttribute('href', url)
      changed()
    } else if (!r || r.collapsed) {
      document.execCommand('insertHTML', false, `<a href="${esc(url)}">${esc(url.replace(/^mailto:/i, ''))}</a>`)
    } else {
      document.execCommand('createLink', false, url)
    }
  }
  const removeLink = () => {
    setLinkOpen(false)
    restore()
    const a = linkAt(range())
    if (a) {
      const r = document.createRange()
      r.selectNodeContents(a)
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(r)
    }
    document.execCommand('unlink')
  }

  const tool = (key: State | 'link' | 'removeFormat' | 'outdent' | 'indent', icon: ReactElement, label: string, onClick?: () => void) => (
    <Tooltip key={key} content={label} relationship="label" positioning="above">
      <ToggleButton
        size="small"
        appearance="subtle"
        icon={icon}
        checked={key in active ? !!active[key as State] : false}
        disabled={disabled}
        // Fokus bleibt im Text, sonst wäre die Auswahl weg
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
      />
    </Tooltip>
  )

  return (
    <div className={`mail-editor${disabled ? ' disabled' : ''}`}>
      <div className="mail-format" role="toolbar" aria-label={t('Formatierung')}>
        {tool('bold', <TextBold20Regular />, `${t('Fett')} (${shortcut('B')})`, () => run('bold'))}
        {tool('italic', <TextItalic20Regular />, `${t('Kursiv')} (${shortcut('I')})`, () => run('italic'))}
        {tool('underline', <TextUnderline20Regular />, `${t('Unterstrichen')} (${shortcut('U')})`, () => run('underline'))}
        {tool('strikeThrough', <TextStrikethrough20Regular />, t('Durchgestrichen'), () => run('strikeThrough'))}
        <span className="mail-format-gap" />
        {tool('insertUnorderedList', <TextBulletListLtr20Regular />, t('Aufzählung'), () => run('insertUnorderedList'))}
        {tool('insertOrderedList', <TextNumberListLtr20Regular />, t('Nummerierung'), () => run('insertOrderedList'))}
        {tool('outdent', <TextIndentDecreaseLtr20Regular />, t('Einzug verkleinern'), () => run('outdent'))}
        {tool('indent', <TextIndentIncreaseLtr20Regular />, t('Einzug vergrößern'), () => run('indent'))}
        <span className="mail-format-gap" />
        <Popover
          open={linkOpen}
          // Öffnen über openLink, damit die Auswahl im Text gemerkt ist
          onOpenChange={(_e, d) => (d.open ? openLink() : setLinkOpen(false))}
          positioning="below-start"
          trapFocus
        >
          <PopoverTrigger disableButtonEnhancement>{tool('link', <Link20Regular />, `${t('Link')} (${shortcut('K')})`)}</PopoverTrigger>
          <PopoverSurface className="mail-link-popover">
            <form
              onSubmit={(e) => {
                // Das Popover hängt im React-Baum im Formular der Mail: dort käme das Absenden sonst an und
                // verschickte die Mail
                e.preventDefault()
                e.stopPropagation()
                applyLink()
              }}
            >
              <Input
                autoFocus
                size="small"
                value={linkText}
                onChange={(_e, d) => setLinkText(d.value)}
                placeholder={t('Webadresse oder E-Mail-Adresse')}
                aria-label={t('Link')}
              />
              <Button type="submit" size="small" appearance="primary" disabled={!linkUrl(linkText)}>
                {t('Übernehmen')}
              </Button>
              {active.link && (
                <Button size="small" appearance="subtle" onClick={removeLink}>
                  {t('Link entfernen')}
                </Button>
              )}
            </form>
          </PopoverSurface>
        </Popover>
        {tool('removeFormat', <TextClearFormatting20Regular />, t('Formatierung löschen'), () => run('removeFormat'))}
      </div>
      <div
        ref={el}
        className={`mail-editor-text${empty ? ' empty' : ''}`}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        data-placeholder={placeholder}
        contentEditable={!disabled}
        suppressContentEditableWarning
        spellCheck
        onInput={(e) => {
          const input = e.nativeEvent as InputEvent
          if (input.inputType === 'insertText' && (input.data === ' ' || input.data === ' ')) autoList()
          changed()
        }}
        onKeyDown={(e) => {
          const key = e.key.toLowerCase()
          if (mod(e) && e.shiftKey && key === 'v') {
            plainPaste.current = true
          } else if (mod(e) && !e.shiftKey && !e.altKey && (key === 'b' || key === 'i' || key === 'u')) {
            e.preventDefault()
            run(key === 'b' ? 'bold' : key === 'i' ? 'italic' : 'underline')
          } else if (mod(e) && !e.shiftKey && key === 'k') {
            e.preventDefault()
            openLink()
          } else if (e.key === 'Tab' && !mod(e) && !e.altKey && inList()) {
            // In Listen rückt Tab ein und aus, sonst geht der Fokus weiter
            e.preventDefault()
            run(e.shiftKey ? 'outdent' : 'indent')
          }
        }}
        onPaste={(e) => {
          e.preventDefault()
          const plain = plainPaste.current
          plainPaste.current = false
          insert(e.clipboardData, plain)
        }}
        onDragStart={() => (dragging.current = true)}
        onDragEnd={() => (dragging.current = false)}
        onDrop={(e) => {
          // Verschieben innerhalb des Felds macht der Browser selbst
          if (dragging.current) return
          e.preventDefault()
          const r = document.caretRangeFromPoint(e.clientX, e.clientY)
          if (r) {
            getSelection()?.removeAllRanges()
            getSelection()?.addRange(r)
          }
          insert(e.dataTransfer, false)
        }}
      />
    </div>
  )
})
