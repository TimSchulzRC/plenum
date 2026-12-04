import { useEffect, useRef, useState, type RefObject } from 'react'
import type { MailSwipeAction } from '@shared/types'

// Wischen über eine Zeile der Mailliste wie in Outlook für Mac: zwei Finger auf dem Trackpad oder das
// seitliche Scrollrad der Maus. Beides kommt als wheel-Ereignis mit deltaX an, ein Ende der Geste
// (Finger hoch) meldet der Browser nicht. Die Geste endet deshalb, wenn eine Weile nichts mehr kommt,
// auch das Nachlaufen des Trackpads nach dem Loslassen gehört noch dazu.

export type SwipeAction = Exclude<MailSwipeAction, 'none'>
export type SwipeSide = 'left' | 'right'

// Ohne neues Ereignis so lange gilt die Geste als beendet
export const SWIPE_IDLE_MS = 180

// Ab dieser Strecke löst die Geste aus, sonst springt die Zeile zurück
export const swipeThreshold = (width: number): number => Math.max(80, Math.round(width * 0.3))

// Nach links gewischt heißt: Die Zeile wandert nach links, die Aktion erscheint rechts daneben
export const swipeSide = (dx: number): SwipeSide | undefined => (dx < 0 ? 'left' : dx > 0 ? 'right' : undefined)

export type SwipeEnd = { side: SwipeSide; commit: boolean } | undefined

// Eine Geste über einer Zeile. dx ist die Verschiebung der Zeile in Pixeln, negativ nach links.
// Die erste Bewegung entscheidet die Richtung: Beginnt sie senkrecht, scrollt die Liste wie immer
// und waagrechte Anteile zählen bis zum Ende dieser Geste nicht.
export class SwipeGesture {
  dx = 0
  axis: 'x' | 'y' | undefined

  readonly width: number
  // Richtungen ohne Aktion („Keine“): Die Zeile bleibt dort stehen
  readonly allow: Record<SwipeSide, boolean>

  constructor(width: number, allow: Record<SwipeSide, boolean> = { left: true, right: true }) {
    this.width = width
    this.allow = allow
  }

  // true: Das Ereignis gehört zum Wischen (die Liste soll dann nicht scrollen)
  wheel(deltaX: number, deltaY: number, deltaMode = 0): boolean {
    const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? this.width : 1
    if (!this.axis) {
      if (deltaX === 0 && deltaY === 0) return false
      this.axis = Math.abs(deltaX) > Math.abs(deltaY) ? 'x' : 'y'
    }
    // Rein senkrecht (Mausrad gleich nach dem seitlichen Rad): Die Liste scrollt, die Zeile bleibt
    if (this.axis !== 'x' || deltaX === 0) return false
    // deltaX > 0 scrollt nach rechts, der Inhalt (die Zeile) wandert also nach links
    this.dx = Math.max(this.allow.left ? -this.width : 0, Math.min(this.allow.right ? this.width : 0, this.dx - deltaX * unit))
    return true
  }

  get armed(): boolean {
    return Math.abs(this.dx) >= swipeThreshold(this.width)
  }

  end(): SwipeEnd {
    const side = this.axis === 'x' ? swipeSide(this.dx) : undefined
    return side && { side, commit: this.armed }
  }
}

// Diese Aktionen nehmen die Mail aus der Liste: Die Zeile wischt ganz hinaus, statt zurückzuspringen
export const removesMail = (a: SwipeAction): boolean => a === 'delete' || a === 'archive'

const SLIDE_MS = 160

// Wischen in einer Liste mit Zeilen `.mail-swipe[data-key]`, die je eine `.mail-item` enthalten.
// Die Zeile folgt den Fingern direkt im DOM (kein Rendern je Ereignis), am Zeilenrand steht
// data-side ('left'/'right') und data-armed, sobald Loslassen auslösen würde. Gibt den Schlüssel der
// Zeile zurück, über der gerade gewischt wird, damit die Liste dort die Aktionen zeigt.
export function useMailSwipe(
  scroll: RefObject<HTMLElement | null>,
  actions: Record<SwipeSide, MailSwipeAction>,
  onSwipe: (key: string, side: SwipeSide, action: SwipeAction) => void
): string | undefined {
  const [active, setActive] = useState<string>()
  const latest = useRef({ actions, onSwipe })
  latest.current = { actions, onSwipe }

  useEffect(() => {
    const el = scroll.current
    if (!el) return
    let cur: { g: SwipeGesture; row: HTMLElement; item: HTMLElement; key: string; timer?: ReturnType<typeof setTimeout> } | undefined
    // Läuft gerade das Hinaus- oder Zurückgleiten, zählen neue Ereignisse erst danach
    let settling = false
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => (timers.delete(t), fn()), ms)
      timers.add(t)
    }

    const place = (item: HTMLElement, dx: number, animate: boolean) => {
      item.style.transition = animate ? `transform ${SLIDE_MS}ms ease-out` : 'none'
      item.style.transform = dx ? `translateX(${dx}px)` : ''
    }
    const reset = (row: HTMLElement, item: HTMLElement) => {
      item.style.transition = ''
      item.style.transform = ''
      delete row.dataset.side
      delete row.dataset.armed
    }

    const finish = () => {
      const c = cur
      cur = undefined
      if (!c) return
      const end = c.g.end()
      if (!end) {
        reset(c.row, c.item)
        setActive(undefined)
        return
      }
      const action = latest.current.actions[end.side]
      if (action === 'none') {
        reset(c.row, c.item)
        setActive(undefined)
        return
      }
      settling = true
      const done = () => {
        settling = false
        reset(c.row, c.item)
        setActive(undefined)
      }
      if (end.commit && removesMail(action)) {
        place(c.item, end.side === 'left' ? -c.g.width : c.g.width, true)
        later(() => {
          latest.current.onSwipe(c.key, end.side, action)
          done()
        }, SLIDE_MS)
        return
      }
      if (end.commit) latest.current.onSwipe(c.key, end.side, action)
      place(c.item, 0, true)
      later(done, SLIDE_MS)
    }

    const onWheel = (e: WheelEvent) => {
      // Strg + Scrollen bzw. Zusammenziehen auf dem Trackpad ist Zoomen
      if (e.ctrlKey || settling) return
      if (!cur) {
        const row = (e.target as Element | null)?.closest<HTMLElement>('.mail-swipe[data-key]')
        const item = row?.querySelector<HTMLElement>('.mail-item')
        const { actions } = latest.current
        const allow = { left: actions.left !== 'none', right: actions.right !== 'none' }
        if (!row || !item || !row.dataset.key || (!allow.left && !allow.right)) return
        cur = { g: new SwipeGesture(row.clientWidth, allow), row, item, key: row.dataset.key }
      }
      const c = cur
      const used = c.g.wheel(e.deltaX, e.deltaY, e.deltaMode)
      // Senkrechtes Scrollen hält eine waagrechte Geste nicht offen
      if (used || c.g.axis !== 'x') {
        clearTimeout(c.timer)
        c.timer = setTimeout(finish, SWIPE_IDLE_MS)
      }
      if (!used) return
      e.preventDefault()
      if (!c.row.dataset.side) setActive(c.key)
      place(c.item, c.g.dx, false)
      const side = swipeSide(c.g.dx)
      if (side) c.row.dataset.side = side
      else delete c.row.dataset.side
      if (c.g.armed) c.row.dataset.armed = ''
      else delete c.row.dataset.armed
    }

    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      if (cur) {
        clearTimeout(cur.timer)
        reset(cur.row, cur.item)
      }
      timers.forEach(clearTimeout)
    }
  }, [scroll])

  return active
}
