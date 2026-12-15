import { Button, Menu, MenuDivider, MenuItem, MenuItemRadio, MenuList, MenuPopover, MenuTrigger, Popover, PopoverSurface, PopoverTrigger, Spinner, Tooltip } from '@fluentui/react-components'
import {
  Add20Regular,
  ArrowSync20Regular,
  ArrowUp20Filled,
  ChevronDown12Regular,
  ChevronRight12Regular,
  Chat16Regular,
  Checkmark12Regular,
  Delete20Regular,
  Document16Regular,
  Dismiss12Regular,
  Dismiss20Regular,
  DismissCircle12Regular,
  FolderOpen20Regular,
  History20Regular,
  MoreHorizontal20Regular,
  ShieldKeyhole16Regular,
  Mail16Regular,
  People16Regular,
  Person16Regular,
  ShieldQuestion20Regular,
  Sparkle20Regular,
  Stop20Filled
} from '@fluentui/react-icons'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { orderAccounts, primaryAccountId } from '@shared/accounts'
import { AGENT_PERMISSION_MODES, chatUnread, groupAgentItems, isAgentPermissionMode, type AgentAttachment, type AgentItem, type AgentRef, type AgentRow, type AgentStatus, type AgentToolItem } from '@shared/agent'
import { t, tn } from '@shared/i18n'
import { searchChannels, searchChats } from '@shared/search'
import type { MailSummary, Person } from '@shared/types'
import { api } from '../api'
import { listTime } from '../lib/format'
import { addressLabel, fileSize } from '../lib/mail'
import { isMac, shortcut } from '../lib/platform'
import { ClaudeInstall } from './ClaudeInstall'
import { AgentChatList } from './AgentChatList'
import { clipboardFiles } from '../lib/clipboard'
import {
  addAgentFiles,
  addAgentRef,
  deleteChat,
  removeAgentFile,
  openAgentHref,
  pendingRefs,
  permissionModeLabel,
  retitleChat,
  openChatFolder,
  setChatPermissionMode,
  useGlobalPermissionMode,
  refreshStatus,
  removeAgentRef,
  selectChat,
  sendToAgent,
  setAgentOpen,
  setAgentWidth,
  useAgent
} from '../lib/agent'
import { useMailAccounts, useStore } from '../store'

// Seitenleiste rechts neben dem Inhalt: Chat mit Claude Code über Plenums Daten. Was offen ist, geht als
// Bezug mit, weitere Mails, Chats und Personen kommen per @ dazu.
export function AgentPanel(): JSX.Element | null {
  const open = useAgent((s) => s.open)
  const width = useAgent((s) => s.width)
  const ready = useAgent((s) => !!s.status?.cli.found && !!s.status.auth?.loggedIn)
  // Die eigene Seite des Agenten zeigt denselben Chat, dort bleibt die Leiste zu
  const onPage = useStore((s) => s.view === 'agent')
  const drop = useAgentDrop(ready)
  if (!open || onPage) return null
  return (
    <aside className={`agent-panel${drop.dropping ? ' agent-drop' : ''}`} style={{ width }} aria-label={t('Agent')} data-drop-label={t('Zum Anhängen ablegen')} {...drop.handlers}>
      <WidthHandle />
      <Header ready={ready} />
      <AgentPanelBody />
    </aside>
  )
}

// Verlauf mit Eingabe oder, solange Claude Code fehlt oder nicht angemeldet ist, die Einrichtung
export function AgentPanelBody(): JSX.Element {
  const status = useAgent((s) => s.status)
  const ready = !!status?.cli.found && !!status.auth?.loggedIn
  return ready ? <Conversation /> : <Setup status={status} />
}

