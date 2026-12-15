// Anmeldung im Terminal (server-cli.ts, „plenum login“): liest die Anmeldeseite im Fenster ohne Bildschirm als
// Text, Felder und Knöpfe und füllt sie aus. Die Skripte laufen in einer eigenen Welt der Seite (isolated world):
// Die Skripte der Seite sehen sie nicht und können die Verweise auf Elemente nicht fälschen.
//
// Ein Wert, vor allem ein Passwort, landet nur in dem Feld, das das Terminal gezeigt hat: Prüfen und Eintragen
// passieren in einem Schritt in der Seite. Hat die Seite inzwischen ein neues Dokument, ein anderes Feld oder eine
// andere Beschriftung, trägt sie nichts ein. Werte kommen nie ins Log und werden nicht gespeichert.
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
// Nach Enter: so oft nachsehen, ob der Wächter die Taste durchgelassen hat
const ENTER_WAIT = 1000
const ENTER_POLL = 100
// So lange bleibt der Wächter für Enter höchstens
const GUARD_MAX = 10_000

// Gemeinsam für Lesen und Ausfüllen: Zustand der Welt (je Dokument neu), Sichtbarkeit, Beschriftung, Verweise.
// Die Dokument-ID über getRandomValues: randomUUID gibt es nur auf Seiten mit HTTPS.
const COMMON = `
  const S = window.__plenumForm || (window.__plenumForm = { n: 0, doc: Array.from(crypto.getRandomValues(new Uint32Array(4)), (x) => x.toString(16)).join('-'), refs: new Map(), ids: new WeakMap() })
  const FOOTER = '#footer, footer, [role=contentinfo], #footerLinks'
  const ACTION = 'button, input[type=submit], input[type=button], a[href], [role=button], [role=link]'
  const clean = (s) => String(s || '').replace(/[\\u0000-\\u001f\\u007f-\\u009f]/g, ' ').replace(/\\s+/g, ' ').trim()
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
  const fieldLabel = (el) => clean(el.placeholder || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.title || el.name)
  const actionLabel = (el) => clean(el.innerText || el.value || el.getAttribute('aria-label') || el.title)
  // Passwörter und Einmalcodes erscheinen im Terminal nicht. autocomplete ist eine Liste
  // („section-login one-time-code“), Namen wie „otc“, „verificationCode“ oder „passcode“ zählen mit.
  const secretField = (el) => {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    const tokens = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\\s+/)
    const id = (el.name || '') + ' ' + (el.id || '')
    return type === 'password' || tokens.includes('one-time-code') || /(^|[^a-z])(otc|otp|totp|passcode|pin)([^a-z]|$)|(verification|security|auth|sms|mfa)[-_ ]?code/i.test(id)
  }
  const ref = (el) => {
    let r = S.ids.get(el)
    if (!r) {
      r = String(++S.n)
      S.ids.set(el, r)
      S.refs.set(r, el)
    }
    return r
  }
`

// Liest die sichtbaren Texte, Eingabefelder und Knöpfe. Fußzeile (Nutzungsbedingungen, Datenschutz) und Links,
// die ein neues Fenster öffnen, bleiben weg. Feldwerte gehen nicht zurück, nur ob ein Feld schon ausgefüllt ist.
const READ = `(() => {${COMMON}
  const fields = []
  for (const el of document.querySelectorAll('input')) {
    const type = (el.getAttribute('type') || 'text').toLowerCase()
    if (!['text', 'email', 'tel', 'number', 'password', 'search', 'url'].includes(type)) continue
    if (el.disabled || el.readOnly || el.closest(FOOTER) || !vis(el)) continue
    fields.push({ ref: ref(el), label: fieldLabel(el), secret: secretField(el), filled: !!el.value })
  }
  const actions = []
  const taken = new Set()
  for (const el of document.querySelectorAll(ACTION)) {
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest(FOOTER) || !vis(el)) continue
    if (el.tagName === 'A' && el.target === '_blank') continue
    const outer = el.parentElement && el.parentElement.closest(ACTION)
    if (outer && taken.has(outer)) continue
    const label = actionLabel(el)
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
  return { doc: S.doc, host: location.hostname, text, fields, actions, pending }
})()`

