// Anmeldung im Terminal (server-cli.ts, „plenum login“): liest die Anmeldeseite im Fenster ohne Bildschirm als
// Text, Felder und Knöpfe und füllt sie aus. Die Skripte laufen in einer eigenen Welt der Seite (isolated world),
// die Skripte der Seite sehen sie nicht. Eingaben gehen als echte Tasten und Klicks an die Seite (remote-screen.ts).
//
// Werte aus den Feldern, vor allem Passwörter, kommen nie ins Log und werden nicht gespeichert.
import type { BrowserWindow, WebContents } from 'electron'
import { sendScreenInput } from './remote-screen'
import type { FormResult, FormSubmit, SignInAction, SignInField, SignInPage } from './server-page'

const WORLD = 1077
const SCRIPT_TIMEOUT = 2000
const MAX_LINES = 40
const MAX_LINE = 300
const MAX_ITEMS = 30
// So lange gilt ein gesperrter Knopf zum Abschicken als laufende Anfrage. Bleibt er länger gesperrt, wartet die
// Seite wohl auf eine Eingabe und erscheint trotzdem.
const PENDING_MAX = 4000

// Liest die sichtbaren Texte, Eingabefelder und Knöpfe. Fußzeile (Nutzungsbedingungen, Datenschutz) und Links,
// die ein neues Fenster öffnen, bleiben weg. Jedes Element bekommt einen Verweis (data-plenum-ref), über den
// fillSignInForm es wiederfindet.
const READ = `(() => {
  const S = window.__plenumForm || (window.__plenumForm = { n: 0 })
  const FOOTER = '#footer, footer, [role=contentinfo], #footerLinks'
  const ACTION = 'button, input[type=submit], input[type=button], a[href], [role=button], [role=link]'
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim()
  const vis = (el) => {
    if (!el || !el.isConnected) return false
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e)
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || e.getAttribute('aria-hidden') === 'true') return false
    }
    return true
  }
  const ref = (el) => el.dataset.plenumRef || (el.dataset.plenumRef = String(++S.n))
  const fields = []
  for (const el of document.querySelectorAll('input')) {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    if (!['text', 'email', 'tel', 'number', 'password', 'search', 'url'].includes(type)) continue
    if (el.disabled || el.readOnly || el.closest(FOOTER) || !vis(el)) continue
    const label = clean(el.placeholder || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.title || el.name)
    fields.push({ ref: ref(el), label, secret: type === 'password', value: type === 'password' ? '' : clean(el.value) })
  }
  const actions = []
  const taken = new Set()
  for (const el of document.querySelectorAll(ACTION)) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest(FOOTER) || !vis(el)) continue
    if (el.tagName === 'A' && el.target === '_blank') continue
    const outer = el.parentElement && el.parentElement.closest(ACTION)
    if (outer && taken.has(outer)) continue
    const label = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.title)
    if (!label) continue
    taken.add(el)
    const type = (el.getAttribute('type') || '').toLowerCase()
    const primary = (el.tagName === 'INPUT' && type === 'submit') || (el.tagName === 'BUTTON' && !!el.form && (type || 'submit') === 'submit')
    actions.push({ ref: ref(el), label, primary })
  }
  const skip = FOOTER + ', ' + ACTION + ', label, script, style, noscript, template, select, option'
  const blockOf = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const d = getComputedStyle(e).display
      if (d !== 'inline' && d !== 'contents') return e
    }
    return document.body
  }
  const text = []
  let block = null
  let line = ''
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = clean(n.nodeValue)
    const el = n.parentElement
    if (!t || !el || el.closest(skip) || !vis(el)) continue
    const b = blockOf(el)
    if (b === block) line += ' ' + t
    else {
      if (line && line !== text[text.length - 1]) text.push(line)
      block = b
      line = t
    }
  }
  if (line && line !== text[text.length - 1]) text.push(line)
  // Microsoft sperrt den Knopf zum Abschicken, solange eine Anfrage läuft
  const pending = [...document.querySelectorAll('input[type=submit], button[type=submit]')].some((el) => el.disabled && vis(el))
  return { host: location.hostname, text, fields, actions, pending }
})()`

// Element mit diesem Verweis in den sichtbaren Bereich holen, fokussieren, Inhalt markieren. Gibt die Mitte zurück.
const focusScript = (ref: string): string => `(() => {
  const el = document.querySelector('[data-plenum-ref="${ref}"]')
  if (!el || !el.isConnected) return null
  el.scrollIntoView({ block: 'center', inline: 'nearest' })
  if (typeof el.focus === 'function') el.focus()
  if (typeof el.select === 'function') el.select()
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
})()`

