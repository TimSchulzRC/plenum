import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachmentPlan, getCompose, loadCompose, recipients, repliesTo, saveCompose, startCompose, type ComposeDraft } from '../src/renderer/src/lib/mail-compose.ts'
import type { MailMessage } from '../src/shared/types.ts'

function memoryStorage(limit = Infinity) {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > limit) throw new Error('QuotaExceededError')
      data.set(k, v)
    }
  }
}

const NOW = Date.UTC(2026, 11, 9, 12)

function draft(p: Partial<ComposeDraft> = {}): ComposeDraft {
  return {
    cid: 'c1',
    accountId: 'a',
    kind: 'reply',
    sourceId: 'AAMkQuelle',
    to: [{ address: 'kim@fabrikam.de', name: 'Kim' }],
    cc: [],
    toText: '',
    ccText: '',
    showCc: false,
    subject: 'AW: Angebot',
    html: '<div>Passt</div>',
    text: 'Passt',
    files: [],
    uploaded: {},
    touched: true,
    updated: NOW,
    rev: 3,
    ...p
  }
}

test('Angefangene Mails überstehen den Neustart, ohne Dateiinhalt und Status', () => {
  const s = memoryStorage()
  const d = draft({
    draftId: 'AAMkEntwurf',
    template: '<html><body><hr>Zitat</body></html>',
    files: [
      { key: 'f1', name: 'plan.pdf', contentType: 'application/pdf', size: 3, data: 'AAA' },
      { key: 'f2', name: 'neu.pdf', contentType: 'application/pdf', size: 3, data: 'BBB' }
    ],
    uploaded: { f1: 'att-1' },
    status: 'saving'
  })
  saveCompose(s, { c1: d, c2: draft({ cid: 'c2', touched: false }), c3: draft({ cid: 'c3', discarded: true }) })
  assert.doesNotMatch(s.data.get('mail.compose')!, /AAA|BBB/)
  const back = loadCompose(s, NOW)
  assert.deepEqual(Object.keys(back), ['c1'])
  // Die hochgeladene Datei bleibt (ohne Inhalt), die noch nicht hochgeladene ist verloren
  assert.deepEqual(back.c1.files, [{ key: 'f1', name: 'plan.pdf', contentType: 'application/pdf', size: 3 }])
  assert.equal(back.c1.draftId, 'AAMkEntwurf')
  assert.equal(back.c1.template, '<html><body><hr>Zitat</body></html>')
  assert.equal(back.c1.status, undefined)
})

test('Zu groß für den Speicher: ohne Zitat, alte und kaputte Einträge fallen weg', () => {
  const s = memoryStorage(2000)
  saveCompose(s, { c1: draft({ template: 'x'.repeat(5000), savedRev: 3 }) })
  const back = loadCompose(s, NOW)
  assert.equal(back.c1.template, undefined)
  assert.equal(back.c1.html, '<div>Passt</div>')
  // Mit Entwurf auf dem Server ohne Zitat nicht weiterschreiben, sonst ersetzte der Text das Zitat
  saveCompose(s, { c1: draft({ draftId: 'AAMkEntwurf', template: 'x'.repeat(5000), savedRev: 3 }), c2: draft({ cid: 'c2', kind: 'new', draftId: 'AAMkNeu' }) })
  assert.deepEqual(Object.keys(loadCompose(s, NOW)), ['c2'])
  // Was nur hier steht, behält sein Zitat (dafür lassen sich andere Einträge kürzen)
  const big = memoryStorage(9000)
  saveCompose(big, { c1: draft({ draftId: 'AAMkEntwurf', template: 'x'.repeat(5000), savedRev: 2 }), c3: draft({ cid: 'c3', draftId: 'AAMkAlt', template: 'y'.repeat(5000), savedRev: 3 }) })
  const kept = loadCompose(big, NOW)
  assert.deepEqual(Object.keys(kept), ['c1'])
  assert.equal(kept.c1.template?.length, 5000)
  // Eine Antwort, deren Zitat allein nicht passt, nimmt den anderen nicht den Platz
  const tight = memoryStorage(4000)
  saveCompose(tight, { c1: draft({ draftId: 'AAMkEntwurf', template: 'x'.repeat(5000), savedRev: 2 }), c4: draft({ cid: 'c4', kind: 'new', sourceId: undefined }) })
  assert.deepEqual(Object.keys(loadCompose(tight, NOW)), ['c4'])
  // Was nur hier steht, geht vor einer Antwort, die ohnehin auf dem Server liegt
  const one = memoryStorage(2500)
  saveCompose(one, { c5: draft({ cid: 'c5', kind: 'new', html: 'k'.repeat(1000), savedRev: 3 }), c6: draft({ cid: 'c6', draftId: 'AAMkOffen', template: 'w'.repeat(1500), savedRev: 1 }) })
  assert.deepEqual(Object.keys(loadCompose(one, NOW)), ['c6'])
  s.setItem('mail.compose', JSON.stringify([draft({ updated: NOW - 31 * 86_400_000 }), { cid: 1 }, null]))
  assert.deepEqual(loadCompose(s, NOW), {})
  s.setItem('mail.compose', '{kaputt')
  assert.deepEqual(loadCompose(s, NOW), {})
  assert.deepEqual(loadCompose(undefined, NOW), {})
})

