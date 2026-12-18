import { Button, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger, Spinner, SplitButton, ToggleButton, Tooltip, type MenuButtonProps } from '@fluentui/react-components'
import {
  Archive20Regular,
  ArrowForward16Regular,
  ArrowForward20Regular,
  ArrowReply16Regular,
  ArrowReply20Regular,
  ArrowReplyAll20Regular,
  Attach16Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Delete20Regular,
  Document20Regular,
  Drafts20Regular,
  Folder20Regular,
  Image20Regular,
  Mail20Regular,
  MailInbox20Regular,
  MailUnread20Regular,
  MailRead20Regular,
  Flag20Regular,
  FlagOff20Regular,
  DocumentHeader20Regular,
  Signature20Regular,
  Sparkle20Regular,
  Compose20Regular,
  Send20Regular,
  Warning20Regular,
  ArrowDownload16Regular,
  CheckmarkCircle16Regular,
  FolderOpen16Regular,
  Save16Regular,
  Important16Filled,
  Flag16Filled,
  MailInboxAll20Regular,
  ArrowSync20Regular,
  ShieldError20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
  Chat20Regular,
  DocumentText20Regular,
  Search20Regular,
  Dismiss16Regular
} from '@fluentui/react-icons'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { create } from 'zustand'
import { MAIL_FILE_LINK, MAIL_SWIPE_DEFAULTS, type AccountInfo, type CalendarEvent, type MailAddress, type MailAttachment, type MailFolder, type MailFolderKind, type MailImages, type MailMessage, type MailReplyKind, type MailSummary } from '@shared/types'
import { msg, t, tn, type Msg } from '@shared/i18n'
import { api, onEvent } from '../api'
import { fmt, listTime, mailGroup, messageTime } from '../lib/format'
import { accountTitle } from '@shared/accounts'
import { accountColor, ipcErrorText, parseAttendees } from '../lib/calendar'
import { addressLabel, fileSize, mergeMail, withImages } from '../lib/mail'
import { cachedMail, cachedThread, loadImageIndex, loadMail, loadThread, prefetchMail, prefetchTop } from '../lib/mail-load'
import { laterReplies, repliedLast, unsyncedSent } from '../lib/mail-replies'
import { conversationChildren, conversationKey, conversationRows, mayExpand } from '../lib/mail-conversations'
import { cachedFolders, cachedList, foldersAfterWrite, loadFolders as loadFolderList, loadList, noteMailChange, noteUnreadBump, prefetchList, staleFolder } from '../lib/mail-lists'
import { HOVER_DELAY } from '../lib/prefetch'
import { mailDocument, type ChatFile, type ChatOptions } from '../lib/mail-html'
import { modelRanges, modelRequest, type SigRange } from '../lib/mail-signature'
import { setMailUnread } from '../lib/mail-unread'
import { useComposeOpenRequest, useMailOpenRequest, useMailSearchRequest } from '../lib/mail-open'
import { askAgentAbout, setAgentFocus, useAgent, useAgentLab, useComposeRequest } from '../lib/agent'
import type { AgentRef } from '@shared/agent'
import { useMailSwipe, type SwipeAction, type SwipeSide } from '../lib/mail-swipe'
import { arrowBelongsElsewhere, keyBelongsElsewhere, mailKeyAction, mailStep, nextAfterRemove, stepIndex, type MailKeyAction } from '@shared/mail-keys'
import { track } from '../analytics'
import { useMailAccounts, usePrimaryAccount, useStore } from '../store'
import { useDarkMode } from '../theme'
import { MailCompose, type SentMail } from '../components/MailCompose'
import { forgetDraft, getCompose, openServerDraft, outgoingDrafts, repliesTo, resumeReplies, savePending, startCompose, useCompose, type ComposeDraft } from '../lib/mail-compose'
import { signaturesFor } from '../lib/mail-signatures'
import { loadReplyShare, ReplySplit } from '../components/ReplySplit'
import { PaneResizer } from '../components/PaneResizer'
import { COLUMNS } from '../lib/pane-width'
import { MailAvatar } from '../components/Avatars'
import { MeetingCard } from '../components/MeetingCard'
import { MailReactionBar } from '../components/MailReactions'

type Place = { kind: 'all' } | { kind: 'folder'; accountId: string; folderId: string; name: string; folderKind?: MailFolderKind }
// Suche in allen Konten und Ordnern. back: wohin Leeren der Suche zurückführt.
type Sel = Place | { kind: 'search'; query: string; label?: string; back: Place }
// search: Suchergebnisse statt eines Ordners (folderId ist dann nur der Schlüssel der Quelle)
type Want = { accountId: string; folderId: string; search?: string }
// older: über „mehr laden“ geholte ältere Zeilen. Nur die bleiben beim Abgleich der ersten Seite stehen.
type Source = Want & { items: MailSummary[]; next?: string; error?: string; older?: MailSummary[] }
// draft: Entwurf, immer frisch laden
// conversationId aus der Liste: Die Anhänge des Verlaufs laden dann gleichzeitig mit der Mail
// reply: Antwort (lib/mail-compose), die unten unter der Mail steht, etwa ein Entwurf aus „Entwürfe“
// row: Zeile der Liste, über die sie offen ist, wenn das nicht die Mail selbst ist (der Entwurf)
type Open = { accountId: string; id: string; draft?: boolean; conversationId?: string; reply?: string; row?: string }

const ICONS: Record<MailFolderKind, JSX.Element> = {
  inbox: <MailInbox20Regular />,
  drafts: <Drafts20Regular />,
  sentitems: <Send20Regular />,
  archive: <Archive20Regular />,
  deleteditems: <Delete20Regular />,
  junkemail: <ShieldError20Regular />
}

const key = (m: { accountId: string; id: string }) => `${m.accountId}|${m.id}`
// Wohin eine Mail aus der Liste wandert: Papierkorb, Archiv oder ein Ordner desselben Kontos (id wie folderKey)
type MoveTo = 'delete' | 'archive' | { id: string; kind?: MailFolderKind }
const INBOX: MoveTo = { id: 'inbox', kind: 'inbox' }
// Offene Mail und Formular, damit sie nach einem Wechsel in eine andere Ansicht wieder dastehen
const kept: { open?: Open | null; compose?: string | null } = {}
// Den Posteingang über seinen festen Namen laden, wie „Alle Posteingänge“ und das Vorladen: eine Liste im Speicher
const folderKey = (f: MailFolder) => (f.kind === 'inbox' ? 'inbox' : f.id)

