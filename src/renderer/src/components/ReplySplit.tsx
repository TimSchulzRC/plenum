import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { t } from '@shared/i18n'

// Höhe der Antwort unten im Lesebereich als Anteil am Lesebereich. Einmal gezogen, gilt sie für alle Mails.
// null: Standardhöhe (so hoch wie Text und Signatur, höchstens 55 %).
const KEY = 'mail.replyShare'
// Empfänger, ein paar Zeilen Text, die Leiste der Signatur und Senden bleiben sichtbar
const MIN_REPLY = 250
// Vom Verlauf bleibt mindestens ein Streifen
const MIN_THREAD = 80
const STEP = 32

export function loadReplyShare(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY))
    return v > 0 && v < 1 ? v : null
  } catch {
    return null
  }
}
function saveReplyShare(v: number | null): void {
  try {
    if (v == null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(v))
  } catch {
    /* ignore */
  }
}

// Griff zwischen Verlauf (davor) und Antwort (danach). Ziehen ändert die Höhe der Antwort, Doppelklick
// setzt sie zurück, mit dem Fokus darauf gehen auch Pfeil hoch und runter.
export function ReplySplit({ onChange, onDrag }: { onChange: (share: number | null) => void; onDrag: (dragging: boolean) => void }): JSX.Element {
  const drag = useRef<{ y: number; h: number; room: number; total: number; share: number | null }>(undefined)
  // Maße beim Start: Antwort und Verlauf teilen sich den Platz, der Rest (Kopf der Mail) bleibt
  const measure = (handle: HTMLElement) => {
    // Feste Streifen dazwischen (weitere Entwürfe, data-split-fixed) gehören zu keinem der beiden
    let thread = handle.previousElementSibling as HTMLElement | null
    while (thread?.hasAttribute('data-split-fixed')) thread = thread.previousElementSibling as HTMLElement | null
    const reply = handle.nextElementSibling as HTMLElement | null
    const total = handle.parentElement?.clientHeight ?? 0
    if (!thread || !reply || !total) return undefined
    return { h: reply.offsetHeight, room: reply.offsetHeight + thread.offsetHeight, total }
  }
  const share = (m: { room: number; total: number }, h: number) => Math.max(MIN_REPLY, Math.min(m.room - MIN_THREAD, h)) / m.total
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const m = measure(e.currentTarget)
    if (!m) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { ...m, y: e.clientY, share: null }
    onDrag(true)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    d.share = share(d, d.h - (e.clientY - d.y))
    onChange(d.share)
  }
  const end = () => {
    const d = drag.current
    if (!d) return
    drag.current = undefined
    onDrag(false)
    if (d.share != null) saveReplyShare(d.share)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dy = e.key === 'ArrowUp' ? -STEP : e.key === 'ArrowDown' ? STEP : 0
    if (!dy) return
    const m = measure(e.currentTarget)
    if (!m) return
    e.preventDefault()
    const v = share(m, m.h - dy)
    onChange(v)
    saveReplyShare(v)
  }
  return (
    <div
      className="reply-split"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('Höhe der Antwort')}
      title={t('Ziehen ändert die Höhe, Doppelklick setzt sie zurück')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => {
        onChange(null)
        saveReplyShare(null)
      }}
      onKeyDown={onKeyDown}
    />
  )
}
