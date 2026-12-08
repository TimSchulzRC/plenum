import { app, BrowserWindow, nativeTheme, screen, shell } from 'electron'
import { join } from 'node:path'
import { t } from '@shared/i18n'
import { MAIL_FILE_LINK } from '@shared/types'
import { appVariant } from './variant'
import { followSystemAccent } from './accent'

const isMac = process.platform === 'darwin'

export const uiWindows = new Set<BrowserWindow>()

function loadRoute(win: BrowserWindow, route: string): void {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) void win.loadURL(`${dev}#${route}`)
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: route })
}

function bg(): string {
  return nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#f5f5f5'
}

// Icon der Fenster unter Linux und Windows. Auf dem Mac kommt es aus dem App-Bundle.
// electron-builder legt es als resources/icon.png daneben (extraResources in package.json).
export function windowIcon(): string | undefined {
  if (isMac) return undefined
  if (app.isPackaged) return join(process.resourcesPath, 'icon.png')
  const variant = appVariant(app.isPackaged, app.getVersion())
  return join(app.getAppPath(), variant === 'stable' ? 'build/icon.png' : `build/icon-${variant}.png`)
}

// Titelzeile: Auf dem Mac liegt die Ampel in der eigenen Kopfleiste. Unter Linux und Windows
// zeichnet das System Rahmen und Titelzeile, die Menüleiste erscheint mit Alt.
function titleBar(traffic: { x: number; y: number }): Electron.BrowserWindowConstructorOptions {
  return isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: traffic } : { autoHideMenuBar: true }
}

export function createUiWindow(route: string, opts: Electron.BrowserWindowConstructorOptions = {}): BrowserWindow {
  const win = new BrowserWindow({
    show: false,
    backgroundColor: bg(),
    icon: windowIcon(),
    ...opts,
    webPreferences: {
      preload: join(__dirname, '../preload/ui.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: true,
      ...(opts.webPreferences ?? {})
    }
  })
  uiWindows.add(win)
  win.on('closed', () => uiWindows.delete(win))
  followSystemAccent(win.webContents)
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Anhang in der Chat-Ansicht einer Mail: öffnet die Oberfläche selbst
    if (url.startsWith(MAIL_FILE_LINK)) win.webContents.send('event', 'mail-file-link', url)
    else if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const dev = process.env['ELECTRON_RENDERER_URL']
    if ((dev && url.startsWith(dev)) || url.startsWith('file:')) return
    e.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  win.once('ready-to-show', () => {
    if (opts.show !== false) win.show()
  })
  loadRoute(win, route)
  return win
}

export function createMainWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  return createUiWindow('/main', {
    width: Math.min(1440, Math.round(width * 0.85)),
    height: Math.min(940, Math.round(height * 0.88)),
    minWidth: 860,
    minHeight: 560,
    title: 'Plenum',
    ...titleBar({ x: 18, y: 18 }),
    // Leiste und Titelzeile durchscheinend wie in macOS-Apps
    ...(isMac ? { vibrancy: 'sidebar', visualEffectState: 'followWindow', backgroundColor: '#00000000' } : {})
  })
}

export function createCallWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  return createUiWindow('/call', {
    width: Math.min(1280, Math.round(width * 0.75)),
    height: Math.min(820, Math.round(height * 0.8)),
    minWidth: 320,
    minHeight: 200,
    title: t('Besprechung'),
    ...titleBar({ x: 14, y: 18 }),
    backgroundColor: '#141414'
  })
}

export function createPopoutWindow(streamId: string, label: string): BrowserWindow {
  return createUiWindow(`/popout?stream=${encodeURIComponent(streamId)}&label=${encodeURIComponent(label)}`, {
    width: 640,
    height: 400,
    minWidth: 200,
    minHeight: 120,
    title: label,
    ...titleBar({ x: 12, y: 12 }),
    backgroundColor: '#000000'
  })
}

export function createIncomingWindow(): BrowserWindow {
  const area = screen.getPrimaryDisplay().workArea
  const w = 380
  const h = 176
  return createUiWindow('/incoming', {
    width: w,
    height: h,
    x: area.x + area.width - w - 16,
    y: area.y + 16,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    hasShadow: true,
    // Ohne Compositor (manche Linux-Arbeitsumgebungen) wäre ein durchsichtiges Fenster schwarz
    ...(isMac ? { transparent: true, backgroundColor: '#00000000' } : { backgroundColor: '#292929' }),
    title: t('Eingehender Anruf'),
    // Klingelton ohne vorherigen Klick
    webPreferences: { autoplayPolicy: 'no-user-gesture-required' }
  })
}

// Medienfenster eines Anrufs: unsichtbar, hält die WebRTC-Verbindung zu Teams (src/renderer/src/media/host.ts)
export function createMediaWindow(): BrowserWindow {
  return createUiWindow('/media', {
    show: false,
    width: 320,
    height: 240,
    skipTaskbar: true,
    title: 'Plenum media',
    // Ton der Gegenseite und Freizeichen ohne vorherigen Klick
    webPreferences: { backgroundThrottling: false, spellcheck: false, autoplayPolicy: 'no-user-gesture-required' }
  })
}
