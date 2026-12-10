import { Button, Dropdown, Input, Option, Radio, RadioGroup } from '@fluentui/react-components'
import { useEffect, useState } from 'react'
import { AGENT_PERMISSION_MODES, AGENT_TITLE_MODELS, DEFAULT_AGENT_PERMISSION_MODE, DEFAULT_AGENT_TITLE_MODEL, type AgentPermissionMode } from '@shared/agent'
import { t } from '@shared/i18n'
import { api } from '../api'
import { permissionModeHint, permissionModeLabel, refreshStatus, setAgentOpen, useAgent, useGlobalPermissionMode } from '../lib/agent'
import { useStore } from '../store'
import { ClaudeInstall, claudeErrorText } from './ClaudeInstall'

const MODELS: { id: string; label: () => string }[] = [
  { id: '', label: () => t('Wie in Claude Code eingestellt') },
  { id: 'opus', label: () => 'Opus' },
  { id: 'sonnet', label: () => 'Sonnet' },
  { id: 'haiku', label: () => 'Haiku' }
]

const MODEL_NAMES: Record<string, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }
const titleModelLabel = (id: string) => (id === DEFAULT_AGENT_TITLE_MODEL ? `${MODEL_NAMES[id]} · ${t('Standard')}` : (MODEL_NAMES[id] ?? id))

// Einstellungen › Agent: welches Claude Code, angemeldet als wer, welches Modell, was ohne Nachfrage darf
export function AgentSettings(): JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const status = useAgent((s) => s.status)
  const [path, setPath] = useState(settings?.agentClaudePath ?? '')
  const mode = useGlobalPermissionMode()
  useEffect(() => void refreshStatus(true), [])
  if (!settings) return null
  const auth = status?.auth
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
                  : status.cli.error
                    ? claudeErrorText(status.cli.error)
                    : t('Nicht auf diesem Rechner gefunden.')}
            </div>
          </div>
          <Button size="small" onClick={() => void refreshStatus(true)}>
            {t('Erneut prüfen')}
          </Button>
        </div>
        {status && !status.cli.found && !status.cli.error && (
          <div className="row">
            <ClaudeInstall />
          </div>
        )}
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
        <div className="row">
          <div className="grow">
            {t('Modell für Chat-Titel')}
            <div className="hint">{t('Benennt neue Chats nach ihrem Inhalt. Ein kleines Modell reicht dafür.')}</div>
          </div>
          <Dropdown
            size="small"
            value={titleModelLabel(settings.agentTitleModel ?? DEFAULT_AGENT_TITLE_MODEL)}
            selectedOptions={[settings.agentTitleModel ?? DEFAULT_AGENT_TITLE_MODEL]}
            onOptionSelect={(_e, d) => void api.setSettings({ agentTitleModel: d.optionValue === DEFAULT_AGENT_TITLE_MODEL ? undefined : d.optionValue })}
          >
            {AGENT_TITLE_MODELS.map((m) => (
              <Option key={m} value={m} text={titleModelLabel(m)}>
                {titleModelLabel(m)}
              </Option>
            ))}
          </Dropdown>
        </div>
      </section>
      <section>
        <h2>{t('Rechte des Agenten')}</h2>
        <RadioGroup value={mode} onChange={(_e, d) => void api.setSettings({ agentPermissionMode: d.value as AgentPermissionMode })}>
          {AGENT_PERMISSION_MODES.map((m) => (
            <Radio
              key={m}
              value={m}
              label={
                <span>
                  {permissionModeLabel(m)}
                  {m === DEFAULT_AGENT_PERMISSION_MODE && <span className="hint"> · {t('Standard')}</span>}
                  <div className="hint">{permissionModeHint(m)}</div>
                </span>
              }
            />
          ))}
        </RadioGroup>
        <div className="row hint">{t('Ein einzelner Chat kann davon abweichen: im Menü oben in der Agent-Leiste.')}</div>
      </section>
    </>
  )
}
