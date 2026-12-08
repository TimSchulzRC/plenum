import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exchangeMailSearch, imapCriteria, parseMailSearch, personMailSearch } from '../src/shared/mail-search.ts'
import { mailQueryUrl } from '../src/main/engine/mail.ts'

test('Suchwörter und Felder für iCloud zerlegen', () => {
  assert.deepEqual(parseMailSearch('Angebot  Nord'), [
    { field: 'text', value: 'Angebot' },
    { field: 'text', value: 'Nord' }
  ])
  assert.deepEqual(parseMailSearch('from:anna@firma.de betreff:Rechnung'), [
    { field: 'from', value: 'anna@firma.de' },
    { field: 'subject', value: 'Rechnung' }
  ])
  // Phrasen bleiben zusammen, auch als Feldwert. AND/OR fallen weg.
  assert.deepEqual(parseMailSearch('"Projekt Nord" OR subject:"erste Runde"'), [
    { field: 'text', value: 'Projekt Nord' },
    { field: 'subject', value: 'erste Runde' }
  ])
  // Unbekannte Felder, Uhrzeiten und Adressen sind normale Suchwörter, leere Feldwerte fallen weg
  assert.deepEqual(parseMailSearch('hasattachments:true 12:30 https://x.de from:'), [
    { field: 'text', value: 'hasattachments:true' },
    { field: 'text', value: '12:30' },
    { field: 'text', value: 'https://x.de' }
  ])
  assert.deepEqual(parseMailSearch('  '), [])
})

test('Deutsche Feldnamen gehen an Exchange auf Englisch', () => {
  assert.equal(exchangeMailSearch(' von:anna betreff:Angebot an:kunde.de mit:bob@x.de '), 'from:anna subject:Angebot to:kunde.de participants:bob@x.de')
  // Englische und unbekannte Felder bleiben, wie sie sind
  assert.equal(exchangeMailSearch('from:anna hasattachments:true cc:bob'), 'from:anna hasattachments:true cc:bob')
  assert.equal(exchangeMailSearch('Mail an Anna'), 'Mail an Anna')
})

test('Mails einer Person: von, an und cc', () => {
  const q = personMailSearch(' anna@firma.de ')
  assert.equal(q, 'participants:anna@firma.de')
  assert.deepEqual(parseMailSearch(q).map(imapCriteria), [{ or: [{ from: 'anna@firma.de' }, { to: 'anna@firma.de' }, { cc: 'anna@firma.de' }] }])
  // Exchange sucht im ganzen Postfach, ohne Ordner und ohne $orderby
  const url = new URL(mailQueryUrl('graph', { search: exchangeMailSearch(q), top: 25 }))
  assert.equal(url.pathname, '/v1.0/me/messages')
  assert.equal(url.searchParams.get('$search'), '"participants:anna@firma.de"')
  assert.equal(url.searchParams.get('$orderby'), null)
  assert.match(url.searchParams.get('$select') ?? '', /parentFolderId/)
})

test('IMAP-Bedingungen je Feld', () => {
  assert.deepEqual(imapCriteria({ field: 'text', value: 'a' }), { text: 'a' })
  assert.deepEqual(imapCriteria({ field: 'from', value: 'a' }), { from: 'a' })
  assert.deepEqual(imapCriteria({ field: 'to', value: 'a' }), { or: [{ to: 'a' }, { cc: 'a' }] })
  assert.deepEqual(imapCriteria({ field: 'subject', value: 'a' }), { subject: 'a' })
  assert.deepEqual(imapCriteria({ field: 'body', value: 'a' }), { body: 'a' })
})
