import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { t } from '@shared/i18n'
import { clampWidth, dragLimit, MIN_MAIN, parseWidth, type Column } from '../lib/pane-width'

const STEP = 16

function load(col: Column): number | null {
  try {
    return parseWidth(col, localStorage.getItem(col.key))
  } catch {
    return null
  }
}
function save(col: Column, v: number | null): void {
  try {
    if (v == null) localStorage.removeItem(col.key)
    else localStorage.setItem(col.key, String(v))
  } catch {
    /* ignore */
  }
}
function apply(col: Column, v: number | null): void {
  const style = document.documentElement.style
  if (v == null) style.removeProperty(col.cssVar)
  else style.setProperty(col.cssVar, `${v}px`)
}

// Platz, den der Inhalt rechts der Spalte abgeben kann: der erste Nachbar, der mitwächst, behält MIN_MAIN
function room(pane: HTMLElement): number {
  for (let el = pane.nextElementSibling; el; el = el.nextElementSibling) {
    if (el instanceof HTMLElement && Number(getComputedStyle(el).flexGrow) > 0) return el.getBoundingClientRect().width - MIN_MAIN
  }
  return Infinity
}

// Griff am rechten Rand einer Spalte (als letztes Kind in die Spalte setzen). Ziehen ändert die Breite,
// Doppelklick setzt sie zurück, mit dem Fokus darauf gehen auch Pfeil links und rechts.
export function PaneResizer({ column }: { column: Column }): JSX.Element {
  const drag = useRef<{ x: number; w: number; limit: number; v: number | null }>(undefined)

  // Gespeicherte Breite vor dem ersten Zeichnen setzen, sonst springt die Spalte
  useLayoutEffect(() => apply(column, load(column)), [column])
  // Wechselt die Ansicht mitten im Ziehen (Tastenkürzel), bleiben iframes sonst ohne Maus
  useEffect(() => () => {
    if (drag.current) document.documentElement.classList.remove('col-resizing')
  }, [])

  const measure = (handle: HTMLElement) => {
    const pane = handle.parentElement
    if (!pane) return undefined
    const w = pane.getBoundingClientRect().width
    return { w, limit: dragLimit(column, w, room(pane)) }
  }
  const end = () => {
    const d = drag.current
    if (!d) return
    drag.current = undefined
    document.documentElement.classList.remove('col-resizing')
    if (d.v != null) save(column, d.v)
  }
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const m = measure(e.currentTarget)
    if (!m) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { ...m, x: e.clientX, v: null }
    document.documentElement.classList.add('col-resizing')
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    d.v = clampWidth(column, d.w + e.clientX - d.x, d.limit)
    apply(column, d.v)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dx = e.key === 'ArrowLeft' ? -STEP : e.key === 'ArrowRight' ? STEP : 0
    if (!dx) return
    const m = measure(e.currentTarget)
    if (!m) return
    e.preventDefault()
    const v = clampWidth(column, m.w + dx, m.limit)
    apply(column, v)
    save(column, v)
  }
  return (
    <div
      className="pane-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('Breite der Spalte')}
      title={t('Ziehen ändert die Breite, Doppelklick setzt sie zurück')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => {
        apply(column, null)
        save(column, null)
      }}
      onKeyDown={onKeyDown}
    />
  )
}
