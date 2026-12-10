import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { MainWindow, releaseSeconds, DEFAULT_RELEASE_S, type MainWindowLike } from '../src/main/main-window.ts'
import type { NavigateRequest } from '../src/shared/types.ts'

class FakeWindow extends EventEmitter {
  visible = false
  destroyed = false
  canRelease: unknown = true
  show(): void {
    this.visible = true
    this.emit('show')
  }
  hide(): void {
    this.visible = false
    this.emit('hide')
  }
  focus(): void {}
  isVisible(): boolean {
    return this.visible
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  isFocused(): boolean {
    return this.visible
  }
  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }
  webContents = { executeJavaScript: async () => this.canRelease }
}

function setup(opts: { quitting?: boolean } = {}) {
  const made: FakeWindow[] = []
  const sent: NavigateRequest[] = []
  const mw = new MainWindow({
    create: () => {
      const w = new FakeWindow()
      made.push(w)
      return w as unknown as MainWindowLike
    },
    quitting: () => !!opts.quitting,
    releaseMs: 60_000,
    broadcast: (_e, p) => sent.push(p)
  })
  return { mw, made, sent }
}

const nav: NavigateRequest = { accountId: 'a', view: 'chat', conversationId: 'c1' }

test('Schließen versteckt das Hauptfenster, statt es zu beenden', () => {
  const { mw, made } = setup()
  mw.show()
  let prevented = false
  made[0].emit('close', { preventDefault: () => (prevented = true) })
  assert.equal(prevented, true)
  assert.equal(made[0].visible, false)
  assert.equal(made[0].destroyed, false)
})

test('Ein verstecktes Fenster wird freigegeben und beim nächsten Öffnen neu gebaut', async () => {
  const { mw, made } = setup()
  mw.show()
  made[0].hide()
  assert.equal(await mw.release(), true)
  assert.equal(made[0].destroyed, true)
  assert.equal(mw.win, null)
  mw.show()
  assert.equal(made.length, 2)
  assert.equal(made[1].visible, true)
})

test('Ein sichtbares Fenster oder eines mit offener neuer Mail bleibt', async () => {
  const { mw, made } = setup()
  mw.show()
  assert.equal(await mw.release(), false)
  made[0].hide()
  made[0].canRelease = false
  assert.equal(await mw.release(), false)
  assert.equal(made[0].destroyed, false)
})

test('Beim Beenden gibt es nichts freizugeben', async () => {
  const { mw, made } = setup({ quitting: true })
  mw.show()
  made[0].visible = false
  assert.equal(await mw.release(), false)
})

test('Navigation wartet, bis die neue Oberfläche bereit ist, und kommt dann genau einmal', () => {
  const { mw, sent } = setup()
  mw.navigate(nav)
  assert.deepEqual(sent, [])
  assert.deepEqual(mw.restore().navigate, nav)
  assert.equal(mw.restore().navigate, undefined)
  // Danach direkt an die Oberfläche
  mw.navigate({ ...nav, conversationId: 'c2' })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].conversationId, 'c2')
})

test('Nach dem Freigeben kommt die gemerkte Ansicht zurück, Navigation wartet wieder', async () => {
  const { mw, made, sent } = setup()
  mw.show()
  mw.restore()
  mw.saveNav({ view: 'mail', currentAccountId: 'a', selection: { a: { chatId: 'c1' } } })
  made[0].hide()
  await mw.release()
  mw.navigate(nav)
  assert.deepEqual(sent, [])
  const r = mw.restore()
  assert.equal(r.nav?.view, 'mail')
  assert.deepEqual(r.navigate, nav)
})

test('Ein Entwurf baut das freigegebene Fenster neu und kommt erst nach dem Laden an', async () => {
  const { mw, made, sent } = setup()
  mw.show()
  mw.restore()
  made[0].hide()
  await mw.release()
  const draft = { kind: 'mail-draft', accountId: 'a', to: ['kim@beispiel.de'], markdown: 'Hallo' } as const
  mw.act(draft)
  assert.equal(made.length, 2)
  assert.equal(made[1].visible, true)
  assert.deepEqual(sent, [])
  mw.restore()
  // Erst nach der Antwort auf restoreMainState
  assert.deepEqual(sent, [])
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(sent, [draft])
  // Mit geladener Oberfläche sofort
  mw.act({ ...draft, markdown: 'Zweiter' })
  assert.equal(sent.length, 2)
  assert.equal(mw.restore().navigate, undefined)
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(sent.length, 2)
})

test('PLENUM_UI_RELEASE_S nur ab 5 Sekunden', () => {
  assert.equal(releaseSeconds(undefined), DEFAULT_RELEASE_S)
  assert.equal(releaseSeconds('2'), DEFAULT_RELEASE_S)
  assert.equal(releaseSeconds('30'), 30)
})

test('Wird das Fenster während der Rückfrage gezeigt, verfällt die Freigabe', async () => {
  const { mw, made } = setup()
  mw.show()
  made[0].hide()
  let answer!: (v: boolean) => void
  made[0].webContents.executeJavaScript = () => new Promise((r) => (answer = r))
  const pending = mw.release()
  made[0].show()
  made[0].hide()
  answer(true)
  assert.equal(await pending, false)
  assert.equal(made[0].destroyed, false)
})
