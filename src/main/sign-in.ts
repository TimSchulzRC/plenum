// Anmeldefenster: zeigt nur die Anmeldung von Microsoft (Entra ID), keine Teams-Web-App. Leitet Microsoft
// danach an die Redirect-URI von Teams weiter, lädt das Fenster sie nicht, sondern gibt die Adresse mit dem
// Code an onRedirect (SilentAuth.interactive löst ihn ein).
import { BrowserWindow, shell, type Session, type WebContents } from 'electron'
import { join } from 'node:path'
import { redactAuthUrl, sameRedirect } from './engine/silent-auth'
import { watchScreen } from './remote-screen'

export interface SignInWindowOptions {
  session: Session
  url: string
  redirectUri: string
  title: string
  log: (line: string) => void
  // Weiterleitung an die Redirect-URI (mit Code oder Fehler). Das Fenster schließt danach.
  onRedirect: (location: string) => void
  // Servermodus: ohne Bildschirm rendern, Bild und Eingaben über die Seite des Servers (remote-screen.ts)
  offscreen?: boolean
}

export function openSignInWindow(o: SignInWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 520,
    height: 700,
    title: o.title,
    backgroundColor: '#ffffff',
    show: !o.offscreen,
    webPreferences: {
      offscreen: !!o.offscreen,
      session: o.session,
      preload: join(__dirname, '../preload/sign-in.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  const wc = win.webContents
  if (o.offscreen) watchScreen(win)
  let done = false
  const redirected = (url: string, c: WebContents): boolean => {
    if (!sameRedirect(url, o.redirectUri)) return false
    if (!done) {
      done = true
      o.onRedirect(url)
    }
    // Erst nach dem Ereignis schließen, dessen Navigation gerade abgebrochen wird. Kam die Weiterleitung in einem
    // Fenster, das die Anmeldeseite geöffnet hat, auch das.
    const own = BrowserWindow.fromWebContents(c)
    setImmediate(() => {
      for (const w of [own, win]) if (w && !w.isDestroyed()) w.destroy()
    })
    return true
  }
  // Für das Fenster und jedes Fenster, das die Anmeldeseite öffnet: die Weiterleitung abfangen, sonst nur https
  // und nie eine Seite von Teams
  const guard = (c: WebContents): void => {
    const blocked = (url: string): boolean => {
      if (redirected(url, c)) return true
      if (!/^https:/.test(url) || isTeamsPage(url)) {
        o.log(`Anmeldefenster: Navigation verhindert ${redactAuthUrl(url).slice(0, 120)}`)
        return true
      }
      return false
    }
    c.on('will-redirect', (e) => {
      if (e.isMainFrame && blocked(e.url)) e.preventDefault()
    })
    c.on('will-navigate', (e) => {
      if (blocked(e.url)) e.preventDefault()
    })
    // Falls die Weiterleitung an keinem der beiden Ereignisse vorbeikam
    c.on('did-start-navigation', (e) => {
      if (e.isMainFrame && redirected(e.url, c)) c.stop()
    })
    c.setWindowOpenHandler(({ url }) => {
      if (redirected(url, c)) return { action: 'deny' }
      // Ohne Bildschirm sähe niemand ein weiteres Fenster
      if (o.offscreen) {
        o.log(`Anmeldefenster: neues Fenster verhindert ${redactAuthUrl(url).slice(0, 120)}`)
        return { action: 'deny' }
      }
      // Hilfeseiten und Links aus der Anmeldung im Browser, Anmeldefenster des Anbieters hier
      if (isLoginPopup(url)) {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, webPreferences: { session: o.session } } }
      }
      if (/^https?:/.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    c.on('did-create-window', (child) => guard(child.webContents))
  }
  guard(wc)
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) o.log(`Anmeldefenster: Laden fehlgeschlagen (${code} ${desc}) ${redactAuthUrl(url).slice(0, 120)}`)
  })
  wc.on('console-message', (e) => {
    const msg = (e as unknown as { message?: string }).message ?? ''
    if (msg.startsWith('[signin]')) o.log(msg)
  })
  void win.loadURL(o.url)
  return win
}

// Fenster, das die Anmeldeseite selbst öffnet (z. B. für ein anderes Konto): nur Hosts der Microsoft-Anmeldung
function isLoginPopup(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && /(^|\.)(login\.microsoftonline\.com|login\.microsoft\.com|login\.live\.com)$/.test(u.hostname)
  } catch {
    return false
  }
}

// Seiten der Teams-Web-App: lädt das Anmeldefenster nie
function isTeamsPage(url: string): boolean {
  try {
    return /(^|\.)(teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com)$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}
