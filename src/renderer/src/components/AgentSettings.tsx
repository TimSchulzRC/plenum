import { Button, Dropdown, Input, Option } from '@fluentui/react-components'
import { Dismiss16Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { toolLabel } from '@shared/agent'
import { t } from '@shared/i18n'
import { api } from '../api'
import { refreshStatus, setAgentOpen, useAgent } from '../lib/agent'
import { useStore } from '../store'

const MODELS: { id: string; label: () => string }[] = [
  { id: '', label: () => t('Wie in Claude Code eingestellt') },
  { id: 'opus', label: () => 'Opus' },
  { id: 'sonnet', label: () => 'Sonnet' },
  { id: 'haiku', label: () => 'Haiku' }
]

// Einstellungen › Agent: welches Claude Code, angemeldet als wer, welches Modell, was ohne Nachfrage darf
export function AgentSettings(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const status = useAgent((s) => s.status)
  const [path, setPath] = useState(settings?.agentClaudePath ?? '')
  useEffect(() => void refreshStatus(true), [])
  if (!settings) return null
  const auth = status?.auth
  const allowed = settings.agentAllowedTools ?? []
  const savePath = async () => {
    const v = path.trim()
    if (v === (settings.agentClaudePath ?? '')) return
    await api.setSettings({ agentClaudePath: v || undefined })
    await refreshStatus(true)
  }
  return (
    <>
      <section>
        <div className="row">
          <div className="grow">
            {'Claude Code'}
            <div className="hint">
              {!status
                ? t('Wird gesucht …')
                : status.cli.found
                  ? [status.cli.version, status.cli.path].filter(Boolean).join(' · ')
                  : (status.cli.error ?? t('Nicht gefunden. Installiere Claude Code oder gib den Pfad an.'))}
            </div>
          </div>
          <Button size="small" onClick={() => void refreshStatus(true)}>
            {t('Erneut prüfen')}
          </Button>
        </div>
        <div className="row">
          <div className="grow">
            {t('Pfad zu claude')}
            <div className="hint">{t('Leer lassen, dann sucht Plenum in PATH und den üblichen Ordnern.')}</div>
          </div>
          <Input size="small" value={path} placeholder="~/.local/bin/claude" onChange={(_e, d) => setPath(d.value)} onBlur={() => void savePath()} onKeyDown={(e) => e.key === 'Enter' && void savePath()} />
        </div>
        <div className="row">
          <div className="grow">
            {t('Anmeldung')}
            <div className="hint">
              {auth?.loggedIn
                ? [auth.email, auth.org, auth.subscription && t('Abo: {plan}', { plan: auth.subscription[0].toUpperCase() + auth.subscription.slice(1) })].filter(Boolean).join(' · ')
                : t('Nicht angemeldet. Die Anmeldung startest du in der Agent-Leiste.')}
            </div>
          </div>
          {!auth?.loggedIn && status?.cli.found && (
            <Button
              size="small"
              appearance="primary"
              onClick={() => {
                useStore.getState().closeSettings()
                setAgentOpen(true)
              }}
            >
              {t('Anmelden')}
            </Button>
          )}
        </div>
        <div className="row">
          <div className="grow">
            {t('Modell')}
            <div className="hint">{t('Gilt für neue Chats.')}</div>
          </div>
          <Dropdown
            size="small"
            value={(MODELS.find((m) => m.id === (settings.agentModel ?? '')) ?? MODELS[0]).label()}
            selectedOptions={[settings.agentModel ?? '']}
            onOptionSelect={(_e, d) => void api.setSettings({ agentModel: d.optionValue || undefined })}
          >
            {MODELS.map((m) => (
              <Option key={m.id} value={m.id}>
                {m.label()}
              </Option>
            ))}
          </Dropdown>
        </div>
      </section>
      <section>
        <h2>{t('Ohne Nachfrage erlaubt')}</h2>
        <p className="hint">
          {t('Lesen darf der Agent immer. Bevor er etwas ändert, etwa in Orbis oder auf dem Rechner, fragt er. Was du mit „Immer erlauben“ freigibst, steht hier.')}
        </p>
        {allowed.length === 0 ? (
          <div className="row hint">{t('Noch nichts.')}</div>
        ) : (
          allowed.map((tool) => (
            <div key={tool} className="row">
              <div className="grow">
                {toolLabel(tool).label}
                <div className="hint">{tool}</div>
              </div>
              <button className="icon-btn" title={t('Entfernen')} onClick={() => void api.setSettings({ agentAllowedTools: allowed.filter((x) => x !== tool) })}>
                <Dismiss16Regular />
              </button>
            </div>
          ))
        )}
      </section>
    </>
  )
}
