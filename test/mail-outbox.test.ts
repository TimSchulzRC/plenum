import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import type { MailMessage } from '../src/shared/types.ts'

// Gesendete Mails in der Wartezeit (Einstellungen › Mail): IPC und Zeit sind nachgestellt
const calls: { name: string; args: unknown[] }[] = []
let sendError: Error | undefined
Object.assign(globalThis, {
  window: {
    addEventListener: () => undefined,
    teams: {
      invoke: async (name: string, ...args: unknown[]) => {
        calls.push({ name, args })
        if (name === 'saveMailDraft') return { id: 'AAMkEntwurf', modified: 1, added: {} }
        if (name === 'sendMailDraft' && sendError) throw sendError
        // Exchange liefert den gesendeten Entwurf noch eine Weile unter „Entwürfe“
        if (name === 'listMail') return { items: [{ id: 'AAMkEntwurf', accountId: 'a', isDraft: true, subject: 'AW: Angebot' }, { id: 'AAMkAlt', accountId: 'a', isDraft: true, subject: 'Alt' }] }
        return undefined
      }
    }
  }
})

const NOW = Date.UTC(2026, 11, 10, 12)
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOW })

const m = await import('../src/renderer/src/lib/mail-compose.ts')
const { getCompose, loadCompose, outboxItems, outgoingDrafts, repliesTo, resumeOutbox, sendCompose, sendNow, startCompose, undoSend, useCompose } = m
const { loadList } = await import('../src/renderer/src/lib/mail-lists.ts')

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}
const sends = () => calls.filter((c) => c.name === 'sendMailDraft')

const source = {
  id: 'AAMkQuelle',
  accountId: 'a',
  subject: 'Angebot',
  from: { name: 'Kim', address: 'kim@fabrikam.example' },
  to: [{ name: 'Robin', address: 'robin@contoso.example' }],
  cc: [],
  received: NOW,
  preview: 'Hallo'
} as unknown as MailMessage

function reply(): string {
  return startCompose({ kind: 'reply', accountId: 'a', source, me: ['robin@contoso.example'], prefill: { html: '', text: 'Passt.' } })
}

test('Mit Wartezeit geht die Mail erst danach raus, mit der Wartezeit in den Nutzungsdaten', async () => {
  calls.length = 0
  const cid = reply()
  let sent = 0
  await sendCompose(cid, 30_000, () => sent++)
  // Der letzte Stand liegt als Entwurf auf dem Server, verschickt ist noch nichts
  assert.equal(calls.filter((c) => c.name === 'saveMailDraft').length, 1)
  assert.equal(sends().length, 0)
  assert.deepEqual(outboxItems(useCompose.getState().items).map((d) => d.cid), [cid])
  // In der Wartezeit keine angefangene Antwort unter der Mail
  assert.deepEqual(repliesTo(useCompose.getState().items, 'a', 'AAMkQuelle'), [])
  mock.timers.tick(29_000)
  await flush()
  assert.equal(sends().length, 0)
  mock.timers.tick(1_000)
  await flush()
  assert.equal(sends().length, 1)
  assert.equal(sends()[0].args[1], 'AAMkEntwurf')
  assert.equal((sends()[0].args[2] as { delay: number }).delay, 30)
  assert.equal(sent, 1)
  assert.equal(getCompose(cid), undefined)
})

test('Rückgängig: nichts geht raus, die Antwort steht wieder unter der Mail', async () => {
  calls.length = 0
  const cid = reply()
  let sent = 0
  await sendCompose(cid, 30_000, () => sent++)
  mock.timers.tick(10_000)
  assert.equal(undoSend(cid), true)
  mock.timers.tick(60_000)
  await flush()
  assert.equal(sends().length, 0)
  assert.equal(sent, 0)
  assert.equal(getCompose(cid)?.outbox, undefined)
  assert.equal(getCompose(cid)?.text, 'Passt.')
  assert.deepEqual(repliesTo(useCompose.getState().items, 'a', 'AAMkQuelle').map((d) => d.cid), [cid])
  m.discardCompose(cid)
  await flush()
})

test('Jetzt senden wartet nicht, danach ist Rückgängig zu spät', async () => {
  calls.length = 0
  const cid = reply()
  await sendCompose(cid, 30_000)
  sendNow(cid)
  assert.equal(undoSend(cid), false)
  await flush()
  assert.equal(sends().length, 1)
  assert.equal(getCompose(cid), undefined)
})

test('Ohne Wartezeit wie bisher: sofort verschickt', async () => {
  calls.length = 0
  const cid = reply()
  let sent = 0
  await sendCompose(cid, 0, () => sent++)
  assert.equal(sends().length, 1)
  assert.equal((sends()[0].args[2] as { delay: number }).delay, 0)
  assert.equal(sent, 1)
  assert.equal(getCompose(cid), undefined)
})

