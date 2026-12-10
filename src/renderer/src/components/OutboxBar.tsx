import { Button } from '@fluentui/react-components'
import { Send20Regular, Warning20Regular } from '@fluentui/react-icons'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { outboxEmpty, outboxItems, recipients, resumeOutbox, sendNow, undoSend, useCompose, type ComposeDraft } from '../lib/mail-compose'
import { requestComposeOpen } from '../lib/mail-open'
import { releaseGuards, useStore } from '../store'

// Solange eine Mail wartet, läuft ihr Zeitgeber in dieser Oberfläche: nicht freigeben
releaseGuards.push(outboxEmpty)

// Gesendete Mails in der Wartezeit (Einstellungen › Mail), wie „Senden widerrufen“ in Apple Mail: unten
// in jeder Ansicht, mit Rückgängig und Jetzt senden. Gescheiterte bleiben mit dem Fehler stehen.
export function OutboxBar(): JSX.Element | null {
  const items = useCompose((s) => s.items)
  const accounts = useStore((s) => s.accounts)
  const list = outboxItems(items)
  const [now, setNow] = useState(Date.now())
  const waiting = list.length > 0

  // Wartezeiten nach einem Neustart weiterlaufen lassen, sobald das Konto verbunden ist
  useEffect(() => {
    resumeOutbox((id) => accounts.some((a) => a.id === id && a.status === 'ready'))
  }, [accounts, items])

  useEffect(() => {
    if (!waiting) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [waiting])

  if (!waiting) return null
  return (
    <div className="outbox" role="status" aria-live="polite">
      {list.map((d) => (
        <OutboxItem key={d.cid} d={d} now={now} />
      ))}
    </div>
  )
}

function OutboxItem({ d, now }: { d: ComposeDraft; now: number }): JSX.Element {
  const box = d.outbox!
  const left = Math.max(0, Math.ceil((box.at - now) / 1000))
  const { to, cc } = recipients(d)
  const names = new Map([...d.to, ...d.cc].map((a) => [a.address.toLowerCase(), a.name]))
  const who = [...to, ...cc].map((a) => names.get(a.toLowerCase()) || a)
  const what = d.subject.trim() || t('(Kein Betreff)')

  const undo = () => {
    if (!undoSend(d.cid)) return
    track('mail_send_undone', { left })
    const s = useStore.getState()
    s.closeSettings()
    s.setView('mail')
    requestComposeOpen(d.cid)
  }

  // Entwurf weg: anderswo gelöscht oder schon verschickt (App beim Verschicken beendet), das weiß die App nicht
  const title = box.gone
    ? t('Vielleicht schon gesendet')
    : box.error
    ? t('Nicht gesendet')
    : d.sending || left === 0
      ? t('Wird gesendet …')
      : t('Wird in {n} s gesendet', { n: left })

  return (
    <div className={`outbox-item${box.error ? ' error' : ''}`}>
      <span className="outbox-icon">{box.error ? <Warning20Regular /> : <Send20Regular />}</span>
      <div className="outbox-text">
        <div className="outbox-title">{title}</div>
        <div className="outbox-hint" title={box.error}>
          {box.error ?? (who.length ? t('{subject} an {names}', { subject: what, names: who.join(', ') }) : what)}
        </div>
      </div>
      {box.error ? (
        <>
          <Button size="small" onClick={undo}>
            {t('Bearbeiten')}
          </Button>
          {!box.gone && (
            <Button size="small" appearance="primary" onClick={() => sendNow(d.cid)}>
              {t('Erneut senden')}
            </Button>
          )}
        </>
      ) : (
        <>
          <Button size="small" appearance="primary" disabled={d.sending} onClick={undo}>
            {t('Rückgängig')}
          </Button>
          <Button
            size="small"
            appearance="subtle"
            disabled={d.sending || left === 0}
            onClick={() => {
              track('mail_send_now')
              sendNow(d.cid)
            }}
          >
            {t('Jetzt senden')}
          </Button>
        </>
      )}
      {!box.error && <span className="outbox-progress" style={{ width: `${Math.min(100, (Math.max(0, box.at - now) / box.delay) * 100)}%` }} />}
    </div>
  )
}
