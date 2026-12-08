import { Button, Popover, PopoverSurface, PopoverTrigger, Tooltip } from '@fluentui/react-components'
import { Emoji20Regular } from '@fluentui/react-icons'
import { useEffect, useRef, useState } from 'react'
import { MAIL_REACTIONS, type MailAddress, type MailReactions, type MailReactionType } from '@shared/types'
import { msg, t, type Msg } from '@shared/i18n'
import { api } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { withMyReaction } from '../lib/mail-reactions'

// Dieselben sechs Reaktionen und Zeichen wie in Outlook
export const MAIL_REACTION_INFO: Record<MailReactionType, { emoji: string; label: Msg }> = {
  like: { emoji: '👍', label: msg('Gefällt mir') },
  heart: { emoji: '❤️', label: msg('Herz') },
  celebrate: { emoji: '🎉', label: msg('Feiern') },
  laugh: { emoji: '😆', label: msg('Lachen') },
  surprised: { emoji: '😲', label: msg('Überrascht') },
  sad: { emoji: '😢', label: msg('Traurig') }
}

// Zuletzt geladener Stand je Mail: Beim erneuten Öffnen stehen die Reaktionen sofort da, der Server
// liefert danach den aktuellen
const seen = new Map<string, MailReactions | null>()
// Reaktionen, die gerade gespeichert werden, je Mail: Öffnet man die Mail währenddessen neu, wartet das
// Laden darauf, und die Knöpfe bleiben so lange gesperrt
const writing = new Map<string, Promise<unknown>>()

// Reaktionen unter einer Mail und der Knopf zum Reagieren. Zeigt nichts, solange der Stand fehlt oder
// Exchange auf diese Mail keine Reaktion zulässt.
export function MailReactionBar({
  accountId,
  messageId,
  me,
  people,
  onError
}: {
  accountId: string
  messageId: string
  // Eigene Adressen, für „Du“ in der Liste
  me: string[]
  // Bekannte Namen zu Adressen (Absender, Empfänger), falls Exchange keinen liefert
  people: MailAddress[]
  onError: (e?: string) => void
}): JSX.Element | null {
  const key = `${accountId}|${messageId}`
  const [state, setState] = useState<MailReactions | null | undefined>(() => seen.get(key))
  const [open, setOpen] = useState(false)
  // Während eine Reaktion gespeichert wird, sind die Knöpfe gesperrt: So überholt kein zweiter Klick den
  // ersten, und ein Fehler stellt sicher den gespeicherten Stand wieder her
  const [pending, setPending] = useState(false)
  // Die offene Mail und ob seit dem Laden reagiert wurde: Ältere Antworten überschreiben nichts
  const current = useRef(key)
  current.current = key
  const changes = useRef(0)

  useEffect(() => {
    let alive = true
    setState(seen.get(key))
    const write = writing.get(key)
    setPending(!!write)
    const load = () => {
      const at = changes.current
      return api.getMailReactions(accountId, messageId).then(
        (r) => {
          // Nur die offene Ansicht: Eine geschlossene wüsste nichts von späteren Reaktionen
          if (!alive || changes.current !== at) return
          seen.set(key, r)
          setState(r)
        },
        // Letzter bekannter Stand (nach einem Fehler beim Speichern der vorige), ohne Stand kein Knopf:
        // Lieber nichts anbieten als eine Reaktion, die nicht ankommt
        () => alive && setState(seen.get(key) ?? null)
      )
    }
    if (!write) void load()
    else void write.then(load).then(() => alive && setPending(false))
    return () => {
      alive = false
    }
  }, [accountId, messageId, key])

  if (!state) return null

  const react = (type: MailReactionType) => {
    if (pending) return
    setOpen(false)
    const before = state
    const next = state.mine === type ? null : type
    const optimistic = withMyReaction(before, next, me[0] ?? '')
    changes.current++
    seen.set(key, optimistic)
    setState(optimistic)
    setPending(true)
    onError(undefined)
    const run = api.setMailReaction(accountId, messageId, next)
    writing.set(key, run.catch(() => undefined))
    void run.finally(() => writing.delete(key)).catch(() => undefined)
    run.then(
      (r) => {
        const after = r ?? optimistic
        seen.set(key, after)
        if (current.current !== key) return
        setState(after)
        setPending(false)
      },
      (e) => {
        seen.set(key, before)
        if (current.current !== key) return
        setState(before)
        setPending(false)
        onError(ipcErrorText(e))
      }
    )
  }

  const own = new Set(me.map((a) => a.toLowerCase()))
  const names = new Map(people.filter((p) => p.name).map((p) => [p.address.toLowerCase(), p.name as string]))
  const who = (r: { address: string; name?: string }) => (own.has(r.address.toLowerCase()) ? t('Du') : (r.name ?? names.get(r.address.toLowerCase()) ?? r.address))

  return (
    <div className="mail-reactions">
      <div className="mail-reaction-chips">
        {state.groups.map((g) => {
          const info = MAIL_REACTION_INFO[g.type]
          const list = g.reactors.length ? g.reactors.map(who).join(', ') : t(info.label)
          return (
            <Tooltip key={g.type} content={list} relationship="description">
              <button className={`reaction ${state.mine === g.type ? 'mine' : ''}`} aria-label={`${t(info.label)}: ${g.count}`} disabled={pending} onClick={() => react(g.type)}>
                <span>{info.emoji}</span>
                <span>{g.count}</span>
              </button>
            </Tooltip>
          )
        })}
      </div>
      <Popover open={open} onOpenChange={(_e, d) => setOpen(d.open)} positioning="below-start" trapFocus>
        <PopoverTrigger disableButtonEnhancement>
          <Tooltip content={t('Reagieren')} relationship="label">
            <Button size="small" appearance="subtle" icon={<Emoji20Regular />} disabled={pending} />
          </Tooltip>
        </PopoverTrigger>
        <PopoverSurface className="mail-reaction-picker">
          {MAIL_REACTIONS.map((type) => (
            <Tooltip key={type} content={t(MAIL_REACTION_INFO[type].label)} relationship="label">
              <button className={state.mine === type ? 'mine' : ''} aria-pressed={state.mine === type} onClick={() => react(type)}>
                {MAIL_REACTION_INFO[type].emoji}
              </button>
            </Tooltip>
          ))}
        </PopoverSurface>
      </Popover>
    </div>
  )
}
