// Anmeldefenster im Servermodus: Chromium rendert es ohne Bildschirm (offscreen), die Seite des Servers
// (server-page.ts) holt das letzte Bild und schickt Klicks, Text und Tasten zurück.
import type { BrowserWindow, NativeImage } from 'electron'
import type { ScreenInput, ScreenKey } from './server-page'

interface Screen {
  image?: NativeImage
  seq: number
  jpeg?: { seq: number; data: Buffer }
}

const screens = new WeakMap<BrowserWindow, Screen>()

// Bilder sammeln. Zehn pro Sekunde reichen für eine Anmeldeseite.
export function watchScreen(win: BrowserWindow): void {
  const s: Screen = { seq: 0 }
  screens.set(win, s)
  win.webContents.setFrameRate(10)
  win.webContents.on('paint', (_e, _dirty, image) => {
    s.image = image
    s.seq++
  })
}

export function screenSeq(win: BrowserWindow): number | undefined {
  return screens.get(win)?.seq
}

// Letztes Bild als JPEG, erst beim Abruf umgewandelt und bis zum nächsten Bild gemerkt
export function screenFrame(win: BrowserWindow): { seq: number; jpeg: Buffer } | undefined {
  const s = screens.get(win)
  if (!s?.image || s.image.isEmpty()) return undefined
  if (s.jpeg?.seq !== s.seq) s.jpeg = { seq: s.seq, data: s.image.toJPEG(85) }
  return { seq: s.jpeg.seq, jpeg: s.jpeg.data }
}

// Tasten der Seite in Electrons Namen (Accelerator)
const KEY_CODES: Record<ScreenKey, string> = {
  Enter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Tab: 'Tab',
  Escape: 'Escape',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  a: 'A'
}

export function sendScreenInput(win: BrowserWindow, ev: ScreenInput): void {
  if (win.isDestroyed()) return
  const wc = win.webContents
  switch (ev.type) {
    case 'click':
      wc.focus()
      wc.sendInputEvent({ type: 'mouseMove', x: ev.x, y: ev.y })
      wc.sendInputEvent({ type: 'mouseDown', x: ev.x, y: ev.y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x: ev.x, y: ev.y, button: 'left', clickCount: 1 })
      return
    case 'scroll':
      // Im Browser heißt positiv „nach unten“, bei Chromiums Mausrad „nach oben“
      wc.sendInputEvent({ type: 'mouseWheel', x: ev.x, y: ev.y, deltaX: 0, deltaY: -ev.dy, canScroll: true })
      return
    case 'text':
      void wc.insertText(ev.text)
      return
    case 'key': {
      const keyCode = KEY_CODES[ev.key]
      const modifiers: ('shift' | 'control')[] = []
      if (ev.shift) modifiers.push('shift')
      if (ev.ctrl) modifiers.push('control')
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
      // Enter schickt ein Formular erst mit dem Zeichen ab
      if (ev.key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers })
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      return
    }
  }
}