interface FormState {
  sig: string
  seq: number
  pendingSince?: number
}

const states = new WeakMap<BrowserWindow, FormState>()

function run(wc: WebContents, code: string): Promise<unknown> {
  // Navigiert die Seite währenddessen, kommt von Chromium keine Antwort
  return Promise.race([
    wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]),
    new Promise((resolve) => setTimeout(() => resolve(undefined), SCRIPT_TIMEOUT))
  ]).catch(() => undefined)
}

const str = (v: unknown, max = MAX_LINE): string => (typeof v === 'string' ? v.slice(0, max) : '')
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, MAX_ITEMS) : [])

// Antwort des Skripts in feste Form bringen, nichts Unerwartetes weitergeben
export function normalizePage(raw: unknown): Omit<SignInPage, 'seq' | 'busy'> {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (Array.isArray(o.text) ? o.text : []).map((x) => str(x)).filter(Boolean).slice(0, MAX_LINES)
  const fields: SignInField[] = list(o.fields)
    .map((f) => ({ ref: str(f.ref, 6), label: str(f.label, 200), secret: f.secret === true, value: f.secret === true ? '' : str(f.value, 200) }))
    .filter((f) => /^\d+$/.test(f.ref))
  const actions: SignInAction[] = list(o.actions)
    .map((a) => ({ ref: str(a.ref, 6), label: str(a.label, 200), primary: a.primary === true }))
    .filter((a) => /^\d+$/.test(a.ref) && a.label)
  return { host: str(o.host, 200), text, fields, actions }
}

// Seitennummer: steigt, sobald sich Text, Felder oder Knöpfe ändern. Die Verweise zählen nicht mit, baut die
// Seite dieselben Elemente neu, bleibt die Nummer gleich (fillSignInForm meldet dann „stale“).
export function pageSignature(p: Omit<SignInPage, 'seq' | 'busy'>): string {
  return JSON.stringify([p.host, p.text, p.fields.map((f) => [f.label, f.secret]), p.actions.map((a) => [a.label, a.primary])])
}

export async function readSignInForm(win: BrowserWindow): Promise<SignInPage | undefined> {
  if (win.isDestroyed()) return undefined
  const wc = win.webContents
  const raw = wc.isLoading() ? undefined : await run(wc, READ)
  if (win.isDestroyed()) return undefined
  const page = normalizePage(raw)
  const st = states.get(win) ?? { sig: '', seq: 0 }
  states.set(win, st)
  const now = Date.now()
  if ((raw as { pending?: unknown } | undefined)?.pending === true) st.pendingSince ??= now
  else st.pendingSince = undefined
  const pending = st.pendingSince !== undefined && now - st.pendingSince < PENDING_MAX
  const busy = wc.isLoading() || !raw || pending || (!page.text.length && !page.fields.length && !page.actions.length)
  if (!busy) {
    const sig = pageSignature(page)
    if (sig !== st.sig) {
      st.sig = sig
      st.seq++
    }
  }
  return { seq: st.seq, ...page, busy }
}

// Felder der Seite mit dieser Nummer ausfüllen, dann den Knopf drücken oder Enter. Hat sich die Seite geändert
// oder fehlt ein Element, passiert nichts: Ein Passwort landet nie in einem anderen Feld als dem gezeigten.
export async function fillSignInForm(win: BrowserWindow, s: FormSubmit): Promise<FormResult> {
  const page = await readSignInForm(win)
  if (!page || win.isDestroyed()) return 'gone'
  if (page.busy || page.seq !== s.seq) return 'stale'
  const fieldRefs = new Set(page.fields.map((f) => f.ref))
  if (Object.keys(s.fields).some((ref) => !fieldRefs.has(ref))) return 'stale'
  if (s.action && !page.actions.some((a) => a.ref === s.action)) return 'stale'
  const wc = win.webContents
  wc.focus()
  for (const [ref, value] of Object.entries(s.fields)) {
    if (!(await run(wc, focusScript(ref)))) return 'stale'
    if (win.isDestroyed()) return 'gone'
    // Ersetzt den markierten Inhalt
    await wc.insertText(value)
  }
  if (s.action) {
    const at = (await run(wc, focusScript(s.action))) as { x?: unknown; y?: unknown } | undefined
    if (!at || typeof at.x !== 'number' || typeof at.y !== 'number') return 'stale'
    sendScreenInput(win, { type: 'click', x: Math.round(at.x), y: Math.round(at.y) })
  } else {
    sendScreenInput(win, { type: 'key', key: 'Enter' })
  }
  return 'ok'
}