// Dateien auf Leiste oder Seite ziehen: Sie gehen mit der nächsten Frage mit
export function useAgentDrop(enabled: boolean): {
  dropping: boolean
  handlers: { onDragOver(e: DragEvent): void; onDragLeave(e: DragEvent): void; onDrop(e: DragEvent): void }
} {
  const [dropping, setDropping] = useState(false)
  return {
    dropping,
    handlers: {
      onDragOver: (e) => {
        if (!enabled || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDropping(true)
      },
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      },
      onDrop: (e) => {
        setDropping(false)
        if (!enabled || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        void addAgentFiles([...e.dataTransfer.files])
      }
    }
  }
}

function WidthHandle(): JSX.Element {
  const drag = useRef<{ x: number; w: number }>(undefined)
  const end = () => {
    if (!drag.current) return
    drag.current = undefined
    document.documentElement.classList.remove('col-resizing')
  }
  return (
    <div
      className="agent-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Breite der Spalte')}
      title={t('Ziehen ändert die Breite, Doppelklick setzt sie zurück')}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, w: useAgent.getState().width }
        document.documentElement.classList.add('col-resizing')
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d) setAgentWidth(d.w - (e.clientX - d.x))
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => setAgentWidth(380)}
    />
  )
}

function Header({ ready }: { ready: boolean }): JSX.Element {
  const chats = useAgent((s) => s.chats)
  const chatId = useAgent((s) => s.chatId)
  const title = chats.find((c) => c.id === chatId)?.title
  return (
    <div className="agent-header">
      <Sparkle20Regular className="agent-mark" />
      <div className="agent-title" title={title}>
        {title || t('Agent')}
      </div>
      {chatId && <RetitleSpinner chatId={chatId} />}
      {ready && (
        <>
          <ChatsButton />
          <button className="icon-btn" title={t('Neuer Chat')} disabled={!chatId} onClick={() => void selectChat(null)}>
            <Add20Regular />
          </button>
          {chatId && <ChatMenu chatId={chatId} />}
        </>
      )}
      <button className="icon-btn" title={t('Schließen ({shortcut})', { shortcut: shortcut('J') })} onClick={() => setAgentOpen(false)}>
        <Dismiss20Regular />
      </button>
    </div>
  )
}

// Chatliste wie auf der Seite des Agenten. Der Punkt am Knopf zeigt, dass ein anderer Chat auf dich wartet.
function ChatsButton(): JSX.Element {
  const [open, setOpen] = useState(false)
  const count = useAgent((s) => s.chats.length)
  const pending = useAgent((s) => s.chats.some((c) => c.id !== s.chatId && (c.waiting || (chatUnread(c) && !c.done))))
  return (
    <Popover open={open} onOpenChange={(_e, d) => setOpen(d.open)} positioning="below-end" trapFocus>
      <PopoverTrigger disableButtonEnhancement>
        <button className="icon-btn agent-chats-btn" title={t('Chats')} aria-label={pending ? t('Chats, einer wartet auf dich') : t('Chats')} disabled={!count}>
          <History20Regular />
          {pending && <span className="agent-chats-dot" />}
        </button>
      </PopoverTrigger>
      <PopoverSurface className="agent-chats-popover">
        <AgentChatList onPick={() => setOpen(false)} />
      </PopoverSurface>
    </Popover>
  )
}

// Neben dem Titel, solange das Titelmodell ihn neu erzeugt
export function RetitleSpinner({ chatId }: { chatId: string }): JSX.Element | null {
  const busy = useAgent((s) => s.retitling.includes(chatId))
  return busy ? <Spinner size="extra-tiny" title={t('Titel wird neu erzeugt …')} /> : null
}