interface FillField {
  ref: string
  label: string
  secret: boolean
  value: string
}

type Target = { ref: string; label: string }
type FieldRef = { ref: string; label: string; secret: boolean }

// Trägt die Werte ein und drückt den Knopf, in einem Aufruf. Feld für Feld wie beim Tippen: Wert über den Setter
// des Prototyps, dann input/change, damit Knockout und React ihn übernehmen. Die Ereignisse lassen Code der Seite
// laufen, deshalb prüft das Skript Dokument, Element, Beschriftung und Typ vor jedem Feld und den Knopf direkt vor
// dem Klick. Leert oder ersetzt die Seite dabei einen eingetragenen Wert, bekommt das Feld ihn noch einmal. Stimmt er
// dann nicht, oder leert sie ein Feld, dessen Wert die Antwort behalten wollte (keep), schickt das Skript nichts ab. Ohne Knopf
// bekommt das Feld enter den Fokus für Enter, und S.verify prüft alle Werte noch einmal, wenn die Taste ankommt.
export const fillScript = (doc: string, fields: FillField[], keep: FieldRef[], action?: Target, enter?: Target): string => `((doc, fields, keep, action, enter) => {${COMMON}
  if (S.doc !== doc) return 'stale'
  const live = (r) => {
    const el = S.refs.get(r)
    return el && el.isConnected && !el.disabled && vis(el) ? el : null
  }
  const field = (f) => {
    const el = live(f.ref)
    return el && el.tagName === 'INPUT' && !el.readOnly && fieldLabel(el) === f.label && (f.secret === undefined || secretField(el) === f.secret) ? el : null
  }
  const button = () => {
    const el = action && live(action.ref)
    return el && actionLabel(el) === action.label ? el : null
  }
  const targets = fields.map(field)
  const held = keep.map(field)
  if (targets.some((el) => !el) || held.some((el) => !el)) return 'stale'
  if (action && !button()) return 'stale'
  if (enter && !field(enter)) return 'stale'
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  const put = (i) => {
    const el = targets[i]
    setValue.call(el, fields[i].value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const same = (i) => field(fields[i]) === targets[i]
  // Die Seite darf den Wert umformatieren (Leerzeichen, Bindestriche, Klammern, Groß- und Kleinschreibung), aber
  // nicht leeren oder durch einen anderen ersetzen
  const norm = (v) => String(v).replace(/[\\s\\-().]/g, '').toLowerCase()
  const holds = (i) => norm(targets[i].value) === norm(fields[i].value)
  for (let i = 0; i < targets.length; i++) {
    if (!same(i)) return 'stale'
    put(i)
  }
  for (let i = 0; i < targets.length; i++) if (same(i) && !holds(i)) put(i)
  const verify = () => targets.every((_, i) => same(i) && holds(i)) && keep.every((k, i) => field(k) === held[i] && held[i].value !== '')
  if (action) {
    const el = button()
    if (!el || !verify()) return 'stale'
    el.click()
    return 'clicked'
  }
  const el = enter && field(enter)
  if (!el || !verify()) return 'stale'
  el.focus()
  if (!verify() || field(enter) !== el) return 'stale'
  S.verify = verify
  return 'filled'
})(${JSON.stringify(doc)}, ${JSON.stringify(fields)}, ${JSON.stringify(keep)}, ${JSON.stringify(action ?? null)}, ${JSON.stringify(enter ?? null)})`

