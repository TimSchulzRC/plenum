import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GuestWebApp, LINGER, lightSetting, lightTenant, MAIN_LINGER, OWN_TIMEOUT } from '../src/main/guest-web-app.ts'

const T0 = 1_800_000_000_000
const idle = { running: false, ownReady: true, inCall: false, visible: false }

function policy() {
  let now = T0
  const p = new GuestWebApp(() => now)
  return { p, tick: (ms: number) => (now += ms) }
}

test('Einstellung aus: Web-App läuft immer, wie bisher', () => {
  const { p } = policy()
  assert.equal(p.light, false)
  assert.equal(p.wanted(idle), true)
  assert.equal(p.wanted({ ...idle, ownReady: false }), true)
  // Rückfall ohne Einstellung: nichts zu melden
  assert.equal(p.fail('interaction'), false)
})

test('Einstellung an: ohne Web-App, solange die eigenen Werte reichen', () => {
  const { p } = policy()
  assert.equal(p.set(true), true)
  assert.equal(p.set(true), false)
  assert.equal(p.light, true)
  assert.equal(p.wanted(idle), false)
  // Noch keine eigenen Werte, Web-App läuft nicht: nicht starten, abwarten
  assert.equal(p.wanted({ ...idle, ownReady: false }), false)
  // Beim Umschalten mit laufender Web-App: sie bleibt, bis die eigenen Werte da sind
  assert.equal(p.wanted({ ...idle, running: true, ownReady: false }), true)
  assert.equal(p.wanted({ ...idle, running: true }), false)
})

test('Anruf: Web-App läuft, danach noch LINGER, dann wieder ohne', () => {
  const { p, tick } = policy()
  p.set(true)
  p.need()
  assert.equal(p.wanted({ ...idle, running: true, inCall: true }), true)
  tick(30 * 60_000)
  // Langer Anruf: zählt bis zum Ende als gebraucht
  assert.equal(p.wanted({ ...idle, running: true, inCall: true }), true)
  tick(LINGER - 1000)
  assert.equal(p.wanted({ ...idle, running: true }), true)
  tick(2000)
  assert.equal(p.wanted({ ...idle, running: true }), false)
})

test('Offenes Fenster hält die Web-App, wie ein Anruf', () => {
  const { p, tick } = policy()
  p.set(true)
  assert.equal(p.wanted({ ...idle, running: true, visible: true }), true)
  tick(LINGER + 1)
  assert.equal(p.wanted({ ...idle, running: true }), false)
})

test('Rückfall: einmal melden, dann mit Web-App, bis neu umgeschaltet wird', () => {
  const { p } = policy()
  p.set(true)
  assert.equal(p.fail('interaction'), true)
  assert.equal(p.fail('denied'), false)
  assert.equal(p.fallback, 'interaction')
  assert.equal(p.light, false)
  assert.equal(p.enabled, true)
  assert.equal(p.wanted(idle), true)
  // Aus und wieder an: neuer Versuch ohne Web-App
  p.set(false)
  p.set(true)
  assert.equal(p.fallback, undefined)
  assert.equal(p.wanted(idle), false)
})

test('Zeitlimit: nur wenn seit dem Einschalten nie eigene Werte kamen', () => {
  const { p, tick } = policy()
  p.set(true)
  tick(OWN_TIMEOUT - 1)
  assert.equal(p.timedOut(false), false)
  tick(1)
  assert.equal(p.timedOut(false), true)
  // Einmal bereit gewesen: Später fehlende Werte (Netz) sind kein Grund für die Web-App
  const q = policy()
  q.p.set(true)
  assert.equal(q.p.timedOut(true), false)
  q.tick(OWN_TIMEOUT * 10)
  assert.equal(q.p.timedOut(false), false)
  // Nach einem Rückfall kein zweites Mal
  const r = policy()
  r.p.set(true)
  r.p.fail('config')
  r.tick(OWN_TIMEOUT)
  assert.equal(r.p.timedOut(false), false)
})

test('Welche Einstellung gilt: Gastmandant guestsWithoutWebApp, Hauptkonto mainWebAppOnDemand', () => {
  const main = { homeTenantId: 'AAA' }
  const guest = { parentId: 'm', tenantId: 'BBB' }
  assert.equal(lightSetting(main, {}), false)
  assert.equal(lightSetting(main, { guestsWithoutWebApp: true }), false)
  assert.equal(lightSetting(main, { mainWebAppOnDemand: true }), true)
  assert.equal(lightSetting(guest, { mainWebAppOnDemand: true }), false)
  assert.equal(lightSetting(guest, { guestsWithoutWebApp: true }), true)
})

test('Mandant ohne Web-App: Heimatmandant beim Hauptkonto, fehlt er, geht es nur mit Web-App', () => {
  assert.equal(lightTenant({ homeTenantId: 'AAA', tenantId: 'XXX' }), 'aaa')
  assert.equal(lightTenant({ tenantId: 'XXX' }), undefined)
  assert.equal(lightTenant({ parentId: 'm', tenantId: 'BBB', homeTenantId: 'AAA' }), 'bbb')
})

test('Hauptkonto: Web-App bleibt nach dem Anruf MAIN_LINGER, Webansicht ebenso', () => {
  let now = T0
  const p = new GuestWebApp(() => now, MAIN_LINGER)
  p.set(true)
  assert.equal(p.wanted(idle), false)
  p.need()
  assert.equal(p.wanted({ ...idle, running: true, inCall: true }), true)
  now += LINGER + 1000
  assert.equal(p.wanted({ ...idle, running: true }), true)
  now += MAIN_LINGER - LINGER
  assert.equal(p.wanted({ ...idle, running: true }), false)
  // Webansicht offen, dann zu: dieselbe Frist
  assert.equal(p.wanted({ ...idle, running: true, visible: true }), true)
  now += MAIN_LINGER - 1000
  assert.equal(p.wanted({ ...idle, running: true }), true)
  now += 2000
  assert.equal(p.wanted({ ...idle, running: true }), false)
})
