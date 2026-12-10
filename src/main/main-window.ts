// Hauptfenster. Schließen versteckt es nur. Bleibt es eine Weile versteckt, gibt Plenum seinen Renderer
// frei (der größte Prozess der App) und baut es beim nächsten Öffnen neu. Was offen war (Ansicht, Auswahl),
// hebt diese Klasse auf; Navigation und Entwürfe während des Ladens warten, bis die Oberfläche restoreMainState aufruft.
import type { BrowserWindow } from 'electron'
import type { AgentAction } from '@shared/agent'
import type { MainRestore, NavigateRequest, SavedNav } from '@shared/types'

// Ohne Electron, damit die Tests die Klasse direkt aufrufen können
export type MainWindowLike = Pick<BrowserWindow, 'show' | 'focus' | 'hide' | 'destroy' | 'isDestroyed' | 'isVisible' | 'isFocused' | 'on'> & {
  webContents: Pick<BrowserWindow['webContents'], 'executeJavaScript'>
}

export const DEFAULT_RELEASE_S = 300
// Antwortet die Oberfläche nicht, gilt sie als freigebbar (hängt sie, hilft ein neues Fenster ohnehin)
const ASK_TIMEOUT_MS = 5000

// PLENUM_UI_RELEASE_S setzt die Wartezeit zum Testen (mindestens 5 s)
export function releaseSeconds(env: string | undefined): number {
  const v = Number(env)
  return Number.isFinite(v) && v >= 5 ? v : DEFAULT_RELEASE_S
}

export interface MainWindowOptions {
  create: () => MainWindowLike
  quitting: () => boolean
  releaseMs: number
  // An die Oberfläche (alle eigenen Fenster)
  broadcast: (event: 'navigate' | 'agent-action', payload: NavigateRequest | AgentAction) => void
  onRelease?: () => void
}

export class MainWindow {
  win: MainWindowLike | null = null
  // Die Oberfläche hat restoreMainState aufgerufen und hört auf Ereignisse
  private ready = false
  private pending?: NavigateRequest
  // Entwürfe (Agent, MCP), die kamen, während die Oberfläche noch lud
  private actions: AgentAction[] = []
  private nav?: SavedNav
  private timer?: ReturnType<typeof setTimeout>
  // Zählt jedes Zeigen: Eine Freigabe, die vor dem letzten Zeigen begann, verfällt
  private shown = 0
  private readonly opts: MainWindowOptions

  constructor(opts: MainWindowOptions) {
    this.opts = opts
  }

  show(): void {
    if (!this.win || this.win.isDestroyed()) this.win = this.build()
    this.win.show()
    this.win.focus()
  }

  isFocused(): boolean {
    return !!this.win && !this.win.isDestroyed() && this.win.isFocused()
  }

  navigate(nav: NavigateRequest): void {
    this.show()
    if (this.ready) this.opts.broadcast('navigate', nav)
    else this.pending = nav
  }

  // Entwurf öffnen, auch wenn die Oberfläche gerade freigegeben ist: Das Fenster wird dann neu gebaut
  act(a: AgentAction): void {
    this.show()
    if (this.ready) this.opts.broadcast('agent-action', a)
    else this.actions.push(a)
  }

  // Aufruf aus der Oberfläche des Hauptfensters beim Start
  restore(): MainRestore {
    this.ready = true
    const out: MainRestore = { nav: this.nav, navigate: this.pending }
    this.pending = undefined
    // Nach der Antwort auf restoreMainState. Die Oberfläche hört dann schon und wendet sie nach dem Start an.
    const actions = this.actions
    this.actions = []
    if (actions.length) setTimeout(() => actions.forEach((a) => this.opts.broadcast('agent-action', a)), 0)
    return out
  }

  saveNav(nav: SavedNav): void {
    this.nav = nav
  }

  private build(): MainWindowLike {
    const win = this.opts.create()
    this.ready = false
    win.on('close', (e) => {
      if (this.opts.quitting()) return
      e.preventDefault()
      win.hide()
    })
    win.on('hide', () => this.schedule())
    win.on('show', () => {
      this.shown++
      clearTimeout(this.timer)
    })
    win.on('closed', () => {
      clearTimeout(this.timer)
      if (this.win !== win) return
      this.win = null
      this.ready = false
    })
    return win
  }

  private schedule(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.release(), this.opts.releaseMs)
    this.timer.unref?.()
  }

  // Freigeben, wenn das Fenster noch versteckt ist und nichts Ungesichertes offen hat (neue Mail, Dialog)
  async release(): Promise<boolean> {
    const win = this.win
    if (!win || win.isDestroyed() || win.isVisible() || this.opts.quitting()) return false
    const shown = this.shown
    let timeout: ReturnType<typeof setTimeout> | undefined
    const ok = await Promise.race([
      win.webContents.executeJavaScript('typeof window.plenumCanRelease === "function" ? window.plenumCanRelease() : true', true).then(
        (v) => v !== false,
        () => true
      ),
      new Promise<boolean>((r) => (timeout = setTimeout(() => r(true), ASK_TIMEOUT_MS)))
    ])
    clearTimeout(timeout)
    if (this.win !== win || win.isDestroyed() || win.isVisible() || this.shown !== shown || this.opts.quitting()) return false
    if (!ok) {
      this.schedule()
      return false
    }
    this.win = null
    this.ready = false
    win.destroy()
    this.opts.onRelease?.()
    return true
  }
}