// Direkt vor Enter: Hat das Feld noch den Fokus? Dann lässt ein Wächter die nächste Enter-Taste nur in diesem Feld
// durch, bei keydown und bei keypress (damit schickt Chromium ab), und nur, solange die eingetragenen und
// behaltenen Werte noch stehen (S.verify aus fillScript). Sonst schluckt er sie, statt einen anderen Knopf oder
// Link auszulösen oder leere Felder abzuschicken. Er läuft vor den Handlern der Seite an Elementen und am Dokument.
// S.enter sagt danach, ob die Taste durchging: armed, down (keydown durch), passed (keypress durch oder ohne keypress
// losgelassen), blocked. Kommt sie nicht rechtzeitig, schluckt er sie auch später (expired).
export const enterGuardScript = (doc: string, target: string): string => `((doc, target) => {${COMMON}
  const el = S.refs.get(target)
  if (S.doc !== doc || !el || document.activeElement !== el) return false
  if (S.guard) S.guard()
  const verify = S.verify
  S.verify = undefined
  let blocked = false
  S.enter = 'armed'
  const types = ['keydown', 'keypress', 'keyup']
  const guard = (e) => {
    if (e.key !== 'Enter') return
    // Auch bei keypress: Ein keydown-Handler der Seite kann den Fokus verschieben oder Werte leeren
    const ok = e.target === el && document.activeElement === el && el.isConnected && (!verify || verify())
    if (S.enter === 'expired' || (e.type !== 'keyup' && !ok)) blocked = true
    if (blocked) {
      S.enter = 'blocked'
      e.preventDefault()
      e.stopImmediatePropagation()
    } else if (e.type === 'keydown') S.enter = 'down'
    else S.enter = 'passed'
    if (e.type === 'keyup') off()
  }
  const off = () => {
    for (const type of types) window.removeEventListener(type, guard, true)
    clearTimeout(timer)
    if (S.guard === off) S.guard = undefined
  }
  const timer = setTimeout(off, ${GUARD_MAX})
  for (const type of types) window.addEventListener(type, guard, true)
  S.guard = off
  return true
})(${JSON.stringify(doc)}, ${JSON.stringify(target)})`

// Was der Wächter mit der Taste gemacht hat (S.enter) oder gone (anderes Dokument). expire: Ist sie noch nicht
// ganz durch, gilt sie als verworfen, und der Wächter schluckt sie, falls sie noch kommt.
const enterResultScript = (doc: string, expire = false): string => `((doc, expire) => {${COMMON}
  if (S.doc !== doc) return 'gone'
  if (expire && (S.enter === 'armed' || S.enter === 'down')) S.enter = 'expired'
  return S.enter
})(${JSON.stringify(doc)}, ${expire})`