// Selten gebraucht, deshalb im Menü: Titel neu erzeugen, Ordner des Chats, Rechte nur für diesen Chat und Löschen
export function ChatMenu({ chatId }: { chatId: string }): JSX.Element {
  const own = useAgent((s) => s.chats.find((c) => c.id === chatId)?.permissionMode)
  const retitling = useAgent((s) => s.retitling.includes(chatId))
  const global = useGlobalPermissionMode()
  return (
    <Menu positioning="below-end">
      <MenuTrigger disableButtonEnhancement>
        <button className="icon-btn" title={t('Weitere Aktionen')}>
          <MoreHorizontal20Regular />
        </button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          <MenuItem icon={<ArrowSync20Regular />} disabled={retitling} onClick={() => void retitleChat(chatId)}>
            {t('Titel neu erzeugen')}
          </MenuItem>
          <MenuItem icon={<FolderOpen20Regular />} onClick={() => void openChatFolder(chatId)}>
            {isMac ? t('Ordner im Finder zeigen') : t('Ordner öffnen')}
          </MenuItem>
          <Menu>
            <MenuTrigger disableButtonEnhancement>
              <MenuItem icon={<ShieldKeyhole16Regular />}>{t('Rechte in diesem Chat')}</MenuItem>
            </MenuTrigger>
            <MenuPopover>
              <MenuList
                checkedValues={{ mode: [own ?? 'settings'] }}
                onCheckedValueChange={(_e, d) => {
                  const v = d.checkedItems[0]
                  setChatPermissionMode(chatId, isAgentPermissionMode(v) ? v : null)
                }}
              >
                <MenuItemRadio name="mode" value="settings">
                  {t('Wie in den Einstellungen ({mode})', { mode: permissionModeLabel(global) })}
                </MenuItemRadio>
                <MenuDivider />
                {AGENT_PERMISSION_MODES.map((m) => (
                  <MenuItemRadio key={m} name="mode" value={m}>
                    {permissionModeLabel(m)}
                  </MenuItemRadio>
                ))}
              </MenuList>
            </MenuPopover>
          </Menu>
          <MenuDivider />
          <MenuItem icon={<Delete20Regular />} onClick={() => void deleteChat(chatId)}>
            {t('Chat löschen')}
          </MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}

// Hinweis über der Eingabe, solange ein Chat anders darf als in den Einstellungen
function ModeNote(): JSX.Element | null {
  const chatId = useAgent((s) => s.chatId)
  const own = useAgent((s) => s.chats.find((c) => c.id === s.chatId)?.permissionMode)
  const global = useGlobalPermissionMode()
  if (!chatId || !own || own === global) return null
  return (
    <div className="agent-mode-note">
      <ShieldKeyhole16Regular />
      <span className="grow">{t('In diesem Chat: {mode}', { mode: permissionModeLabel(own) })}</span>
      <button className="agent-link-btn" onClick={() => setChatPermissionMode(chatId, null)}>
        {t('Wie in den Einstellungen')}
      </button>
    </div>
  )
}

// ---------- Einrichtung: Claude Code finden und anmelden ----------

function Setup({ status }: { status?: AgentStatus }): JSX.Element {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  // Die Anleitung sucht im Hintergrund weiter. Dabei bleibt sie stehen, statt kurz der Ladeanzeige zu weichen.
  const missing = useRef(false)
  if (status && !status.checking && !status.cli.found) missing.current = true
  if (!status || (status.checking && !status.cli.found && !missing.current))
    return (
      <div className="agent-setup">
        <Spinner size="small" label={t('Claude Code wird gesucht …')} />
      </div>
    )
  if (!status.cli.found)
    return (
      <div className="agent-setup">
        <h3>{t('Claude Code fehlt')}</h3>
        <p>{t('Der Agent arbeitet mit Claude Code auf diesem Rechner und deinem eigenen Claude-Abo.')}</p>
        <ClaudeInstall error={status.cli.error} />
        <div className="agent-row">
          <Button onClick={() => void refreshStatus(true)}>{t('Erneut suchen')}</Button>
          <Button appearance="subtle" onClick={() => useStore.getState().openSettings('agent')}>
            {t('Pfad festlegen')}
          </Button>
        </div>
      </div>
    )
  const signIn = status.signIn
  const start = async (method: 'claudeai' | 'console') => {
    setBusy(true)
    try {
      await api.agentSignIn(method)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="agent-setup">
      <h3>{t('Bei Claude anmelden')}</h3>
      <p>{t('Plenum startet dafür die Anmeldung von Claude Code. Danach nutzt der Agent dein Abo, wie Claude Code im Terminal.')}</p>
      {!signIn ? (
        <div className="agent-col">
          <Button appearance="primary" disabled={busy} onClick={() => void start('claudeai')}>
            {t('Mit Claude-Abo anmelden')}
          </Button>
          <Button disabled={busy} onClick={() => void start('console')}>
            {t('Mit Anthropic Console anmelden')}
          </Button>
          {status.checking && <Spinner size="tiny" />}
        </div>
      ) : (
        <div className="agent-col">
          {signIn.url ? (
            <p>
              {t('Der Browser ist offen. Falls nicht:')}{' '}
              <a href={signIn.url} onClick={(e) => (e.preventDefault(), void api.openExternal(signIn.url!))}>
                {t('Anmeldeseite öffnen')}
              </a>
            </p>
          ) : (
            <Spinner size="tiny" label={t('Anmeldung startet …')} />
          )}
          <p className="agent-muted">{t('Zeigt die Seite einen Code, füge ihn hier ein.')}</p>
          <div className="agent-row">
            <input className="agent-input" value={code} placeholder={t('Code')} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code.trim() && (void api.agentSignInCode(code.trim()), setCode(''))} />
            <Button
              appearance="primary"
              disabled={!code.trim()}
              onClick={() => {
                void api.agentSignInCode(code.trim())
                setCode('')
              }}
            >
              {t('Senden')}
            </Button>
          </div>
          {signIn.error && <p className="agent-error">{signIn.error}</p>}
          <Button appearance="subtle" onClick={() => void api.agentSignInCancel()}>
            {t('Abbrechen')}
          </Button>
        </div>
      )}
    </div>
  )
}

// ---------- Verlauf ----------

const EMPTY: AgentItem[] = []

function Conversation(): JSX.Element {
  const chatId = useAgent((s) => s.chatId)
  const items = useAgent((s) => (s.chatId ? (s.items[s.chatId] ?? EMPTY) : EMPTY))
  const running = useAgent((s) => !!s.chatId && !!s.chats.find((c) => c.id === s.chatId)?.running)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  // Unten bleiben, solange der Nutzer nicht hochgescrollt hat
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [items])
  useEffect(() => {
    pinned.current = true
  }, [chatId])

  const rows = useMemo(() => groupAgentItems(items), [items])
  const last = items[items.length - 1]
  const thinking = running && (!last || last.kind === 'user' || (last.kind === 'tool' && last.state !== 'running') || (last.kind === 'permission' && last.state !== 'pending'))
  return (
    <>
      <div
        className="agent-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {items.length === 0 ? (
          <Welcome />
        ) : (
          rows.map((row) => <Item key={row.id} chatId={chatId!} item={row} />)
        )}
        {thinking && (
          <div className="agent-thinking">
            <Spinner size="extra-tiny" />
            {t('Denkt nach …')}
          </div>
        )}
      </div>
      <Input running={running} />
    </>
  )
}

