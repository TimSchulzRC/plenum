import { useEffect, useLayoutEffect, useRef, type UIEvent } from 'react'

// Hält eine Nachrichtenliste (Chat, Kanal, Thread) unten, solange niemand hochgescrollt hat. Auch wenn sie
// schmaler wird (Thread geht auf) oder Bilder nachladen. content: was sich bei neuen Nachrichten ändert.
// onTop: kurz vor dem oberen Ende ältere Nachrichten laden. Kommen sie oben dazu, bleibt die Ansicht
// bei den Nachrichten, die gerade zu sehen waren.
export function useStickToBottom(content: unknown, onTop?: () => void) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const prevHeight = useRef(0)
  const loadsOlder = !!onTop
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (stick.current) el.scrollTop = el.scrollHeight
    else if (loadsOlder && prevHeight.current && el.scrollHeight > prevHeight.current && el.scrollTop < 200) {
      el.scrollTop += el.scrollHeight - prevHeight.current
    }
    prevHeight.current = el.scrollHeight
    // Nur bei neuem Inhalt, nicht bei jedem Rendern
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content])
  useEffect(() => {
    const el = scroller.current
    const inner = el?.firstElementChild
    if (!el || !inner) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [])
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (onTop && el.scrollTop < 120) {
      prevHeight.current = el.scrollHeight
      onTop()
    }
  }
  return { scroller, stick, onScroll }
}
