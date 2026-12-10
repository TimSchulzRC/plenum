import { Tooltip } from '@fluentui/react-components'
import { Add20Regular, Sparkle20Regular } from '@fluentui/react-icons'
import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { AgentChatList } from '../components/AgentChatList'
import { AgentPanelBody, ChatMenu, RetitleSpinner, useAgentDrop } from '../components/AgentPanel'
import { PaneResizer } from '../components/PaneResizer'
import { refreshStatus, selectChat, useAgent } from '../lib/agent'
import { COLUMNS } from '../lib/pane-width'

// Eigene Seite des Agenten in der Leiste links: Chats als Liste (AgentChatList), der Chat in voller Breite.
// Dieselben Chats wie in der Seitenleiste (⌘J), die auf dieser Seite nicht aufgeht.
export function AgentView(): JSX.Element {
  const chats = useAgent((s) => s.chats)
  const chatId = useAgent((s) => s.chatId)
  const ready = useAgent((s) => !!s.status?.cli.found && !!s.status.auth?.loggedIn)
  const title = chats.find((c) => c.id === chatId)?.title
  const drop = useAgentDrop(ready)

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
        <nav className="list-scroll" aria-label={t('Chats')}>
          <AgentChatList disabled={!ready} />
        </nav>
        <PaneResizer column={COLUMNS.mailFolders} />
      </div>
      <div className={`main-pane agent-page-main${drop.dropping ? ' agent-drop' : ''}`} data-drop-label={t('Zum Anhängen ablegen')} {...drop.handlers}>
        <div className="pane-header">
          <Sparkle20Regular className="agent-mark" />
          <div className="title agent-title" title={title}>
            {title || t('Neuer Chat')}
          </div>
          {chatId && <RetitleSpinner chatId={chatId} />}
          {ready && chatId && <ChatMenu chatId={chatId} />}
        </div>
        <AgentPanelBody />
      </div>
    </div>
  )
}