// E-Mail aller Konten. Links Ordner je Konto (bei mehreren Konten oben „Alle Posteingänge“),
// in der Mitte die Liste, rechts Lesebereich oder Verfassen.
export function MailView(): JSX.Element {
  // Gastmandanten haben im fremden Mandanten kein Postfach. iCloud-Konten lesen nur, senden geht über Microsoft.
  const accounts = useMailAccounts()
  const senders = useMemo(() => accounts.filter((a) => a.kind !== 'icloud'), [accounts])
  const ids = useMemo(() => accounts.map((a) => a.id), [accounts])
  const multi = accounts.length > 1
  // Hauptkonto: Absender einer neuen Mail
  const primaryId = usePrimaryAccount()?.id
  const color = useCallback((id: string) => accountColor(ids, id), [ids])
  const byId = useCallback((id: string) => accounts.find((a) => a.id === id), [accounts])
  const readyKey = accounts.filter((a) => a.status === 'ready').map((a) => a.id).join(',')
  // Entwürfe, die beim letzten Beenden noch nicht gespeichert waren, nachholen
  useEffect(() => {
    const ready = readyKey.split(',')
    savePending((id) => ready.includes(id) && senders.some((a) => a.id === id))
  }, [readyKey])
  // Konten im Posteingang: verbundene und solche mit gespeicherter Liste. Verbindet sich ein Konto kurz
  // neu, bleiben seine Mails stehen, statt dass die ganze Liste neu lädt.
  const inboxKey = accounts
    .filter((a) => a.status === 'ready' || cachedList(a.id, 'inbox'))
    .map((a) => a.id)
    .join(',')

  // Gespeicherte Ordner sofort, abgeglichen wird danach
  const [folders, setFolders] = useState<Record<string, { list?: MailFolder[]; error?: string }>>(() =>
    Object.fromEntries(ids.flatMap((id) => (cachedFolders(id) ? [[id, { list: cachedFolders(id) }]] : [])))
  )
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [sel, setSel] = useState<Sel>(() =>
    accounts.length > 1 ? { kind: 'all' } : { kind: 'folder', accountId: accounts[0]?.id ?? '', folderId: 'inbox', name: t('Posteingang'), folderKind: 'inbox' }
  )
  const [sources, setSources] = useState<Source[] | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [open, setOpen] = useState<Open | null>(() => (kept.open && ids.includes(kept.open.accountId) ? kept.open : null))
  // Formular im Lesebereich (lib/mail-compose), geht vor der offenen Mail
  const [compose, setCompose] = useState<string | null>(() => (kept.compose && getCompose(kept.compose) ? kept.compose : null))
  const [draftLoading, setDraftLoading] = useState(false)
  const draftRequest = useRef(0)
  useEffect(() => {
    kept.open = open
    kept.compose = compose
  }, [open, compose])
  // Neuer Entwurf, gesendet oder verworfen: Ordner „Entwürfe“ neu laden. Ein gesendeter verschwindet gleich,
  // auch wenn Exchange ihn beim Neuladen noch liefert (lib/mail-compose).
  const draftsChanged = useCompose((s) => s.created)
  useEffect(() => {
    if (!draftsChanged) return
    if (draftsChanged.sent) hideItem({ accountId: draftsChanged.accountId, id: draftsChanged.sent })
    refreshFolder(draftsChanged.accountId, 'drafts')
  }, [draftsChanged])
  // Mails im Postausgang: nicht mehr in der Liste, Rückgängig holt sie zurück
  const outgoing = useCompose((s) => outgoingDrafts(s.items))
  // Beim Antworten bleibt die beantwortete Mail der Bezug für den Agenten
  const replyDraftOpen = useCompose((st) => (compose ? st.items[compose] : undefined))
  const replyRef = useMemo<AgentRef | null>(
    () =>
      replyDraftOpen?.sourceId && replyDraftOpen.quote
        ? { kind: 'mail', accountId: replyDraftOpen.accountId, id: replyDraftOpen.sourceId, title: replyDraftOpen.quote.subject || t('(Kein Betreff)'), subtitle: replyDraftOpen.quote.from ? addressLabel(replyDraftOpen.quote.from) : undefined }
        : null,
    [replyDraftOpen?.accountId, replyDraftOpen?.sourceId, replyDraftOpen?.quote]
  )
  useEffect(() => {
    if (!replyRef) return
    setAgentFocus(replyRef)
    return () => setAgentFocus(null)
  }, [replyRef])
  const [reload, setReload] = useState(0)

  // Ordner aller Konten, beim Öffnen (ein frischer gespeicherter Stand reicht) und alle zwei Minuten.
  // Fehlgeschlagene alle 5 s noch einmal, eine Minute lang (Mail-Token kommt nach dem Start oft später).
  const folderLoads = useRef<(force: boolean) => void>(() => undefined)
  useEffect(() => {
    let alive = true
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const tries = new Map<string, number>()
    const loadOne = (id: string, force: boolean) => {
      loadFolderList(id, force)
        .then((list) => {
          if (!alive) return
          clearTimeout(timers.get(id))
          timers.delete(id)
          tries.delete(id)
          setFolders((f) => ({ ...f, [id]: { list } }))
          const inbox = list.find((x) => x.kind === 'inbox')
          if (inbox) setMailUnread(id, inbox.unread)
        })
        .catch((e) => {
          if (!alive) return
          setFolders((f) => ({ ...f, [id]: { ...f[id], error: ipcErrorText(e) } }))
          const n = tries.get(id) ?? 0
          if (timers.has(id) || n >= 12) return
          tries.set(id, n + 1)
          timers.set(
            id,
            setTimeout(() => {
              timers.delete(id)
              loadOne(id, true)
            }, 5000)
          )
        })
    }
    const all = (force: boolean) => readyKey.split(',').filter(Boolean).forEach((id) => loadOne(id, force))
    folderLoads.current = all
    all(false)
    const timer = setInterval(() => all(true), 120_000)
    return () => {
      alive = false
      clearInterval(timer)
      timers.forEach(clearTimeout)
    }
  }, [readyKey])
  const loadFolders = (force = false) => folderLoads.current(force)

  const wanted = useMemo<Want[]>(() => {
    // Gesucht wird in allen verbundenen Konten
    if (sel.kind === 'search') return readyKey.split(',').filter(Boolean).map((accountId) => ({ accountId, folderId: `search:${sel.query}`, search: sel.query }))
    if (sel.kind === 'all') return inboxKey.split(',').filter(Boolean).map((accountId) => ({ accountId, folderId: 'inbox' }))
    return [{ accountId: sel.accountId, folderId: sel.folderId }]
  }, [sel, inboxKey, readyKey])
  const wantedKey = wanted.map((w) => `${w.accountId}:${w.folderId}`).join(',')

  // Liste laden. Gespeicherte Listen stehen sofort da, dann der aktuelle Stand (ein frischer gespeicherter
  // reicht). Jedes Konto erscheint, sobald es da ist, ein langsames hält die anderen nicht auf. Alle 60
  // Sekunden die erste Seite neu, schon nachgeladene ältere Mails bleiben. Nicht verbundene Konten zeigen
  // nur ihren gespeicherten Stand. Fehlgeschlagene alle 5 s noch einmal, eine Minute lang: Nach dem Start
  // fehlt manchmal noch der Mail-Token.
  const lastReload = useRef(reload)
  const [pending, setPending] = useState(0)
  useEffect(() => {
    let alive = true
    const ready = new Set(readyKey.split(',').filter(Boolean))
    const same = (a: { accountId: string; folderId: string }, b: { accountId: string; folderId: string }) => a.accountId === b.accountId && a.folderId === b.folderId
    const stored = wanted.flatMap((w): Source[] => {
      const p = cachedList(w.accountId, w.folderId)
      return p ? [{ ...w, items: p.items, next: p.next }] : []
    })
    // Ohne Konto gibt es nichts zu laden: gleich „Kein Konto verbunden“ statt Ladekreis
    setSources(stored.length || !wanted.length ? stored : null)
    const put = (f: Source) =>
      setSources((prev) => {
        const list = prev ?? []
        const old = list.find((x) => same(x, f))
        let merged = f
        if (old && f.error) merged = old.items.length ? old : f
        // Die erste Seite ersetzt die alte. Was „mehr laden“ geholt hat, bleibt dahinter stehen, solange es
        // älter ist als die neue erste Seite. Ohne Folgeseite ist das der ganze Ordner, dann nichts.
        // Endet die neue erste Seite woanders als die alte (neue Mails haben Zeilen nach hinten geschoben),
        // klaffte zwischen ihr und den älteren eine Lücke: dann von der neuen ersten Seite aus weiterblättern.
        else if (old?.older?.length && f.next) {
          const first = old.items.filter((i) => !old.older?.some((x) => x.id === i.id))
          if (first.at(-1)?.id === f.items.at(-1)?.id) {
            const keep = old.older.filter((i) => !f.items.some((x) => x.id === i.id))
            merged = { ...f, items: [...f.items, ...keep], older: keep, next: old.next }
          }
        }
        return old ? list.map((x) => (x === old ? merged : x)) : [...list, merged]
      })
    // Jede Quelle für sich: Eine fehlgeschlagene kommt nach 5 s wieder dran, ohne auf langsame zu warten.
    // Ein Timer je Quelle, nach Erfolg zählt sie wieder von vorn.
    const retries = new Map<string, number>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const loadOne = async (w: (typeof wanted)[number], force: boolean, initial: boolean) => {
      if (!ready.has(w.accountId)) {
        if (!stored.some((x) => same(x, w))) put({ ...w, items: [], error: t('Nicht verbunden') })
        return
      }
      const k = `${w.accountId}|${w.folderId}`
      try {
        // Suchergebnisse kommen immer frisch, ohne Speicher
        const p = w.search !== undefined ? await api.searchMail(w.accountId, w.search) : await loadList(w.accountId, w.folderId, force)
        if (!alive) return
        put({ ...w, items: p.items, next: p.next })
        retries.delete(k)
        clearTimeout(timers.get(k))
        timers.delete(k)
      } catch (e) {
        if (!alive) return
        put({ ...w, items: [], error: ipcErrorText(e) })
        const n = retries.get(k) ?? 0
        if (!timers.has(k) && n < 12) {
          retries.set(k, n + 1)
          timers.set(
            k,
            setTimeout(() => {
              timers.delete(k)
              void loadOne(w, true, false)
            }, 5000)
          )
        }
      } finally {
        if (alive && initial) setPending((n) => Math.max(0, n - 1))
      }
    }
    const load = (force: boolean, initial = false) => {
      if (initial) setPending(wanted.filter((w) => ready.has(w.accountId)).length)
      for (const w of wanted) void loadOne(w, force, initial)
    }
    // Neu laden (Knopf) holt immer den aktuellen Stand
    load(reload !== lastReload.current, true)
    lastReload.current = reload
    // Suchergebnisse bleiben stehen, bis man neu sucht oder neu lädt
    const timer = wanted.some((w) => w.search !== undefined) ? undefined : setInterval(() => load(true), 60_000)
    return () => {
      alive = false
      clearInterval(timer)
      timers.forEach(clearTimeout)
    }
    // wantedKey fasst wanted zusammen, wanted selbst ändert sich bei jedem Render
  }, [wantedKey, reload, readyKey])

  // gone: weggewischte Mails, ausgeblendet, bis der Server das Löschen oder Archivieren bestätigt
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const items = useMemo(() => {
    const out = new Set(outgoing.split(' '))
    return mergeMail((sources ?? []).map((s) => s.items)).filter((m) => !gone.has(key(m)) && !out.has(key(m)))
  }, [sources, gone, outgoing])
  // Verläufe, die mit meiner Antwort enden: kleines Symbol in der Zeile
  const replied = useMemo(() => repliedLast(items), [items])
  // Unterhaltungen wie in Outlook (lib/mail-conversations): je Unterhaltung eine Zeile, aufklappbar.
  // Nicht in Suchergebnissen und Entwürfen, dort zählt jede Mail für sich.
  const threaded = sel.kind !== 'search' && !(sel.kind === 'folder' && sel.folderKind === 'drafts')
  const conv = useMemo(() => (threaded ? conversationRows(items) : undefined), [items, threaded])
  // Aufgeklappte Unterhaltungen (conversationKey), ihre Mails vom Server und die, deren Abruf scheiterte
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [convMails, setConvMails] = useState<Record<string, MailSummary[] | undefined>>({})
  const [convFailed, setConvFailed] = useState<ReadonlySet<string>>(new Set())
  // Je Unterhaltung die Mails der Liste beim letzten Abruf: Kommt eine neue dazu, frisch holen
  const convLoads = useRef(new Map<string, string>())
  // Nur die jüngste Anfrage je Unterhaltung zählt
  const convRequests = useRef(new Map<string, number>())
  useEffect(() => {
    if (!conv) return
    for (const group of conv.groups.values()) {
      const c = conversationKey(group[0])
      if (!c || !expanded.has(c)) continue
      const sig = group.map(key).join(',')
      if (convLoads.current.get(c) === sig) continue
      convLoads.current.set(c, sig)
      const request = (convRequests.current.get(c) ?? 0) + 1
      convRequests.current.set(c, request)
      const latest = () => convRequests.current.get(c) === request
      const failed = (yes: boolean) =>
        setConvFailed((s) => {
          if (s.has(c) === yes) return s
          const n = new Set(s)
          if (yes) n.add(c)
          else n.delete(c)
          return n
        })
      api.getMailConversation(group[0].accountId, group[0].conversationId!).then(
        (list) => {
          if (!latest()) return
          setConvMails((x) => ({ ...x, [c]: list }))
          failed(false)
        },
        () => {
          if (!latest()) return
          convLoads.current.delete(c)
          failed(true)
        }
      )
    }
  }, [conv, expanded])
  const toggleConversation = (c: string) =>
    setExpanded((s) => {
      const n = new Set(s)
      // Zugeklappt holt das nächste Aufklappen den aktuellen Stand
      if (n.delete(c)) convLoads.current.delete(c)
      else n.add(c)
      return n
    })
  // Anderer Ordner: alles wieder zu
  useEffect(() => setExpanded(new Set()), [wantedKey])
  // Die obersten Mails vorladen (ohne Bilder), dann öffnen sie sofort
  const topKey = items.slice(0, 3).map(key).join(',')
  useEffect(() => {
    if (topKey) void prefetchTop(items.slice(0, 3))
    // topKey fasst die drei obersten zusammen
  }, [topKey])
  // Beim Überfahren einer Mail in der Liste: nach kurzer Pause vorladen, beim Drücken sofort
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const folderTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(hoverTimer.current)
      clearTimeout(folderTimer.current)
    },
    []
  )
  // Beim Überfahren eines Ordners seine Liste vorladen, beim Drücken sofort
  const hoverFolder = (fn: () => unknown) => ({
    onMouseEnter: () => {
      clearTimeout(folderTimer.current)
      folderTimer.current = setTimeout(fn, HOVER_DELAY)
    },
    onMouseLeave: () => clearTimeout(folderTimer.current),
    onMouseDown: () => {
      clearTimeout(folderTimer.current)
      fn()
    }
  })
  const hoverProps = (x: MailSummary) => ({
    onMouseEnter: () => {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = setTimeout(() => prefetchMail(x, chatView()), HOVER_DELAY)
    },
    onMouseLeave: () => clearTimeout(hoverTimer.current),
    onMouseDown: (e: { button: number }) => {
      if (e.button !== 0) return
      clearTimeout(hoverTimer.current)
      prefetchMail(x, chatView())
    }
  })
  // Gruppen wie in Outlook (Heute, Gestern, Diese Woche …), bei jedem Rendern neu, so wie listTime
  const now = Date.now()
  const groups = items.map((m) => mailGroup(m.received, now))
  // Mails in der Zeile ihrer Unterhaltung zählen zur Zeile davor, sonst fehlte an der nächsten sichtbaren
  // Zeile die Überschrift
  if (conv) items.forEach((m, i) => i > 0 && conv.hidden.has(key(m)) && (groups[i] = groups[i - 1]))
  const errors = (sources ?? []).filter((s) => s.error)
  const hasMore = (sources ?? []).some((s) => s.next)

  // Ältere Mails nachladen. Jede Seite landet nur in ihrer Quelle, und nur, wenn die noch denselben
  // Cursor hat: Nach einem Ordnerwechsel oder Neuladen fällt die Antwort weg, und zwischendurch
  // gelesene oder gelöschte Mails bleiben, wie sie sind.
  // auto: ohne Scrollen nachgeladen, dann keine Quelle mit Fehler, sonst ginge es endlos weiter
  const loadMore = async (auto = false) => {
    if (!sources || loadingMore) return
    setLoadingMore(true)
    await Promise.all(
      sources
        .filter((s) => s.next && !(auto && s.error))
        .map(async ({ accountId, folderId, search, next: cursor }) => {
          const same = (s: Source) => s.accountId === accountId && s.folderId === folderId && s.next === cursor
          try {
            const p = search !== undefined ? await api.searchMail(accountId, search, cursor) : await api.listMail(accountId, folderId, cursor)
            setSources(
              (prev) =>
                prev &&
                prev.map((s) => {
                  if (!same(s)) return s
                  const add = p.items.filter((i) => !s.items.some((x) => x.id === i.id))
                  return { ...s, items: [...s.items, ...add], older: [...(s.older ?? []), ...add], next: p.next, error: undefined }
                })
            )
          } catch (e) {
            setSources((prev) => prev && prev.map((s) => (same(s) ? { ...s, error: ipcErrorText(e) } : s)))
          }
        })
    )
    setLoadingMore(false)
  }

  // Auch im Speicher und gegen Antworten, die noch unterwegs sind (noteMailChange)
  const patchItem = (m: Open, patch: Partial<MailSummary>, pending = false) => {
    const settle = noteMailChange(m.accountId, m.id, { patch }, pending)
    const fn = (items: MailSummary[]) => items.map((i) => (i.id === m.id ? { ...i, ...patch } : i))
    setSources((prev) => prev && prev.map((s) => (s.accountId !== m.accountId ? s : { ...s, items: fn(s.items), older: s.older && fn(s.older) })))
    patchConversations(fn)
    return settle
  }
  // Auch in aufgeklappten Unterhaltungen
  const patchConversations = (fn: (items: MailSummary[]) => MailSummary[]) =>
    setConvMails((x) => Object.fromEntries(Object.entries(x).map(([c, list]) => [c, list && fn(list)])))

  const removeItem = (m: Open) => {
    noteMailChange(m.accountId, m.id, { deleted: true })
    forgetDraft(m.accountId, m.id)
    hideItem(m)
  }
  // Nur aus der Ansicht, auch aus aufgeklappten Unterhaltungen
  const hideItem = (m: Open) => {
    const fn = (items: MailSummary[]) => items.filter((i) => i.id !== m.id)
    setSources((prev) => prev && prev.map((s) => (s.accountId !== m.accountId ? s : { ...s, items: fn(s.items), older: s.older && fn(s.older) })))
    patchConversations(fn)
  }

  // Nach Senden oder Löschen: Gesendete bzw. Gelöschte neu laden, gleich, wenn der Ordner jetzt offen ist
  // (auch wenn man während des Sendens dorthin gewechselt hat)
  const selRef = useRef(sel)
  selRef.current = sel

  // Suche: Tippen sucht nach einer kurzen Pause, Enter sofort, Leeren führt zum Ordner davor zurück
  const [searchText, setSearchText] = useState('')
  const runSearch = (text: string, from: 'mail' | 'global' | 'person' = 'mail', label?: string) => {
    const query = text.trim()
    const cur = selRef.current
    if (!query) {
      if (cur.kind === 'search') setSel(cur.back)
      return
    }
    if (cur.kind === 'search' && cur.query === query && (label === undefined || cur.label === label)) return
    track('mail_searched', { from })
    setSel({ kind: 'search', query, label, back: cur.kind === 'search' ? cur.back : cur })
    setOpen(null)
  }
  const clearSearch = () => {
    setSearchText('')
    runSearch('')
  }
  useEffect(() => {
    const cur = selRef.current
    const query = searchText.trim()
    if (cur.kind === 'search' ? cur.query === query : !query) return
    if (!query) return runSearch('')
    if (query.length < 2) return
    const timer = setTimeout(() => runSearch(query), 500)
    return () => clearTimeout(timer)
    // Nur auf die Eingabe reagieren
  }, [searchText])
  const refreshFolder = (accountId: string, target: MailFolderKind | { id: string }) => {
    const id = staleFolder(accountId, target)
    const cur = selRef.current
    if (cur.kind === 'folder' && cur.accountId === accountId && cur.folderId === id) setReload((n) => n + 1)
    setTimeout(() => loadFolders(true), 1500)
  }

  // Ungelesen-Zahl im Ordner und an der Seitenleiste sofort anpassen, der nächste Abruf bestätigt sie
  // pending: Die Änderung auf dem Server läuft noch, die zurückgegebene Funktion meldet ihr Ende
  // In der Suche zählt der Ordner des Treffers, ebenso bei einer Mail aus einer aufgeklappten Unterhaltung
  // (folderId). Ist er unbekannt (Unterordner), zählt erst der nächste Abruf.
  const bumpUnread = (m: { accountId: string; id: string; folderId?: string }, delta: number, pending = false) => {
    const accountId = m.accountId
    let folderId = sel.kind === 'folder' ? sel.folderId : 'inbox'
    if (sel.kind === 'search' || m.folderId) {
      const hit = m.folderId ? { accountId, folderId: m.folderId } : items.find((x) => key(x) === key(m))
      const f = hit && folderOf(hit)
      if (!f) return () => undefined
      folderId = f.kind === 'inbox' ? 'inbox' : f.id
    }
    const bump = (cur: MailFolder[]) => cur.map((x) => (x.id === folderId || (folderId === 'inbox' && x.kind === 'inbox') ? { ...x, unread: Math.max(0, x.unread + delta) } : x))
    const settle = noteUnreadBump(accountId, folderId, delta, pending)
    setFolders((f) => {
      const cur = f[accountId]?.list
      if (!cur) return f
      const list = bump(cur)
      const inbox = list.find((x) => x.kind === 'inbox')
      if (inbox) setMailUnread(accountId, inbox.unread)
      return { ...f, [accountId]: { list } }
    })
    return settle
  }

  // Zeile der Liste zur offenen Mail. Aus „Entwürfe“ geöffnet: der Entwurf, der unten offen ist, sobald er
  // gespeichert ist, sonst der angeklickte
  const dockedDraftId = useCompose((st) => (open?.row && open.reply ? st.items[open.reply]?.draftId : undefined))
  const openRow = open ? key({ accountId: open.accountId, id: (open.row && dockedDraftId) || open.row || open.id }) : null

  // Antwort oder Weiterleitung unten unter der Mail, auf die sie sich bezieht, wie nach Klick auf Antworten.
  // Sonst (neue Mail, Entwurf aus Outlook, Mail nicht mehr da) steht das Formular allein im Lesebereich.
  // row: Zeile der Liste, die markiert bleibt. current: false, wenn inzwischen etwas anderes geöffnet wurde.
  const showDraft = async (cid: string, row?: string, current: () => boolean = () => true): Promise<void> => {
    const d = getCompose(cid)
    const sourceId = d && d.kind !== 'new' && !d.whole ? d.sourceId : undefined
    const source = d && sourceId ? await loadMail(d.accountId, sourceId).catch(() => undefined) : undefined
    if (!current()) return
    if (d && source) {
      setCompose(null)
      setOpen({ accountId: d.accountId, id: source.id, conversationId: source.conversationId, reply: cid, row })
    } else {
      // Aus der Liste geöffnet, bleibt die Zeile markiert
      if (!row) setOpen(null)
      setCompose(cid)
    }
  }

  const openMail = (m: Pick<MailSummary, 'accountId' | 'id' | 'isRead' | 'isDraft' | 'conversationId'>) => {
    setCompose(null)
    setOpen({ accountId: m.accountId, id: m.id, draft: m.isDraft || undefined, conversationId: m.conversationId })
    const request = ++draftRequest.current
    setDraftLoading(false)
    // Entwurf zum Weiterschreiben öffnen, wie in Outlook. Geht das nicht, steht er zum Lesen da.
    if (m.isDraft && senders.some((a) => a.id === m.accountId)) {
      setDraftLoading(true)
      openServerDraft(m.accountId, m.id, () => signaturesFor(m.accountId))
        .then((cid) => showDraft(cid, m.id, () => request === draftRequest.current))
        .catch(() => undefined)
        .finally(() => request === draftRequest.current && setDraftLoading(false))
    }
    if (!m.isRead && !m.isDraft) {
      const done = [patchItem(m, { isRead: true }, true), bumpUnread(m, -1, true)]
      void api
        .setMailRead(m.accountId, m.id, true)
        .catch(() => {
          patchItem(m, { isRead: false })
          bumpUnread(m, 1)
        })
        .finally(() => {
          done.forEach((f) => f())
          // Jetzt kennt der Server die Änderung: Zahlen der Ordner frisch holen, nicht aus einer Abfrage von vorher
          foldersAfterWrite(m.accountId)
          loadFolders(true)
        })
    }
  }

  // Klick auf die Mitteilung einer neuen Mail: Posteingang zeigen und die Mail öffnen. Steht sie noch nicht
  // in der Liste (die lädt nur jede Minute neu), gilt sie als ungelesen, und die Liste lädt gleich neu.
  const mailRequest = useMailOpenRequest((s) => s.request)
  useEffect(() => {
    if (!mailRequest || !byId(mailRequest.accountId)) return
    useMailOpenRequest.setState({ request: null })
    const { accountId, id } = mailRequest
    setSearchText('')
    if (multi) setSel((cur) => (cur.kind === 'all' ? cur : { kind: 'all' }))
    else setSel({ kind: 'folder', accountId, folderId: 'inbox', name: t('Posteingang'), folderKind: 'inbox' })
    const known = items.find((m) => m.accountId === accountId && m.id === id)
    openMail(known ?? { accountId, id, isRead: false, isDraft: false })
    if (!known) setReload((n) => n + 1)
    // Nur auf neue Anfragen reagieren, Liste und Konten gelten so, wie sie gerade sind
  }, [mailRequest])

  // Entwurf des Agenten: im Konto der Mail öffnen, Antworten mit der beantworteten Mail
  const composeRequest = useComposeRequest((s) => s.requests[0])
  useEffect(() => {
    if (!composeRequest) return
    // Gleich aus der Reihe nehmen, auch ohne passendes Konto, damit der nächste Entwurf drankommt
    useComposeRequest.setState((s) => ({ requests: s.requests.filter((x) => x !== composeRequest) }))
    // Gastmandanten haben kein eigenes Postfach, ihr Entwurf gehört ins Konto darüber
    const owner = byId(composeRequest.accountId) ? composeRequest.accountId : useStore.getState().accounts.find((a) => a.id === composeRequest.accountId)?.parentId
    if (!owner || !byId(owner)) return
    const r = composeRequest
    const prefill = { to: r.to, cc: r.cc, subject: r.subject, html: r.html, text: r.text, files: r.files }
    // Ersetzt ein offenes Formular. Dessen Entwurf bleibt unter „Entwürfe“. Antworten stehen unten unter
    // der beantworteten Mail, der Verlauf darüber.
    const show = (cid: string) => {
      const request = ++draftRequest.current
      setDraftLoading(false)
      void showDraft(cid, undefined, () => request === draftRequest.current)
    }
    if (!r.reply) return show(startCompose({ kind: 'new', accountId: owner, prefill }))
    const reply = r.reply
    const me = byId(owner)?.upn
    void loadMail(owner, reply.mailId)
      .then((source) => show(startCompose({ kind: reply.kind, accountId: owner, source, me: me ? [me] : [], prefill })))
      // Keine neue Mail an ihrer Stelle: Ohne die beantwortete Mail fehlten Betreff, Verlauf und Empfänger
      .catch(() => useAgent.setState({ error: t('Die beantwortete Mail ließ sich nicht laden, der Entwurf ist nicht offen. Frag den Agenten bitte noch einmal.') }))
  }, [composeRequest])

  // Zurückgeholte Mail aus dem Postausgang (Rückgängig): wieder im Formular, Antworten unter ihrer Mail
  const composeOpen = useComposeOpenRequest((s) => s.request)
  useEffect(() => {
    if (!composeOpen) return
    useComposeOpenRequest.setState({ request: null })
    if (!getCompose(composeOpen.cid)) return
    const request = ++draftRequest.current
    setDraftLoading(false)
    void showDraft(composeOpen.cid, undefined, () => request === draftRequest.current)
  }, [composeOpen])

  // Suche aus der globalen Suche (⌘E): Ergebnisse zeigen, eine angeklickte Mail gleich öffnen
  const searchRequest = useMailSearchRequest((s) => s.request)
  useEffect(() => {
    if (!searchRequest) return
    useMailSearchRequest.setState({ request: null })
    setSearchText(searchRequest.query)
    runSearch(searchRequest.query, searchRequest.label ? 'person' : 'global', searchRequest.label)
    if (searchRequest.open && byId(searchRequest.open.accountId)) openMail(searchRequest.open)
    // Nur auf neue Anfragen reagieren
  }, [searchRequest])

  // Gelesen/ungelesen umschalten, auch per Wischen: sofort in Liste und Zahlen, bei Fehler zurück
  const toggleRead = (m: MailSummary) => {
    const isRead = !m.isRead
    // Wie „Als ungelesen markieren“ im Lesebereich: Die Mail schließt, sonst wäre sie gleich wieder gelesen
    if (!isRead && openRow === key(m)) setOpen(null)
    const done = [patchItem(m, { isRead }, true), bumpUnread(m, isRead ? -1 : 1, true)]
    void api
      .setMailRead(m.accountId, m.id, isRead)
      .catch(() => {
        patchItem(m, { isRead: m.isRead })
        bumpUnread(m, isRead ? 1 : -1)
      })
      .finally(() => {
        done.forEach((f) => f())
        foldersAfterWrite(m.accountId)
        loadFolders(true)
      })
  }

  const toggleFlag = (m: MailSummary) => {
    const flagged = !m.flagged
    const done = patchItem(m, { flagged }, true)
    void api
      .setMailFlag(m.accountId, m.id, flagged)
      .catch(() => patchItem(m, { flagged: m.flagged }))
      .finally(done)
  }

  // Löschen (in den Papierkorb), Archivieren oder in einen Ordner desselben Kontos verschieben, per Wischen,
  // Taste, Kontextmenü oder Ziehen: Die Zeile ist gleich weg, aus der Liste fällt sie erst, wenn der Server
  // zugestimmt hat. Geht es schief, steht sie wieder da.
  const removeMail = (m: Pick<MailSummary, 'accountId' | 'id' | 'isRead'>, to: MoveTo) => {
    const k = key(m)
    const show = (hide: boolean) =>
      setGone((g) => {
        const n = new Set(g)
        if (hide) n.add(k)
        else n.delete(k)
        return n
      })
    show(true)
    if (openRow === k) setOpen(null)
    void (to === 'delete' ? api.deleteMail(m.accountId, m.id) : to === 'archive' ? api.archiveMail(m.accountId, m.id) : api.moveMail(m.accountId, m.id, to.id, to.kind))
      .then(() => {
        removeItem(m)
        if (!m.isRead) bumpUnread(m, -1)
        refreshFolder(m.accountId, to === 'delete' ? 'deleteditems' : to === 'archive' ? 'archive' : to)
      })
      .catch(() => undefined)
      .finally(() => show(false))
  }

  // Ordner einer Zeile: in der Suche der des Treffers, sonst der offene Ordner (in „Alle Posteingänge“ der
  // Posteingang)
  const rowFolder = (m: Pick<MailSummary, 'accountId' | 'folderId'>): MailFolder | undefined => {
    if (sel.kind === 'search') return folderOf(m)
    const id = sel.kind === 'folder' ? sel.folderId : 'inbox'
    return folders[m.accountId]?.list?.find((f) => folderKey(f) === id)
  }
  // Archivieren einer Mail, die schon im Archiv liegt, holt sie zurück in den Posteingang
  const archiveTarget = (m: Pick<MailSummary, 'accountId' | 'folderId'>): MoveTo => (rowFolder(m)?.kind === 'archive' ? INBOX : 'archive')

  // Aktion auf einer Zeile der Liste, per Wischen oder Kontextmenü
  const rowAction = (m: MailSummary, action: SwipeAction) => {
    // Zeile einer Unterhaltung: Gelesen, Löschen und Archivieren gelten wie in Outlook für alle ihre Mails
    // in der Liste. Sonst rückte die nächste Mail der Unterhaltung an ihre Stelle.
    const group = conv?.groups.get(key(m)) ?? [m]
    // Ist eine ungelesen, werden alle gelesen, sonst alle ungelesen
    const read = group.some((x) => !x.isRead)
    if (action === 'read') group.filter((x) => x.isRead !== read).forEach(toggleRead)
    else if (action === 'flag') toggleFlag(m)
    else group.forEach((x) => removeMail(x, action === 'archive' ? archiveTarget(x) : action))
  }
  const onSwipe = (k: string, side: SwipeSide, action: SwipeAction) => {
    const m = items.find((x) => key(x) === k)
    if (!m) return
    track('mail_swiped', { action, side })
    rowAction(m, action)
  }

  // Rechtsklick auf eine Zeile: dieselben Aktionen wie beim Wischen, am Mauszeiger
  const [menu, setMenu] = useState<{ m: MailSummary; x: number; y: number }>()
  const menuTarget = useMemo(
    () => menu && { getBoundingClientRect: () => DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }) },
    [menu]
  )

  // Zeile in einen anderen Ordner ziehen. Nur innerhalb des Kontos, Ziel ist nie der Ordner, in dem sie liegt.
  const [dragged, setDragged] = useState<MailSummary>()
  const [dropOn, setDropOn] = useState<string>()
  const canDrop = (accountId: string, folder: MailFolder) =>
    !!dragged && dragged.accountId === accountId && folderKey(folder) !== (rowFolder(dragged) && folderKey(rowFolder(dragged)!))
  const dropMail = (folder: MailFolder) => {
    const m = dragged
    setDragged(undefined)
    setDropOn(undefined)
    if (!m) return
    track('mail_dragged', { to: folder.kind ?? 'other' })
    for (const x of conv?.groups.get(key(m)) ?? [m]) removeMail(x, { id: folderKey(folder), kind: folder.kind })
  }
  // Entfernen legt die offene Mail in den Papierkorb, Backspace archiviert sie (@shared/mail-keys). Steht
  // sie nicht in der Liste (aus einer Mitteilung geöffnet), ist sie mit dem Öffnen schon gelesen.
  // Danach ist gleich die nächste Mail offen, so lässt sich der Posteingang nacheinander abarbeiten.
  // Nicht, solange eine Antwort offen ist, auch unten im Lesebereich: Sie ginge mit der Mail verloren.
  const keyAction = (action: MailKeyAction) => {
    if (!open || compose || document.querySelector('.mail-compose')) return false
    const i = items.findIndex((x) => key(x) === openRow)
    const row = i >= 0 ? items[i] : undefined
    // Aus „Entwürfe“ geöffnet, der Entwurf ist weg (gesendet, verworfen): nicht die beantwortete Mail löschen
    if (open.row && !row) return false
    const m = row ?? { ...open, isRead: true }
    track('keyboard_shortcut', { shortcut: action === 'delete' ? 'delete' : 'backspace' })
    const next = nextAfterRemove(items.length, i)
    removeMail(m, action === 'archive' && row ? archiveTarget(row) : action)
    if (next !== null) showRow(items[next])
    return true
  }
  // Mail öffnen und ihre Zeile ins Bild holen
  const showRow = (m: MailSummary) => {
    openMail(m)
    scrollRef.current?.querySelector(`[data-key="${CSS.escape(key(m))}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  // Pfeil hoch und runter: Mail darüber oder darunter öffnen. Ohne offene Mail beginnt Pfeil runter oben.
  const stepMail = (step: 1 | -1, repeat: boolean) => {
    const n = stepIndex(items.length, openRow ? items.findIndex((x) => key(x) === openRow) : -1, step)
    if (n === null) return false
    if (!repeat) track('keyboard_shortcut', { shortcut: step > 0 ? 'arrow_down' : 'arrow_up' })
    showRow(items[n])
    return true
  }
  const keyActionRef = useRef(keyAction)
  keyActionRef.current = keyAction
  const stepMailRef = useRef(stepMail)
  stepMailRef.current = stepMail
  useEffect(() => {
    const dialogOpen = () => !!document.querySelector('[role="dialog"], [role="alertdialog"]')
    // Im Lesebereich scrollen die Pfeile wie gewohnt, auch nach einem Klick auf eine Stelle ohne Fokus
    // (dann steht der Fokus auf body). Sonst wechseln sie die Mail. Der Mailtext selbst liegt in einem
    // iframe, seine Tasten kommen hier gar nicht an.
    let inReader = false
    const onDown = (e: MouseEvent) => {
      inReader = e.target instanceof Element && !!e.target.closest('.mail-reader')
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      const target = e.target instanceof Element ? e.target : null
      const step = mailStep({ key: e.key, meta: e.metaKey, control: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
      if (step) {
        const onBody = !target || target === document.body
        if ((onBody ? inReader : !!target.closest('.mail-reader')) || arrowBelongsElsewhere(target) || dialogOpen()) return
        if (stepMailRef.current(step, e.repeat)) e.preventDefault()
        return
      }
      if (e.repeat) return
      const action = mailKeyAction({ key: e.key, meta: e.metaKey, control: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
      if (!action || keyBelongsElsewhere(target) || dialogOpen()) return
      if (keyActionRef.current(action)) e.preventDefault()
    }
    window.addEventListener('mousedown', onDown, true)
    window.addEventListener('keydown', onKey)
    // Fokus im Mailtext: Der Hauptprozess reicht die Taste weiter
    const off = onEvent('mail-key', (k) => {
      const action = mailKeyAction({ key: k })
      const el = document.activeElement
      if (action && el instanceof HTMLIFrameElement && el.classList.contains('mail-body') && !dialogOpen()) keyActionRef.current(action)
    })
    return () => {
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey)
      off()
    }
  }, [])

  // Steckt die offene Mail in der Zeile ihrer Unterhaltung (etwa aus einer Mitteilung geöffnet), aufklappen
  useEffect(() => {
    if (!open || !conv?.hidden.has(key(open))) return
    const hit = items.find((x) => key(x) === key(open))
    const c = hit && conversationKey(hit)
    if (c) setExpanded((s) => (s.has(c) ? s : new Set(s).add(c)))
    // Nur, wenn eine andere Mail aufgeht, nicht bei jedem Neuladen der Liste
  }, [open?.accountId, open?.id])

  const scrollRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  // Suchseiten können kurz sein (Teams-Einträge fallen weg). Füllen sie die Liste nicht, gibt es nichts zu
  // scrollen, also gleich die nächste Seite holen. Nur Quellen ohne Fehler, sonst ginge es endlos weiter.
  useEffect(() => {
    const el = scrollRef.current
    if (sel.kind === 'search' && el && !loadingMore && (sources ?? []).some((s) => s.next && !s.error) && el.scrollHeight <= el.clientHeight) void loadMore(true)
  })
  const swipeLeft = useStore((s) => s.settings?.mailSwipeLeft ?? MAIL_SWIPE_DEFAULTS.left)
  const swipeRight = useStore((s) => s.settings?.mailSwipeRight ?? MAIL_SWIPE_DEFAULTS.right)
  const swipeActions = useMemo(() => ({ left: swipeLeft, right: swipeRight }), [swipeLeft, swipeRight])
  const swiping = useMailSwipe(scrollRef, swipeActions, onSwipe)

  const selectFolder = (next: Place) => {
    setSearchText('')
    setSel(next)
    setOpen(null)
  }

  const defaultAccount = () =>
    (senders.find((a) => a.id === primaryId && a.status === 'ready') ?? senders.find((a) => a.status === 'ready') ?? senders[0])?.id ?? ''

  const listTitle = sel.kind === 'all' ? t('Alle Posteingänge') : sel.kind === 'search' ? (sel.label ?? t('Suchergebnisse')) : sel.name
  // Ordner eines Treffers (die Suche geht über alle Ordner)
  const folderOf = (m: Pick<MailSummary, 'accountId' | 'folderId'>) => (m.folderId ? folders[m.accountId]?.list?.find((f) => f.id === m.folderId) : undefined)
  const toKinds: (MailFolderKind | undefined)[] = ['sentitems', 'drafts']
  const showTo = (m: MailSummary) => toKinds.includes(sel.kind === 'folder' ? sel.folderKind : sel.kind === 'search' ? folderOf(m)?.kind : undefined)

  if (!accounts.length) {
    return (
      <div className="main-pane">
        <div className="empty-state">
          <h2>{t('Kein Postfach')}</h2>
          <div>{t('Gastzugänge haben kein eigenes Postfach.')}</div>
        </div>
      </div>
    )
  }

  return (
    <div className="mail">
      <div className="list-pane mail-folders">
        <div className="list-header">
          <h1>{t('E-Mail')}</h1>
          {senders.length > 0 && (
            <Tooltip content={t('Neue E-Mail')} relationship="label">
              <button className="icon-btn" onClick={() => (++draftRequest.current, setDraftLoading(false), setOpen(null), setCompose(startCompose({ kind: 'new', accountId: defaultAccount() })))}>
                <Compose20Regular />
              </button>
            </Tooltip>
          )}
          <Tooltip content={t('Neu laden')} relationship="label">
            <button className="icon-btn" onClick={() => (loadFolders(true), setReload((n) => n + 1))}>
              <ArrowSync20Regular />
            </button>
          </Tooltip>
        </div>
        <div className="list-scroll">
          {multi && (
            <button
              className={`folder-row ${sel.kind === 'all' ? 'selected' : ''}`}
              onClick={() => selectFolder({ kind: 'all' })}
              {...hoverFolder(() => readyKey.split(',').filter(Boolean).forEach((id) => prefetchList(id, 'inbox')))}
            >
              <MailInboxAll20Regular />
              <span className="name">{t('Alle Posteingänge')}</span>
              <Count n={accounts.reduce((n, a) => n + (folders[a.id]?.list?.find((f) => f.kind === 'inbox')?.unread ?? 0), 0)} />
            </button>
          )}
          {accounts.map((a) => {
            const f = folders[a.id]
            const isCollapsed = collapsed.includes(a.id)
            return (
              <div key={a.id}>
                {multi && (
                  <button
                    className="section-title"
                    title={a.upn}
                    onClick={() => setCollapsed(isCollapsed ? collapsed.filter((c) => c !== a.id) : [...collapsed, a.id])}
                  >
                    {isCollapsed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
                    <span className="acct-dot" style={{ background: color(a.id) }} />
                    <span>{accountTitle(a).name}</span>
                  </button>
                )}
                {!isCollapsed && (
                  <>
                    {a.status !== 'ready' && <div className="folder-note">{t('Nicht verbunden')}</div>}
                    {f?.error && !f.list && <div className="folder-note" title={f.error}>{t('Ordner nicht geladen')}</div>}
                    {!f && a.status === 'ready' && <div className="folder-note">{t('Lädt …')}</div>}
                    {f?.list?.map((folder) => {
                      const selected =
                        sel.kind === 'folder' && sel.accountId === a.id && (sel.folderId === folder.id || (sel.folderId === 'inbox' && folder.kind === 'inbox'))
                      const dropKey = `${a.id}|${folder.id}`
                      const drop = canDrop(a.id, folder)
                      return (
                        <button
                          key={folder.id}
                          className={`folder-row ${selected ? 'selected' : ''} ${drop && dropOn === dropKey ? 'drop-target' : ''}`}
                          onDragOver={(e) => {
                            if (!drop) return
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                            setDropOn(dropKey)
                          }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn((k) => (k === dropKey ? undefined : k))
                          }}
                          onDrop={(e) => {
                            if (!drop) return
                            e.preventDefault()
                            dropMail(folder)
                          }}
                          onClick={() => selectFolder({ kind: 'folder', accountId: a.id, folderId: folderKey(folder), name: folder.name, folderKind: folder.kind })}
                          {...hoverFolder(() => a.status === 'ready' && prefetchList(a.id, folderKey(folder)))}
                        >
                          {folder.kind ? ICONS[folder.kind] : <Folder20Regular />}
                          <span className="name">{folder.name}</span>
                          <Count n={folder.kind === 'drafts' || folder.kind === 'sentitems' || folder.kind === 'deleteditems' ? 0 : folder.unread} />
                        </button>
                      )
                    })}
                  </>
                )}
              </div>
            )
          })}
        </div>
        <PaneResizer column={COLUMNS.mailFolders} />
      </div>
      <div className="mail-list">
        <div className="pane-header">
          <span className="title">{listTitle}</span>
          {sel.kind === 'folder' && multi && (
            <span className="mail-acct" title={byId(sel.accountId)?.upn}>
              <span className="acct-dot" style={{ background: color(sel.accountId) }} />
              {name(byId(sel.accountId))}
            </span>
          )}
        </div>
        <div className="mail-search">
          <div className="search-box">
            <Search20Regular />
            <input
              ref={searchRef}
              value={searchText}
              placeholder={t('In E-Mails suchen')}
              title={t('Wörter oder Felder wie von:anna, an:kunde.de, betreff:Angebot')}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runSearch(searchText)
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  clearSearch()
                }
              }}
            />
            {searchText && (
              <button className="clear" title={t('Suche leeren')} onClick={clearSearch}>
                <Dismiss16Regular />
              </button>
            )}
          </div>
        </div>
        {errors.length > 0 && (
          <div className="banner mail-banner">
            <Warning20Regular />
            <span className="grow">{t('Nicht geladen: {list}', { list: errors.map((e) => `${name(byId(e.accountId))} (${e.error})`).join(', ') })}</span>
          </div>
        )}
        <div
          ref={scrollRef}
          className="list-scroll mail-scroll"
          onScroll={(e) => {
            const el = e.currentTarget
            if (hasMore && !loadingMore && el.scrollTop + el.clientHeight > el.scrollHeight - 300) void loadMore()
          }}
        >
          {(!sources || (!items.length && pending > 0)) && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
              <Spinner size="small" />
            </div>
          )}
          {sources && !items.length && !errors.length && !pending && (
            <div className="folder-note" style={{ padding: 24, textAlign: 'center' }}>
              {!wanted.length ? t('Kein Konto verbunden') : sel.kind === 'search' ? t('Keine Treffer') : t('Keine Mails')}
            </div>
          )}
          {items.map((m, i) => {
            const selected = openRow === key(m)
            const toRow = showTo(m)
            const who = toRow ? m.to.map(addressLabel).join(', ') || t('(Keine Empfänger)') : addressLabel(m.from) || t('(Unbekannt)')
            const folder = sel.kind === 'search' ? folderOf(m) : undefined
            const group = groups[i]
            // Ältere Mails einer Unterhaltung stehen aufgeklappt unter ihrer Zeile
            if (conv?.hidden.has(key(m))) return null
            const thread = conv?.groups.get(key(m))
            const ck = thread ? conversationKey(m) : undefined
            const isOpen = !!ck && expanded.has(ck)
            const canExpand = !!ck && (isOpen || mayExpand(thread!, convMails[ck]))
            // Fett, solange eine Mail der Unterhaltung ungelesen ist
            const rowRead = (thread ?? [m]).every((x) => x.isRead)
            return (
              <Fragment key={key(m)}>
                {(i === 0 || groups[i - 1].key !== group.key) && <div className="mail-group">{group.label}</div>}
                <div className="mail-swipe" data-key={key(m)}>
                  {swiping === key(m) &&
                    (['left', 'right'] as const).map((side) => {
                      const action = swipeActions[side]
                      return action === 'none' ? null : <SwipePane key={side} side={side} action={action} m={{ ...m, isRead: rowRead }} back={archiveTarget(m) !== 'archive'} />
                    })}
                  <div
                    className={`mail-item ${rowRead ? '' : 'unread'} ${selected ? 'selected' : ''} ${dragged && key(dragged) === key(m) ? 'dragging' : ''}`}
                    onClick={() => openMail(m)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setMenu({ m: { ...m, isRead: rowRead }, x: e.clientX, y: e.clientY })
                    }}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move'
                      // Nur ein Kennzeichen, kein Betreff: Außerhalb der App abgelegt, soll nichts von der Mail ankommen
                      e.dataTransfer.setData('application/x-plenum-mail', '')
                      setDragged(m)
                    }}
                    onDragEnd={() => {
                      setDragged(undefined)
                      setDropOn(undefined)
                    }}
                    {...hoverProps(m)}
                  >
                    {multi && sel.kind !== 'folder' && <span className="acct-bar" style={{ background: color(m.accountId) }} />}
                    {conv &&
                      (canExpand ? (
                        <button
                          type="button"
                          className="conv-toggle"
                          aria-expanded={isOpen}
                          aria-label={t(isOpen ? 'Unterhaltung zuklappen' : 'Unterhaltung aufklappen')}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleConversation(ck!)
                          }}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          {isOpen ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                        </button>
                      ) : (
                        <span className="conv-toggle" />
                      ))}
                    <MailAvatar accountId={m.accountId} address={toRow ? m.to[0] : m.from} name={who} />
                    <div className="mail-main">
                      <div className="row1">
                        <span className="name">{m.isDraft ? <span className="draft">{t('[Entwurf]')} </span> : null}{who}</span>
                        {folder && <span className="mail-folder">{folder.name}</span>}
                        <span className="time">{listTime(m.received)}</span>
                      </div>
                      <div className="row2">
                        <span className="subject">{m.subject}</span>
                        {replied.has(key(m)) && (
                          <Tooltip
                            content={t(m.repliedForward ? 'Du hast weitergeleitet, {time}' : 'Du hast geantwortet, {time}', { time: fmt(m.repliedAt!, 'mailDate') })}
                            relationship="label"
                          >
                            <span className="replied">{m.repliedForward ? <ArrowForward16Regular /> : <ArrowReply16Regular />}</span>
                          </Tooltip>
                        )}
                        {m.importance === 'high' && <Important16Filled className="imp" />}
                        {m.flagged && <Flag16Filled className="flag" />}
                        {m.hasAttachments && <Attach16Regular />}
                      </div>
                      <div className="preview">{m.preview || ' '}</div>
                    </div>
                  </div>
                </div>
                {isOpen && (
                  <ConversationMails
                    mails={conversationChildren(m, thread!, convMails[ck!]).filter((c) => !gone.has(key(c)))}
                    loading={!convMails[ck!] && !convFailed.has(ck!)}
                    failed={convFailed.has(ck!)}
                    isOpen={(c) => openRow === key(c)}
                    folderLabel={(c) => {
                      // Ordner nur, wenn die Mail woanders liegt als die Liste
                      const f = folderOf(c)
                      if (!f) return undefined
                      const here = sel.kind === 'folder' ? sel.folderId === f.id || (sel.folderId === 'inbox' && f.kind === 'inbox') : f.kind === 'inbox'
                      return here ? undefined : f.name
                    }}
                    onOpen={openMail}
                    hoverProps={hoverProps}
                  />
                )}
              </Fragment>
            )
          })}
          {loadingMore && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 12 }}>
              <Spinner size="tiny" />
            </div>
          )}
        </div>
        <Menu open={!!menu} onOpenChange={(_e, d) => !d.open && setMenu(undefined)} positioning={{ target: menuTarget }} closeOnScroll>
          <MenuPopover>
            {menu && (
              <MenuList className="mail-row-menu">
                {(['read', 'flag', 'archive', 'delete'] as const).map((action) => {
                  const [icon, label] = rowActionLabel(action, menu.m, archiveTarget(menu.m) !== 'archive')
                  return (
                    <MenuItem
                      key={action}
                      icon={icon}
                      onClick={() => {
                        track('mail_menu_action', { action })
                        rowAction(menu.m, action)
                      }}
                    >
                      {label}
                    </MenuItem>
                  )
                })}
              </MenuList>
            )}
          </MenuPopover>
        </Menu>
        <PaneResizer column={COLUMNS.mailList} />
      </div>
      <div className="mail-reader">
        {compose ? (
          <MailCompose
            key={compose}
            cid={compose}
            accounts={senders}
            color={color}
            onClose={() => {
              setCompose(null)
              // Verworfener Entwurf aus dem Ordner: nicht zum Lesen öffnen, er ist weg
              if (open?.draft) setOpen(null)
            }}
            // Kommt erst, wenn die Mail wirklich raus ist, nach der Wartezeit auch, wenn hier schon
            // etwas anderes offen ist. Das Formular schließt MailCompose selbst (onClose).
            onSent={(x) => refreshFolder(x.accountId, 'sentitems')}
          />
        ) : draftLoading ? (
          <div className="empty-state">
            <Spinner size="small" />
          </div>
        ) : open ? (
          <MailReader
            key={key(open)}
            target={open}
            account={byId(open.accountId)}
            multi={multi}
            color={color}
            accounts={accounts}
            senders={senders}
            onSent={(at, forward) => {
              // Hinweis „beantwortet“ oder „weitergeleitet“ im Posteingang gleich, der nächste Abruf bestätigt ihn
              const cur = selRef.current
              if (!open.draft && (cur.kind === 'all' || (cur.kind === 'folder' && cur.folderKind === 'inbox'))) patchItem(open, { repliedAt: at, repliedForward: forward })
              refreshFolder(open.accountId, 'sentitems')
            }}
            onUnread={async (m) => {
              await api.setMailRead(m.accountId, m.id, false)
              patchItem(m, { isRead: false })
              bumpUnread(m, 1)
              setOpen(null)
            }}
            onDelete={async (m) => {
              await api.deleteMail(m.accountId, m.id)
              removeItem(m)
              if (!m.isRead) bumpUnread(m, -1)
              refreshFolder(m.accountId, 'deleteditems')
              setOpen(null)
            }}
            onReply={(cid) => setOpen((o) => (o && key(o) === key(open) && o.reply !== (cid ?? undefined) ? { ...o, reply: cid ?? undefined } : o))}
          />
        ) : (
          <div className="empty-state">
            <Mail20Regular style={{ width: 40, height: 40 }} />
            <div>{t('Wähle eine Mail aus')}</div>
          </div>
        )}
      </div>
    </div>
  )
}

// Was unter der weggewischten Zeile erscheint. Nach links gewischt steht die Aktion rechts.
// Aufgeklappte Unterhaltung unter ihrer Zeile, wie in Outlook eingerückt: die übrigen Mails, auch eigene
// gesendete, neueste zuerst. Ein Klick öffnet genau diese Mail.
function ConversationMails({
  mails,
  loading,
  failed,
  isOpen,
  folderLabel,
  onOpen,
  hoverProps
}: {
  mails: MailSummary[]
  loading: boolean
  failed: boolean
  isOpen: (m: MailSummary) => boolean
  folderLabel: (m: MailSummary) => string | undefined
  onOpen: (m: MailSummary) => void
  hoverProps: (m: MailSummary) => Record<string, unknown>
}): JSX.Element {
  return (
    <div className="conv-mails">
      {mails.map((c) => {
        const folder = folderLabel(c)
        return (
          <div key={c.id} className={`mail-item conv-mail ${c.isRead ? '' : 'unread'} ${isOpen(c) ? 'selected' : ''}`} onClick={() => onOpen(c)} {...hoverProps(c)}>
            <div className="mail-main">
              <div className="row1">
                <span className="name">
                  {c.isDraft ? <span className="draft">{t('[Entwurf]')} </span> : null}
                  {addressLabel(c.from) || t('(Unbekannt)')}
                </span>
                {folder && <span className="mail-folder">{folder}</span>}
                {c.hasAttachments && <Attach16Regular className="att" />}
                <span className="time">{listTime(c.received)}</span>
              </div>
              <div className="preview">{c.preview || ' '}</div>
            </div>
          </div>
        )
      })}
      {loading && (
        <div className="conv-note">
          <Spinner size="extra-tiny" />
        </div>
      )}
      {failed && <div className="conv-note">{t('Ältere Mails nicht geladen')}</div>}
      {!loading && !failed && !mails.length && <div className="conv-note">{t('Keine weiteren Mails in dieser Unterhaltung')}</div>}
    </div>
  )
}

// Symbol und Text einer Zeilenaktion. back: Die Mail liegt im Archiv, Archivieren holt sie zurück.
function rowActionLabel(action: SwipeAction, m: MailSummary, back: boolean): [JSX.Element, string] {
  return action === 'delete'
    ? [<Delete20Regular key="i" />, t('Löschen')]
    : action === 'archive'
      ? back
        ? [<MailInbox20Regular key="i" />, t('In den Posteingang')]
        : [<Archive20Regular key="i" />, t('Archivieren')]
      : action === 'read'
        ? m.isRead
          ? [<MailUnread20Regular key="i" />, t('Als ungelesen markieren')]
          : [<MailRead20Regular key="i" />, t('Als gelesen markieren')]
        : m.flagged
          ? [<FlagOff20Regular key="i" />, t('Kennzeichnung entfernen')]
          : [<Flag20Regular key="i" />, t('Kennzeichnen')]
}

function SwipePane({ side, action, m, back }: { side: SwipeSide; action: SwipeAction; m: MailSummary; back: boolean }): JSX.Element {
  const [icon, label] = rowActionLabel(action, m, back)
  return (
    <div className={`swipe-pane ${side} ${action}`} aria-hidden>
      {icon}
      <span>{label}</span>
    </div>
  )
}

function Count({ n }: { n: number }): JSX.Element | null {
  return n > 0 ? <span className="folder-count">{n > 999 ? '999+' : n}</span> : null
}

// Ergebnis des Sprachmodells je Mail, damit Umschalten und erneutes Öffnen nicht noch einmal fragen
const modelCache = new Map<string, SigRange[]>()
// Antworten, die in dieser Sitzung auf eine Mail gesendet wurden. Sie stehen nicht in der Mail selbst,
// die Chat-Ansicht zeigt sie trotzdem unter dem Verlauf.
// Ein Store, weil eine Antwort erst nach der Wartezeit rausgeht: Die Mail ist dann vielleicht neu geöffnet.
const useSentReplies = create<{ byKey: Record<string, SentMail[]> }>(() => ({ byKey: {} }))
const NO_SENT: SentMail[] = []

// Chat-Ansicht und Einklappen nur mit dem Experiment mailChatLab (Einstellungen › Experimente), sonst
// steht jede Mail da wie in Outlook. Die Schalter über der Mail gelten für alle Mails und sind zu Beginn an.
// Signaturen ausblenden
const HIDE_SIG_KEY = 'mail.hideSignatures'
// Kopfzeilen zitierter Nachrichten einklappen: eigener Schalter
const HIDE_HEAD_KEY = 'mail.hideHeaders'
// Verlauf als Chat statt als Mail
const CHAT_KEY = 'mail.chat'
function loadHidden(key: string): boolean {
  try {
    return localStorage.getItem(key) !== '0'
  } catch {
    return true
  }
}
function saveHidden(key: string, hidden: boolean): void {
  try {
    localStorage.setItem(key, hidden ? '1' : '0')
  } catch {
    /* ignore */
  }
}

// Ob eine Mail jetzt als Chat aufgeht, fürs Vorladen des Verlaufs aus der Liste
const chatView = () => !!useStore.getState().settings?.mailChatLab && loadHidden(CHAT_KEY)

const name = (a?: AccountInfo) => (a ? accountTitle(a).name : t('Konto'))

function Recipients({ label, list, accountId }: { label: string; list: MailAddress[]; accountId: string }): JSX.Element {
  return (
    <div className="mail-to mail-recipients">
      <span>{label}</span>
      {list.map((a, i) => (
        <span key={`${a.address}|${i}`} className="mail-person" title={a.address}>
          <MailAvatar accountId={accountId} address={a} size={20} />
          {addressLabel(a)}
        </span>
      ))}
    </div>
  )
}

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path

type SaveMode = 'download' | 'saveAs'
type Saved = { text: string; path: string }

// Öffnen und Speichern von Anhängen, für die Liste über der Mail und die Dateien unter den Chat-Blasen.
// pending: laufende Speichervorgänge (Mail/Anhang/Modus oder 'all'), saved: die letzte Rückmeldung.
function useAttachmentActions(accountId: string, onError: (e?: string) => void) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const [saved, setSaved] = useState<Saved | null>(null)

  const run = async (key: string, fn: () => Promise<Saved | null>) => {
    onError(undefined)
    setPending((p) => new Set(p).add(key))
    try {
      const r = await fn()
      if (r) setSaved(r)
    } catch (e) {
      onError(ipcErrorText(e))
    } finally {
      setPending((p) => {
        const n = new Set(p)
        n.delete(key)
        return n
      })
    }
  }

  const saving = (messageId: string, attachmentId: string, mode: SaveMode) => pending.has(`${messageId}/${attachmentId}/${mode}`)
  const open = (messageId: string, attachmentId: string) =>
    void api.openMailAttachment(accountId, messageId, attachmentId, 'open').catch((e) => onError(ipcErrorText(e)))
  // Je Anhang nur ein Speichervorgang. Die Links im Chat sind nicht abschaltbar, ein Doppelklick
  // käme sonst zweimal an, bevor pending neu gerendert ist.
  const busy = useRef(new Set<string>())
  const save = (messageId: string, attachmentId: string, mode: SaveMode) => {
    const id = `${messageId}/${attachmentId}`
    if (busy.current.has(id)) return
    busy.current.add(id)
    void run(`${id}/${mode}`, async () => {
      const path = await api.openMailAttachment(accountId, messageId, attachmentId, mode)
      if (!path) return null
      const file = fileName(path)
      return { text: mode === 'download' ? t('„{name}“ in Downloads gespeichert', { name: file }) : t('„{name}“ gespeichert', { name: file }), path }
    }).finally(() => busy.current.delete(id))
  }
  const saveAll = (m: MailMessage, target: 'downloads' | 'choose') =>
    void run('all', async () => {
      const r = await api.saveMailAttachments(
        accountId,
        m.id,
        m.attachments.map((a) => a.id),
        target
      )
      if (!r) return null
      const n = r.paths.length
      let text = r.inDownloads
        ? tn(n, '{n} Anhang in Downloads gespeichert', '{n} Anhänge in Downloads gespeichert')
        : tn(n, '{n} Anhang in „{folder}“ gespeichert', '{n} Anhänge in „{folder}“ gespeichert', { folder: fileName(r.folder) })
      if (r.skipped) text += t(', {n} nicht gespeichert', { n: r.skipped })
      return { text, path: r.paths[0] }
    })

  return { pending, saved, saving, open, save, saveAll }
}
type AttachmentActions = ReturnType<typeof useAttachmentActions>

// Anhänge einer Mail. Klick auf den Namen öffnet, der Pfeil lädt direkt in den Download-Ordner, die
// Diskette fragt nach dem Ort. Ab zwei Anhängen gibt es beides auch für alle.
function MailAttachments({ m, actions }: { m: MailMessage; actions: AttachmentActions }): JSX.Element {
  const { pending, saving, open, save, saveAll } = actions
  return (
    <div className="mail-attachments">
      {m.attachments.map((a) => {
        const download = saving(m.id, a.id, 'download')
        const saveAs = saving(m.id, a.id, 'saveAs')
        return (
          <div key={a.id} className="mail-attachment">
            <button className="open" title={t('{name} öffnen', { name: a.name })} onClick={() => open(m.id, a.id)}>
              {/^image\//.test(a.contentType ?? '') ? <Image20Regular /> : <Document20Regular />}
              <span className="att-name">{a.name}</span>
              <span className="att-size">{fileSize(a.size)}</span>
            </button>
            <Tooltip content={t('In Downloads speichern')} relationship="label">
              <button className="icon-btn" disabled={download || saveAs} onClick={() => save(m.id, a.id, 'download')}>
                {download ? <Spinner size="extra-tiny" /> : <ArrowDownload16Regular />}
              </button>
            </Tooltip>
            <Tooltip content={t('Speichern unter …')} relationship="label">
              <button className="icon-btn" disabled={download || saveAs} onClick={() => save(m.id, a.id, 'saveAs')}>
                {saveAs ? <Spinner size="extra-tiny" /> : <Save16Regular />}
              </button>
            </Tooltip>
          </div>
        )
      })}
      {m.attachments.length > 1 && (
        <Menu positioning="below-start">
          <MenuTrigger disableButtonEnhancement>
            {(triggerProps: MenuButtonProps) => (
              <SplitButton
                className="mail-save-all"
                size="small"
                icon={pending.has('all') ? <Spinner size="extra-tiny" /> : <ArrowDownload16Regular />}
                menuButton={triggerProps}
                primaryActionButton={{ onClick: () => saveAll(m, 'downloads'), disabled: pending.has('all') }}
              >
                {t('Alle herunterladen')}
              </SplitButton>
            )}
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem icon={<FolderOpen16Regular />} disabled={pending.has('all')} onClick={() => saveAll(m, 'choose')}>
                {t('Alle speichern unter …')}
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
    </div>
  )
}

function SavedNotice({ saved }: { saved: Saved }): JSX.Element {
  return (
    <div className="mail-saved">
      <CheckmarkCircle16Regular />
      <span className="text">{saved.text}</span>
      <Button size="small" appearance="transparent" onClick={() => void api.showSavedFile(saved.path)}>
        {t('Im Ordner zeigen')}
      </Button>
    </div>
  )
}

// Besprechungsanfrage oder -absage: der Termin dazu, mit Antwort wie im Kalender
function MailMeeting({ m, account }: { m: MailMessage; account?: AccountInfo }): JSX.Element | null {
  const [event, setEvent] = useState<CalendarEvent>()
  const [state, setState] = useState<'loading' | 'done' | 'failed'>('loading')
  useEffect(() => {
    let alive = true
    api.getMailEvent(m.accountId, m.id).then(
      (e) => {
        if (!alive) return
        setEvent(e)
        setState('done')
      },
      () => alive && setState('failed')
    )
    return () => {
      alive = false
    }
  }, [m.accountId, m.id])
  if (state === 'loading') return <Spinner size="tiny" style={{ justifyContent: 'flex-start', margin: '8px 0' }} />
  if (event) return <MeetingCard account={account} event={event} />
  return (
    <div className="meeting-card meeting-card-note">
      {state === 'failed' ? t('Der Termin zu dieser Einladung ließ sich nicht laden.') : t('Der Termin steht nicht (mehr) in deinem Kalender.')}
    </div>
  )
}

function MailReader({
  target,
  account,
  accounts,
  senders,
  multi,
  color,
  onSent,
  onUnread,
  onDelete,
  onReply
}: {
  target: Open
  account?: AccountInfo
  accounts: AccountInfo[]
  // Konten, die senden können (nicht iCloud)
  senders: AccountInfo[]
  multi: boolean
  color: (id: string) => string
  // at: wann die Antwort gesendet wurde, forward: war eine Weiterleitung
  onSent: (at: number, forward: boolean) => void
  onUnread: (m: MailMessage) => Promise<void>
  onDelete: (m: MailMessage) => Promise<void>
  // Welche Antwort unten offen ist, damit sie nach einem Wechsel der Ansicht wieder dasteht
  onReply?: (cid: string | null) => void
}): JSX.Element {
  // Erst der Text, dann die eingebetteten Bilder. Eine schon geladene Mail steht sofort.
  const [base, setBase] = useState<MailMessage | null>(() => (target.draft ? null : (cachedMail(target.accountId, target.id) ?? null)))
  // Welche Inline-Anhänge eingebettet sind: nur für die Anhangsliste, das Dokument lädt die Bilder selbst
  const [images, setImages] = useState<MailImages | undefined>()
  const m = useMemo(() => (base ? withImages(base, images) : null), [base, images])
  // Die offene Mail geht als Bezug an den Agenten
  const agentRef = useMemo<AgentRef | null>(
    () => (base ? { kind: 'mail', accountId: target.accountId, id: target.id, title: base.subject || t('(Kein Betreff)'), subtitle: base.from ? addressLabel(base.from) : undefined } : null),
    [base?.subject, base?.from?.address, target.accountId, target.id]
  )
  useEffect(() => {
    if (agentRef) setAgentFocus(agentRef)
  }, [agentRef])
  useEffect(() => () => setAgentFocus(null), [])
  const agentLab = useAgentLab()
  const [error, setError] = useState<string>()
  const [remote, setRemote] = useState(false)
  // Ohne das Experiment gelten die gespeicherten Schalter nicht, die Mail steht unverändert da
  const lab = useStore((s) => !!s.settings?.mailChatLab)
  const [hideSigPick, setHideSig] = useState(() => loadHidden(HIDE_SIG_KEY))
  const [hideHeadPick, setHideHead] = useState(() => loadHidden(HIDE_HEAD_KEY))
  const [chatPick, setChat] = useState(() => loadHidden(CHAT_KEY))
  const hideSig = lab && hideSigPick
  const hideHead = lab && hideHeadPick
  const chat = lab && chatPick
  // Antwort unten im Lesebereich (lib/mail-compose), der Verlauf bleibt darüber sichtbar. Ein Entwurf aus
  // „Entwürfe“ oder vom Agenten kommt als target.reply.
  const [reply, setReply] = useState<string | null>(() => (target.reply && getCompose(target.reply) ? target.reply : null))
  useEffect(() => {
    if (target.reply && getCompose(target.reply)) setReply(target.reply)
  }, [target.reply])
  const onReplyRef = useRef(onReply)
  onReplyRef.current = onReply
  useEffect(() => onReplyRef.current?.(reply), [reply])
  // Weitere Entwürfe zu dieser Mail, wie in Outlook untereinander: als Liste der cids, damit Tippen im
  // offenen Entwurf die Ansicht nicht neu zeichnet
  const otherDrafts = useCompose((st) =>
    repliesTo(st.items, target.accountId, target.id)
      .filter((d) => d.cid !== reply)
      .map((d) => d.cid)
      .join(' ')
  )
  // Selbst gezogene Höhe der Antwort, sonst null
  const [replyShare, setReplyShare] = useState(loadReplyShare)
  const [resizing, setResizing] = useState(false)
  const sent = useSentReplies((s) => s.byKey[key(target)]) ?? NO_SENT
  const [busy, setBusy] = useState(false)
  // Im dunklen Theme dunkel, einzeln auf hell umschaltbar, falls eine Mail umgekehrt schlecht aussieht
  const darkTheme = useDarkMode()
  const [light, setLight] = useState(false)
  const dark = darkTheme && !light
  const frame = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    let alive = true
    loadMail(target.accountId, target.id, { fresh: target.draft })
      .then((x) => {
        if (!alive) return
        setBase(x)
        // Fehlen Bilder, zeigt die Liste die Inline-Anhänge als Dateien
        return loadImageIndex(x).then(
          (i) => alive && setImages(i),
          () => alive && setImages({ images: {}, cids: {} })
        )
      })
      .catch((e) => alive && setError(ipcErrorText(e)))
    return () => {
      alive = false
    }
  }, [target.accountId, target.id, target.draft])

  // Signaturen, die nur das Sprachmodell fand (Teile ohne Regel-Treffer). Die Zeilennummern gelten
  // nur für dieselbe Aufteilung: Mit externen Bildern kommen Zeilen dazu, deshalb je remote getrennt.
  // Ist das Modell in den Einstellungen aus, gelten auch frühere Ergebnisse nicht.
  const modelOn = useStore((s) => s.settings?.mailSignatureModel !== false) && lab
  const modelKey = `${target.accountId}|${target.id}|${remote ? 'remote' : 'local'}`
  const [, setModelTick] = useState(0)
  const modelSig = modelOn ? modelCache.get(modelKey) : undefined
  // Verlauf (nur Chat-Ansicht): Anhänge der übrigen Mails für die Blasen der zitierten Nachrichten und
  // eigene Antworten, die nicht in dieser Mail stehen. Schon geladen: gleich im ersten Dokument, sonst
  // lüde das iframe kurz nach dem Öffnen noch einmal. Beim Öffnen und nach dem Senden (threadTick) trotzdem
  // neu vom Server: Eine Antwort kann inzwischen aus Outlook dazugekommen sein.
  const conversationId = target.conversationId ?? base?.conversationId
  const [thread, setThread] = useState(() => (conversationId ? cachedThread(target.accountId, conversationId) : undefined))
  const [threadTick, setThreadTick] = useState(0)
  useEffect(() => {
    if (!chat || !conversationId) return
    let alive = true
    loadThread(target.accountId, conversationId, { fresh: true }).then(
      (f) => alive && setThread(f),
      () => undefined
    )
    return () => {
      alive = false
    }
  }, [chat, conversationId, target.accountId, threadTick])
  // Gerade gesendete Antwort: Gesendete Elemente kennen sie erst nach ein paar Sekunden. Bis dahin steht
  // sie aus dem Speicher da (sent), danach aus dem Verlauf.
  const threadTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => () => threadTimers.current.forEach(clearTimeout), [])
  const reloadThreadSoon = () => {
    for (const ms of [5_000, 30_000]) threadTimers.current.push(setTimeout(() => setThreadTick((n) => n + 1), ms))
  }
  // Eine Antwort ist rausgegangen, während diese Mail offen ist: Verlauf gleich neu laden
  const sentCount = useRef(sent.length)
  useEffect(() => {
    if (sent.length > sentCount.current) reloadThreadSoon()
    sentCount.current = sent.length
  }, [sent.length])
  const replies = useMemo(() => (base ? laterReplies(thread, base) : []), [thread, base])

  // Anhänge an den Blasen. Ihre Links tragen ein Geheimnis je Mail und eine Nummer: Nur so geöffnete
  // Links öffnen einen Anhang, keine, die in einer Mail selbst stehen. Die oberste Blase bekommt die
  // Anhänge dieser Mail ohne die eingebetteten (wie die Liste, bevor die Bilder geladen sind), damit das
  // Dokument beim Nachladen der Bilder gleich bleibt.
  const secret = useMemo(() => crypto.randomUUID(), [target.accountId, target.id])
  const bubbleFiles = useMemo(() => {
    if (!base || !chat) return undefined
    const links: { messageId: string; attachmentId: string }[] = []
    const file = (messageId: string, a: MailAttachment): ChatFile => {
      links.push({ messageId, attachmentId: a.id })
      return { name: a.name, size: fileSize(a.size), image: /^image\//.test(a.contentType ?? ''), href: `${MAIL_FILE_LINK}${secret}/${links.length - 1}` }
    }
    const top = base.attachments.filter((a) => !a.isInline).map((a) => file(base.id, a))
    const all = (thread?.files ?? []).filter((x) => x.id !== base.id).map((mail) => ({ mail, files: mail.attachments.map((a) => file(mail.id, a)) }))
    // Anhänge eigener Antworten hängen an deren Blase, nicht an einem Zitat
    const own = new Set(replies.map((r) => r.id))
    return { top, thread: all.filter((x) => !own.has(x.mail.id)), replies: all.filter((x) => own.has(x.mail.id)), links }
  }, [base, chat, thread, replies, secret])
  const fileLinks = useRef(bubbleFiles?.links)
  fileLinks.current = bubbleFiles?.links
  const actions = useAttachmentActions(target.accountId, setError)
  const attachmentActions = useRef(actions)
  attachmentActions.current = actions
  useEffect(
    () =>
      onEvent('mail-file-link', (url) => {
        const [key, n, mode] = url.slice(MAIL_FILE_LINK.length).split('/')
        const link = key === secret ? fileLinks.current?.[Number(n)] : undefined
        if (!link) return
        if (mode === 'download' || mode === 'saveAs') attachmentActions.current.save(link.messageId, link.attachmentId, mode)
        else attachmentActions.current.open(link.messageId, link.attachmentId)
      }),
    [secret, target.accountId]
  )

  // Eigene Nachrichten erkennt die Chat-Ansicht an Adresse oder Name eines der Konten
  const chatOptions = useMemo((): ChatOptions | undefined => {
    if (!base || !chat) return undefined
    const who = (a?: MailAddress) => (a ? addressLabel(a) + (a.name ? ` <${a.address}>` : '') : t('(Unbekannt)'))
    return {
      me: accounts.map((a) => ({ name: a.displayName, address: a.upn })),
      topTime: messageTime(base.received),
      formatTime: messageTime,
      topHeader: [
        `${t('Von:')} ${who(base.from)}`,
        ...(base.to.length ? [`${t('An:')} ${base.to.map(who).join('; ')}`] : []),
        ...(base.cc.length ? [`${t('Cc:')} ${base.cc.map(who).join('; ')}`] : []),
        `${t('Gesendet:')} ${fmt(base.received, 'longDateTime')}`,
        `${t('Betreff:')} ${base.subject}`
      ],
      replies: replies.map((r) => ({
        message: { ...r, accountId: base.accountId, inlineImages: {} },
        time: messageTime(r.sent),
        files: bubbleFiles?.replies.find((x) => x.mail.id === r.id)?.files ?? [],
        forward: r.forward ? [...r.to, ...r.cc].map((a) => a.name || a.address).join(', ') : undefined,
        header: [
          `${t('Von:')} ${who(r.from)}`,
          ...(r.to.length ? [`${t('An:')} ${r.to.map(who).join('; ')}`] : []),
          ...(r.cc.length ? [`${t('Cc:')} ${r.cc.map(who).join('; ')}`] : []),
          `${t('Gesendet:')} ${fmt(r.sent, 'longDateTime')}`
        ]
      })),
      sent: unsyncedSent(sent, replies).map((x) => {
        const from = accounts.find((a) => a.id === x.accountId)
        return {
          name: from?.displayName || from?.upn || t('Du'),
          text: x.text,
          html: x.html,
          time: messageTime(x.at),
          files: x.files,
          signature: x.signature,
          forward: x.forward?.join(', '),
          header: [
            `${t('Von:')} ${from?.upn ?? ''}`,
            `${t('An:')} ${x.to.join('; ')}`,
            ...(x.cc.length ? [`${t('Cc:')} ${x.cc.join('; ')}`] : []),
            `${t('Gesendet:')} ${fmt(x.at, 'longDateTime')}`
          ]
        }
      }),
      files: bubbleFiles && { top: bubbleFiles.top, thread: bubbleFiles.thread }
    }
  }, [m, chat, accounts, sent, replies, bubbleFiles])
  const doc = useMemo(
    // Mit der Mail ohne Bilder: Sie stehen als tmimg-Adressen im Dokument, die Anhangsliste ändert es nicht
    () => (base ? mailDocument(base, remote, dark, { hide: hideSig, hideHeaders: hideHead, extra: modelSig, chat: chatOptions }) : null),
    [base, remote, dark, hideSig, hideHead, modelSig, chatOptions]
  )

  useEffect(() => {
    // Mit der Mail ohne Bilder: Die Zeilen sind dieselben, und das Nachladen fragt nicht noch einmal
    if (!base || !(hideSig || chat) || !modelOn || modelCache.has(modelKey)) return
    const open = mailDocument(base, remote).unresolved
    const req = modelRequest(open)
    if (!req.parts.length) return
    let alive = true
    api
      .findSignaturesWithModel(req.parts)
      .then((starts) => {
        if (!starts) return
        modelCache.set(modelKey, modelRanges(starts, req, open))
        if (alive) setModelTick((n) => n + 1)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [base, hideSig, chat, modelOn, modelKey, remote])

  const toggleSignatures = () => {
    setHideSig(!hideSig)
    saveHidden(HIDE_SIG_KEY, !hideSig)
  }
  const toggleHeaders = () => {
    setHideHead(!hideHead)
    saveHidden(HIDE_HEAD_KEY, !hideHead)
  }
  const toggleChat = () => {
    setChat(!chat)
    saveHidden(CHAT_KEY, !chat)
  }
  // iCloud-Konten senden (noch) nicht, Antworten und Weiterleiten fehlen dort
  const canSend = senders.some((a) => a.id === target.accountId)
  const startReply = (kind: MailReplyKind) => {
    if (!m) return
    setReply(startCompose({ kind, accountId: m.accountId, source: m, me: account?.upn ? [account.upn] : [] }))
  }
  // Angefangene Antwort auf diese Mail wieder unten zeigen, solange ihr Entwurf noch so auf dem Server liegt.
  // Die übrigen stehen darüber in der Liste der Entwürfe.
  useEffect(() => {
    if (!canSend) return
    let alive = true
    void resumeReplies(target.accountId, target.id).then((list) => {
      // Während der Prüfung verworfen oder gesendet: nicht mehr zeigen
      const cid = list.find((c) => getCompose(c) && !getCompose(c)?.discarded)
      if (alive && cid) setReply((cur) => cur ?? cid)
    })
    return () => {
      alive = false
    }
  }, [target.accountId, target.id, canSend])

  if (error && !m) {
    return (
      <div className="empty-state">
        <h2>{t('Mail nicht geladen')}</h2>
        <div style={{ maxWidth: 480 }}>{error}</div>
      </div>
    )
  }
  if (!m || !doc) {
    return (
      <div className="empty-state">
        <Spinner size="small" />
      </div>
    )
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      setError(ipcErrorText(e))
      setBusy(false)
    }
  }

  return (
    <div
      className={`mail-read${reply && replyShare ? ' reply-sized' : ''}${resizing ? ' resizing' : ''}`}
      style={reply && replyShare ? ({ '--reply-share': `${(replyShare * 100).toFixed(2)}%` } as CSSProperties) : undefined}
    >
      <div className="mail-actions">
        {canSend && (
          <>
            <Button size="small" icon={<ArrowReply20Regular />} disabled={busy} onClick={() => startReply('reply')}>
              {t('Antworten')}
            </Button>
            <Button size="small" icon={<ArrowReplyAll20Regular />} disabled={busy} onClick={() => startReply('replyAll')}>
              {t('Allen antworten')}
            </Button>
            <Button size="small" icon={<ArrowForward20Regular />} disabled={busy} onClick={() => startReply('forward')}>
              {t('Weiterleiten')}
            </Button>
            {!m.isDraft && (
              <MailReactionBar
                accountId={m.accountId}
                messageId={m.id}
                me={[account?.upn, ...accounts.filter((a) => a.id !== account?.id).map((a) => a.upn)].filter((x): x is string => !!x)}
                people={[...(m.from ? [m.from] : []), ...m.to, ...m.cc]}
                onError={setError}
              />
            )}
          </>
        )}
        <div style={{ flex: 1 }} />
        {agentLab && agentRef && (
          <Tooltip content={t('Agent zu dieser Mail fragen')} relationship="label">
            <Button size="small" appearance="subtle" icon={<Sparkle20Regular />} onClick={() => askAgentAbout(agentRef)} />
          </Tooltip>
        )}
        {lab && (
          <Tooltip content={chat ? t('Als Mail anzeigen') : t('Als Chat anzeigen')} relationship="label">
            <Button size="small" appearance="subtle" icon={chat ? <DocumentText20Regular /> : <Chat20Regular />} onClick={toggleChat} />
          </Tooltip>
        )}
        {lab && !chat && doc.headers > 0 && (
          <Tooltip
            content={
              hideHead
                ? t('Kopfzeilen der zitierten Nachrichten (Von, Gesendet, An, Betreff) ausgeblendet. Klicken zeigt sie.')
                : t('Kopfzeilen der zitierten Nachrichten (Von, Gesendet, An, Betreff) sichtbar. Klicken blendet sie aus.')
            }
            relationship="label"
          >
            <ToggleButton size="small" appearance="subtle" icon={<DocumentHeader20Regular />} checked={hideHead} onClick={toggleHeaders} />
          </Tooltip>
        )}
        {lab && !chat && doc.signatures > 0 && (
          <Tooltip
            content={
              hideSig
                ? tn(doc.signatures, '{n} Signatur ausgeblendet. Klicken zeigt sie.', '{n} Signaturen ausgeblendet. Klicken zeigt sie.')
                : tn(doc.signatures, '{n} Signatur sichtbar. Klicken blendet sie aus.', '{n} Signaturen sichtbar. Klicken blendet sie aus.')
            }
            relationship="label"
          >
            <ToggleButton size="small" appearance="subtle" icon={<Signature20Regular />} checked={hideSig} onClick={toggleSignatures}>
              {doc.signatures}
            </ToggleButton>
          </Tooltip>
        )}
        {darkTheme && (
          <Tooltip content={light ? t('Dunkel anzeigen') : t('Hell anzeigen')} relationship="label">
            <Button size="small" appearance="subtle" icon={light ? <WeatherMoon20Regular /> : <WeatherSunny20Regular />} onClick={() => setLight(!light)} />
          </Tooltip>
        )}
        <Tooltip content={t('Als ungelesen markieren')} relationship="label">
          <Button size="small" appearance="subtle" icon={<MailUnread20Regular />} disabled={busy} onClick={() => void run(() => onUnread(m))} />
        </Tooltip>
        <Tooltip content={t('Löschen')} relationship="label">
          <Button size="small" appearance="subtle" icon={<Delete20Regular />} disabled={busy} onClick={() => void run(() => onDelete(m))} />
        </Tooltip>
      </div>
      <div className="mail-head">
        <h2>{m.subject}</h2>
        {/* Absender und Empfänger auch im Chat: Die Blasen nennen nur den Namen, nicht An und Cc */}
        <div className="mail-sender">
          <MailAvatar accountId={m.accountId} address={m.from} name={t('(Unbekannt)')} size={40} />
          <div className="mail-people">
            <div className="mail-from">
              <span className="who">{m.from ? `${m.from.name ?? ''} <${m.from.address}>`.trim() : t('(Unbekannt)')}</span>
              <span className="when">{fmt(m.received, 'mailDate')}</span>
            </div>
            {m.to.length > 0 && <Recipients label={t('An:')} list={m.to} accountId={m.accountId} />}
            {m.cc.length > 0 && <Recipients label="Cc:" list={m.cc} accountId={m.accountId} />}
            {((multi && account) || (chat && doc.messages > 1)) && (
              <div className="mail-to" title={multi ? account?.upn : undefined}>
                {multi && account && (
                  <span>
                    <span className="acct-dot" style={{ background: color(account.id) } as CSSProperties} /> {accountTitle(account).name}
                  </span>
                )}
                {multi && account && chat && doc.messages > 1 && <span> · </span>}
                {chat && doc.messages > 1 && <span>{t('{n} Nachrichten', { n: doc.messages })}</span>}
              </div>
            )}
          </div>
        </div>
        {m.meeting && account?.kind !== 'icloud' && <MailMeeting key={`${m.accountId}|${m.id}`} m={m} account={account} />}
        {m.attachments.length > 0 && <MailAttachments m={m} actions={actions} />}
        {actions.saved && <SavedNotice saved={actions.saved} />}
        {doc.blocked > 0 && !remote && (
          <div className="mail-blocked">
            <Image20Regular />
            <span className="grow">{t('Externe Bilder sind blockiert, damit der Absender nicht sieht, ob und wann du die Mail liest.')}</span>
            <Button size="small" onClick={() => setRemote(true)}>
              {t('Bilder anzeigen')}
            </Button>
          </div>
        )}
        {error && <div className="mail-error">{error}</div>}
      </div>
      <iframe
        ref={frame}
        className={`mail-body ${dark ? 'dark' : ''} ${chat ? 'chat' : ''}`}
        title={t('Inhalt der Mail')}
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc.html}
      />
      {canSend && otherDrafts && <ReplyDrafts cids={otherDrafts.split(' ')} onOpen={setReply} />}
      {canSend && reply && <ReplySplit onChange={setReplyShare} onDrag={setResizing} />}
      {!canSend ? null : reply ? (
        <MailCompose
          key={reply}
          cid={reply}
          docked
          accounts={senders}
          color={color}
          onClose={() => setReply((cur) => (cur === reply ? null : cur))}
          onSent={(x) => {
            // Kommt erst nach der Wartezeit, wenn die Antwort raus ist. Das Formular ist dann längst zu.
            // Die offene Ansicht dieser Mail lädt danach ihren Verlauf neu
            const k = key(target)
            useSentReplies.setState((st) => ({ byKey: { ...st.byKey, [k]: [...(st.byKey[k] ?? []), x] } }))
            onSent(x.at, !!x.forward)
          }}
        />
      ) : (
        <div className="reply-bar">
          <button className="reply-start" disabled={busy} onClick={() => startReply('reply')}>
            <ArrowReply20Regular />
            <span>{t('Antworten an {name} …', { name: m.from ? addressLabel(m.from) : t('Absender') })}</span>
          </button>
          {m.to.length + m.cc.length > 1 && (
            <Tooltip content={t('Allen antworten')} relationship="label">
              <Button appearance="subtle" icon={<ArrowReplyAll20Regular />} disabled={busy} onClick={() => startReply('replyAll')} />
            </Tooltip>
          )}
        </div>
      )}
    </div>
  )
}

// Weitere Entwürfe zu dieser Mail über dem offenen, wie Outlook sie im Verlauf zeigt. Ein Klick öffnet
// den Entwurf unten, der bisher offene bleibt gespeichert in der Liste.
function ReplyDrafts({ cids, onOpen }: { cids: string[]; onOpen: (cid: string) => void }): JSX.Element {
  return (
    <div className="reply-drafts" data-split-fixed>
      {cids.map((cid) => (
        <ReplyDraftRow key={cid} cid={cid} onOpen={onOpen} />
      ))}
    </div>
  )
}

const REPLY_KINDS: Record<ComposeDraft['kind'], Msg> = { new: msg('Neue E-Mail'), reply: msg('Antwort'), replyAll: msg('Antwort an alle'), forward: msg('Weiterleitung') }

function ReplyDraftRow({ cid, onOpen }: { cid: string; onOpen: (cid: string) => void }): JSX.Element | null {
  const d = useCompose((st) => st.items[cid])
  if (!d) return null
  const to = [...d.to.map((a) => a.name || a.address), ...parseAttendees(d.toText).valid]
  const text = d.text.replace(/\s+/g, ' ').trim()
  return (
    <button type="button" className="reply-draft" onClick={() => onOpen(cid)} title={t('Entwurf öffnen')}>
      <Drafts20Regular />
      <span className="draft">{t('[Entwurf]')}</span>
      <span className="reply-draft-kind">{to.length ? t('{kind} an {names}', { kind: t(REPLY_KINDS[d.kind]), names: to.join(', ') }) : t(REPLY_KINDS[d.kind])}</span>
      <span className="reply-draft-text">{text || t('(Kein Text)')}</span>
      <span className="reply-draft-when">{listTime(d.updated)}</span>
    </button>
  )
}
