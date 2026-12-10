import {
  Alert24Filled,
  Alert24Regular,
  Chat24Filled,
  Chat24Regular,
  CalendarLtr24Filled,
  CalendarLtr24Regular,
  Call24Filled,
  Call24Regular,
  Folder24Filled,
  Folder24Regular,
  Mail24Filled,
  Mail24Regular,
  Settings24Regular,
  Settings24Filled,
  Sparkle24Filled,
  Sparkle24Regular,
  TaskListSquareLtr24Filled,
  TaskListSquareLtr24Regular
} from '@fluentui/react-icons'
import { Tooltip } from '@fluentui/react-components'
import { useEffect, useMemo, type ComponentType } from 'react'
import { chatBadge } from '@shared/badge'
import { msg, t, type Msg } from '@shared/i18n'
import { useStore, type View } from '../store'
import { UpdateButton } from './UpdateButton'
import { readyMailAccounts, useMailUnread, useMailUnreadPolling } from '../lib/mail-unread'
import { warmMail } from '../lib/mail-lists'
import { hoverIntent } from '../lib/cache'
import { HOVER_DELAY } from '../lib/prefetch'
import { shortcut } from '../lib/platform'
import { useAgentLab } from '../lib/agent'
import { useWorkLab } from '../lib/items'

interface Item {
  view: View
  label: Msg
  shortcut: string
  icon: ComponentType
  active: ComponentType
}

const ITEMS: Item[] = [
  { view: 'activity', label: msg('Aktivität'), shortcut: '1', icon: Alert24Regular, active: Alert24Filled },
  { view: 'chat', label: msg('Chat'), shortcut: '2', icon: Chat24Regular, active: Chat24Filled },
  { view: 'mail', label: msg('E-Mail'), shortcut: '3', icon: Mail24Regular, active: Mail24Filled },
  { view: 'calendar', label: msg('Kalender'), shortcut: '4', icon: CalendarLtr24Regular, active: CalendarLtr24Filled },
  { view: 'calls', label: msg('Anrufe'), shortcut: '5', icon: Call24Regular, active: Call24Filled },
  { view: 'files', label: msg('Dateien'), shortcut: '6', icon: Folder24Regular, active: Folder24Filled },
  // Nur mit dem Experiment agentLab
  { view: 'agent', label: msg('Agent'), shortcut: '7', icon: Sparkle24Regular, active: Sparkle24Filled },
  // Nur mit dem Experiment workLab
  { view: 'work', label: msg('Aufgaben'), shortcut: '8', icon: TaskListSquareLtr24Regular, active: TaskListSquareLtr24Filled }
]

export function Rail(): JSX.Element {
  const view = useStore((s) => s.view)
  const settingsOpen = useStore((s) => s.settingsPage !== null)
  const accounts = useStore((s) => s.accounts)
  const agentLab = useAgentLab()
  const workLab = useWorkLab()
  useMailUnreadPolling()
  const mail = useMailUnread((s) => Object.values(s.counts).reduce((n, c) => n + c, 0))
  // Chatliste und Aktivität zeigen alle Konten, also zählen ihre Knöpfe auch alle
  const badges: Partial<Record<View, number>> = {
    mail,
    activity: accounts.reduce((n, a) => n + a.activityUnread, 0),
    chat: accounts.reduce((n, a) => n + chatBadge(a), 0)
  }
  // Beim Überfahren von „E-Mail“ Ordner und Posteingänge auffrischen, falls sie älter sind
  const warmOnHover = useMemo(
    () => hoverIntent(() => warmMail(readyMailAccounts()), HOVER_DELAY),
    []
  )
  useEffect(() => warmOnHover.cancel, [warmOnHover])
  return (
    <nav className="rail">
      {ITEMS.filter((it) => (it.view !== 'agent' || agentLab) && (it.view !== 'work' || workLab)).map((it) => {
        const active = view === it.view && !settingsOpen
        const Icon = active ? it.active : it.icon
        const badge = badges[it.view] ?? 0
        const name = `${t(it.label)} (${shortcut(it.shortcut)})`
        return (
          <Tooltip key={it.view} content={name} relationship="inaccessible" positioning="after">
            <button
              className={`rail-item ${active ? 'active' : ''}`}
              aria-label={badge > 0 ? t('{name}, {count} ungelesen', { name, count: badge }) : name}
              onClick={() => useStore.getState().setView(it.view)}
              {...(it.view === 'mail' ? { onMouseEnter: warmOnHover.onMouseEnter, onMouseLeave: warmOnHover.onMouseLeave, onMouseDown: warmOnHover.onMouseDown } : {})}
            >
              <Icon />
              {badge > 0 && <span className="rail-badge">{badge}</span>}
            </button>
          </Tooltip>
        )
      })}
      <div className="rail-spacer" />
      <UpdateButton />
      <Tooltip content={t('Einstellungen ({shortcut})', { shortcut: shortcut(',') })} relationship="label" positioning="after">
        <button
          className={`rail-item ${settingsOpen ? 'active' : ''}`}
          onClick={() => (settingsOpen ? useStore.getState().closeSettings() : useStore.getState().openSettings())}
          style={{ marginBottom: 8 }}
        >
          {settingsOpen ? <Settings24Filled /> : <Settings24Regular />}
        </button>
      </Tooltip>
    </nav>
  )
}
