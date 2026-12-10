// Agent in der App: Zustand der Seitenleiste, Bezüge, Verlauf und was der Agent in der App auslöst
// (Entwürfe, Öffnen). Der Verlauf liegt im Hauptprozess, hier steht nur, was gerade zu sehen ist.
import { create } from 'zustand'
import { DEFAULT_AGENT_PERMISSION_MODE, MAX_AGENT_UPLOAD_BYTES, MAX_AGENT_UPLOADS, parseAgentLink, type AgentUpload, type AgentAction, type AgentChatSummary, type AgentFile, type AgentItem, type AgentLink, type AgentPermissionMode, type AgentRef, type AgentStatus } from '@shared/agent'
import { t } from '@shared/i18n'
import type { MailReplyKind } from '@shared/types'
import { api, onEvent } from '../api'
import { track } from '../analytics'
import { afterStart, applyNavigate, releaseGuards, useStore } from '../store'
import { draftKey, getDraft, setDraft } from './drafts'
import { markdownToMailHtml } from './mail-markdown'
import { pastedMailHtml } from './mail-editor'

const WIDTH_KEY = 'agent.width'
const OPEN_KEY = 'agent.open'

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* nur eine Bequemlichkeit */
  }
}

interface AgentUi {
  open: boolean
  width: number
  status?: AgentStatus
  chats: AgentChatSummary[]
  // Chat in der Leiste, null: neuer Chat
  chatId: string | null
  items: Record<string, AgentItem[]>
  // Was in der App offen ist (Mail, Chat), geht mit der Frage mit, solange useFocus an ist
  focus: AgentRef | null
  useFocus: boolean
  // Per @ oder „Agent fragen“ angehängt, für die nächste Frage
  refs: AgentRef[]
  // Noch nicht gesendeter Text der Eingabe
  input: string
  // Dateien für die nächste Frage (eingefügt, hereingezogen, ausgewählt)
  files: PendingAgentFile[]
  // Dateien, die gerade eingelesen werden
  reading: number
  // Zugeklappte Abschnitte der Chatliste, beide anfangs zu
  collapsed: { working: boolean; done: boolean }
  // Chats, deren Titel das Titelmodell gerade neu erzeugt
  retitling: string[]
  error?: string
}

export const useAgent = create<AgentUi>(() => ({
  open: stored(OPEN_KEY) === '1',
  width: Math.min(720, Math.max(300, Number(stored(WIDTH_KEY)) || 380)),
  chats: [],
  chatId: null,
  items: {},
  focus: null,
  useFocus: true,
  refs: [],
  input: '',
  files: [],
  reading: 0,
  collapsed: { working: true, done: true },
  retitling: []
}))

export type PendingAgentFile = AgentUpload & { key: number }

// Die Oberfläche darf nicht freigegeben werden, solange Dateien nur hier liegen (store.ts)
// Senden wartet auf Dateien, die noch eingelesen werden
let reads: Promise<unknown> = Promise.resolve()
let sending = false
releaseGuards.push(() => !sending && useAgent.getState().reading === 0 && useAgent.getState().files.length === 0)
let nextFileKey = 0

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
    r.onerror = () => reject(r.error ?? new Error(t('Datei nicht lesbar')))
    r.readAsDataURL(file)
  })
}

// Kleines Vorschaubild für Chip und Verlauf, höchstens 160 px an der längeren Seite
async function thumbnail(file: File): Promise<string | undefined> {
  if (!/^image\/(png|jpeg|gif|webp|bmp)$/i.test(file.type)) return undefined
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, 160 / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    bmp.close()
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return undefined
  }
}