interface FormState {
  sig: string
  seq: number
  doc: string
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

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const str = (v: unknown, max = MAX_LINE): string => (typeof v === 'string' ? v.replace(CONTROL, ' ').slice(0, max) : '')
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').slice(0, MAX_ITEMS) : [])

export type ReadPage = Omit<SignInPage, 'seq' | 'busy'> & { doc: string }

// Antwort des Skripts in feste Form bringen, nichts Unerwartetes weitergeben. Steuerzeichen fallen weg, damit
// die Seite nichts ins Terminal schreiben kann.
export function normalizePage(raw: unknown): ReadPage {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (Array.isArray(o.text) ? o.text : [])
    .map((x) => str(x).trim())
    .filter(Boolean)
    .slice(0, MAX_LINES)
  const fields: SignInField[] = list(o.fields)
    .map((f) => ({ ref: str(f.ref, 6), label: str(f.label, 200), secret: f.secret === true, filled: f.filled === true }))
    .filter((f) => /^\d+$/.test(f.ref))
  const actions: SignInAction[] = list(o.actions)
    .map((a) => ({ ref: str(a.ref, 6), label: str(a.label, 200), primary: a.primary === true }))
    .filter((a) => /^\d+$/.test(a.ref) && a.label)
  return { doc: str(o.doc, 64), host: str(o.host, 200), text, fields, actions }
}

// Seitennummer: steigt mit jedem neuen Dokument und sobald sich Text, Felder oder Knöpfe ändern. Die Verweise
// zählen nicht mit: Baut die Seite dieselben Elemente neu, bleibt die Nummer gleich (fillSignInForm meldet „stale“).
export function pageSignature(p: ReadPage): string {
  return JSON.stringify([p.doc, p.host, p.text, p.fields.map((f) => [f.label, f.secret]), p.actions.map((a) => [a.label, a.primary])])
}

export async function readSignInForm(win: BrowserWindow): Promise<SignInPage | undefined> {
  if (win.isDestroyed()) return undefined
  const wc = win.webContents
  const raw = wc.isLoading() ? undefined : await run(wc, READ)
  if (win.isDestroyed()) return undefined
  const { doc, ...page } = normalizePage(raw)
  const st = states.get(win) ?? { sig: '', seq: 0, doc: '' }
  states.set(win, st)
  const now = Date.now()
  if ((raw as { pending?: unknown } | undefined)?.pending === true) st.pendingSince ??= now
  else st.pendingSince = undefined
  const pending = st.pendingSince !== undefined && now - st.pendingSince < PENDING_MAX
  const busy = wc.isLoading() || !raw || !doc || pending || (!page.text.length && !page.fields.length && !page.actions.length)
  if (!busy) {
    const sig = pageSignature({ doc, ...page })
    if (sig !== st.sig) {
      st.sig = sig
      st.seq++
    }
    st.doc = doc
  }
  return { seq: st.seq, ...page, busy }
}

// Felder der Seite mit dieser Nummer ausfüllen, dann den Knopf drücken oder Enter.
export async function fillSignInForm(win: BrowserWindow, s: FormSubmit): Promise<FormResult> {
  const page = await readSignInForm(win)
  if (!page || win.isDestroyed()) return 'gone'
  const st = states.get(win)
  if (!st || page.busy || page.seq !== s.seq) return 'stale'
  const fields: FillField[] = []
  for (const [ref, value] of Object.entries(s.fields)) {
    const f = page.fields.find((x) => x.ref === ref)
    if (!f) return 'stale'
    fields.push({ ref, label: f.label, secret: f.secret, value })
  }
  const action = s.action ? page.actions.find((a) => a.ref === s.action) : undefined
  if (s.action && !action) return 'stale'
  // Ohne Knopf wie in einem Browser mit Enter abschicken, im zuletzt ausgefüllten Feld (oder im letzten Feld)
  const last = action ? undefined : (page.fields.filter((f) => f.ref in s.fields).at(-1) ?? page.fields.at(-1))
  if (!action && !last) return 'stale'
  // Felder, deren Wert die Antwort behält: Sie müssen jetzt ausgefüllt sein und es bis zum Abschicken bleiben
  const keep: FieldRef[] = []
  for (const ref of s.keep ?? []) {
    const f = page.fields.find((x) => x.ref === ref)
    if (!f || !f.filled) return 'stale'
    keep.push({ ref, label: f.label, secret: f.secret })
  }
  const wc = win.webContents
  const result = await run(wc, fillScript(st.doc, fields, keep, action && { ref: action.ref, label: action.label }, last && { ref: last.ref, label: last.label }))
  if (win.isDestroyed()) return 'gone'
  if (result === 'clicked') return 'ok'
  if (result !== 'filled' || !last) return 'stale'
  // Die Taste trägt keinen Wert. Sie geht nur ab, wenn das Feld noch den Fokus hat. Lädt gerade ein neues Dokument,
  // gälte der Wächter dort nicht.
  if ((await run(wc, enterGuardScript(st.doc, last.ref))) !== true || win.isDestroyed() || wc.isLoading()) return 'stale'
  sendScreenInput(win, { type: 'key', key: 'Enter' })
  // Abgeschickt nur mit Antwort des Wächters (passed) oder einem neuen Dokument. Ohne Antwort zählt eine Seite, die
  // gerade lädt, sonst nicht.
  const end = Date.now() + ENTER_WAIT
  for (;;) {
    await new Promise((r) => setTimeout(r, ENTER_POLL))
    if (win.isDestroyed()) return 'ok'
    const last = Date.now() >= end
    const r = await run(wc, enterResultScript(st.doc, last))
    if (win.isDestroyed() || r === 'passed' || r === 'gone') return 'ok'
    if (r === 'blocked' || r === 'expired') return 'stale'
    if (last) return r === undefined && wc.isLoading() ? 'ok' : 'stale'
  }
}