function Welcome(): JSX.Element {
  const focus = useAgent((s) => (s.useFocus ? s.focus : null))
  const refs = useAgent((s) => s.refs)
  const subject = refs[0] ?? focus
  const ideas =
    subject?.kind === 'mail'
      ? [t('Fasse diese Mail kurz zusammen.'), t('Schreib einen Antwortentwurf.'), t('Was wird von mir erwartet?')]
      : subject?.kind === 'chat'
        ? [t('Was ist hier noch offen?'), t('Fasse die letzten Nachrichten zusammen.'), t('Schreib eine Antwort.')]
        : [t('Welche Mails von heute brauchen noch eine Antwort?'), t('Was steht heute in meinem Kalender?'), t('Worum ging es zuletzt in meinen Chats?')]
  return (
    <div className="agent-welcome">
      <Sparkle20Regular />
      <p>{subject ? t('Frag etwas zu „{title}“.', { title: subject.title }) : t('Frag nach Mails, Chats und Terminen. Mit @ hängst du eine Mail, einen Chat oder eine Person an.')}</p>
      <div className="agent-ideas">
        {ideas.map((idea) => (
          <button key={idea} className="agent-idea" onClick={() => void sendToAgent(idea)}>
            {idea}
          </button>
        ))}
      </div>
    </div>
  )
}

