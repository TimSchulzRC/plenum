// Sprung zu einer bestimmten Nachricht: aus einem Zitat, einer Mitteilung, der Aktivität oder
// der Quelle einer Aufgabe
import { useEffect, useRef, useState, type RefObject } from 'react'

export function messageRow(scope: ParentNode | null | undefined, id: string): HTMLElement | null {
  return scope?.querySelector<HTMLElement>(`.msg-row[data-mid="${CSS.escape(id)}"]`) ?? null
}

// Zur Nachricht scrollen und sie kurz hervorheben
export function flashMessage(row: HTMLElement, smooth = true): void {
  row.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' })
  row.classList.remove('flash')
  void row.offsetWidth
  row.classList.add('flash')
  setTimeout(() => row.classList.remove('flash'), 1600)
}

// Springt einmal zur Nachricht focusId, sobald sie in der Liste steht. Fehlt sie auch in der fertig
// geladenen Liste (ready), holt more() ältere
// Nachrichten, höchstens fünf Seiten weit. Danach ruft der Hook done(), gefunden oder nicht.
// stick ist das Kleben am Ende der Liste: Es geht aus, sonst scrollt die Ansicht gleich wieder nach unten.
export function useFocusMessage(opts: {
  focusId?: string
  scroller: RefObject<HTMLElement | null>
  stick: { current: boolean }
  content: unknown
  ready: boolean
  more?: () => Promise<unknown> | void
  done?: () => void
}): void {
  const { focusId, scroller, stick, content, ready, more, done } = opts
  const handled = useRef<string>(undefined)
  const tries = useRef(0)
  const pending = useRef(false)
  const [tick, setTick] = useState(0)
  const fns = useRef({ more, done })
  fns.current = { more, done }

  useEffect(() => {
    if (!focusId) {
      handled.current = undefined
      tries.current = 0
      return
    }
    if (handled.current === focusId) return
    const row = messageRow(scroller.current, focusId)
    if (row) {
      handled.current = focusId
      stick.current = false
      flashMessage(row, false)
      fns.current.done?.()
      return
    }
    // Erst die frische Liste vom Server entscheidet. Lädt eine Seite noch, ändert sie content oder tick.
    if (!ready || pending.current) return
    const more = fns.current.more
    if (more && tries.current < 5) {
      tries.current++
      pending.current = true
      stick.current = false
      void Promise.resolve(more())
        .catch(() => undefined)
        .finally(() => {
          pending.current = false
          setTick((x) => x + 1)
        })
      return
    }
    handled.current = focusId
    fns.current.done?.()
  }, [focusId, ready, content, tick, scroller, stick])
}
