// Symbol in der Statusleiste unter Linux und Windows. Plenum läuft nach dem Schließen des
// Fensters weiter wie Teams. Auf dem Mac holt das Dock das Fenster zurück, ohne Dock zeigt dieses
// Symbol, dass die App läuft, öffnet das Fenster und beendet die App. GNOME zeigt es nur mit der
// Erweiterung für AppIndicator, dort öffnet ein erneuter Start der App das Fenster.
import { Menu, nativeImage, Tray } from 'electron'
import { t } from '@shared/i18n'
import { windowIcon } from './windows'

export interface AppTrayOptions {
  name: string
  show: () => void
  quit: () => void
}

export class AppTray {
  private tray: Tray | null = null
  private unread = 0
  private readonly opts: AppTrayOptions

  constructor(opts: AppTrayOptions) {
    this.opts = opts
  }

  start(): void {
    const icon = windowIcon()
    if (!icon || this.tray) return
    this.tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32, height: 32, quality: 'best' }))
    this.tray.on('click', () => this.opts.show())
    this.refresh()
  }

  setUnread(count: number): void {
    if (count === this.unread) return
    this.unread = count
    this.refresh()
  }

  // Auch nach einem Sprachwechsel
  refresh(): void {
    if (!this.tray) return
    const { name } = this.opts
    this.tray.setToolTip(this.unread > 0 ? t('{app}: {count} ungelesen', { app: name, count: this.unread }) : name)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: t('{app} öffnen', { app: name }), click: () => this.opts.show() },
        { type: 'separator' },
        { label: t('{app} beenden', { app: name }), click: () => this.opts.quit() }
      ])
    )
  }
}
