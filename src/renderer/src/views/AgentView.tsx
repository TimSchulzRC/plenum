import { Spinner, Tooltip } from '@fluentui/react-components'
import { Add20Regular, Chat20Regular, Sparkle20Regular } from '@fluentui/react-icons'
import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { AgentPanelBody, ChatMenu } from '../components/AgentPanel'
import { PaneResizer } from '../components/PaneResizer'
import { refreshStatus, selectChat, useAgent } from '../lib/agent'
import { listTime } from '../lib/format'
import { COLUMNS } from '../lib/pane-width'

// Eigene Seite des Agenten in der Leiste links: frühere Chats als Liste, der Chat in voller Breite.
// Dieselben Chats wie in der Seitenleiste (⌘J), die auf dieser Seite nicht aufgeht.
export function AgentView(): JSX.Element {
  const chats = useAgent((s) => s.chats)
  const chatId = useAgent((s) => s.chatId)
  const ready = useAgent((s) => !!s.status?.cli.found && !!s.status.auth?.loggedIn)
  const title = chats.find((c) => c.id === chatId)?.title

  useEffect(() => {
    void refreshStatus(false)
  }, [])

  return (
    <div className="agent-page">
      <div className="list-pane mail-folders">
        <div className="list-header">
          <h1>{t('Agent')}</h1>
          <Tooltip content={t('Neuer Chat')} relationship="label">
            <button className="icon-btn" disabled={!ready || !chatId} onClick={() => void selectChat(null)}>
              <Add20Regular />
            </button>
          </Tooltip>
        </div>
        <nav className="list-scroll" aria-label={t('Frühere Chats')}>
          {chats.length === 0 && <div className="folder-note">{t('Noch keine Chats')}</div>}
          {chats.map((c) => (
            <button key={c.id} className={`folder-row agent-chat-row${c.id === chatId ? ' selected' : ''}`} aria-current={c.id === chatId || undefined} disabled={!ready} onClick={() => void selectChat(c.id)}>
              {c.running ? <Spinner size="extra-tiny" /> : <Chat20Regular />}
              <span className="name">{c.title || t('Neuer Chat')}</span>
              <span className="agent-chat-time">{listTime(c.updatedAt)}</span>
            </button>
          ))}
        </nav>
        <PaneResizer column={COLUMNS.mailFolders} />
      </div>
      <div className="main-pane agent-page-main">
        <div className="pane-header">
          <Sparkle20Regular className="agent-mark" />
          <div className="title agent-title" title={title}>
            {title || t('Neuer Chat')}
          </div>
          {ready && chatId && <ChatMenu chatId={chatId} />}
        </div>
        <AgentPanelBody />
      </div>
    </div>
  )
}
