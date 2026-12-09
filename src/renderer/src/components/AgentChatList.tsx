import { Spinner, Tooltip } from '@fluentui/react-components'
import { ArrowUndo16Regular, Chat20Regular, Checkmark16Regular, ChevronDown16Regular, ChevronRight16Regular, ShieldQuestion20Regular } from '@fluentui/react-icons'
import { useMemo, type ReactNode } from 'react'
import { chatUnread, groupAgentChats, type AgentChatSummary } from '@shared/agent'
import { t } from '@shared/i18n'
import { listTime } from '../lib/format'
import { selectChat, setChatDone, useAgent } from '../lib/agent'

// Chats des Agenten wie in T3 Code: oben, was auf dich wartet, darunter zugeklappt, was gerade arbeitet,
// ganz unten Erledigtes. Auf der Seite des Agenten links, in der Leiste hinter dem Knopf „Chats“.
export function AgentChatList({ disabled, onPick }: { disabled?: boolean; onPick?: () => void }): JSX.Element {
  const chats = useAgent((s) => s.chats)
  const chatId = useAgent((s) => s.chatId)
  const collapsed = useAgent((s) => s.collapsed)
  const groups = useMemo(() => groupAgentChats(chats), [chats])
  if (!chats.length) return <div className="folder-note">{t('Noch keine Chats')}</div>

  const row = (c: AgentChatSummary) => (
    <ChatRow
      key={c.id}
      chat={c}
      selected={c.id === chatId}
      disabled={disabled}
      onPick={() => {
        void selectChat(c.id)
        onPick?.()
      }}
    />
  )
  const toggle = (key: 'working' | 'done') => useAgent.setState((s) => ({ collapsed: { ...s.collapsed, [key]: !s.collapsed[key] } }))
  return (
    <div className="agent-chat-list">
      <Section title={t('Wartet auf dich')}>{groups.attention.length ? groups.attention.map(row) : <div className="folder-note">{t('Nichts offen')}</div>}</Section>
      {groups.working.length > 0 && (
        <Section title={t('Arbeitet')} count={groups.working.length} open={!collapsed.working} onToggle={() => toggle('working')} busy>
          {groups.working.map(row)}
        </Section>
      )}
      {groups.done.length > 0 && (
        <Section title={t('Erledigt')} count={groups.done.length} open={!collapsed.done} onToggle={() => toggle('done')}>
          {groups.done.map(row)}
        </Section>
      )}
    </div>
  )
}

function Section({ title, count, open = true, onToggle, busy, children }: { title: string; count?: number; open?: boolean; onToggle?: () => void; busy?: boolean; children: ReactNode }): JSX.Element {
  return (
    <div className="agent-chat-section">
      {onToggle ? (
        <button className="section-title" aria-expanded={open} onClick={onToggle}>
          {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
          <span>{title}</span>
          <span className="agent-section-count">{count}</span>
          {busy && !open && <Spinner size="extra-tiny" />}
        </button>
      ) : (
        <div className="section-title static">{title}</div>
      )}
      {open && children}
    </div>
  )
}

function ChatRow({ chat, selected, disabled, onPick }: { chat: AgentChatSummary; selected: boolean; disabled?: boolean; onPick: () => void }): JSX.Element {
  const unread = chatUnread(chat)
  const icon = chat.waiting ? <ShieldQuestion20Regular className="agent-chat-waiting" /> : chat.running ? <Spinner size="extra-tiny" /> : <Chat20Regular />
  const done = !!chat.done && !chat.running && !chat.waiting
  return (
    <div className={`folder-row agent-chat-row${selected ? ' selected' : ''}${unread ? ' unread' : ''}${disabled ? ' disabled' : ''}`} aria-current={selected || undefined}>
      <button className="agent-chat-pick" disabled={disabled} onClick={onPick} title={chat.waiting ? t('Wartet auf deine Freigabe') : undefined}>
        <span className="agent-chat-icon">{icon}</span>
        <span className="name">{chat.title || t('Neuer Chat')}</span>
        {unread && <span className="agent-chat-dot" aria-label={t('Ungelesen')} />}
        <span className="agent-chat-time">{listTime(chat.updatedAt)}</span>
      </button>
      {!chat.running && !chat.waiting && (
        <Tooltip content={done ? t('Wieder öffnen') : t('Als erledigt markieren')} relationship="label">
          <button className="icon-btn agent-chat-action" disabled={disabled} onClick={() => setChatDone(chat.id, !done)}>
            {done ? <ArrowUndo16Regular /> : <Checkmark16Regular />}
          </button>
        </Tooltip>
      )}
    </div>
  )
}
