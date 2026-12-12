// Nachricht weiterleiten wie in Teams: an einen oder mehrere Chats, Kanäle oder Personen, optional mit
// eigenem Text darüber. Die Ziele kommen aus dem Konto der Nachricht, Personen findet die Verzeichnissuche.
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Textarea } from '@fluentui/react-components'
import { Dismiss16Regular, Channel20Regular } from '@fluentui/react-icons'
import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { t } from '@shared/i18n'
import type { ForwardTarget, Message, Person } from '@shared/types'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { messageTime } from '../lib/format'
import { personName, useStore } from '../store'
import { ChatAvatar, PersonAvatar } from './Avatars'
import { MessageBody } from './MessageItem'

const useForward = create<{ open?: { accountId: string; msg: Message } }>(() => ({}))

export function openForward(accountId: string, msg: Message): void {
  useForward.setState({ open: { accountId, msg } })
}

export function ForwardDialog(): JSX.Element | null {
  const open = useForward((s) => s.open)
  if (!open) return null
  return <ForwardForm key={`${open.accountId}|${open.msg.id}`} accountId={open.accountId} msg={open.msg} onClose={() => useForward.setState({ open: undefined })} />
}

// Ein gewähltes Ziel mit dem, was der Chip und die Trefferliste zeigen
interface Pick {
  key: string
  target: ForwardTarget
  title: string
  sub?: string
  avatar: JSX.Element
}

const MAX_RESULTS = 8