function Item({ chatId, item }: { chatId: string; item: AgentRow }): JSX.Element {
  switch (item.kind) {
    case 'user':
      return (
        <div className="agent-user">
          {item.files && item.files.length > 0 && (
            <div className="agent-chips">
              {item.files.map((f) => (
                <FileChip key={f.path} file={f} />
              ))}
            </div>
          )}
          {item.refs.length > 0 && (
            <div className="agent-chips">
              {item.refs.map((r) => (
                <RefChip key={`${r.kind}|${r.accountId}|${r.id}`} ref_={r} />
              ))}
            </div>
          )}
          {item.text && <div className="agent-bubble">{item.text}</div>}
        </div>
      )
    case 'assistant':
      return <Markdown text={item.text} streaming={item.streaming} />
    case 'tools':
      return <ToolGroup tools={item.items} settled={item.settled} />
    case 'permission':
      return <Permission chatId={chatId} item={item} />
    case 'notice':
      return <div className={`agent-notice ${item.tone}`}>{item.text}</div>
  }
}

// Werkzeugzeilen eines Schritts. Sind sie durch und kommt danach die Antwort, klappen sie zu einer Zeile zusammen.
function ToolGroup({ tools, settled }: { tools: AgentToolItem[]; settled: boolean }): JSX.Element {
  const [open, setOpen] = useState(false)
  const rows = tools.map((x) => <ToolRow key={x.id} item={x} />)
  if (!settled) return <>{rows}</>
  const failed = tools.some((x) => x.state === 'error')
  const labels = [...new Set(tools.map((x) => x.label))].join(' · ')
  return (
    <div className="agent-tools">
      <button className="agent-tool agent-tools-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="agent-tool-icon">{open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}</span>
        <span className="agent-tool-label">{tn(tools.length, '{n} Schritt', '{n} Schritte')}</span>
        {!open && <span className="agent-tool-detail">{labels}</span>}
        {failed && <DismissCircle12Regular className="agent-tools-failed" />}
      </button>
      {open && <div className="agent-tools-list">{rows}</div>}
    </div>
  )
}

function ToolRow({ item }: { item: AgentToolItem }): JSX.Element {
  return (
    <div className={`agent-tool ${item.state}`} title={item.detail}>
      <span className="agent-tool-icon">{item.state === 'running' ? <Spinner size="extra-tiny" /> : item.state === 'error' ? <DismissCircle12Regular /> : <Checkmark12Regular />}</span>
      <span className="agent-tool-label">{item.label}</span>
      {item.detail && <span className="agent-tool-detail">{item.detail}</span>}
    </div>
  )
}

function Permission({ chatId, item }: { chatId: string; item: Extract<AgentItem, { kind: 'permission' }> }): JSX.Element {
  const answer = (a: 'allow' | 'deny') => void api.answerAgentPermission(chatId, item.id, a)
  return (
    <div className={`agent-permission ${item.state}`}>
      <div className="agent-permission-head">
        <ShieldQuestion20Regular />
        <span>{item.state === 'pending' ? t('Darf der Agent das?') : item.state === 'allowed' ? t('Erlaubt') : t('Abgelehnt')}</span>
      </div>
      <div className="agent-permission-label">{item.label}</div>
      {item.detail && <pre className="agent-code">{item.detail}</pre>}
      {item.state === 'pending' && (
        <div className="agent-row">
          <Button size="small" appearance="primary" onClick={() => answer('allow')}>
            {t('Erlauben')}
          </Button>
          <Button size="small" appearance="subtle" onClick={() => answer('deny')}>
            {t('Ablehnen')}
          </Button>
        </div>
      )}
    </div>
  )
}

// Antworten als Markdown. plenum://-Links öffnen Mail oder Chat in der App, andere Links im Browser.
const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    }
  }
})
const SAFE_URI = /^(?:(?:https?|mailto|tel|plenum):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i

export function agentMarkdownHtml(text: string): string {
  const html = md.parse(text, { async: false })
  return DOMPurify.sanitize(html, {
    ALLOWED_URI_REGEXP: SAFE_URI,
    FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'img'],
    FORBID_ATTR: ['style', 'id']
  })
}

