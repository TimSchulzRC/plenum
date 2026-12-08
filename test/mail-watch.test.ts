import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MailSummary } from '../src/shared/types.ts'
import { MailWatch, MAX_NOTIFY } from '../src/main/mail-watch.ts'

const T0 = Date.UTC(2026, 11, 8, 9, 0)
const mail = (id: string, minutes: number, extra: Partial<MailSummary> = {}): MailSummary => ({
  id,
  accountId: 'a',
  subject: `Betreff ${id}`,
  to: [],
  preview: '',
  received: T0 + minutes * 60_000,
  isRead: false,
  isDraft: false,
  hasAttachments: false,
  importance: 'normal',
  flagged: false,
  ...extra
})

test('der erste Abruf meldet nichts, danach nur neue Mails', () => {
  const w = new MailWatch()
  assert.deepEqual(w.update([mail('alt', -30)], T0), [])
  assert.deepEqual(
    w.update([mail('neu', 1), mail('alt', -30)], T0 + 60_000).map((m) => m.id),
    ['neu']
  )
  // Beim nächsten Abruf ist sie bekannt
  assert.deepEqual(w.update([mail('neu', 1), mail('alt', -30)], T0 + 120_000), [])
})

test('fragt ab dem ersten Abruf ab, mit Puffer für die Uhr', () => {
  const w = new MailWatch()
  const first = w.query(T0)
  assert.equal(first.folder, 'inbox')
  assert.equal(first.unreadOnly, true)
  assert.ok(first.since! < T0)
  w.update([], T0)
  // Der Startpunkt bleibt, auch Stunden später
  assert.equal(w.query(T0 + 3 * 3600_000).since, first.since)
})

test('gelesene Mails und Entwürfe zählen nicht', () => {
  const w = new MailWatch()
  w.update([], T0)
  assert.deepEqual(w.update([mail('r', 1, { isRead: true }), mail('d', 2, { isDraft: true })], T0 + 60_000), [])
})

test('nach langer Pause nur die neuesten, älteste zuerst', () => {
  const w = new MailWatch()
  w.update([], T0)
  const items = [1, 2, 3, 4, 5].map((n) => mail(`m${n}`, n)).reverse()
  const fresh = w.update(items, T0 + 600_000)
  assert.equal(fresh.length, MAX_NOTIFY)
  assert.deepEqual(
    fresh.map((m) => m.id),
    ['m3', 'm4', 'm5']
  )
})

test('ungelesen laut letztem Abruf, bis die App sie liest', () => {
  const w = new MailWatch()
  w.update([], T0)
  w.update([mail('x', 1), mail('y', 2)], T0 + 60_000)
  assert.equal(w.isUnread('x'), true)
  // Woanders gelesen: fehlt im nächsten Abruf
  w.update([mail('y', 2)], T0 + 120_000)
  assert.equal(w.isUnread('x'), false)
  // In der App gelesen
  assert.equal(w.forget('y'), true)
  assert.equal(w.isUnread('y'), false)
  assert.equal(w.forget('y'), false)
})

test('hinter einer vollen Seite bleibt eine ältere Mail ungelesen', () => {
  const w = new MailWatch()
  w.update([], T0)
  w.update([mail('erste', 1)], T0 + 60_000)
  // Zehn neuere schieben sie von der ersten Seite
  const page = Array.from({ length: 10 }, (_, i) => mail(`n${i}`, 2 + i)).reverse()
  w.update(page, T0 + 600_000)
  assert.equal(w.isUnread('erste'), true)
  // Mit einer nicht vollen Seite fehlt sie wirklich: gelesen
  w.update([mail('n9', 11)], T0 + 660_000)
  assert.equal(w.isUnread('erste'), false)
})
