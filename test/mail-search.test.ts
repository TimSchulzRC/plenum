import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exchangeMailSearch, imapCriteria, parseMailSearch, personMailSearch } from '../src/shared/mail-search.ts'
import { camelize, isTeamsItem, mailQueryUrl } from '../src/main/engine/mail.ts'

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
  assert.deepEqual(parseMailSearch('cc:bob'), [{ field: 'cc', value: 'bob' }])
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

test('Teams-Einträge (Anrufprotokolle, Chats) erkennen, auch über Outlook REST', () => {
  const graph = new URL(mailQueryUrl('graph', { search: 'from:me', top: 25, messageClass: true }))
  assert.equal(graph.searchParams.get('$expand'), "singleValueExtendedProperties($filter=id eq 'String 0x001A')")
  const outlook = new URL(mailQueryUrl('outlook', { search: 'from:me', top: 25, messageClass: true }))
  assert.equal(outlook.searchParams.get('$expand'), "SingleValueExtendedProperties($filter=PropertyId eq 'String 0x001A')")
  // Ohne messageClass (MCP-Server) bleibt die Abfrage, wie sie war
  assert.equal(new URL(mailQueryUrl('graph', { search: 'x', top: 5 })).searchParams.get('$expand'), null)

  const callLog = { singleValueExtendedProperties: [{ id: 'String 0x1a', value: 'IPM.SkypeTeams.SystemMessage.CallLog' }] }
  assert.equal(isTeamsItem(callLog), true)
  assert.equal(isTeamsItem(camelize({ SingleValueExtendedProperties: [{ PropertyId: 'String 0x1a', Value: 'IPM.SkypeTeams.Message' }] })), true)
  assert.equal(isTeamsItem({ singleValueExtendedProperties: [{ id: 'String 0x1a', value: 'IPM.Note' }] }), false)
  assert.equal(isTeamsItem({ singleValueExtendedProperties: [{ id: 'String 0x1a', value: 'IPM.Schedule.Meeting.Request' }] }), false)
  // Ohne Klasse gilt es als Mail
  assert.equal(isTeamsItem({ subject: 'x' }), false)
})

test('IMAP-Bedingungen je Feld', () => {
  assert.deepEqual(imapCriteria({ field: 'text', value: 'a' }), { text: 'a' })
  assert.deepEqual(imapCriteria({ field: 'from', value: 'a' }), { from: 'a' })
  assert.deepEqual(imapCriteria({ field: 'to', value: 'a' }), { to: 'a' })
  assert.deepEqual(imapCriteria({ field: 'cc', value: 'a' }), { cc: 'a' })
  assert.deepEqual(imapCriteria({ field: 'subject', value: 'a' }), { subject: 'a' })
  assert.deepEqual(imapCriteria({ field: 'body', value: 'a' }), { body: 'a' })
})
