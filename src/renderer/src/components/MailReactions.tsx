import { Button, Popover, PopoverSurface, PopoverTrigger, Tooltip } from '@fluentui/react-components'
import { Emoji20Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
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
  // Bekannte Namen zu Adressen (Absender, Empfänger)
  people: MailAddress[]
  onError: (e?: string) => void
}): JSX.Element | null {
  const key = `${accountId}|${messageId}`
  const [state, setState] = useState<MailReactions | null | undefined>(() => seen.get(key))
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let alive = true
    setState(seen.get(key))
    api.getMailReactions(accountId, messageId).then(
      (r) => {
        seen.set(key, r)
        if (alive) setState(r)
      },
      // Ohne Stand kein Knopf: Lieber nichts anbieten als eine Reaktion, die nicht ankommt
      () => alive && setState((s) => s ?? null)
    )
    return () => {
      alive = false
    }
  }, [accountId, messageId, key])

  if (!state) return null

  const react = (type: MailReactionType) => {
    setOpen(false)
    const before = state
    const next = state.mine === type ? null : type
    const optimistic = withMyReaction(before, next, me[0] ?? '')
    setState(optimistic)
    onError(undefined)
    api.setMailReaction(accountId, messageId, next).then(
      (r) => {
        const after = r ?? optimistic
        seen.set(key, after)
        setState(after)
      },
      (e) => {
        setState(before)
        onError(ipcErrorText(e))
      }
    )
  }

  const own = new Set(me.map((a) => a.toLowerCase()))
  const names = new Map(people.filter((p) => p.name).map((p) => [p.address.toLowerCase(), p.name as string]))
  const who = (address: string) => (own.has(address.toLowerCase()) ? t('Du') : (names.get(address.toLowerCase()) ?? address))

  return (
    <div className="mail-reactions">
      <div className="mail-reaction-chips">
        {state.groups.map((g) => {
          const info = MAIL_REACTION_INFO[g.type]
          const list = g.reactors.length ? g.reactors.map((r) => who(r.address)).join(', ') : t(info.label)
          return (
            <Tooltip key={g.type} content={list} relationship="description">
              <button className={`reaction ${state.mine === g.type ? 'mine' : ''}`} aria-label={`${t(info.label)}: ${g.count}`} onClick={() => react(g.type)}>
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
            <Button size="small" appearance="subtle" icon={<Emoji20Regular />} />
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
