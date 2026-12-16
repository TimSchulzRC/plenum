import { Button, Switch } from '@fluentui/react-components'
import { useEffect, useState } from 'react'
import { mcpRemoteCommand, type McpRemoteDevice, type McpRemoteInfo } from '@shared/mcp'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { api, onEvent } from '../api'
import { ipcErrorText } from '../lib/calendar'
import { useStore } from '../store'
import { CopyBox } from './McpSettings'

// MCP von überall: dieselben Werkzeuge über den Plenum-Server, für claude.ai, die Claude-App am Handy und
// Claude Code auf anderen Rechnern. Braucht Plenum Sync. Die Adresse gilt für das Plenum-Konto, der
// Schalter darunter nur für dieses Gerät.
export function McpRemoteSettings({ name }: { name: string }): JSX.Element | null {
  const [info, setInfo] = useState<McpRemoteInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    void api.getMcpRemote().then(setInfo)
    void api.watchMcpRemoteDevices(true)
    const off = onEvent('mcp-remote', setInfo)
    return () => {
      off()
      void api.watchMcpRemoteDevices(false)
    }
  }, [])

  if (!info || info.status === 'unavailable') return null

  const run = async (fn: () => Promise<McpRemoteInfo>) => {
    setBusy(true)
    setError(undefined)
    try {
      setInfo(await fn())
    } catch (e) {
      setError(ipcErrorText(e))
    } finally {
      setBusy(false)
    }
  }
  const rotate = () => {
    if (confirm(t('Neue Adresse erzeugen? Die bisherige hört sofort auf zu gehen. Trag die neue danach in claude.ai und Claude Code ein.'))) {
      void run(() => api.rotateMcpRemote())
    }
  }
  const ready = info.status === 'ready'
  const copied = (client: string) => () => track('mcp_command_copied', { client })

  return (
    <section>
      <h2>{t('Von überall')}</h2>
      <div className="row">
        <div className="grow">
          {t('Über den Plenum-Server erreichbar')}
          <div className="hint">
            {t('Für claude.ai, die Claude-App am Handy und Claude Code auf anderen Rechnern. Aufrufe und Ergebnisse laufen über den Plenum-Server, die Anmeldungen bei Microsoft bleiben auf deinen Geräten.')}
          </div>
        </div>
        <Switch checked={info.enabled} disabled={!ready || busy} aria-label={t('Über den Plenum-Server erreichbar')} onChange={(_e, d) => void run(() => api.setMcpRemoteEnabled(d.checked))} />
      </div>
      {info.status === 'signed-out' && (
        <div className="row">
          <div className="grow hint">{t('Dafür musst du bei Plenum Sync angemeldet sein.')}</div>
          <Button size="small" onClick={() => useStore.getState().openSettings('plenum')}>
            {t('Plenum Sync öffnen')}
          </Button>
        </div>
      )}
      {info.status === 'connecting' && <div className="row hint">{t('Verbindet mit dem Server …')}</div>}
      {info.status === 'unsupported' && <div className="row hint">{t('Der Plenum-Server kennt den Fernzugriff noch nicht.')}</div>}
      {(error || info.error) && (
        <div className="row">
          <div className="grow new-event-error" role="alert">
            {error ?? info.error}
          </div>
        </div>
      )}
      {ready && info.enabled && (
        <>
          {info.url && info.endpoint && info.secret ? (
            <>
              <div className="row">
                <div className="grow">
                  <div>{t('claude.ai und Claude-App')}</div>
                  <div className="hint">{t('In claude.ai unter Einstellungen › Konnektoren als eigenen Konnektor hinzufügen. Danach steht er auch in der Claude-App am Handy bereit.')}</div>
                  <CopyBox text={info.url} label={t('Adresse kopieren')} onCopy={copied('remote_url')} />
                </div>
              </div>
              <div className="row">
                <div className="grow">
                  <div>{t('Claude Code auf einem anderen Rechner')}</div>
                  <CopyBox text={mcpRemoteCommand(`${name}-remote`, info.endpoint, info.secret)} label={t('Befehl kopieren')} onCopy={copied('remote_claude')} />
                </div>
              </div>
            </>
          ) : (
            <div className="row">
              <div className="grow hint">{t('Die Adresse hat ein anderes Gerät erzeugt, sie steht nur dort. Mit „Neue Adresse“ bekommst du hier eine, die bisherige hört dann auf zu gehen.')}</div>
            </div>
          )}
          <div className="row">
            <div className="grow">
              {t('Dieses Gerät beantwortet Aufrufe')}
              <div className="hint">{t('Gilt auch für die iPhone-App. Plenum ohne Oberfläche hat Vorrang. Sonst bleibt es beim Gerät, das zuletzt geantwortet hat, solange es erreichbar ist.')}</div>
            </div>
            <Switch checked={info.answers} aria-label={t('Dieses Gerät beantwortet Aufrufe')} onChange={(_e, d) => void api.setSettings({ mcpRemoteAnswers: d.checked })} />
          </div>
          {info.devices && <Devices devices={info.devices} />}
          <div className="row">
            <div className="grow hint">{t('Wer die Adresse kennt, kann über jedes erreichbare Gerät alles lesen, was Plenum aus deinen Konten lädt, Mail-Entwürfe anlegen und deine Abwesenheit setzen.')}</div>
            <Button size="small" disabled={busy} onClick={rotate}>
              {t('Neue Adresse')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}

// Geräte, die antworten oder antworten würden, erreichbare zuerst
function Devices({ devices }: { devices: McpRemoteDevice[] }): JSX.Element {
  const list = devices.filter((d) => d.answers || d.self).sort((a, b) => Number(b.reachable) - Number(a.reachable) || Number(b.headless) - Number(a.headless))
  return (
    <div className="row">
      <div className="grow">
        {t('Geräte')}
        {list.some((d) => d.reachable) ? null : <div className="hint">{t('Gerade ist kein Gerät erreichbar. Aufrufe bekommen dann eine Fehlermeldung.')}</div>}
        <ul className="mcp-remote-devices">
          {list.map((d) => (
            <li key={d.id}>
              <span className={`mcp-remote-dot${d.reachable ? ' on' : ''}`} aria-hidden />
              <span className="selectable">{d.name}</span>
              <span className="hint">
                {[d.self ? t('dieses Gerät') : null, d.headless ? t('ohne Oberfläche') : null, d.reachable ? t('erreichbar') : d.answers ? t('nicht erreichbar') : t('antwortet nicht')].filter(Boolean).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
