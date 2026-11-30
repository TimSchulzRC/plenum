import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draftConversations, draftFor, draftKey, loadDrafts, saveDrafts } from '../src/renderer/src/lib/drafts.ts'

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

test('Entwürfe überstehen Speichern und Laden', () => {
  const s = memoryStorage()
  const drafts = { [draftKey('a', 'c1')]: { html: '<p>Hallo</p>', text: 'Hallo' }, [draftKey('a', 'k1')]: { html: '', subject: 'Betreff', text: 'Betreff' } }
  saveDrafts(s, drafts)
  assert.deepEqual(loadDrafts(s), drafts)
})

test('Nur Anhänge ohne Text gelten nach dem Neustart nicht mehr als Entwurf', () => {
  const s = memoryStorage()
  saveDrafts(s, { 'a|c1': { html: '', text: 'bericht.pdf' } })
  assert.deepEqual(loadDrafts(s), {})
})

test('Kaputter oder fehlender Speicher liefert keine Entwürfe', () => {
  assert.deepEqual(loadDrafts(undefined), {})
  const s = memoryStorage()
  s.setItem('composer.drafts', '{kaputt')
  assert.deepEqual(loadDrafts(s), {})
})

test('Zu große Bilder fallen beim Speichern weg, der Text bleibt', () => {
  const big = 'x'.repeat(5000)
  const s = memoryStorage(1000)
  saveDrafts(s, {
    'a|c1': { html: `<p>Schau mal</p><img src="data:image/png;base64,${big}" width="10">`, text: 'Schau mal' },
    'a|c2': { html: `<img src="data:image/png;base64,${big}">`, text: 'Bild' }
  })
  assert.deepEqual(loadDrafts(s), { 'a|c1': { html: '<p>Schau mal</p>', text: 'Schau mal' } })
})

test('Kanal zeigt auch Entwürfe für Antworten in seinen Beiträgen', () => {
  const drafts = { 'a|kanal;beitrag': { html: '<p>x</p>', text: 'x' } }
  assert.equal(draftFor(drafts, 'a', 'kanal'), undefined)
  assert.equal(draftFor(drafts, 'a', 'kanal', true)?.text, 'x')
  assert.equal(draftFor(drafts, 'b', 'kanal', true), undefined)
  assert.equal(draftFor(drafts, 'a', 'kan', true), undefined)
})

test('Unterhaltungen mit Entwurf je Konto, Antworten zählen zum Kanal', () => {
  const d = { html: '<p>x</p>', text: 'x' }
  const drafts = { 'a|kanal;beitrag': d, 'a|kanal': d, 'a|chat': d, 'b|anders': d }
  assert.equal(draftConversations(drafts, 'a'), 'chat\nkanal')
  assert.equal(draftConversations(drafts, 'c'), '')
})
