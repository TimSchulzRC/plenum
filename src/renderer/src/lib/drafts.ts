// Entwürfe: Was im Eingabefeld steht, aber noch nicht gesendet ist. Bleibt beim Wechsel in einen
// anderen Chat oder eine andere Ansicht und übersteht einen Neustart (localStorage).
// Schlüssel: Konto|Unterhaltung, bei Antworten im Kanal Konto|Kanal;Beitrag.

import { create } from 'zustand'

export interface Draft {
  html: string
  subject?: string
  // Vorschau für die Chatliste
  text: string
}

type Drafts = Record<string, Draft>

interface Storage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const STORAGE_KEY = 'composer.drafts'

export const draftKey = (accountId: string, conversationId: string): string => `${accountId}|${conversationId}`

export function loadDrafts(storage: Storage | undefined): Drafts {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}')
    if (!raw || typeof raw !== 'object') return {}
    const out: Drafts = {}
    for (const [k, v] of Object.entries(raw as Record<string, Partial<Draft>>)) {
      if (!v || typeof v.html !== 'string' || typeof v.text !== 'string') continue
      const subject = typeof v.subject === 'string' && v.subject ? v.subject : undefined
      if (v.html || subject) out[k] = subject ? { html: v.html, subject, text: v.text } : { html: v.html, text: v.text }
    }
    return out
  } catch {
    return {}
  }
}

// Eingefügte Bilder liegen als data:-URL im Text und können den Speicher (einige MB) sprengen.
// Dann ohne sie speichern: Der Text übersteht den Neustart, die Bilder nur die Sitzung.
export function saveDrafts(storage: Storage | undefined, drafts: Drafts): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(drafts))
  } catch {
    const slim: Drafts = {}
    for (const [k, d] of Object.entries(drafts)) {
      const html = d.html.replace(/<img\b[^>]*\bsrc="data:[^"]*"[^>]*>/gi, '')
      if (html.replace(/<[^>]*>/g, '').trim() || d.subject) slim[k] = { ...d, html }
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(slim))
    } catch {
      /* Dann bleibt der Entwurf nur bis zum Beenden */
    }
  }
}

// Hat diese Unterhaltung einen Entwurf? Beim Kanal zählen auch Antworten in seinen Beiträgen.
export function draftFor(drafts: Drafts, accountId: string, conversationId: string, withThreads = false): Draft | undefined {
  const key = draftKey(accountId, conversationId)
  if (drafts[key]) return drafts[key]
  if (!withThreads) return undefined
  const prefix = `${key};`
  for (const k in drafts) if (k.startsWith(prefix)) return drafts[k]
  return undefined
}

// Unterhaltungen eines Kontos mit Entwurf, als Text: Als Selektor ändert er sich nur, wenn ein
// Entwurf dazukommt oder wegfällt, nicht bei jedem Tastendruck.
export function draftConversations(drafts: Drafts, accountId: string): string {
  const prefix = `${accountId}|`
  const ids = new Set<string>()
  for (const k in drafts) if (k.startsWith(prefix)) ids.add(k.slice(prefix.length).split(';')[0])
  return [...ids].sort().join('\n')
}

const storage = typeof localStorage === 'undefined' ? undefined : localStorage

export const useDrafts = create<{ drafts: Drafts }>(() => ({ drafts: loadDrafts(storage) }))

let timer: ReturnType<typeof setTimeout> | undefined
function flush(): void {
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
  saveDrafts(storage, useDrafts.getState().drafts)
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flush)

export function getDraft(key: string): Draft | undefined {
  return useDrafts.getState().drafts[key]
}

// null löscht den Entwurf. Geschrieben wird gebündelt, nicht bei jedem Tastendruck.
export function setDraft(key: string, draft: Draft | null): void {
  const cur = useDrafts.getState().drafts
  if (!draft && !cur[key]) return
  const old = cur[key]
  if (draft && old && old.html === draft.html && old.subject === draft.subject && old.text === draft.text) return
  const next = { ...cur }
  if (draft) next[key] = draft
  else delete next[key]
  useDrafts.setState({ drafts: next })
  if (timer !== undefined) clearTimeout(timer)
  timer = setTimeout(flush, 400)
}
