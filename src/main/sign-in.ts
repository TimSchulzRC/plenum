// Anmeldefenster: zeigt nur die Anmeldung von Microsoft (Entra ID), keine Teams-Web-App. Leitet Microsoft
// danach an die Redirect-URI von Teams weiter, lädt das Fenster sie nicht, sondern gibt die Adresse mit dem
// Code an onRedirect (SilentAuth.interactive löst ihn ein).
import { BrowserWindow, shell, type Session } from 'electron'
import { join } from 'node:path'
import { redactAuthUrl, sameRedirect } from './engine/silent-auth'

export interface SignInWindowOptions {
  session: Session
  url: string
  redirectUri: string
  title: string
  log: (line: string) => void
  // Weiterleitung an die Redirect-URI (mit Code oder Fehler). Das Fenster schließt danach.
  onRedirect: (location: string) => void
}

export function openSignInWindow(o: SignInWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 520,
    height: 700,
    title: o.title,
    backgroundColor: '#ffffff',
    webPreferences: {
      session: o.session,
      preload: join(__dirname, '../preload/sign-in.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  const wc = win.webContents
  let done = false
  const redirected = (url: string): boolean => {
    if (!sameRedirect(url, o.redirectUri)) return false
    if (!done) {
      done = true
      o.onRedirect(url)
    }
    // Erst nach dem Ereignis schließen, dessen Navigation gerade abgebrochen wird
    setImmediate(() => {
      if (!win.isDestroyed()) win.destroy()
    })
    return true
  }
  wc.on('will-redirect', (e) => {
    if (e.isMainFrame && redirected(e.url)) e.preventDefault()
  })
  wc.on('will-navigate', (e) => {
    if (redirected(e.url)) return e.preventDefault()
    // Die Anmeldung darf über den Anbieter des Unternehmens laufen (ADFS, Okta …), nur nicht aus https heraus
    if (!/^https:/.test(e.url)) e.preventDefault()
  })
  // Falls die Weiterleitung an keinem der beiden Ereignisse vorbeikam
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame) redirected(e.url)
  })
  wc.setWindowOpenHandler(({ url }) => {
    // Hilfeseiten und Links aus der Anmeldung im Browser, Anmeldefenster des Anbieters hier
    if (isLoginPopup(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 700, webPreferences: { session: o.session } } }
    }
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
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
