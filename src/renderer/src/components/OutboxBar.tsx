import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { Toaster, toast } from 'sonner'
import { t } from '@shared/i18n'
import { track } from '../analytics'
import { outboxEmpty, outboxItems, recipients, resumeOutbox, sendNow, undoSend, useCompose, type ComposeDraft } from '../lib/mail-compose'
import { requestComposeOpen } from '../lib/mail-open'
import { releaseGuards, useStore } from '../store'

// Solange eine Mail wartet, läuft ihr Zeitgeber in dieser Oberfläche: nicht freigeben
releaseGuards.push(outboxEmpty)

// Farben und Maße aus den Variablen der App, so folgt der Toast hell, dunkel und dem neuen Design
const TOASTER_STYLE = {
  '--normal-bg': 'var(--elevated)',
  '--normal-border': 'var(--border)',
  '--normal-text': 'var(--fg)',
  '--border-radius': 'var(--radius)',
  '--width': '380px'
} as CSSProperties

// Gesendete Mails in der Wartezeit (Einstellungen › Mail), wie „Senden widerrufen“ in Apple Mail: ein
// schlichter Toast (sonner) unten links in jeder Ansicht, mit Rückgängig und Jetzt senden als Textknöpfe.
// Gescheiterte bleiben mit dem Fehler stehen. Die Toasts spiegeln den Postausgang, schließen lässt sich
// keiner von Hand: Eine Mail verschwindet erst, wenn sie raus oder zurückgeholt ist.
export function OutboxBar(): JSX.Element {
  const items = useCompose((s) => s.items)
  const accounts = useStore((s) => s.accounts)
  const list = outboxItems(items)
  const [now, setNow] = useState(Date.now())
  const waiting = list.length > 0
  const shown = useRef(new Set<string>())

  // Wartezeiten nach einem Neustart weiterlaufen lassen, sobald das Konto verbunden ist
  useEffect(() => {
    resumeOutbox((id) => accounts.some((a) => a.id === id && a.status === 'ready'))
  }, [accounts, items])

  useEffect(() => {
    if (!waiting) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [waiting])

  useEffect(() => {
    const ids = new Set(list.map((d) => d.cid))
    for (const d of list) show(d, now)
    for (const id of shown.current) if (!ids.has(id)) toast.dismiss(id)
    shown.current = ids
  })

  // Alle wartenden Mails zeigen: sonner blendet sonst ab dem vierten Toast den ältesten aus, und der geht zuerst raus
  return (
    <Toaster
      position="bottom-left"
      offset={{ left: 68, bottom: 16 }}
      hotkey={[]}
      gap={8}
      visibleToasts={Infinity}
      style={TOASTER_STYLE}
      toastOptions={{ className: 'outbox-toast' }}
    />
  )
}

// Knopf im Toast: Das Schließen übernimmt der Abgleich mit dem Postausgang, nicht sonner
const keep = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
  e.preventDefault()
  fn()
}

function show(d: ComposeDraft, now: number): void {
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
  const busy = !box.error && (d.sending || left === 0)

  toast(title, {
    id: d.cid,
    duration: Infinity,
    dismissible: false,
    className: `outbox-toast${box.error ? ' error' : ''}`,
    description: box.error ?? (who.length ? t('{subject} an {names}', { subject: what, names: who.join(', ') }) : what),
    // Rückgängig geht bis zum Versand, auch bei abgelaufener Zeit, solange das Konto nach einem Neustart noch fehlt
    action: d.sending && !box.error ? undefined : { label: box.error ? t('Bearbeiten') : t('Rückgängig'), onClick: keep(undo) },
    // Als eigener Knopf: Den eingebauten Abbrechen-Knopf schaltet sonner bei nicht wegwischbaren Toasts ab
    cancel:
      busy || box.gone ? undefined : (
        <button
          type="button"
          data-button=""
          data-cancel=""
          onClick={() => {
            if (!box.error) track('mail_send_now')
            sendNow(d.cid)
          }}
        >
          {box.error ? t('Erneut senden') : t('Jetzt senden')}
        </button>
      )
  })
}