test('Verschicken gescheitert: bleibt mit Fehler stehen, erneut senden klappt', async () => {
  calls.length = 0
  const cid = reply()
  await sendCompose(cid, 10_000)
  sendError = new Error('Netzwerk weg')
  mock.timers.tick(10_000)
  await flush()
  assert.match(getCompose(cid)?.outbox?.error ?? '', /Netzwerk weg/)
  assert.equal(getCompose(cid)?.sending, false)
  sendError = undefined
  sendNow(cid)
  await flush()
  assert.equal(sends().length, 2)
  assert.equal(getCompose(cid), undefined)
})

test('Entwurf anderswo gelöscht (404): bleibt mit Fehler im Postausgang, verschwindet nicht still', async () => {
  calls.length = 0
  const cid = reply()
  await sendCompose(cid, 10_000)
  sendError = new Error('404 ErrorItemNotFound')
  mock.timers.tick(10_000)
  await flush()
  sendError = undefined
  assert.equal(getCompose(cid)?.outbox?.gone, true)
  // Erneut senden ginge an denselben fehlenden Entwurf: geht nicht
  sendNow(cid)
  await flush()
  assert.equal(sends().length, 1)
  // Bearbeiten holt sie ins Formular zurück, ohne den alten Entwurf: Speichern legt einen neuen an
  assert.equal(undoSend(cid), true)
  assert.equal(getCompose(cid)?.outbox, undefined)
  assert.equal(getCompose(cid)?.draftId, undefined)
  assert.equal(getCompose(cid)?.text, 'Passt.')
  await m.saveDraft(cid)
  const save = calls.filter((c) => c.name === 'saveMailDraft').pop()!.args[1] as { id?: string; source?: string }
  assert.equal(save.id, undefined)
  assert.equal(save.source, 'AAMkQuelle')
})

test('Nach einem Neustart: Wartezeit läuft weiter, sobald das Konto verbunden ist, Fälliges geht gleich raus', async () => {
  calls.length = 0
  const base = { accountId: 'a', kind: 'reply' as const, sourceId: 'AAMkQuelle', template: '<hr>', to: [{ address: 'kim@fabrikam.example' }], cc: [], toText: '', ccText: '', showCc: false, subject: 'AW: Angebot', html: '', text: 'x', files: [], uploaded: {}, touched: true, updated: Date.now(), rev: 1 }
  const stored = [
    { ...base, cid: 'faellig', draftId: 'D1', outbox: { at: Date.now() - 5_000, delay: 30_000 } },
    { ...base, cid: 'spaeter', draftId: 'D2', outbox: { at: Date.now() + 20_000, delay: 30_000 } },
    { ...base, cid: 'anderes', accountId: 'b', draftId: 'D3', outbox: { at: Date.now() - 5_000, delay: 30_000 } },
    // Ohne Entwurf auf dem Server gibt es nichts zu verschicken
    { ...base, cid: 'ohne', outbox: { at: Date.now(), delay: 30_000 } }
  ]
  const loaded = loadCompose({ getItem: () => JSON.stringify(stored), setItem: () => undefined }, Date.now())
  assert.equal(loaded.ohne.outbox, undefined)
  useCompose.setState((s) => ({ items: { ...s.items, ...loaded } }))
  resumeOutbox((id) => id === 'a')
  mock.timers.tick(0)
  await flush()
  assert.deepEqual(sends().map((c) => c.args[1]), ['D1'])
  mock.timers.tick(20_000)
  await flush()
  assert.deepEqual(sends().map((c) => c.args[1]), ['D1', 'D2'])
  // Konto b noch nicht verbunden: wartet
  assert.ok(getCompose('anderes')?.outbox)
})

test('Gesendeter Entwurf verschwindet aus „Entwürfe“: schon in der Wartezeit, nach dem Verschicken auch, wenn Exchange ihn noch liefert', async () => {
  calls.length = 0
  const cid = reply()
  // Der Postausgang von Konto b aus dem Test davor wartet noch
  const mine = () => outgoingDrafts(useCompose.getState().items).split(' ').filter((k) => k.startsWith('a|')).join(' ')
  await sendCompose(cid, 30_000)
  // In der Wartezeit nicht in der Liste, Rückgängig holt ihn zurück
  assert.equal(mine(), 'a|AAMkEntwurf')
  undoSend(cid)
  assert.equal(mine(), '')
  await sendCompose(cid, 30_000)
  mock.timers.tick(30_000)
  await flush()
  assert.equal(sends().length, 1)
  assert.equal(mine(), '')
  assert.equal(useCompose.getState().created?.sent, 'AAMkEntwurf')
  // Neu laden gleich danach: Exchange liefert ihn noch, die Liste zeigt ihn nicht
  mock.timers.tick(1_000)
  const soon = await loadList('a', 'drafts-id', true)
  assert.deepEqual(soon.items.map((i) => i.id), ['AAMkAlt'])
  // Nach 30 s gilt wieder der Server
  mock.timers.tick(30_000)
  const later = await loadList('a', 'drafts-id', true)
  assert.deepEqual(later.items.map((i) => i.id), ['AAMkEntwurf', 'AAMkAlt'])
})