function ForwardForm({ accountId, msg, onClose }: { accountId: string; msg: Message; onClose: () => void }): JSX.Element {
  const snapshot = useStore((s) => s.snapshots[accountId])
  const [picked, setPicked] = useState<Pick[]>([])
  const [q, setQ] = useState('')
  // Treffer der Verzeichnissuche mit der Eingabe, zu der sie gehören: Ältere zeigt die Liste nicht mehr,
  // sonst wählte Enter nach schnellem Weitertippen noch die vorige Person
  const [found, setFound] = useState<{ q: string; people: Person[] }>({ q: '', people: [] })
  const [active, setActive] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Beim Öffnen zeigt die Liste gleich die letzten Chats
  const [listOpen, setListOpen] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)

  // Verzeichnissuche ab zwei Zeichen, eine überholte Antwort verwerfen
  useEffect(() => {
    if (q.trim().length < 2) return
    let alive = true
    const timer = setTimeout(
      () =>
        void api
          .searchPeople(accountId, q)
          .then((r) => alive && setFound({ q, people: r }))
          .catch(() => undefined),
      220
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [q, accountId])

  const results = useMemo((): Pick[] => {
    if (!snapshot) return []
    const needle = q.trim().toLowerCase()
    const chosen = new Set(picked.map((p) => p.key))
    // Eine gewählte Person ohne Chat hat ihn vielleicht schon bekommen (Weiterleiten scheiterte danach):
    // Ihr neuer 1:1-Chat ist dann dasselbe Ziel
    const people1 = new Set(picked.flatMap((p) => (p.target.kind === 'person' ? [p.target.mri] : [])))
    const taken = (c: { kind: string; members: string[] }) => c.kind === 'oneOnOne' && c.members.length === 1 && people1.has(c.members[0])
    const out: Pick[] = []
    const chats = snapshot.chats
      .filter((c) => !c.hidden && (!needle || c.title.toLowerCase().includes(needle)))
      .sort((a, b) => b.lastActivity - a.lastActivity)
    for (const c of chats) {
      const key = `c:${c.id}`
      if (chosen.has(key) || taken(c)) continue
      out.push({ key, target: { kind: 'conversation', id: c.id }, title: c.title || t('Chat'), avatar: <ChatAvatar chat={c} size={28} /> })
    }
    if (needle) {
      for (const team of snapshot.teams) {
        if (team.isArchived) continue
        for (const ch of team.channels) {
          const key = `c:${ch.id}`
          if (chosen.has(key)) continue
          if (!ch.displayName.toLowerCase().includes(needle) && !team.displayName.toLowerCase().includes(needle)) continue
          out.push({
            key,
            target: { kind: 'conversation', id: ch.id },
            title: ch.displayName,
            sub: team.displayName,
            avatar: (
              <span className="row-icon">
                <Channel20Regular />
              </span>
            )
          })
        }
      }
    }
    // Ohne Eingabe nur die letzten Chats, mit Eingabe alle Treffer (die Liste scrollt)
    const list = needle ? out : out.slice(0, MAX_RESULTS)
    // Personen ohne vorhandenen 1:1-Chat dahinter, mit Chat zeigt die Liste schon den Chat
    const people = found.q === q && q.trim().length >= 2 ? found.people : []
    for (const p of people) {
      if (p.mri === snapshot.me?.mri || people1.has(p.mri)) continue
      const one = snapshot.chats.find((c) => c.kind === 'oneOnOne' && c.members.length === 1 && c.members[0] === p.mri)
      const key = one ? `c:${one.id}` : `p:${p.mri}`
      if (chosen.has(key) || list.some((x) => x.key === key)) continue
      list.push({
        key,
        target: one ? { kind: 'conversation', id: one.id } : { kind: 'person', mri: p.mri },
        title: p.displayName,
        sub: [p.jobTitle, p.email].filter(Boolean).join(' · '),
        avatar: <PersonAvatar mri={p.mri} name={p.displayName} size={28} />
      })
    }
    return list
  }, [snapshot, q, picked, found])

  useEffect(() => setActive(0), [q])
  // Mit den Pfeiltasten gewählte Zeile sichtbar halten, Enter nimmt sie. Nur die Liste scrollen:
  // scrollIntoView nahm im Dialog dem Suchfeld den Fokus.
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>('.person-row.active')
    if (!list || !row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
  }, [active, listOpen, results])

  // Nach der Auswahl geht die Liste zu, sonst verdeckt sie das Textfeld darunter. Tippen, Klicken oder
  // Pfeil nach unten öffnet sie wieder.
  const pick = (p: Pick) => {
    setPicked((x) => [...x, p])
    setQ('')
    setActive(0)
    setListOpen(false)
    inputRef.current?.focus()
  }

  const send = async () => {
    if (!picked.length) return
    setBusy(true)
    setError(undefined)
    try {
      // Nur die Kennung geht mit, den Rest liest der Chat-Service selbst aus dem Original
      const results = await api.forwardMessage(accountId, { id: msg.id, conversationId: msg.conversationId }, picked.map((p) => p.target), comment)
      const failed = picked.filter((_p, i) => results[i])
      if (!failed.length) {
        onClose()
        return
      }
      // Was angekommen ist, verschwindet aus der Liste. Erneutes Senden träfe nur die übrigen.
      setPicked(failed)
      const first = results.find(Boolean) ?? ''
      setError(
        failed.length === picked.length
          ? t('Die Nachricht ließ sich nicht weiterleiten ({error}).', { error: first })
          : t('An {names} ging die Nachricht nicht ({error}). Die übrigen Ziele haben sie bekommen.', { names: failed.map((p) => p.title).join(', '), error: first })
      )
    } catch (e) {
      setError(t('Die Nachricht ließ sich nicht weiterleiten ({error}).', { error: ipcErrorText(e) }))
    }
    setBusy(false)
  }

  const author = msg.fromName || (snapshot?.people[msg.from]?.displayName ?? '')
  return (
    <Dialog open onOpenChange={(_e, d) => !d.open && !busy && onClose()}>
      <DialogSurface className="forward-dialog">
        <DialogBody>
          <DialogTitle>{t('Nachricht weiterleiten')}</DialogTitle>
          <DialogContent className="forward-form">
            <Field label={t('An')}>
              <div className="forward-to" onClick={() => inputRef.current?.focus()}>
                {picked.map((p) => (
                  <span key={p.key} className="chip">
                    {p.title}
                    <button aria-label={t('{name} entfernen', { name: p.title })} onClick={() => setPicked(picked.filter((x) => x.key !== p.key))}>
                      <Dismiss16Regular />
                    </button>
                  </span>
                ))}
                <input
                  ref={inputRef}
                  autoFocus
                  value={q}
                  disabled={busy}
                  aria-label={t('Chat, Kanal oder Person suchen')}
                  placeholder={picked.length ? '' : t('Chat, Kanal oder Person suchen')}
                  onClick={() => setListOpen(true)}
                  onBlur={() => setListOpen(false)}
                  onChange={(e) => {
                    setQ(e.target.value)
                    setListOpen(true)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      if (!listOpen) setListOpen(true)
                      else setActive(Math.max(0, Math.min(active + 1, results.length - 1)))
                    }
                    if (e.key === 'Escape' && listOpen) {
                      // Nur die Liste schließen, nicht den Dialog
                      e.preventDefault()
                      e.stopPropagation()
                      setListOpen(false)
                    }
                    if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setActive(Math.max(active - 1, 0))
                    }
                    if (e.key === 'Enter' && listOpen && results[active]) {
                      e.preventDefault()
                      pick(results[active])
                    }
                    if (e.key === 'Backspace' && !q && picked.length) setPicked(picked.slice(0, -1))
                  }}
                />
                {listOpen && results.length > 0 && (
                  <div ref={listRef} className="search-results forward-results" role="listbox">
                    {results.map((p, i) => (
                      <div
                        key={p.key}
                        role="option"
                        aria-selected={i === active}
                        className={`person-row ${i === active ? 'active' : ''}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pick(p)}
                      >
                        {p.avatar}
                        <div style={{ minWidth: 0 }}>
                          <div className="p-name">{p.title}</div>
                          {p.sub && <div className="p-sub">{p.sub}</div>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Field>
            <Field label={t('Nachricht hinzufügen (optional)')}>
              <Textarea value={comment} disabled={busy} resize="vertical" onChange={(_e, d) => setComment(d.value)} />
            </Field>
            <div className="forward-preview">
              <div className="quote-head">
                <b>{author}</b>
                <span>{messageTime(msg.time)}</span>
              </div>
              <div className="forward-preview-body">
                <MessageBody msg={msg} accountId={accountId} names={(mri) => personName(snapshot, mri)} />
              </div>
            </div>
            {error && <div className="forward-error">{error}</div>}
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" disabled={busy} onClick={onClose}>
              {t('Abbrechen')}
            </Button>
            <Button appearance="primary" disabled={busy || !picked.length} onClick={() => void send()}>
              {busy ? t('Wird weitergeleitet …') : t('Weiterleiten')}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