// Name für ein Bild aus der Zwischenablage, das keinen eigenen hat (Chromium nennt es image.png)
function fileName(f: File, pasted: boolean): string {
  if (f.name && !(pasted && f.name === 'image.png')) return f.name
  const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin'
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${t('Bild')} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.${ext}`
}

// Dateien für die nächste Frage einlesen. Ordner und leere Dateien fallen weg, zu große melden sich.
export function addAgentFiles(list: File[], pasted = false): Promise<void> {
  const p = readAgentFiles(list, pasted)
  reads = Promise.all([reads, p])
  return p
}

async function readAgentFiles(list: File[], pasted: boolean): Promise<void> {
  if (!list.length) return
  const problems: string[] = []
  const room = MAX_AGENT_UPLOADS - useAgent.getState().files.length
  const ok = list.filter((f) => {
    if (f.size > MAX_AGENT_UPLOAD_BYTES) problems.push(t('{name}: größer als {mb} MB', { name: f.name, mb: MAX_AGENT_UPLOAD_BYTES / 1024 / 1024 }))
    else if (f.size === 0) problems.push(t('{name}: leer oder ein Ordner', { name: f.name || t('Datei') }))
    else return true
    return false
  })
  if (ok.length > room) problems.push(t('Höchstens {n} Dateien je Nachricht', { n: MAX_AGENT_UPLOADS }))
  useAgent.setState((s) => ({ reading: s.reading + 1 }))
  try {
    const read = await Promise.all(
      ok.slice(0, Math.max(0, room)).map(async (f): Promise<PendingAgentFile> => {
        const [data, thumb] = await Promise.all([readBase64(f), thumbnail(f)])
        return { key: ++nextFileKey, name: fileName(f, pasted), contentType: f.type || 'application/octet-stream', size: f.size, data, ...(thumb ? { thumb } : {}) }
      })
    )
    useAgent.setState((s) => ({ files: [...s.files, ...read].slice(0, MAX_AGENT_UPLOADS), error: problems.length ? problems.join('\n') : undefined }))
    if (read.length) track('agent_files_added', { count: read.length })
  } catch (e) {
    useAgent.setState({ error: t('Datei konnte nicht gelesen werden: {error}', { error: (e as Error).message }) })
  } finally {
    useAgent.setState((s) => ({ reading: s.reading - 1 }))
  }
}

export function removeAgentFile(key: number): void {
  useAgent.setState((s) => ({ files: s.files.filter((f) => f.key !== key) }))
}

export const sameRef = (a: AgentRef, b: AgentRef) => a.kind === b.kind && a.id === b.id && a.accountId === b.accountId

export function setAgentOpen(open: boolean): void {
  useAgent.setState({ open })
  store(OPEN_KEY, open ? '1' : '0')
  if (open) void refreshStatus(false)
  track(open ? 'agent_opened' : 'agent_closed')
}

export function toggleAgent(): void {
  // Auf der eigenen Seite des Agenten bleibt die Leiste zu
  if (!useStore.getState().settings?.agentLab || useStore.getState().view === 'agent') return
  setAgentOpen(!useAgent.getState().open)
}

export function setAgentWidth(width: number): void {
  const w = Math.min(720, Math.max(300, Math.round(width)))
  useAgent.setState({ width: w })
  store(WIDTH_KEY, String(w))
}

// Ansichten melden, was offen ist. Ein neuer Gegenstand schaltet den Bezug wieder ein.
export function setAgentFocus(ref: AgentRef | null): void {
  const cur = useAgent.getState().focus
  if (cur === ref || (cur && ref && sameRef(cur, ref) && cur.title === ref.title)) return
  useAgent.setState({ focus: ref, useFocus: !ref || !cur || !sameRef(cur, ref) ? true : useAgent.getState().useFocus })
}

export function addAgentRef(ref: AgentRef): void {
  const s = useAgent.getState()
  if (s.refs.some((r) => sameRef(r, ref)) || (s.focus && s.useFocus && sameRef(s.focus, ref))) return
  useAgent.setState({ refs: [...s.refs, ref] })
}

export function removeAgentRef(ref: AgentRef): void {
  const s = useAgent.getState()
  if (s.focus && sameRef(s.focus, ref)) useAgent.setState({ useFocus: false })
  useAgent.setState({ refs: s.refs.filter((r) => !sameRef(r, ref)) })
}

// „Agent fragen“ an einer Mail oder einem Chat: Leiste auf, neuer Chat mit diesem Bezug
export function askAgentAbout(ref: AgentRef): void {
  const s = useAgent.getState()
  if (s.chatId) useAgent.setState({ chatId: null })
  useAgent.setState({ refs: s.refs.some((r) => sameRef(r, ref)) ? s.refs : [...s.refs, ref] })
  setAgentOpen(true)
  track('agent_ask_about', { kind: ref.kind })
}

export async function refreshStatus(force: boolean): Promise<AgentStatus | undefined> {
  try {
    const status = await api.getAgentStatus(force)
    useAgent.setState({ status })
    return status
  } catch {
    return undefined
  }
}

export async function selectChat(chatId: string | null): Promise<void> {
  useAgent.setState({ chatId, error: undefined })
  if (!chatId) return
  const chat = await api.getAgentChat(chatId)
  if (!chat) return
  useAgent.setState((s) => ({ items: { ...s.items, [chatId]: chat.items } }))
}

// ---------- Rechte ----------

export function permissionModeLabel(mode: AgentPermissionMode): string {
  return mode === 'bypass' ? t('Alles erlauben') : mode === 'ask' ? t('Immer fragen') : t('Automatisch')
}

export function permissionModeHint(mode: AgentPermissionMode): string {
  if (mode === 'bypass') return t('Der Agent fragt nie. Er darf alles, was Claude Code auf diesem Rechner und in deinen MCP-Servern darf.')
  if (mode === 'ask') return t('Der Agent fragt vor jedem Schritt, der etwas ändert. Lesen geht ohne Rückfrage, ebenso, was du in Claude Code selbst erlaubt hast.')
  return t('Claude Code prüft jeden Schritt selbst und fragt nur, wenn er unsicher ist.')
}

// Modus aus den Einstellungen, für Chats ohne eigenen
// Der Agent ist ein Experiment: ohne Schalter unter Einstellungen › Experimente kein Knopf, keine Leiste, kein ⌘J
export function useAgentLab(): boolean {
  return useStore((s) => !!s.settings?.agentLab)
}

export function useGlobalPermissionMode(): AgentPermissionMode {
  return useStore((s) => s.settings?.agentPermissionMode ?? DEFAULT_AGENT_PERMISSION_MODE)
}

// Nur für diesen Chat abweichend, null: wieder wie in den Einstellungen
export function setChatPermissionMode(chatId: string, mode: AgentPermissionMode | null): void {
  void api.setAgentChatPermissionMode(chatId, mode)
}

export function setChatDone(chatId: string, done: boolean): void {
  void api.setAgentChatDone(chatId, done)
}

// Der offene Chat gilt als gelesen, solange er auf der Seite des Agenten oder in der Leiste zu sehen ist.
// Ohne angemeldetes Claude Code zeigen beide nur die Einrichtung, nicht den Chat.
function markVisibleSeen(): void {
  const a = useAgent.getState()
  const s = useStore.getState()
  const ready = !!a.status?.cli.found && !!a.status.auth?.loggedIn
  if (!a.chatId || !ready || !s.settings?.agentLab || (s.view !== 'agent' && !a.open)) return
  const chat = a.chats.find((c) => c.id === a.chatId)
  if (chat && (chat.seenAt ?? 0) < chat.updatedAt) void api.markAgentChatSeen(chat.id)
}

// Titel neu aus dem ganzen Verlauf, wenn sich das Thema geändert hat. Die Liste bekommt ihn über agent-chats.
export async function retitleChat(chatId: string): Promise<void> {
  if (useAgent.getState().retitling.includes(chatId)) return
  useAgent.setState((s) => ({ retitling: [...s.retitling, chatId], error: undefined }))
  try {
    await api.retitleAgentChat(chatId)
    track('agent_chat_retitled')
  } catch {
    // Den Grund schreibt der Hauptprozess ins Log. Der Hinweis gehört zur Eingabe dieses Chats.
    if (useAgent.getState().chatId === chatId) useAgent.setState({ error: t('Der Titel ließ sich nicht neu erzeugen.') })
  } finally {
    useAgent.setState((s) => ({ retitling: s.retitling.filter((id) => id !== chatId) }))
  }
}

// Ordner des Chats im Finder: Dateien, die der Nutzer gegeben hat, und was der Agent angelegt hat
export async function openChatFolder(chatId: string): Promise<void> {
  try {
    await api.openAgentChatFolder(chatId)
    track('agent_chat_folder_opened')
  } catch {
    if (useAgent.getState().chatId === chatId) useAgent.setState({ error: t('Der Ordner ließ sich nicht öffnen.') })
  }
}

export async function deleteChat(chatId: string): Promise<void> {
  await api.deleteAgentChat(chatId)
  useAgent.setState((s) => {
    const items = { ...s.items }
    delete items[chatId]
    return { items, chatId: s.chatId === chatId ? null : s.chatId }
  })
}

// Was mit der nächsten Frage mitgeht: angehängte Bezüge und, wenn an, das Offene
export function pendingRefs(s: Pick<AgentUi, 'refs' | 'focus' | 'useFocus'>): { refs: AgentRef[]; focus?: AgentRef } {
  const focus = s.focus && s.useFocus ? s.focus : undefined
  const refs = focus && !s.refs.some((r) => sameRef(r, focus)) ? [focus, ...s.refs] : s.refs
  return { refs, focus }
}

export async function sendToAgent(text: string): Promise<boolean> {
  // Eine Frage nach der anderen: Die Dateien verschwinden erst nach dem Senden aus der Eingabe
  if (sending) return false
  sending = true
  try {
    // Ziel und Bezüge gelten ab dem Absenden, auch wenn der Nutzer währenddessen den Chat wechselt
    const s = useAgent.getState()
    const target = { chatId: s.chatId, ...pendingRefs(s) }
    await reads
    return await sendNow(text, target)
  } finally {
    sending = false
  }
}

async function sendNow(text: string, { chatId: to, refs, focus }: { chatId: string | null; refs: AgentRef[]; focus?: AgentRef }): Promise<boolean> {
  const files = useAgent.getState().files
  if (!text.trim() && !refs.length && !files.length) return false
  try {
    const chatId = await api.sendAgentMessage(to, text.trim(), refs, focus, files.map(({ key: _key, ...f }) => f))
    // Nur die gesendeten Dateien weg, inzwischen Hinzugekommenes bleibt
    useAgent.setState((cur) => ({ refs: [], files: cur.files.filter((f) => !files.includes(f)), error: undefined }))
    // Neuer Chat: dorthin wechseln, außer der Nutzer ist inzwischen woanders
    if (chatId !== to && useAgent.getState().chatId === to) await selectChat(chatId)
    return true
  } catch (e) {
    useAgent.setState({ error: (e as Error).message.replace(/^Error invoking remote method 'api': (Error: )?/, '') })
    return false
  }
}

let initialized = false
export function initAgent(): void {
  if (initialized) return
  initialized = true
  onEvent('agent-status', (status) => useAgent.setState({ status }))
  onEvent('agent-chats', (chats) => useAgent.setState({ chats }))
  onEvent('agent-item', ({ chatId, item }) =>
    useAgent.setState((s) => {
      const list = s.items[chatId]
      if (!list) return s.chatId === chatId ? { items: { ...s.items, [chatId]: [item] } } : s
      const i = list.findIndex((x) => x.id === item.id)
      const next = i >= 0 ? [...list.slice(0, i), item, ...list.slice(i + 1)] : [...list, item]
      return { items: { ...s.items, [chatId]: next } }
    })
  )
  // Entwürfe von Claude Code über MCP können ein gerade neu gebautes Fenster öffnen
  onEvent('agent-action', (a) => afterStart(() => runAgentAction(a)))
  useAgent.subscribe((a, prev) => {
    if (a.chats !== prev.chats || a.chatId !== prev.chatId || a.open !== prev.open || a.status !== prev.status) markVisibleSeen()
  })
  useStore.subscribe((s, prev) => {
    if (s.view !== prev.view) markVisibleSeen()
  })
  void api.listAgentChats().then((chats) => useAgent.setState({ chats }))
  if (useAgent.getState().open) void refreshStatus(false)
}

// ---------- Was der Agent in der App auslöst ----------

// Entwürfe für den Mail-Bereich, der Reihe nach. MailView holt sie ab, sobald er zu sehen ist.
export interface ComposeRequest {
  accountId: string
  reply?: { mailId: string; kind: MailReplyKind }
  to?: string[]
  cc?: string[]
  subject?: string
  html: string
  // Klartext des Entwurfs, der Markdown des Agenten
  text: string
  files?: AgentFile[]
}
export const useComposeRequest = create<{ requests: ComposeRequest[] }>(() => ({ requests: [] }))

// Chat, dessen Eingabefeld den Entwurf neu laden soll, auch wenn es schon offen ist
export const useDraftReload = create<{ key: string | null; n: number }>(() => ({ key: null, n: 0 }))

export function markdownHtml(markdown: string): string {
  return pastedMailHtml(markdownToMailHtml(markdown))
}

// Was der Agent zuletzt in ein Chat-Eingabefeld geschrieben hat, je Entwurf, als Klartext
const agentDrafts = new Map<string, string>()

// Klartext mit einfachen Leerzeichen wie die Vorschau des Eingabefelds. DOMParser lädt keine Bilder.
const plainText = (html: string) =>
  (new DOMParser().parseFromString(html.replace(/<br\s*\/?>|<\/?(?:div|p|li|h[1-6]|blockquote|pre|tr)\b[^>]*>/gi, ' $&'), 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim()

// Führt der Agent von seiner eigenen Seite weg (Entwurf, Link), geht der Chat in der Leiste weiter
function keepChatVisible(): void {
  if (useStore.getState().view === 'agent' && !useAgent.getState().open) setAgentOpen(true)
}

export function runAgentAction(a: AgentAction): void {
  const s = useStore.getState()
  s.closeSettings()
  keepChatVisible()
  if (a.kind === 'mail-draft') {
    const request: ComposeRequest = { accountId: a.accountId, reply: a.reply, to: a.to, cc: a.cc, subject: a.subject, html: markdownHtml(a.markdown), text: a.markdown, files: a.files }
    // Mehrere Entwürfe kurz nacheinander (etwa zwei draft_mail über MCP): keiner überschreibt den anderen
    useComposeRequest.setState((s) => ({ requests: [...s.requests, request] }))
    s.setView('mail')
    return
  }
  if (a.kind === 'chat-draft') {
    const key = draftKey(a.accountId, a.conversationId)
    // Bereinigt wie Eingefügtes: Bilder laden nichts nach, Links nur ins Netz
    const html = markdownHtml(a.markdown)
    const text = plainText(html)
    // Selbst Getipptes bleibt unter dem Entwurf stehen, statt verloren zu gehen. Ein unveränderter
    // früherer Entwurf des Agenten wird ersetzt. Verglichen wird der ganze Text, nicht die Vorschau.
    const prev = getDraft(key)
    const old = prev ? plainText(prev.html) || prev.text.trim() : ''
    // Bilder sind kein Text: Mit einem Bild gilt der Entwurf immer als geändert
    const image = !!prev && /<img[^>]*\ssrc=/i.test(prev.html)
    const keep = !!prev && (image || (!!old && old !== text && old !== agentDrafts.get(key)))
    const subject = prev?.subject
    setDraft(key, keep ? { html: `${html}<div><br></div>${prev.html}`, subject, text: `${text} ${old}`.slice(0, 200) } : { html, subject, text: text.slice(0, 200) })
    // Mit Getipptem darunter gilt der Entwurf als eigener, ein weiterer Entwurf kommt wieder darüber
    if (keep) agentDrafts.delete(key)
    else agentDrafts.set(key, text)
    useDraftReload.setState((d) => ({ key, n: d.n + 1 }))
    applyNavigate({ accountId: a.accountId, view: 'chat', conversationId: a.conversationId })
    return
  }
  openAgentLink(a.target)
}

// Konto zu dem, was der Agent nennt: id, Mailadresse oder Name. Bei Chats das Konto, das ihn kennt.
export function linkAccount(link: AgentLink): string | undefined {
  const s = useStore.getState()
  const q = link.account.toLowerCase()
  const all = [...s.accounts, ...s.icloudAccounts]
  const exact = all.filter((a) => a.id.toLowerCase() === q || a.upn?.toLowerCase() === q)
  const matches = exact.length ? exact : all.filter((a) => [a.label, a.displayName].some((x) => x?.toLowerCase() === q))
  if (link.kind === 'chat') {
    const knows = (id: string) => {
      const snap = s.snapshots[id]
      return !!snap && (snap.chats.some((c) => c.id === link.id) || snap.teams.some((t) => t.channels.some((c) => c.id === link.id)))
    }
    return (matches.find((a) => knows(a.id)) ?? s.accounts.find((a) => knows(a.id)) ?? matches[0])?.id
  }
  // Gastmandanten teilen das Postfach des Kontos, die Mail gehört zum Hauptkonto
  return (matches.find((a) => !a.parentId) ?? matches[0])?.id
}

export function openAgentLink(link: AgentLink): boolean {
  const accountId = linkAccount(link)
  if (!accountId) return false
  track('agent_link_opened', { kind: link.kind })
  keepChatVisible()
  if (link.kind === 'mail') applyNavigate({ accountId, view: 'mail', mailId: link.id })
  else applyNavigate({ accountId, view: 'chat', conversationId: link.id })
  return true
}

export function openAgentHref(href: string): boolean {
  const link = parseAgentLink(href)
  return link ? openAgentLink(link) : false
}