const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }): JSX.Element {
  const html = useMemo(() => agentMarkdownHtml(text), [text])
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    e.preventDefault()
    const href = a.getAttribute('href') ?? ''
    if (openAgentHref(href)) return
    if (/^(https?|mailto):/i.test(href)) void api.openExternal(href)
  }
  return <div className={`agent-answer${streaming ? ' streaming' : ''}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
})

function RefChip({ ref_, onRemove, muted }: { ref_: AgentRef; onRemove?: () => void; muted?: boolean }): JSX.Element {
  const Icon = ref_.kind === 'mail' ? Mail16Regular : ref_.kind === 'person' ? Person16Regular : ref_.kind === 'chat' ? Chat16Regular : People16Regular
  const clickable = ref_.kind === 'mail' || ref_.kind === 'chat'
  return (
    <span className={`agent-chip${muted ? ' muted' : ''}`} title={[ref_.title, ref_.subtitle].filter(Boolean).join(' · ')}>
      <Icon />
      <span
        className={`agent-chip-label${clickable ? ' link' : ''}`}
        onClick={clickable ? () => openAgentHref(`plenum://${ref_.kind}/${encodeURIComponent(ref_.accountId)}/${encodeURIComponent(ref_.id)}`) : undefined}
      >
        {ref_.title}
      </span>
      {onRemove && (
        <button className="agent-chip-x" title={t('Entfernen')} onClick={onRemove}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  )
}

// Datei, die der Nutzer dem Agenten gegeben hat: Vorschaubild bei Bildern, sonst Symbol und Name
function FileChip({ file, onRemove }: { file: { name: string; size: number; thumb?: AgentAttachment['thumb'] }; onRemove?: () => void }): JSX.Element {
  return (
    <span className={`agent-chip agent-file${file.thumb ? ' with-thumb' : ''}`} title={`${file.name} · ${fileSize(file.size)}`}>
      {file.thumb ? <img className="agent-file-thumb" src={file.thumb} alt="" /> : <Document16Regular />}
      <span className="agent-chip-label">{file.name}</span>
      {onRemove && (
        <button className="agent-chip-x" title={t('Entfernen')} onClick={onRemove}>
          <Dismiss12Regular />
        </button>
      )}
    </span>
  )
}

// ---------- Eingabe mit @-Bezügen ----------

type Pick = { key: string; ref: AgentRef; group: string }

function Input({ running }: { running: boolean }): JSX.Element {
  const chatId = useAgent((s) => s.chatId)
  const focus = useAgent((s) => s.focus)
  const useFocus = useAgent((s) => s.useFocus)
  const refs = useAgent((s) => s.refs)
  const files = useAgent((s) => s.files)
  const reading = useAgent((s) => s.reading > 0)
  const error = useAgent((s) => s.error)
  const picker = useRef<HTMLInputElement>(null)
  // Im Zustand des Agenten, damit Getipptes beim Wechsel zwischen Leiste und Seite bleibt
  const text = useAgent((s) => s.input)
  const setText = (input: string) => useAgent.setState({ input })
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
  const [sel, setSel] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const picks = usePicks(mention?.query ?? null)

  useEffect(() => {
    area.current?.focus()
  }, [chatId])
  // Höhe wächst mit dem Text bis zu einer Grenze
  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])
  useEffect(() => setSel(0), [mention?.query])

  const detect = (value: string, caret: number) => {
    const m = value.slice(0, caret).match(/(^|\s)@([^\s@]{0,40})$/)
    setMention(m ? { start: caret - m[2].length - 1, query: m[2] } : null)
  }
  const choose = (p: Pick) => {
    if (!mention) return
    const end = mention.start + 1 + mention.query.length
    const next = text.slice(0, mention.start) + text.slice(end)
    setText(next)
    setMention(null)
    addAgentRef(p.ref)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(mention.start, mention.start)
    })
  }
  const submit = async () => {
    if (running) return
    const pending = pendingRefs(useAgent.getState())
    const { files: ready, reading: loading } = useAgent.getState()
    if (!text.trim() && !pending.refs.length && !ready.length && !loading) return
    const value = text
    setText('')
    // Zurück nur in eine leere Eingabe, inzwischen Getipptes bleibt
    if (!(await sendToAgent(value)) && !useAgent.getState().input) setText(value)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && picks.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSel((i) => (i + (e.key === 'ArrowDown' ? 1 : picks.length - 1)) % picks.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        choose(picks[Math.min(sel, picks.length - 1)])
        return
      }
    }
    if (e.key === 'Escape' && mention) {
      e.preventDefault()
      setMention(null)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  const focusAttached = !!focus && !refs.some((r) => r.kind === focus.kind && r.id === focus.id && r.accountId === focus.accountId)
  return (
    <div className="agent-input-wrap">
      {mention && <PickList picks={picks} sel={sel} query={mention.query} onPick={choose} />}
      {error && <div className="agent-notice error">{error}</div>}
      <ModeNote />
      <div className="agent-composer">
        {(focusAttached || refs.length > 0 || files.length > 0) && (
          <div className="agent-chips">
            {files.map((f) => (
              <FileChip key={f.key} file={f} onRemove={() => removeAgentFile(f.key)} />
            ))}
            {focus && focusAttached && (
              <Tooltip content={useFocus ? t('Geht mit der Frage mit. Klick schaltet es ab.') : t('Geht nicht mit. Klick hängt es an.')} relationship="description">
                <span className="agent-focus-toggle" onClick={() => useAgent.setState({ useFocus: !useFocus })}>
                  <RefChip ref_={focus} muted={!useFocus} />
                </span>
              </Tooltip>
            )}
            {refs.map((r) => (
              <RefChip key={`${r.kind}|${r.accountId}|${r.id}`} ref_={r} onRemove={() => removeAgentRef(r)} />
            ))}
          </div>
        )}
        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={t('Frag den Agenten … (@ für Mail, Chat, Person)')}
          onChange={(e) => {
            setText(e.target.value)
            detect(e.target.value, e.target.selectionStart)
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            // Dateien und Bildschirmfotos gehen als Datei mit, Text bleibt Text
            const pasted = clipboardFiles(e.clipboardData)
            if (!pasted.length) return
            e.preventDefault()
            void addAgentFiles(pasted, true)
          }}
          onClick={(e) => detect(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => setTimeout(() => setMention(null), 150)}
        />
        <div className="agent-composer-bar">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const list = [...(e.target.files ?? [])]
              e.target.value = ''
              void addAgentFiles(list)
              area.current?.focus()
            }}
          />
          <button className="icon-btn" title={t('Dateien anhängen (auch per Einfügen oder Hereinziehen)')} aria-label={t('Dateien anhängen')} onClick={() => picker.current?.click()}>
            <Add20Regular />
          </button>
          <button
            className="icon-btn"
            title={t('Mail, Chat oder Person anhängen')}
            onClick={() => {
              const el = area.current
              if (!el) return
              const pos = el.selectionStart
              const before = text.slice(0, pos)
              const insert = before && !/\s$/.test(before) ? ' @' : '@'
              const next = before + insert + text.slice(pos)
              setText(next)
              requestAnimationFrame(() => {
                el.focus()
                el.setSelectionRange(pos + insert.length, pos + insert.length)
                detect(next, pos + insert.length)
              })
            }}
          >
            @
          </button>
          <span className="grow" />
          {running ? (
            <button className="agent-send stop" title={t('Anhalten')} onClick={() => chatId && void api.stopAgent(chatId)}>
              <Stop20Filled />
            </button>
          ) : (
            <button className="agent-send" title={t('Senden (Enter)')} disabled={!text.trim() && !(refs.length || files.length || reading || (focus && useFocus))} onClick={() => void submit()}>
              <ArrowUp20Filled />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function PickList({ picks, sel, query, onPick }: { picks: Pick[]; sel: number; query: string; onPick: (p: Pick) => void }): JSX.Element {
  let group = ''
  return (
    <div className="agent-picks" onMouseDown={(e) => e.preventDefault()}>
      {picks.length === 0 && <div className="agent-muted agent-pick-hint">{query.length < 2 ? t('Name eines Chats, einer Person oder Betreff einer Mail') : t('Keine Treffer')}</div>}
      {picks.map((p, i) => {
        const head = p.group !== group ? (group = p.group) : null
        return (
          <div key={p.key}>
            {head && <div className="group-title">{head}</div>}
            <div className={`agent-pick${i === sel ? ' active' : ''}`} onClick={() => onPick(p)}>
              <RefChipIcon kind={p.ref.kind} />
              <div className="grow">
                <div className="p-name">{p.ref.title}</div>
                {p.ref.subtitle && <div className="p-sub">{p.ref.subtitle}</div>}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function RefChipIcon({ kind }: { kind: AgentRef['kind'] }): JSX.Element {
  return kind === 'mail' ? <Mail16Regular /> : kind === 'person' ? <Person16Regular /> : kind === 'chat' ? <Chat16Regular /> : <People16Regular />
}

// Treffer für @: Chats und Kanäle sofort aus den geladenen Daten, Personen und Mails über die Suche
function usePicks(query: string | null): Pick[] {
  const accounts = useStore((s) => s.accounts)
  const snapshots = useStore((s) => s.snapshots)
  const mailboxes = useMailAccounts()
  const [people, setPeople] = useState<{ q: string; items: { accountId: string; p: Person }[] }>({ q: '', items: [] })
  const [mails, setMails] = useState<{ q: string; items: MailSummary[] }>({ q: '', items: [] })
  const q = (query ?? '').trim()

  const sources = useMemo(() => orderAccounts(accounts).flatMap((a) => (snapshots[a.id] ? [{ accountId: a.id, chats: snapshots[a.id].chats, teams: snapshots[a.id].teams }] : [])), [accounts, snapshots])
  const primary = primaryAccountId(accounts, useStore.getState().settings?.primaryAccountId)
  const mailKey = mailboxes
    .filter((a) => a.status === 'ready')
    .map((a) => a.id)
    .join(',')

  useEffect(() => {
    if (query == null || q.length < 2 || !primary) return
    let alive = true
    const timer = setTimeout(() => {
      void api.searchPeople(primary, q).then(
        (items) => alive && setPeople({ q, items: items.slice(0, 4).map((p) => ({ accountId: primary, p })) }),
        () => undefined
      )
    }, 250)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, query, primary])

  useEffect(() => {
    const ids = mailKey.split(',').filter(Boolean)
    if (query == null || q.length < 3 || !ids.length) return
    let alive = true
    const timer = setTimeout(() => {
      void Promise.all(ids.map((id) => api.searchMail(id, q, undefined, 5).then((p) => p.items, () => [] as MailSummary[]))).then(
        (lists) => alive && setMails({ q, items: lists.flat().sort((a, b) => b.received - a.received).slice(0, 5) })
      )
    }, 350)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, query, mailKey])

  return useMemo(() => {
    if (query == null || q.length < 1) return []
    const out: Pick[] = []
    for (const { accountId, item } of searchChats(sources, q, 5))
      out.push({ key: `c|${accountId}|${item.id}`, group: t('Chats'), ref: { kind: 'chat', accountId, id: item.id, title: item.title || t('Chat') } })
    for (const { accountId, item } of searchChannels(sources, q, 3))
      out.push({ key: `k|${accountId}|${item.channel.id}`, group: t('Kanäle'), ref: { kind: 'chat', accountId, id: item.channel.id, title: item.channel.displayName, subtitle: item.team.displayName } })
    if (people.q === q)
      for (const { accountId, p } of people.items)
        out.push({ key: `p|${accountId}|${p.mri}`, group: t('Personen'), ref: { kind: 'person', accountId, id: p.mri, title: p.displayName, subtitle: p.email } })
    if (mails.q === q)
      // Nur Treffer aus Postfächern, deren Mail noch an ist (Einstellungen › Konten)
      for (const m of mails.items.filter((x) => mailboxes.some((a) => a.id === x.accountId)))
        out.push({
          key: `m|${m.accountId}|${m.id}`,
          group: t('E-Mails'),
          ref: { kind: 'mail', accountId: m.accountId, id: m.id, title: m.subject || t('(Kein Betreff)'), subtitle: [addressLabel(m.from), listTime(m.received)].filter(Boolean).join(' · ') }
        })
    return out
  }, [query, q, sources, people, mails, mailboxes])
}