test('Anhänge: nur Neues hochladen, Entferntes am Entwurf löschen, Signaturbilder einmal', () => {
  const logo = { name: 'signatur-1.png', contentType: 'image/png', data: 'LOGO', contentId: 'signatur-1-abc@te' }
  const d = draft({
    files: [
      { key: 'f1', name: 'plan.pdf', contentType: 'application/pdf', size: 3 },
      { key: 'f2', name: 'neu.pdf', contentType: 'application/pdf', size: 3, data: 'BBB' }
    ],
    uploaded: { f1: 'att-1', gone: 'att-9', 'sig:signatur-1-abc@te': 'att-2' }
  })
  const plan = attachmentPlan(d, [logo])
  assert.deepEqual(plan.add, [{ key: 'f2', name: 'neu.pdf', contentType: 'application/pdf', data: 'BBB' }])
  assert.deepEqual(plan.remove, ['att-9'])
  // Andere Signatur: altes Logo weg, neues hoch
  const other = { ...logo, data: 'NEU', contentId: 'signatur-1-xyz@te' }
  const p2 = attachmentPlan({ files: [], uploaded: { 'sig:signatur-1-abc@te': 'att-2' } }, [other])
  assert.deepEqual(p2.add, [{ key: 'sig:signatur-1-xyz@te', name: 'signatur-1.png', contentType: 'image/png', data: 'NEU', contentId: 'signatur-1-xyz@te' }])
  assert.deepEqual(p2.remove, ['att-2'])
})

test('Empfänger: Chips und getippte Adressen, ohne Doppelte', () => {
  const r = recipients(draft({ toText: 'KIM@fabrikam.de, robin@fabrikam.de', ccText: 'kein-mail' }))
  assert.deepEqual(r, { to: ['kim@fabrikam.de', 'robin@fabrikam.de'], cc: [] })
})

test('Entwurf des Agenten: Vorgaben ersetzen Empfänger, die Antwort behält Betreff und Zitat', () => {
  const source = {
    id: 'm1',
    accountId: 'a',
    subject: 'Wartungsvertrag',
    from: { name: 'Kim', address: 'kim@fabrikam.example' },
    to: [{ name: 'Robin', address: 'robin@contoso.example' }],
    cc: [],
    received: NOW,
    preview: 'Hallo Robin'
  } as unknown as MailMessage
  const prefill = { to: ['kim@fabrikam.example', 'alex@northwind.example'], subject: 'Neu', html: '<p>Dienstag passt.</p>', text: 'Dienstag passt.' }
  const reply = getCompose(startCompose({ kind: 'reply', accountId: 'a', source, me: ['robin@contoso.example'], prefill }))!
  assert.deepEqual(reply.to, [{ address: 'kim@fabrikam.example', name: 'Kim' }, { address: 'alex@northwind.example', name: undefined }])
  assert.equal(reply.subject, 'AW: Wartungsvertrag')
  assert.equal(reply.sourceId, 'm1')
  assert.equal(reply.html, '<p>Dienstag passt.</p>')
  assert.equal(reply.text, 'Dienstag passt.')
  // Schon geändert: wird als Entwurf gespeichert und fällt beim Schließen nicht weg
  assert.equal(reply.touched, true)
  const fresh = getCompose(startCompose({ kind: 'new', accountId: 'a', prefill }))!
  assert.equal(fresh.subject, 'Neu')
  assert.equal(getCompose(startCompose({ kind: 'new', accountId: 'a' }))!.touched, false)
})

test('Entwurf des Agenten mit Anhängen: Die Dateien gehen beim ersten Speichern an den Entwurf', () => {
  const file = { name: 'Angebot.pdf', contentType: 'application/pdf', size: 3, data: 'JVBE' }
  const d = getCompose(startCompose({ kind: 'new', accountId: 'a', prefill: { to: ['kim@fabrikam.example'], html: '<p>Anbei.</p>', text: 'Anbei.', files: [file] } }))!
  assert.equal(d.files.length, 1)
  assert.equal(d.files[0].name, 'Angebot.pdf')
  assert.ok(d.files[0].key)
  assert.deepEqual(attachmentPlan(d, []).add, [{ key: d.files[0].key, name: 'Angebot.pdf', contentType: 'application/pdf', data: 'JVBE' }])
})

test('Mehrere Antworten auf eine Mail: alle angefangenen, die neueste zuerst', () => {
  const items = Object.fromEntries(
    [
      draft({ cid: 'alt', updated: NOW - 2000 }),
      draft({ cid: 'neu', kind: 'forward', updated: NOW }),
      draft({ cid: 'leer', touched: false, updated: NOW + 1 }),
      draft({ cid: 'weg', discarded: true }),
      draft({ cid: 'fremd', sourceId: 'AAMkAndere' }),
      draft({ cid: 'konto', accountId: 'b' }),
      draft({ cid: 'ganz', whole: true })
    ].map((d) => [d.cid, d])
  )
  assert.deepEqual(
    repliesTo(items, 'a', 'AAMkQuelle').map((d) => d.cid),
    ['neu', 'alt']
  )
})
